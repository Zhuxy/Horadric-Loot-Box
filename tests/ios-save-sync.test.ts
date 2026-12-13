import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Platform } from '../src/platform/types';
import { MobileStore } from '../mobile/ui/mobileStore';
import { parseCharacter, checksum } from '../src/core/d2s';
import { serializeSwpage, emptyStashPages } from '../src/core/swpage';
import { TRAY_NAME } from '../mobile/ui/model';

const CHAR_BYTES = () => new Uint8Array(fs.readFileSync('tests/fixtures/ChaosSC.d2s'));
const ALT_CHAR_BYTES = () => new Uint8Array(fs.readFileSync('public/demo/Sorceress.d2s'));
const STASH_BYTES = () => new Uint8Array(fs.readFileSync('public/demo/ModernSharedStashSoftCoreV2.d2i'));

/** Builds a valid binary .swpage sidecar (header + 5 pages, item tag stored on page 1). */
function makeSwpageBytes(tag: string): Buffer {
  const state = emptyStashPages(0, true);
  const character = parseCharacter(CHAR_BYTES());
  // Use real, parseable item streams instead of arbitrary tag bytes.
  state.pages[1] = character.items.slice(0, tag.includes('edited') ? 2 : 1);
  return Buffer.from(serializeSwpage(state));
}

describe('MobileStore vault & tray isolation across save reload', () => {
  test('reloading replaced save workspace keeps independent vaults and tray intact', async () => {
    const saveFiles = new Map<string, Uint8Array>([['save/ChaosSC/ChaosSC.d2s', CHAR_BYTES()]]);
    const vaults = new Map<string, string>();
    const vaultSaves: string[] = [];

    const platform: Platform = {
      id: 'tauri',
      label: 'iOS',
      canWrite: true,
      detectSaveFolders: async () => ['save'],
      pickFolder: async () => 'save',
      listSaves: async () =>
        [...saveFiles.entries()].map(([p, d]) => ({ name: path.basename(p), path: p, size: d.length })),
      readFile: async (p) => {
        const f = saveFiles.get(p);
        if (!f) throw new Error(`ENOENT ${p}`);
        return f.slice();
      },
      writeFileAtomic: async (p, d) => {
        saveFiles.set(p, d.slice());
      },
      backupFolder: async () => ({ skipped: false, dir: 'HLB Backups/snap', files: 1, bytes: 1 }),
      listVaults: async () =>
        [...vaults.entries()].map(([p, text]) => ({ name: path.basename(p), path: p, size: text.length })),
      readText: async (p) => vaults.get(p) ?? '',
      writeVault: async (_folder, name, text, existingPath) => {
        const p = existingPath || `HoradricLootBox-Vaults/${name}.hlb.json`;
        vaults.set(p, text);
        vaultSaves.push(p);
        return p;
      },
      isGameRunning: async () => false,
    };

    const store = new MobileStore(platform);
    store.toast = () => {};
    await store.openFolder('save');

    const charDoc = store.docs.get('save/ChaosSC/ChaosSC.d2s')!;
    const ch = charDoc.doc!;
    expect(ch.kind).toBe('character');
    if (ch.kind !== 'character') return;
    const itemA = ch.items[0];
    const itemB = ch.items[1];
    expect(itemA && itemB).toBeTruthy();

    const mainVault = [...store.docs.values()].find((d) => d.doc?.kind === 'vault' && d.doc.name !== TRAY_NAME)!;
    const tray = [...store.docs.values()].find((d) => d.doc?.kind === 'vault' && d.doc.name === TRAY_NAME)!;

    expect(store.move(itemA, charDoc.id, { docId: mainVault.id, area: 'vault' })).toBe(true);
    expect(store.move(itemB, charDoc.id, { docId: tray.id, area: 'vault' })).toBe(true);
    await store.saveAll();

    expect(vaultSaves.every((p) => p.startsWith('HoradricLootBox-Vaults/'))).toBe(true);
    expect([...saveFiles.keys()].some((k) => k.includes('HoradricLootBox-Vaults') || k.endsWith('.hlb.json'))).toBe(false);

    // Simulate importing a new D2R Mobile save folder (replaces save/ only, vaults untouched).
    saveFiles.clear();
    saveFiles.set('save/Sorceress/Sorceress.d2s', ALT_CHAR_BYTES());
    await store.reload();

    expect(store.docs.has('save/ChaosSC/ChaosSC.d2s')).toBe(false);
    expect(store.docs.has('save/Sorceress/Sorceress.d2s')).toBe(true);
    const reloadedVault = [...store.docs.values()].find((d) => d.doc?.kind === 'vault' && d.doc.name !== TRAY_NAME)!;
    const reloadedTray = [...store.docs.values()].find((d) => d.doc?.kind === 'vault' && d.doc.name === TRAY_NAME)!;
    expect(reloadedVault.doc?.kind === 'vault' && reloadedVault.doc.entries.length).toBe(1);
    expect(reloadedTray.doc?.kind === 'vault' && reloadedTray.doc.entries.length).toBe(1);
  });
});

const hasMacClang = process.platform === 'darwin' && fs.existsSync('/usr/bin/clang++');

describe.skipIf(!hasMacClang)('iOS SaveFolderPicker.mm import/export validation and vault exclusion', () => {
  let tmpRoot = '';
  let runnerBin = '';

  const harnessSource = `
#define HLB_PICKER_NO_UI 1
#include ${JSON.stringify(path.resolve('scripts/ios/SaveFolderPicker.mm'))}
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

static NSString *gFailWriteMatch = nil;
static NSString *gFailRollbackMatch = nil;
static NSString *gChmodRootOnMatch = nil;
static NSString *gChmodRootPath = nil;

static BOOL TestWriteHook(NSURL *dstFile, BOOL isRollback, NSError **error) {
  if (!isRollback && gChmodRootOnMatch && gChmodRootPath && [dstFile.path containsString:gChmodRootOnMatch]) {
    chmod(gChmodRootPath.fileSystemRepresentation, 0555);
  }
  NSString *target = isRollback ? gFailRollbackMatch : gFailWriteMatch;
  if (target && [dstFile.path containsString:target]) {
    if (error) {
      *error = [NSError errorWithDomain:NSPOSIXErrorDomain
                                   code:EIO
                               userInfo:@{ NSLocalizedDescriptionKey: isRollback ? @"模拟回滚写入失败" : @"模拟磁盘写入失败" }];
    }
    return NO;
  }
  return YES;
}

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc < 4) return 2;
    NSString *cmd = [NSString stringWithUTF8String:argv[1]];
    NSURL *a = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[2]] isDirectory:YES];
    NSURL *b = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[3]] isDirectory:YES];
    NSString *out = nil;
    if ([cmd isEqualToString:@"recovery-root"]) {
      out = HLBExportRecoveryRoot(a).path;
    } else if ([cmd isEqualToString:@"import"]) {
      if (argc < 5) return 2;
      NSURL *backup = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[4]] isDirectory:YES];
      out = HLBImportSaveFolderWithBackupRoot(a, b, backup);
    } else if ([cmd isEqualToString:@"export"]) {
      if (argc < 5) return 2;
      NSURL *backup = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[4]] isDirectory:YES];
      for (int i = 5; i + 1 < argc; i += 2) {
        if (strcmp(argv[i], "--fail-write") == 0) {
          gFailWriteMatch = [NSString stringWithUTF8String:argv[i + 1]];
        } else if (strcmp(argv[i], "--fail-rollback") == 0) {
          gFailRollbackMatch = [NSString stringWithUTF8String:argv[i + 1]];
        } else if (strcmp(argv[i], "--chmod-root-on") == 0) {
          gChmodRootOnMatch = [NSString stringWithUTF8String:argv[i + 1]];
          gChmodRootPath = b.path;
        }
      }
      if (gFailWriteMatch || gFailRollbackMatch || gChmodRootOnMatch) {
        hlb_test_write_hook = TestWriteHook;
      }
      out = HLBExportSaveFolderWithBackupRoot(a, b, backup);
      hlb_test_write_hook = NULL;
    } else {
      return 2;
    }
    printf("%s\\n", out.UTF8String);
    return 0;
  }
}
`;

  function runPicker(cmd: 'import' | 'export' | 'recovery-root', argA: string, argB: string, backupDir: string, extraArgs: string[] = []): string {
    return execFileSync(runnerBin, [cmd, argA, argB, backupDir, ...extraArgs], { encoding: 'utf8' }).trim();
  }

  function makeCaseDir(name: string): string {
    const dir = path.join(tmpRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  function writeValidChar(saveRoot: string, charName: string, extra?: Record<string, Buffer | string>, bytes = CHAR_BYTES()) {
    const cdir = path.join(saveRoot, charName);
    fs.mkdirSync(cdir, { recursive: true });
    fs.writeFileSync(path.join(cdir, `${charName}.d2s`), bytes);
    for (const [k, v] of Object.entries(extra ?? {})) {
      fs.writeFileSync(path.join(cdir, k), v);
    }
  }

  function treeBytes(root: string): Record<string, Buffer> {
    const result: Record<string, Buffer> = {};
    function visit(dir: string) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) visit(full);
        else result[path.relative(root, full)] = fs.readFileSync(full);
      }
    }
    visit(root);
    return result;
  }

  beforeAll(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hlb-picker-test-')));
    const mmPath = path.join(tmpRoot, 'harness.mm');
    runnerBin = path.join(tmpRoot, 'harness');
    fs.writeFileSync(mmPath, harnessSource, 'utf8');
    execFileSync('/usr/bin/clang++', ['-fobjc-arc', '-framework', 'Foundation', mmPath, '-o', runnerBin]);
  });

  afterAll(() => {
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test('import preserves D2R Mobile layout including Exports character, excludes vaults/temp files, and keeps app vaults untouched', () => {
    const caseDir = makeCaseDir('import-ok');
    const docs = path.join(caseDir, 'app-docs');
    const workspace = path.join(docs, 'save');
    const appVaults = path.join(docs, 'HoradricLootBox-Vaults');
    const backupBase = path.join(caseDir, 'backups');
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(appVaults, { recursive: true });
    fs.writeFileSync(path.join(appVaults, 'MainVault.hlb.json'), '{"name":"MainVault","entries":[1]}');
    fs.writeFileSync(path.join(appVaults, 'MobileTray.hlb.json'), '{"name":"MobileTray","entries":[2]}');

    const davidSwpage = makeSwpageBytes('david-init');
    const exportsSwpage = makeSwpageBytes('exports-init');
    const d2rSave = path.join(caseDir, 'D2R Mobile', 'save');
    writeValidChar(d2rSave, 'David', {
      'David.swpage': davidSwpage,
      'David.ctl': Buffer.from('ctl-data'),
      'David.d2s.meta': Buffer.from('meta-data'),
    });
    // Character literally named "Exports" must NOT be dropped during import.
    writeValidChar(d2rSave, 'Exports', {
      'Exports.swpage': exportsSwpage,
      'Exports.ctl': Buffer.from('exports-ctl'),
    });
    const stashDir = path.join(d2rSave, 'ModernSharedStashSoftCoreV2');
    fs.mkdirSync(stashDir, { recursive: true });
    fs.writeFileSync(path.join(stashDir, 'ModernSharedStashSoftCoreV2.d2i'), STASH_BYTES());
    fs.mkdirSync(path.join(d2rSave, 'Settings'), { recursive: true });
    fs.writeFileSync(path.join(d2rSave, 'Settings', 'Settings.json'), '{"ok":true}');

    // Polluted vault & temp files inside source save dir must be excluded.
    fs.mkdirSync(path.join(d2rSave, 'HoradricLootBox-Vaults'), { recursive: true });
    fs.writeFileSync(path.join(d2rSave, 'HoradricLootBox-Vaults', 'Evil.hlb.json'), '{"evil":true}');
    fs.writeFileSync(path.join(d2rSave, 'stray.hvault.json'), '{}');
    fs.writeFileSync(path.join(d2rSave, 'half.hlb-tmp'), 'partial');
    fs.writeFileSync(path.join(d2rSave, '.DS_Store'), 'junk');

    const res = runPicker('import', d2rSave, workspace, backupBase);
    expect(res).toBe('ok:3');

    expect(fs.readFileSync(path.join(workspace, 'David', 'David.d2s'))).toEqual(Buffer.from(CHAR_BYTES()));
    expect(fs.readFileSync(path.join(workspace, 'David', 'David.swpage'))).toEqual(davidSwpage);
    expect(fs.readFileSync(path.join(workspace, 'David', 'David.ctl'), 'utf8')).toBe('ctl-data');
    expect(fs.readFileSync(path.join(workspace, 'David', 'David.d2s.meta'), 'utf8')).toBe('meta-data');
    expect(fs.readFileSync(path.join(workspace, 'Exports', 'Exports.d2s'))).toEqual(Buffer.from(CHAR_BYTES()));
    expect(fs.readFileSync(path.join(workspace, 'Exports', 'Exports.swpage'))).toEqual(exportsSwpage);
    expect(fs.readFileSync(path.join(workspace, 'Exports', 'Exports.ctl'), 'utf8')).toBe('exports-ctl');
    expect(fs.readFileSync(path.join(workspace, 'Settings', 'Settings.json'), 'utf8')).toBe('{"ok":true}');
    expect(fs.existsSync(path.join(workspace, 'HoradricLootBox-Vaults'))).toBe(false);
    expect(fs.existsSync(path.join(workspace, 'stray.hvault.json'))).toBe(false);
    expect(fs.existsSync(path.join(workspace, 'half.hlb-tmp'))).toBe(false);
    expect(fs.existsSync(path.join(workspace, '.DS_Store'))).toBe(false);

    // App's independent vaults must be completely untouched.
    expect(fs.readFileSync(path.join(appVaults, 'MainVault.hlb.json'), 'utf8')).toBe('{"name":"MainVault","entries":[1]}');
    expect(fs.readFileSync(path.join(appVaults, 'MobileTray.hlb.json'), 'utf8')).toBe('{"name":"MobileTray","entries":[2]}');
  });

  test('import rejects upper-level, mixed-layout, character, nested, 4-byte/truncated saves, wrong-magic, empty, and oversized dirs without modifying workspace', () => {
    const caseDir = makeCaseDir('import-errors');
    const docs = path.join(caseDir, 'app-docs');
    const workspace = path.join(docs, 'save');
    const backupBase = path.join(caseDir, 'backups');
    writeValidChar(workspace, 'ExistingHero');
    const origWorkspaceBytes = fs.readFileSync(path.join(workspace, 'ExistingHero', 'ExistingHero.d2s'));

    const d2rRoot = path.join(caseDir, 'D2R Mobile');
    const d2rSave = path.join(d2rRoot, 'save');
    writeValidChar(d2rSave, 'David');

    // 1. Upper-level dir `D2R Mobile/`
    expect(runPicker('import', d2rRoot, workspace, backupBase)).toMatch(/^error:.*上层目录.*save/);

    // 2. Single character subfolder `D2R Mobile/save/David`
    expect(runPicker('import', path.join(d2rSave, 'David'), workspace, backupBase)).toMatch(/^error:.*save 文件夹本身/);

    // 3. Outer `save/` containing flat `save/Hero.d2s` inside nested `save/`
    const flatNestedOuter = path.join(caseDir, 'flat-nested', 'save');
    fs.mkdirSync(path.join(flatNestedOuter, 'save'), { recursive: true });
    fs.writeFileSync(path.join(flatNestedOuter, 'save', 'Hero.d2s'), CHAR_BYTES());
    expect(runPicker('import', flatNestedOuter, workspace, backupBase)).toMatch(/^error:.*上层目录.*save/);
    expect(fs.readFileSync(path.join(flatNestedOuter, 'save', 'Hero.d2s'))).toEqual(Buffer.from(CHAR_BYTES()));

    // 4. Mixed layout: outer `save/` has BOTH `Hero/Hero.d2s` AND nested `save/David/David.d2s`
    const mixedOuter = path.join(caseDir, 'mixed', 'save');
    writeValidChar(mixedOuter, 'Hero');
    writeValidChar(path.join(mixedOuter, 'save'), 'David');
    expect(runPicker('import', mixedOuter, workspace, backupBase)).toMatch(/^error:.*上层目录.*save/);
    expect(fs.readFileSync(path.join(mixedOuter, 'Hero', 'Hero.d2s'))).toEqual(Buffer.from(CHAR_BYTES()));
    expect(fs.readFileSync(path.join(mixedOuter, 'save', 'David', 'David.d2s'))).toEqual(Buffer.from(CHAR_BYTES()));

    // 5. Empty `save/` dir
    const emptySave = path.join(caseDir, 'empty', 'save');
    fs.mkdirSync(emptySave, { recursive: true });
    expect(runPicker('import', emptySave, workspace, backupBase)).toMatch(/^error:.*没有 \.d2s 或 \.d2i/);

    // 6. Invalid magic inside `save/`
    const badMagicSave = path.join(caseDir, 'badmagic', 'save');
    fs.mkdirSync(badMagicSave, { recursive: true });
    fs.writeFileSync(path.join(badMagicSave, 'Fake.d2s'), 'NOT_A_D2_SAVE');
    expect(runPicker('import', badMagicSave, workspace, backupBase)).toMatch(/^error:.*文件头不匹配/);

    // 7. Truncated 4-byte `.d2s` (valid magic 0xAA55AA55 only!) -> must be rejected!
    const fourByteSave = path.join(caseDir, 'four-byte', 'save');
    writeValidChar(fourByteSave, 'Stub', {}, Buffer.from(CHAR_BYTES().subarray(0, 4)));
    expect(runPicker('import', fourByteSave, workspace, backupBase)).toMatch(/^error:.*文件头不匹配/);

    // 8. Truncated mid-body `.d2s` (1000 bytes when header declares 2976) -> must be rejected!
    const midTruncSave = path.join(caseDir, 'mid-trunc', 'save');
    writeValidChar(midTruncSave, 'Half', {}, Buffer.from(CHAR_BYTES().subarray(0, 1000)));
    expect(runPicker('import', midTruncSave, workspace, backupBase)).toMatch(/^error:.*文件头不匹配/);

    // 9. Truncated `.d2i` (only 4 bytes or truncated mid-tab) -> must be rejected!
    const truncStashSave = path.join(caseDir, 'trunc-stash', 'save');
    fs.mkdirSync(truncStashSave, { recursive: true });
    fs.writeFileSync(path.join(truncStashSave, 'Shared.d2i'), Buffer.from(STASH_BYTES().subarray(0, 100)));
    expect(runPicker('import', truncStashSave, workspace, backupBase)).toMatch(/^error:.*文件头不匹配/);

    // 10. Mixed valid `.d2s` + truncated `.swpage` -> must be rejected without touching workspace!
    const badSwpageSave = path.join(caseDir, 'bad-swpage', 'save');
    writeValidChar(badSwpageSave, 'David', { 'David.swpage': Buffer.from('SWPG') });
    expect(runPicker('import', badSwpageSave, workspace, backupBase)).toMatch(/^error:.*头部或结构不完整/);

    // 11. Oversized `save/` (> 4000 entries)
    const hugeSave = path.join(caseDir, 'huge', 'save');
    fs.mkdirSync(hugeSave, { recursive: true });
    for (let i = 0; i < 4005; i++) fs.writeFileSync(path.join(hugeSave, `f${i}.txt`), 'x');
    expect(runPicker('import', hugeSave, workspace, backupBase)).toMatch(/^error:.*超过 4000/);

    // Existing workspace must remain untouched.
    expect(fs.readFileSync(path.join(workspace, 'ExistingHero', 'ExistingHero.d2s'))).toEqual(origWorkspaceBytes);
    expect(fs.existsSync(path.join(workspace, 'David'))).toBe(false);
    expect(fs.existsSync(path.join(workspace, 'Stub'))).toBe(false);
  });

  test('Files recovery root uses Documents and rejects linked backup locations without target changes', () => {
    const root = makeCaseDir('recovery-root');
    const docs = path.join(root, 'Documents');
    const workspace = path.join(docs, 'save');
    const target = path.join(root, 'game', 'save');
    writeValidChar(workspace, 'Hero');
    writeValidChar(target, 'Hero', {}, ALT_CHAR_BYTES());
    const before = treeBytes(target);
    const backupRoot = runPicker('recovery-root', docs, target, 'unused');
    expect(backupRoot).toBe(path.join(docs, 'HLB Export Recovery', 'export-backups'));
    expect(runPicker('export', workspace, target, backupRoot)).toBe('ok:1');
    writeValidChar(target, 'Hero', {}, ALT_CHAR_BYTES());
    fs.rmSync(path.join(docs, 'HLB Export Recovery'), { recursive: true });
    const outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(docs, 'HLB Export Recovery'));
    expect(runPicker('export', workspace, target, backupRoot)).toMatch(/^error:.*恢复快照路径/);
    expect(treeBytes(target)).toEqual(before);
    expect(treeBytes(outside)).toEqual({});
    const ui = fs.readFileSync('mobile/ui/settings.tsx', 'utf8');
    expect(ui).toContain('HLB Export Recovery → export-backups');
    const manifest = fs.readFileSync('scripts/ios/ensure_scene_manifest.py', 'utf8');
    expect(manifest).toContain('info["UIFileSharingEnabled"] = True');
    expect(manifest).toContain('info["LSSupportsOpeningDocumentsInPlace"] = True');
  });

  test('third-review truncations never replace workspace or same-name complete targets', () => {
    const character = Buffer.from(CHAR_BYTES());
    const stash = Buffer.from(STASH_BYTES());
    const sidecar = makeSwpageBytes('valid');
    const parsed = parseCharacter(character);
    const gf = parsed.statsAt.start;
    const badFiles: [string, Buffer, Buffer][] = [];
    for (const end of [gf + 2, parsed.statsAt.end - 1, parsed.statsAt.end + 1, parsed.head.length + 2, character.length - 1]) {
      const damaged = Buffer.from(character.subarray(0, end));
      damaged.writeUInt32LE(end, 8);
      badFiles.push(['Hero.d2s', damaged, character]);
      // Even recomputing the checksum cannot disguise missing stats/if/JM headers.
      if (end <= parsed.head.length + 2) {
        const forged = Buffer.from(damaged);
        forged.writeUInt32LE(checksum(forged), 12);
        badFiles.push(['Hero.d2s', forged, character]);
      }
    }
    const firstTabEnd = stash.readUInt16LE(16);
    for (const extra of [1, 2, 3, 4, 63]) {
      badFiles.push(['Shared.d2i', stash.subarray(0, firstTabEnd + extra), stash]);
    }
    // Start from a serialized real-item sidecar, truncate it, then set the
    // pending bit: the five pages alone cannot stand in for the required journal.
    const pending = Buffer.from(sidecar);
    pending[6] = 1;
    badFiles.push(['Hero.swpage', pending, sidecar]);
    badFiles.push(['Hero.swpage', sidecar.subarray(0, sidecar.length - 1), sidecar]);
    const emptyPending = Buffer.from(serializeSwpage(emptyStashPages(0, true)));
    emptyPending[6] = 1;
    badFiles.push(['Hero.swpage', emptyPending, sidecar]);
    badFiles.forEach(([name, damaged, complete], i) => {
      const root = makeCaseDir(`third-review-${i}`);
      const source = path.join(root, 'input', 'save');
      const workspace = path.join(root, 'app', 'save');
      const target = path.join(root, 'game', 'save');
      for (const dir of [source, workspace, target]) writeValidChar(dir, 'Existing');
      fs.writeFileSync(path.join(source, name), damaged);
      fs.writeFileSync(path.join(target, name), complete);
      const sourceBefore = treeBytes(source);
      const workspaceBefore = treeBytes(workspace);
      const targetBefore = treeBytes(target);
      expect(runPicker('import', source, workspace, path.join(root, 'backups'))).toMatch(/^error:/);
      expect(treeBytes(workspace)).toEqual(workspaceBefore);
      expect(runPicker('export', source, target, path.join(root, 'export-backups'))).toMatch(/^error:/);
      expect(treeBytes(target)).toEqual(targetBefore);
      expect(treeBytes(source)).toEqual(sourceBefore);
    });
  });

  test('round-trip import then export updates .d2s/.d2i/.swpage, preserves game-updated sidecars/settings and Exports character, excludes vaults', () => {
    const caseDir = makeCaseDir('round-trip');
    const docs = path.join(caseDir, 'app-docs');
    const workspace = path.join(docs, 'save');
    const appVaults = path.join(docs, 'HoradricLootBox-Vaults');
    const backupBase = path.join(caseDir, 'backups');
    const exportBackupBase = path.join(caseDir, 'export-backups');
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(appVaults, { recursive: true });
    fs.writeFileSync(path.join(appVaults, 'MainVault.hlb.json'), '{"name":"MainVault"}');

    const davidSwpageV1 = makeSwpageBytes('david-swpage-v1');
    const davidSwpageV2 = makeSwpageBytes('david-swpage-v2-edited');
    const exportsSwpageV2 = makeSwpageBytes('exports-swpage-v2-edited');
    const origStash = Buffer.from(STASH_BYTES());
    const editedStash = Buffer.from(STASH_BYTES());
    // Mutate gold field (offset 12..15) in first stash tab so bytes differ from original stash.
    editedStash.writeUInt32LE((origStash.readUInt32LE(12) + 12345) >>> 0, 12);

    // Initial D2R Mobile save folder.
    const targetSave = path.join(caseDir, 'D2R Mobile', 'save');
    writeValidChar(targetSave, 'David', {
      'David.ctl': Buffer.from('ctl-v1'),
      'David.d2s.meta': Buffer.from('meta-v1'),
      'David.swpage': davidSwpageV1,
    });
    writeValidChar(targetSave, 'Exports', {
      'Exports.ctl': Buffer.from('exports-ctl-v1'),
    });
    const targetStash = path.join(targetSave, 'ModernSharedStashSoftCoreV2');
    fs.mkdirSync(targetStash, { recursive: true });
    fs.writeFileSync(path.join(targetStash, 'ModernSharedStashSoftCoreV2.d2i'), origStash);
    fs.mkdirSync(path.join(targetSave, 'Settings'), { recursive: true });
    fs.writeFileSync(path.join(targetSave, 'Settings', 'Settings.json'), '{"sound":1}');

    // Step 1: Import into workspace.
    expect(runPicker('import', targetSave, workspace, backupBase)).toBe('ok:3');

    // Step 2: Game updates sidecars & Settings.json on device AFTER import.
    fs.writeFileSync(path.join(targetSave, 'David', 'David.ctl'), 'ctl-v2-from-game');
    fs.writeFileSync(path.join(targetSave, 'David', 'David.d2s.meta'), 'meta-v2-from-game');
    fs.writeFileSync(path.join(targetSave, 'Exports', 'Exports.ctl'), 'exports-ctl-v2-from-game');
    fs.writeFileSync(path.join(targetSave, 'Settings', 'Settings.json'), '{"sound":99}');

    // Step 3: App edits David.d2s, David.swpage, Exports.d2s, creates Exports.swpage, and updates stash gold.
    const editedChar = Buffer.from(ALT_CHAR_BYTES());
    fs.writeFileSync(path.join(workspace, 'David', 'David.d2s'), editedChar);
    fs.writeFileSync(path.join(workspace, 'David', 'David.swpage'), davidSwpageV2);
    fs.writeFileSync(path.join(workspace, 'Exports', 'Exports.d2s'), editedChar);
    fs.writeFileSync(path.join(workspace, 'Exports', 'Exports.swpage'), exportsSwpageV2);
    fs.writeFileSync(path.join(workspace, 'ModernSharedStashSoftCoreV2', 'ModernSharedStashSoftCoreV2.d2i'), editedStash);

    // Inject stray vault/temp artifacts into workspace to ensure export excludes them.
    fs.mkdirSync(path.join(workspace, 'HoradricLootBox-Vaults'), { recursive: true });
    fs.writeFileSync(path.join(workspace, 'HoradricLootBox-Vaults', 'Leak.hlb.json'), '{}');
    fs.writeFileSync(path.join(workspace, 'leak.hvault.json'), '{}');
    fs.writeFileSync(path.join(workspace, 'leak.hlb-tmp'), 'tmp');

    // Step 4: Export back to D2R Mobile/save.
    expect(runPicker('export', workspace, targetSave, exportBackupBase)).toBe('ok:3');

    // No nested `save/save` and no Vault/temp leakage; transient backup cleaned up on full success.
    expect(fs.existsSync(path.join(targetSave, 'save'))).toBe(false);
    expect(fs.existsSync(path.join(targetSave, 'HoradricLootBox-Vaults'))).toBe(false);
    expect(fs.existsSync(path.join(targetSave, 'leak.hvault.json'))).toBe(false);
    expect(fs.existsSync(path.join(targetSave, 'leak.hlb-tmp'))).toBe(false);
    expect(fs.existsSync(exportBackupBase) ? fs.readdirSync(exportBackupBase) : []).toEqual([]);

    // App-edited saves and .swpage files landed in target (including character "Exports").
    expect(fs.readFileSync(path.join(targetSave, 'David', 'David.d2s'))).toEqual(editedChar);
    expect(fs.readFileSync(path.join(targetSave, 'David', 'David.swpage'))).toEqual(davidSwpageV2);
    expect(fs.readFileSync(path.join(targetSave, 'Exports', 'Exports.d2s'))).toEqual(editedChar);
    expect(fs.readFileSync(path.join(targetSave, 'Exports', 'Exports.swpage'))).toEqual(exportsSwpageV2);
    expect(fs.readFileSync(path.join(targetSave, 'ModernSharedStashSoftCoreV2', 'ModernSharedStashSoftCoreV2.d2i'))).toEqual(editedStash);

    // Game-updated sidecars & Settings.json were NOT overwritten by workspace's stale v1 copies.
    expect(fs.readFileSync(path.join(targetSave, 'David', 'David.ctl'), 'utf8')).toBe('ctl-v2-from-game');
    expect(fs.readFileSync(path.join(targetSave, 'David', 'David.d2s.meta'), 'utf8')).toBe('meta-v2-from-game');
    expect(fs.readFileSync(path.join(targetSave, 'Exports', 'Exports.ctl'), 'utf8')).toBe('exports-ctl-v2-from-game');
    expect(fs.readFileSync(path.join(targetSave, 'Settings', 'Settings.json'), 'utf8')).toBe('{"sound":99}');
  });

  test('export cancels with zero writes for upper-level, mixed-layout, unverifiable, 4-byte/truncated, symlinked, or nested-workspace dirs', () => {
    const caseDir = makeCaseDir('export-errors');
    const docs = path.join(caseDir, 'app-docs');
    const workspace = path.join(docs, 'save');
    const appVaults = path.join(docs, 'HoradricLootBox-Vaults');
    const exportBackupBase = path.join(caseDir, 'export-backups');
    fs.mkdirSync(appVaults, { recursive: true });
    writeValidChar(workspace, 'David');

    // 1. Upper-level `D2R Mobile/` dir containing `save/`
    const d2rRoot = path.join(caseDir, 'D2R Mobile');
    const d2rSave = path.join(d2rRoot, 'save');
    writeValidChar(d2rSave, 'Original');
    expect(runPicker('export', workspace, d2rRoot, exportBackupBase)).toMatch(/^error:.*上层目录.*已取消导出/);
    expect(fs.existsSync(path.join(d2rRoot, 'David'))).toBe(false);
    expect(fs.existsSync(path.join(d2rSave, 'David'))).toBe(false);
    expect(fs.readFileSync(path.join(d2rSave, 'Original', 'Original.d2s'))).toEqual(Buffer.from(CHAR_BYTES()));

    // 2. Empty `save/` folder -> zero writes
    const emptyTarget = path.join(caseDir, 'Fresh D2R', 'save');
    fs.mkdirSync(emptyTarget, { recursive: true });
    expect(runPicker('export', workspace, emptyTarget, exportBackupBase)).toMatch(/^error:.*无法验证.*已取消导出/);
    expect(fs.readdirSync(emptyTarget)).toEqual([]);

    // 3. `save/` containing only filtered entries -> zero writes
    const filteredOnly = path.join(caseDir, 'FilteredOnly', 'save');
    fs.mkdirSync(path.join(filteredOnly, 'HoradricLootBox-Vaults'), { recursive: true });
    fs.writeFileSync(path.join(filteredOnly, '.DS_Store'), 'ds');
    fs.writeFileSync(path.join(filteredOnly, 'HoradricLootBox-Vaults', 'V.hlb.json'), '{"v":1}');
    fs.writeFileSync(path.join(filteredOnly, 'x.hlb-tmp'), 'tmp');
    expect(runPicker('export', workspace, filteredOnly, exportBackupBase)).toMatch(/^error:.*无法验证.*已取消导出/);
    expect(fs.existsSync(path.join(filteredOnly, 'David'))).toBe(false);

    // 4. `save/` containing only Settings/Settings.json -> zero writes
    const settingsOnly = path.join(caseDir, 'SettingsOnly', 'save');
    fs.mkdirSync(path.join(settingsOnly, 'Settings'), { recursive: true });
    fs.writeFileSync(path.join(settingsOnly, 'Settings', 'Settings.json'), '{"v":1}');
    expect(runPicker('export', workspace, settingsOnly, exportBackupBase)).toMatch(/^error:.*无法验证.*已取消导出/);
    expect(fs.existsSync(path.join(settingsOnly, 'David'))).toBe(false);

    // 5. Target containing only a 4-byte truncated `.d2s` -> rejected with zero writes!
    const fourByteTarget = path.join(caseDir, 'FourByteTarget', 'save');
    const fourBytes = Buffer.from(CHAR_BYTES().subarray(0, 4));
    writeValidChar(fourByteTarget, 'Stub', {}, fourBytes);
    expect(runPicker('export', workspace, fourByteTarget, exportBackupBase)).toMatch(/^error:.*文件头无效.*已取消导出/);
    expect(fs.existsSync(path.join(fourByteTarget, 'David'))).toBe(false);
    expect(fs.readFileSync(path.join(fourByteTarget, 'Stub', 'Stub.d2s'))).toEqual(fourBytes);

    // 6. Export source workspace has a 4-byte truncated `.d2s` (alone or alongside valid save) -> refuse BEFORE touching complete target!
    const truncWs = path.join(caseDir, 'trunc-ws', 'save');
    writeValidChar(truncWs, 'David', {}, fourBytes);
    const fullTarget = path.join(caseDir, 'FullTarget', 'save');
    writeValidChar(fullTarget, 'David');
    const origTargetBytes = fs.readFileSync(path.join(fullTarget, 'David', 'David.d2s'));
    expect(runPicker('export', truncWs, fullTarget, exportBackupBase)).toMatch(/^error:.*没有可导出的存档/);
    expect(fs.readFileSync(path.join(fullTarget, 'David', 'David.d2s'))).toEqual(origTargetBytes);

    const mixedTruncWs = path.join(caseDir, 'mixed-trunc-ws', 'save');
    writeValidChar(mixedTruncWs, 'ValidHero');
    writeValidChar(mixedTruncWs, 'David', {}, fourBytes);
    expect(runPicker('export', mixedTruncWs, fullTarget, exportBackupBase)).toMatch(/^error:.*头部无效或已被截断/);
    expect(fs.readFileSync(path.join(fullTarget, 'David', 'David.d2s'))).toEqual(origTargetBytes);
    expect(fs.existsSync(path.join(fullTarget, 'ValidHero'))).toBe(false);

    // 7. Single character folder `Original/` & App's own workspace/vaults
    expect(runPicker('export', workspace, path.join(d2rSave, 'Original'), exportBackupBase)).toMatch(/^error:.*save 文件夹本身/);
    expect(runPicker('export', workspace, workspace, exportBackupBase)).toMatch(/^error:.*自身/);
    expect(runPicker('export', workspace, appVaults, exportBackupBase)).toMatch(/^error:.*自身/);

    // 8. Flat nested wrapper & Mixed layout targets
    const flatNested = path.join(caseDir, 'wrapper-flat', 'save');
    fs.mkdirSync(path.join(flatNested, 'save'), { recursive: true });
    fs.writeFileSync(path.join(flatNested, 'save', 'Original.d2s'), CHAR_BYTES());
    expect(runPicker('export', workspace, flatNested, exportBackupBase)).toMatch(/^error:.*上层目录.*已取消导出/);
    expect(fs.existsSync(path.join(flatNested, 'David'))).toBe(false);

    const mixedTarget = path.join(caseDir, 'wrapper-mixed', 'save');
    writeValidChar(mixedTarget, 'Hero');
    writeValidChar(path.join(mixedTarget, 'save'), 'Original');
    expect(runPicker('export', workspace, mixedTarget, exportBackupBase)).toMatch(/^error:.*上层目录.*已取消导出/);
    expect(fs.existsSync(path.join(mixedTarget, 'David'))).toBe(false);

    // 9. Polluted workspace already containing a nested `save/` dir -> zero target writes
    const pollutedWs = path.join(caseDir, 'polluted-ws', 'save');
    writeValidChar(pollutedWs, 'David');
    writeValidChar(path.join(pollutedWs, 'save'), 'NestedHero');
    const cleanTarget = path.join(caseDir, 'CleanTarget', 'save');
    writeValidChar(cleanTarget, 'Original');
    expect(runPicker('export', pollutedWs, cleanTarget, exportBackupBase)).toMatch(/^error:.*嵌套的 save 子目录/);
    expect(fs.existsSync(path.join(cleanTarget, 'David'))).toBe(false);

    // 10. Symlink subdirectory & symlink root -> refuse before any write
    const outsideDir = path.join(caseDir, 'outside-target');
    fs.mkdirSync(outsideDir, { recursive: true });
    const symlinkTargetSave = path.join(caseDir, 'SymlinkSubdir', 'save');
    writeValidChar(symlinkTargetSave, 'Hero');
    const origHero = fs.readFileSync(path.join(symlinkTargetSave, 'Hero', 'Hero.d2s'));
    fs.symlinkSync(outsideDir, path.join(symlinkTargetSave, 'David'));
    expect(runPicker('export', workspace, symlinkTargetSave, exportBackupBase)).toMatch(/^error:.*符号链接/);
    expect(fs.readdirSync(outsideDir)).toEqual([]);
    expect(fs.readFileSync(path.join(symlinkTargetSave, 'Hero', 'Hero.d2s'))).toEqual(origHero);

    const realRootSave = path.join(caseDir, 'RealRoot', 'save');
    writeValidChar(realRootSave, 'Hero');
    const symlinkRootSave = path.join(caseDir, 'LinkRoot', 'save');
    fs.mkdirSync(path.dirname(symlinkRootSave), { recursive: true });
    fs.symlinkSync(realRootSave, symlinkRootSave);
    expect(runPicker('export', workspace, symlinkRootSave, exportBackupBase)).toMatch(/^error:.*已取消导出/);
    expect(fs.existsSync(path.join(realRootSave, 'David'))).toBe(false);
  });

  test('export rolls back cleanly on write error, preserves full on-disk snapshot when rollback or dir cleanup fails, and reports accurately', () => {
    const caseDir = makeCaseDir('export-rollback');
    const docs = path.join(caseDir, 'app-docs');
    const workspace = path.join(docs, 'save');
    const origChar = Buffer.from(CHAR_BYTES());
    const newChar = Buffer.from(ALT_CHAR_BYTES());
    const origStash = Buffer.from(STASH_BYTES());
    const newStash = Buffer.from(STASH_BYTES());
    newStash.writeUInt32LE((origStash.readUInt32LE(12) + 555) >>> 0, 12);
    const newSwpage = makeSwpageBytes('new-swpage');

    writeValidChar(workspace, 'David', { 'David.swpage': newSwpage }, newChar);
    const wsStashDir = path.join(workspace, 'ModernSharedStashSoftCoreV2');
    fs.mkdirSync(wsStashDir, { recursive: true });
    fs.writeFileSync(path.join(wsStashDir, 'ModernSharedStashSoftCoreV2.d2i'), newStash);

    // Case A: Real OS permission error on second directory -> clean rollback restores target & cleans snapshot.
    const exportBackupA = path.join(caseDir, 'export-backups-a');
    const targetSave = path.join(caseDir, 'D2R Mobile A', 'save');
    writeValidChar(targetSave, 'David', {}, origChar);
    const tgtStashDir = path.join(targetSave, 'ModernSharedStashSoftCoreV2');
    fs.mkdirSync(tgtStashDir, { recursive: true });
    fs.writeFileSync(path.join(tgtStashDir, 'ModernSharedStashSoftCoreV2.d2i'), origStash);

    fs.chmodSync(tgtStashDir, 0o555);
    let resA = '';
    try {
      resA = runPicker('export', workspace, targetSave, exportBackupA);
    } finally {
      fs.chmodSync(tgtStashDir, 0o755);
    }
    expect(resA).toMatch(/^error:.*已取消并恢复目标目录原状/);
    expect(fs.readFileSync(path.join(targetSave, 'David', 'David.d2s'))).toEqual(origChar);
    expect(fs.existsSync(path.join(targetSave, 'David', 'David.swpage'))).toBe(false);
    expect(fs.readFileSync(path.join(tgtStashDir, 'ModernSharedStashSoftCoreV2.d2i'))).toEqual(origStash);

    // Case B: Double fault (second write fails AND rollback of David.d2s fails) -> full original target saves
    // remain recoverable in exportBackupB across the call!
    const exportBackupB = path.join(caseDir, 'Documents', 'HLB Export Recovery', 'export-backups');
    const targetSaveB = path.join(caseDir, 'D2R Mobile B', 'save');
    writeValidChar(targetSaveB, 'David', { 'David.swpage': makeSwpageBytes('original'), 'David.ctl': 'game control', 'David.d2s.meta': 'game meta' }, origChar);
    writeValidChar(targetSaveB, 'Exports', {}, origChar);
    fs.mkdirSync(path.join(targetSaveB, 'Settings'));
    fs.writeFileSync(path.join(targetSaveB, 'Settings', 'Settings.json'), '{"game":true}');
    const tgtStashDirB = path.join(targetSaveB, 'ModernSharedStashSoftCoreV2');
    fs.mkdirSync(tgtStashDirB, { recursive: true });
    fs.writeFileSync(path.join(tgtStashDirB, 'ModernSharedStashSoftCoreV2.d2i'), origStash);

    const beforeB = treeBytes(targetSaveB);
    const resB = runPicker('export', workspace, targetSaveB, exportBackupB, [
      '--fail-write',
      'ModernSharedStashSoftCoreV2.d2i',
      '--fail-rollback',
      'David.d2s',
    ]);
    expect(resB).toMatch(/^error:.*回滚部分文件或清理目录时也失败.*完整目标原档已保留在/);
    const batchesB = fs.readdirSync(exportBackupB);
    expect(batchesB).toHaveLength(1);
    const preservedSaveB = path.join(exportBackupB, batchesB[0], 'save');
    expect(resB).toContain('「文件」');
    expect(treeBytes(preservedSaveB)).toEqual(beforeB);
    // Simulate Files copying the entire batch to a user-selected location, then
    // a separate process importing that save via the normal production function.
    const recovered = path.join(caseDir, 'Files copy', 'save');
    fs.cpSync(preservedSaveB, recovered, { recursive: true });
    const recoveredWorkspace = path.join(caseDir, 'restored-app', 'save');
    expect(runPicker('import', recovered, recoveredWorkspace, path.join(caseDir, 'restore-backups'))).toBe('ok:3');
    expect(treeBytes(recoveredWorkspace)).toEqual(beforeB);
    expect(fs.readFileSync(path.join(preservedSaveB, 'David', 'David.d2s'))).toEqual(origChar);
    expect(fs.readFileSync(path.join(preservedSaveB, 'ModernSharedStashSoftCoreV2', 'ModernSharedStashSoftCoreV2.d2i'))).toEqual(
      origStash,
    );

    // Case C: Newly created character dir cannot be removed during rollback because parent becomes read-only ->
    // MUST NOT falsely claim clean recovery; reports cleanup failure AND preserves full original target snapshot.
    const wsC = path.join(caseDir, 'ws-c', 'save');
    writeValidChar(wsC, 'David', {}, newChar);
    writeValidChar(wsC, 'NewChar', {}, newChar);

    const exportBackupC = path.join(caseDir, 'export-backups-c');
    const targetSaveC = path.join(caseDir, 'D2R Mobile C', 'save');
    writeValidChar(targetSaveC, 'David', {}, origChar);

    let resC = '';
    try {
      resC = runPicker('export', wsC, targetSaveC, exportBackupC, [
        '--chmod-root-on',
        'NewChar.d2s',
        '--fail-write',
        'NewChar.d2s',
      ]);
    } finally {
      fs.chmodSync(targetSaveC, 0o755);
      fs.chmodSync(path.join(targetSaveC, 'David'), 0o755);
    }
    expect(resC).not.toMatch(/已取消并恢复目标目录原状/);
    expect(resC).toMatch(/^error:.*回滚部分文件或清理目录时也失败.*NewChar.*完整目标原档已保留在/);
    expect(fs.existsSync(path.join(targetSaveC, 'NewChar'))).toBe(true);
    expect(fs.readdirSync(path.join(targetSaveC, 'NewChar'))).toEqual([]);
    const batchesC = fs.readdirSync(exportBackupC);
    expect(batchesC).toHaveLength(1);
    expect(fs.readFileSync(path.join(exportBackupC, batchesC[0], 'save', 'David', 'David.d2s'))).toEqual(origChar);
  });
});
