import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { MobileStore } from '../mobile/ui/mobileStore';
import { filterChronicle as mobile } from '../mobile/ui/Chronicle';
import { filterChronicle as mac } from '../src/ui/ChronicleView';
import { Store } from '../src/state/store';
import type { ChronicleGroup, Platform } from '../src/platform/types';
import { concatBytes, setU16, setU32 } from '../src/core/bits';
import { parseStash, serializeStash } from '../src/core/d2i';
import { parseSwvault, serializeSwvault } from '../src/core/swvault';

// 仅平台读取边界使用替身。八种输入均为合成，不能代替授权配对。
function sample(mode: 2 | 3, hardcore: boolean, nested: boolean): ChronicleGroup {
  const base = (mode === 3 ? 'Modern' : '') + 'SharedStash' + (hardcore ? 'Hard' : 'Soft') + 'CoreV2';
  const page = new Uint8Array(68);
  setU32(page, 0, 0xaa55aa55);
  setU32(page, 4, 2);
  setU32(page, 8, 99);
  setU16(page, 16, 68);
  setU16(page, 18, 7);
  page.set([74, 77], 64);
  const history = page.slice();
  history[20] = 2;
  history.set([192, 237, 234, 192], 64);
  const item = new Uint8Array(readFileSync('tests/fixtures/d2r-items/unique/0009_8rx_Demon_Machine.d2i'));
  const header = Uint8Array.of(83, 87, 86, 84, 1, 0, 1, 0, 1, 0, 199, 0, 0, 0);
  setU16(header, 12, item.length);
  return { root: 'synthetic', base, stash_path: (nested ? base + '/' : '') + base + '.d2i',
    character_path: null, character: null, pages: null, stash: mode === 3 ? concatBytes([page, history]) : page,
    side: concatBytes([header, item]) };
}

function host(group: ChronicleGroup, handheld: boolean) {
  const writeFileAtomic = vi.fn();
  const readChronicleGroup = vi.fn(async () => group);
  const platform = { id: 'tauri', readChronicleGroup, writeFileAtomic } as unknown as Platform;
  const store = handheld ? new MobileStore(platform) : new Store(platform);
  store.folder = 'synthetic';
  return { api: store.chronicle, readChronicleGroup, writeFileAtomic };
}

for (const mode of [2, 3] as const) for (const hardcore of [false, true]) for (const nested of [false, true]) {
  it(`T1–T4/T6 合成分区 ${mode} HC=${hardcore} 嵌套=${nested} 双端一致且禁写`, async () => {
    const group = sample(mode, hardcore, nested);
    const original = structuredClone(group);
    for (const handheld of [false, true]) {
      const { api, readChronicleGroup, writeFileAtomic } = host(group, handheld);
      await api.load({ mode, hardcore });
      expect(readChronicleGroup).toHaveBeenCalledWith('synthetic', mode, hardcore, null);
      const state = api.getSnapshot();
      expect(state).toMatchObject({ phase: 'ready', inventory: 'loaded', history: 'unknown', canWrite: false,
        partition: { mode, hardcore, version: 99 } });
      expect(state.stored[0].item.sockets).toHaveLength(1);
      const filter = handheld ? mobile : mac;
      const f = { kind: 1, category: '武器', tier: '优异', query: 'Demon Machine', status: 'stored' } as const;
      expect(filter(state, f).visible.map(r => r.key)).toEqual(['1:199']);
      expect(filter(state, { ...f, status: 'empty' })).toMatchObject({ total: 1, stored: 1, visible: [] });
      for (const result of await Promise.all([api.commit('repeat'), api.commit('repeat'), api.recover()])) {
        expect(result.status).toBe('blocked');
      }
      expect(writeFileAtomic).not.toHaveBeenCalled();
      expect(group).toEqual(original);
    }
    expect(serializeStash(parseStash(group.stash))).toEqual(original.stash);
    expect(serializeSwvault(parseSwvault(group.side!, 99))).toEqual(original.side);
  });
}

it.each([false, true])('T2/T4 坏尾清除旧库存，确认缺失仍不首建，移动端=%s', async handheld => {
  const group = sample(3, false, false);
  const { api, writeFileAtomic } = host(group, handheld);
  const selection = { mode: 3, hardcore: false } as const;
  await api.load(selection);
  expect(api.getSnapshot().stored).toHaveLength(1);
  group.side = Uint8Array.of(...group.side!, 0);
  await api.load(selection);
  expect(api.getSnapshot()).toMatchObject({ phase: 'locked', stored: [], inventory: 'unavailable', history: 'unknown' });
  group.side = null;
  await api.load(selection);
  expect(api.getSnapshot().inventory).toBe('missing');
  api.cancel();
  expect((await api.commit('create')).status).toBe('blocked');
  expect(writeFileAtomic).not.toHaveBeenCalled();
  expect(group.side).toBeNull();
});

it('T3 截断的下一页头不得作为完整共享档加载', async () => {
  const group = sample(2, false, false);
  group.stash = concatBytes([group.stash, group.stash.slice(0, 24)]);
  const { api } = host(group, false);
  await api.load({ mode: 2, hardcore: false });
  expect(api.getSnapshot().inventory).toBe('unavailable');
});
