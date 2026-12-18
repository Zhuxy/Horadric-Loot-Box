import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { concatBytes, setU16, setU32, u16, u32 } from '../src/core/bits';
import { checksum, parseCharacter, SAVE_MAGIC } from '../src/core/d2s';
import { collectPet, deploymentBlocker, parseGallery, serializeGallery } from '../src/core/petGallery';
import { flushSave, MobileStore } from '../mobile/ui/mobileStore';

function demon(tag: number) {
  const bytes = Uint8Array.from({ length: 116 }, (_, i) => (tag + i * 73) & 255);
  setU16(bytes, 0, 0x18);
  setU16(bytes, 4, 363);
  setU32(bytes, 52, 7);
  bytes.set([17, 6, 5, 0, 18, 27, 30], 80);
  bytes.set([0x67, 0x66, 0x6c, 0x66], 92);
  return bytes;
}

// A corpse, an empty mercenary inventory and an empty golem precede the follower.
function character(pet?: Uint8Array, cls = 7) {
  const head = new Uint8Array(833);
  setU32(head, 0, SAVE_MAGIC);
  setU32(head, 4, 105);
  head[24] = cls;
  head[26] = 2;
  head[163] = 1;
  head[248] = 3;
  head.set([65, 66, 67], 299);
  const file = concatBytes([head, Uint8Array.of(
    103,102,255,1,105,102,3,7,74,77,0,0,74,77,1,0,
    9,8,7,6,5,4,3,2,1,0,108,102,74,77,0,0,
    106,102,74,77,0,0,107,102,0,1,0,108,102,pet ? 1 : 0,0,
  ), pet ?? new Uint8Array()]);
  setU32(file, 8, file.length);
  setU32(file, 12, checksum(file));
  return file;
}

async function workspace(original = character(demon(1))) {
  const other = character(demon(2));
  const path = 'save/ABC/ABC.d2s';
  const files = new Map([[path, original], ['save/Other/Other.d2s', other]]);
  const galleryFile = 'HLB-PetGallery.hlb.json';
  let json = serializeGallery(collectPet([], parseCharacter(other)));
  let snapshot: Map<string, Uint8Array> | undefined;
  const log: string[] = [];
  const store = new MobileStore({
    id: 'tauri', label: '内存', canWrite: true,
    detectSaveFolders: async () => [], pickFolder: async () => null, isGameRunning: async () => false,
    listSaves: async () => [...files].map(([path, b]) => ({ name: path.split('/').pop()!, path, size: b.length })),
    readFile: async p => {
      const b = files.get(p);
      if (!b) throw new Error('不存在');
      return b.slice();
    },
    backupFolder: async (folder, kind) => {
      log.push(folder + '/' + kind);
      snapshot = new Map([...files].map(([p, b]) => [p, b.slice()]));
      return { skipped: false, files: files.size, bytes: original.length + other.length };
    },
    writeFileAtomic: async (p, bytes) => { log.push(p); files.set(p, bytes.slice()); },
    listVaults: async () => [{ name: galleryFile, path: galleryFile, size: json.length }],
    readText: async () => json,
    writeVault: async (_, __, text) => { log.push('收藏'); json = text; return galleryFile; },
  });
  await store.openFolder('save');
  const doc = store.docs.get(path)!;
  const ch = doc.doc;
  if (ch?.kind !== 'character') throw new Error('合成角色未载入');
  const entry = store.gallery[0];
  const deploy = (replace?: 'keep' | 'discard') => store.changePet(path, { type: 'deploy', entry, replace });
  return { store, ch, doc, entry, deploy, log, path, files, disk: () => files.get(path)!,
    gallery: () => parseGallery(json), snapshot: () => snapshot };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('绑定恶魔写回', () => {
  test.each(['empty', 'discard', 'keep'] as const)('%s 在防抖后保存，完整字节和快照可核对', async mode => {
    const empty = mode === 'empty';
    const original = character(empty ? undefined : demon(1));
    const w = await workspace(original);
    expect(deploymentBlocker(w.ch, w.entry)).toBeUndefined();
    if (!empty) {
      expect(w.deploy()).toBe(false);
      expect(w.store.history).toHaveLength(0);
      expect(w.store.hasPendingChanges).toBe(false);
    }
    expect(w.deploy(mode === 'empty' ? undefined : mode)).toBe(true);
    expect(w.deploy('discard')).toBe(false);
    expect(w.store.history).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(499);
    expect(w.log).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.log).toEqual(mode === 'keep' ? ['save/save', '收藏', w.path] : ['save/save', w.path]);
    const out = w.disk();
    expect(out).toEqual(character(demon(2)));
    expect(u32(out, 8)).toBe(out.length);
    expect(u32(out, 12)).toBe(checksum(out));
    expect(u16(out, out.length - 118)).toBe(1);
    expect(out.slice(16, -118)).toEqual(original.slice(16, empty ? -2 : -118));
    expect(parseCharacter(out).follower).toMatchObject({ status: 'bound', payload: demon(2) });
    expect(w.gallery().map(e => e.payload)).toEqual(mode === 'keep' ? [demon(1), demon(2)] : [demon(2)]);
    expect(w.snapshot()?.get(w.path)).toEqual(original);
    expect(w.snapshot()?.size).toBe(2);
    expect(w.files.get('save/Other/Other.d2s')).toEqual(character(demon(2)));
    w.store.undo();
    await flushSave(w.store);
    expect(w.disk()).toEqual(original);
    expect(w.gallery()).toEqual([w.entry]);
    expect(w.log.filter(s => s === 'save/save')).toHaveLength(1);
  });

  test('异常角色、非术士、只读、忙碌和载荷变化均不产生写入', async () => {
    const invalid = character();
    invalid[invalid.length - 2] = 2;
    setU32(invalid, 12, checksum(invalid));
    const damaged = character();
    damaged[12] ^= 1;
    for (const original of [invalid, damaged, character(undefined, 1)]) {
      const w = await workspace(original);
      expect(deploymentBlocker(w.ch, w.entry)).toBeTruthy();
      expect(w.deploy()).toBe(false);
      expect(w.store.hasPendingChanges).toBe(false);
    }
    const w = await workspace(character());
    w.store.settings.readOnly = true;
    expect(w.deploy()).toBe(false);
    expect(w.store.galleryBlocker).toContain('只读');
    w.store.settings.readOnly = false;
    w.store.busy = true;
    expect(w.deploy()).toBe(false);
    expect(w.store.galleryBlocker).toContain('正在');
    w.store.busy = false;
    w.entry.payload[115] ^= 1;
    expect(w.deploy()).toBe(false);
    await flushSave(w.store);
    expect(w.log).toEqual([]);
    expect(w.store.history).toHaveLength(0);
  });

  test.each(['backupFolder', 'writeVault', 'writeFileAtomic'] as const)('%s 失败后保留部署并自动重试', async method => {
    const w = await workspace();
    vi.spyOn(w.store.platform, method).mockRejectedValueOnce(new Error('模拟失败'));
    expect(w.deploy('keep')).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(w.doc.dirty).toBe(true);
    expect(w.ch.follower).toMatchObject({ payload: demon(2) });
    expect(w.disk()).toEqual(character(demon(1)));
    expect(w.store.toasts.at(-1)?.text).toContain('仍待保存');
    await vi.advanceTimersByTimeAsync(2000);
    expect(w.store.hasPendingChanges).toBe(false);
    expect(w.disk()).toEqual(character(demon(2)));
    expect(w.log).toEqual(['save/save', '收藏', w.path]);
    expect(w.gallery()).toHaveLength(2);
  });

  test('防抖期间撤销不写盘，重新部署时直接保存与后台刷新合并', async () => {
    const w = await workspace();
    expect(w.deploy('keep')).toBe(true);
    w.store.undo();
    await vi.advanceTimersByTimeAsync(500);
    expect(w.log).toEqual([]);
    expect(w.store.hasPendingChanges).toBe(false);
    expect(w.ch.follower).toMatchObject({ payload: demon(1) });
    expect(w.deploy('discard')).toBe(true);
    await Promise.all([w.store.saveAll(), w.store.saveAll(), flushSave(w.store)]);
    expect(w.log).toEqual(['save/save', w.path]);
    expect(w.disk()).toEqual(character(demon(2)));
  });

  test('保存中重复确认和并发刷新只写一次，途中撤销会补写原角色', async () => {
    const w = await workspace();
    const write = w.store.platform.writeFileAtomic;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const spy = vi.spyOn(w.store.platform, 'writeFileAtomic').mockImplementationOnce(async (p, data) => {
      await gate;
      await write(p, data);
    });
    expect(w.deploy('keep')).toBe(true);
    const saving = flushSave(w.store);
    await vi.advanceTimersByTimeAsync(0);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(w.deploy('keep')).toBe(false);
    const background = flushSave(w.store);
    w.store.undo();
    expect(w.doc.dirty).toBe(true);
    release();
    await Promise.all([saving, background]);
    expect(w.log).toEqual(['save/save', '收藏', w.path, w.path, '收藏']);
    expect(w.disk()).toEqual(character(demon(1)));
    expect(w.gallery()).toEqual([w.entry]);
    expect(w.store.hasPendingChanges).toBe(false);
  });

  test('撤销落盘失败时旧宠物仍有收藏副本，重试成功后才移除', async () => {
    const w = await workspace();
    expect(w.deploy('keep')).toBe(true);
    await flushSave(w.store);
    w.store.undo();
    vi.spyOn(w.store.platform, 'writeFileAtomic').mockRejectedValueOnce(new Error('写入失败'));
    await flushSave(w.store);
    expect(w.gallery()[0].payload).toEqual(demon(1));
    expect(w.disk()).toEqual(character(demon(2)));
    await flushSave(w.store);
    expect(w.disk()).toEqual(character(demon(1)));
    expect(w.gallery()).toEqual([w.entry]);
  });
});
