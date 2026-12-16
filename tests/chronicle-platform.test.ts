import { expect, it, vi } from 'vitest';
import { setU16, setU32 } from '../src/core/bits';
import type { ChronicleGroup, Platform } from '../src/platform/types';
import { Store } from '../src/state/store';
import { MobileStore } from '../mobile/ui/mobileStore';

const partition = { mode: 3 as const, hardcore: false };
function sample(): ChronicleGroup {
  const base = 'ModernSharedStashSoftCoreV2';
  const stash = new Uint8Array(72);
  setU32(stash, 0, 0xaa55aa55);
  setU32(stash, 4, 2);
  setU32(stash, 8, 105);
  setU16(stash, 16, stash.length);
  setU16(stash, 18, 1);
  stash[20] = 2;
  stash.set([1,2,3,4,5,6,7,8], 64);
  return { base, root: 'authorized', character: null, character_path: null, pages: null,
    stash_path: base + '/' + base + '.d2i', stash, side: null };
}

it.each([Store, MobileStore])('共享只读视图、取消、禁写与错误诊断 %s', async Host => {
  const group = sample();
  const original = group.stash.slice();
  const writeFileAtomic = vi.fn();
  const readChronicleGroup = vi.fn(async () => group);
  const store = new Host({ readChronicleGroup, writeFileAtomic } as unknown as Platform);
  store.folder = '/test';
  const ui = store.chronicle;
  const events: string[] = [];
  const unsubscribe = ui.subscribe(() => events.push(ui.getSnapshot().phase));
  await ui.load(partition);
  expect(events).toEqual(['loading', 'ready']);
  expect(ui.getSnapshot()).toMatchObject({ inventory: 'missing', history: 'unknown', canWrite: false });
  expect(() => ui.preview({ action:'withdraw', key:'1:0' })).toThrow('角色');
  group.side = Uint8Array.of(83,87,86,84,1,0,0,0);
  await ui.load(partition);
  expect(ui.getSnapshot()).toMatchObject({ inventory: 'loaded', stored: [] });
  ui.cancel();
  expect(await ui.commit('fake')).toMatchObject({ status: 'blocked' });
  expect(await ui.recover()).toMatchObject({ status: 'blocked' });
  group.side[0] = 0;
  await ui.load(partition);
  expect(ui.getSnapshot().reason).toContain('MAGIC');
  readChronicleGroup.mockRejectedValueOnce(new Error('权限不足'));
  await ui.load(partition);
  expect(ui.getSnapshot()).toMatchObject({ inventory: 'unavailable', reason: '权限不足', stored: [] });
  expect(writeFileAtomic).not.toHaveBeenCalled();
  expect(group.stash).toEqual(original);
  unsubscribe();
});

it('切换分区时不发布旧响应，路径错配或版本未知均不可用', async () => {
  let resolve!: (g: ChronicleGroup) => void;
  const pending = new Promise<ChronicleGroup>(done => { resolve = done; });
  const readChronicleGroup = vi.fn().mockReturnValueOnce(pending);
  const store = new Store({ readChronicleGroup } as unknown as Platform);
  store.folder = '/test';
  const ui = store.chronicle;
  const first = ui.load(partition);
  const other = sample();
  other.stash_path = '../' + other.stash_path;
  readChronicleGroup.mockResolvedValueOnce(other);
  await ui.load(partition);
  resolve(sample());
  await first;
  expect(ui.getSnapshot().phase).toBe('locked');
  const newer = sample();
  newer.stash[8] = 106;
  readChronicleGroup.mockResolvedValueOnce(newer);
  await ui.load(partition);
  expect(ui.getSnapshot().reason).toContain('SAVE_VERSION');
});

it.each([Store, MobileStore])('T3 只接受完整分页，拒绝页外尾部且保留原件 %s', async Host => {
  const group = sample();
  const page = group.stash.slice();
  group.side = Uint8Array.of(83, 87, 86, 84, 1, 0, 0, 0);
  const store = new Host({ readChronicleGroup: async () => group } as unknown as Platform);
  store.folder = '/test';
  const api = store.chronicle;
  for (const tail of [page.slice(0, 1), page.slice(0, 24), page.slice(0, 63), new Uint8Array(64)]) {
    group.stash = Uint8Array.of(...page, ...tail);
    const original = group.stash.slice();
    await api.load(partition);
    expect(api.getSnapshot()).toMatchObject({
      phase: 'locked', inventory: 'unavailable', stored: [], canWrite: false, reason: expect.stringContaining('尾部'),
    });
    expect(group.stash).toEqual(original);
  }
  group.stash = page.slice();
  await api.load(partition);
  expect(api.getSnapshot()).toMatchObject({ phase: 'ready', inventory: 'loaded', canWrite: false });
  expect(group.stash).toEqual(page);
});
