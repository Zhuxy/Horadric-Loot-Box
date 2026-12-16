import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

// 用 Foundation 运行真实选择器的无界面入口。所有输入均在隔离目录中合成。
it.skipIf(process.platform !== 'darwin')('导入保留目录，导出拒绝侧文件差异和首次创建', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hlb-chronicle-test-')));
  try {
    const harness = join(root, 'picker.mm');
    const binary = join(root, 'picker');
    writeFileSync(harness, `
#define HLB_PICKER_NO_UI 1
#include ${JSON.stringify(resolve('scripts/ios/SaveFolderPicker.mm'))}
int main(int argc, char **argv) {
  @autoreleasepool {
    NSURL *a = [NSURL fileURLWithPath:@(argv[2]) isDirectory:YES];
    NSURL *b = [NSURL fileURLWithPath:@(argv[3]) isDirectory:YES];
    NSURL *backup = [NSURL fileURLWithPath:@(argv[4]) isDirectory:YES];
    NSString *r = argv[1][0] == 'i' ? HLBImportSaveFolderWithBackupRoot(a,b,backup)
                                     : HLBExportSaveFolderWithBackupRoot(a,b,backup);
    puts(r.UTF8String);
  }
}`);
    execFileSync('/usr/bin/clang++', ['-fobjc-arc', '-framework', 'Foundation', harness, '-o', binary]);
    const source = join(root, 'game', 'save');
    const workspace = join(root, 'app', 'save');
    const base = 'ModernSharedStashSoftCoreV2';
    const side = base + '.swvault';
    const page = join(base, base + '.d2i');
    const stash = Buffer.alloc(72);
    stash.writeUInt32LE(0xaa55aa55);
    stash[4] = 2;
    stash[8] = 105;
    stash[16] = stash.length;
    stash[20] = 2;
    const empty = Buffer.from([83,87,86,84,1,0,0,0]);
    mkdirSync(join(source, base), { recursive: true });
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(source, page), stash);
    writeFileSync(join(source, side), empty);
    const run = (mode: string, a: string, b: string) =>
      execFileSync(binary, [mode, a, b, join(root, 'snapshots')], { encoding: 'utf8' });
    expect(run('import', source, workspace)).toMatch(/^ok:/);
    expect(readFileSync(join(workspace, page))).toEqual(stash);
    expect(readFileSync(join(workspace, side))).toEqual(empty);
    expect(run('export', workspace, source)).toMatch(/^ok:/);
    expect(readFileSync(join(source, side))).toEqual(empty);
    const changed = Buffer.from(empty);
    changed[4] = 2;
    writeFileSync(join(source, side), changed);
    expect(run('export', workspace, source)).toMatch(/^error:.*编年史/);
    expect(readFileSync(join(source, side))).toEqual(changed);
    rmSync(join(source, side));
    expect(run('export', workspace, source)).toMatch(/^error:.*编年史/);
    expect(existsSync(join(source, side))).toBe(false);
    expect(readFileSync(join(source, page))).toEqual(stash);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
