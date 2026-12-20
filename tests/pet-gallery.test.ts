import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi, afterEach } from 'vitest';
import { concatBytes, setU16, setU32 } from '../src/core/bits';
import { checksum, parseCharacter, SAVE_MAGIC, withDemon } from '../src/core/d2s';
import { serializeVerified } from '../src/core/verify';
import * as pets from '../src/core/petGallery';
import { StoreContext } from '../src/ui/context';
import { flushSave, MobileStore } from '../mobile/ui/mobileStore';
import { PetGallery } from '../mobile/ui/PetGallery';
import { SubTabs } from '../mobile/ui/characters';

function payload(seed = 0xff123456) {
  const b = Uint8Array.from({ length: 116 }, (_, i) => (i * 13 + 19) & 255);
  setU16(b, 0, 24);
  setU16(b, 4, 363);
  setU32(b, 6, seed);
  setU32(b, 52, 7);
  b.set([17, 18, 5, 6, 27, 30, 0], 80);
  b.set([103,102,108,102], 92);
  return b;
}

function fixture(body = payload(), merc = true, classId = 7) {
  const head = new Uint8Array(833);
  setU32(head, 0, SAVE_MAGIC);
  setU32(head, 4, 105);
  head[24] = classId;
  head[248] = 3;
  head.set([65, 98], 299);
  if (merc) head[163] = 1;
  const bytes = concatBytes([head, Uint8Array.of(103,102,255,1,105,102,74,77,0,0,74,77,0,0,106,102),
    merc ? Uint8Array.of(74,77,0,0) : new Uint8Array(),
    Uint8Array.of(107,102,0,1,0,108,102,body.length ? 1 : 0,0), body]);
  setU32(bytes, 8, bytes.length);
  setU32(bytes, 12, checksum(bytes));
  return bytes;
}

async function setup(bytes = fixture(), initial?: string) {
  let json = initial;
  const events: string[] = [];
  const file = 'HLB-PetGallery.hlb.json';
  const store = new MobileStore({
    id: 'tauri', label: '内存', canWrite: true,
    detectSaveFolders: async () => [], pickFolder: async () => null,
    isGameRunning: async () => false,
    listSaves: async () => [{ path: 'a', name: 'a.d2s', size: bytes.length }],
    readFile: async path => { if (path !== 'a') throw new Error('不存在'); return bytes; },
    listVaults: async () => json === undefined ? [] : [{ name: file, path: file, size: json.length }],
    readText: async () => json!,
    writeVault: async (_, name, text) => { expect(name + '.hlb.json').toBe(file); events.push('gallery'); json = text; return file; },
    backupFolder: async () => { events.push('snapshot'); return { skipped: false, files: 1, bytes: bytes.length }; },
    writeFileAtomic: async (_, data) => { events.push('character'); bytes = data; },
  });
  await store.openFolder('memory');
  const ch = store.docs.get('a')!.doc;
  if (ch?.kind !== 'character') throw new Error('合成角色载入失败');
  return { store, ch, events, saved: () => json!, bytes: () => bytes };
}

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('绑定恶魔', () => {
  test.each([true, false])('有无佣兵均按固定长度解析并保留未知字节 %s', merc => {
    for (const body of [new Uint8Array(), payload()]) {
      const original = fixture(body, merc);
      const ch = parseCharacter(original);
      expect(serializeVerified(ch)).toEqual(original);
      expect(ch.follower).toEqual(body.length ? { status: 'bound', seed: 0xff123456, payload: body,
        monsterRow: 363, affixes: [17,18,5,6,27,30,0] } : { status: 'empty' });
      const next = withDemon(ch, payload(42));
      expect(serializeVerified(next)).toEqual(fixture(payload(42), merc));
      expect(serializeVerified(ch)).toEqual(original);
    }
  });

  test('异常计数、标记、长度及词缀不伪造宠物', () => {
    for (const offset of [-122,-120,-118,-116,-64,-36]) {
      const data = fixture();
      data[data.length + offset] = 255;
      const ch = parseCharacter(data);
      expect(ch.follower?.status).toBe('invalid');
      expect(() => withDemon(ch, payload())).toThrow();
      expect(serializeVerified(ch).slice(16)).toEqual(data.slice(16));
    }
    for (const n of [1,115,117,232]) expect(parseCharacter(fixture(new Uint8Array(n))).follower?.status).toBe('invalid');
  });

  test('行号、未验证窗口与词缀分组', () => {
    expect([19,347,363,724].map(pets.monsterName)).toEqual(['烟雾偷袭者','议会成员','邪魔之王','黑色长枪手']);
    for (let i = 348; i <= 362; i++) expect(pets.monsterName(i)).not.toContain('未知');
    expect(pets.monsterName(65535)).toContain('未知');
    expect(pets.affixNames).toHaveLength(45);
    expect(pets.groupAffixes([0,5,17,6,18,27,30])).toEqual({
      own: ['闪电强化','冰冷强化'], granted: ['特别强壮','特别快速','灵体攻击','光环强化'],
    });
  });

  test('收藏复制、去重、快照、重载隔离、删除确认与撤销', async () => {
    vi.useFakeTimers();
    const { store, ch, events, saved } = await setup();
    expect(store.changePet('a', { type: 'collect' })).toBe(true);
    expect(store.changePet('a', { type: 'collect' })).toBe(false);
    expect(store.toasts.at(-1)?.text).toContain('已收藏');
    expect(store.gallery[0].payload).not.toBe(ch.follower?.status === 'bound' && ch.follower.payload);
    await vi.advanceTimersByTimeAsync(500);
    expect(events).toEqual(['snapshot','gallery']);
    expect(store.hasPendingChanges).toBe(false);
    expect(pets.parseGallery(saved())[0].payload).toEqual(payload());
    const changed = payload();
    changed[115]++;
    expect(pets.collectPet(store.gallery, parseCharacter(fixture(changed)))).toHaveLength(2);
    await store.reload();
    expect([...store.docs.keys()]).not.toContain('HLB-PetGallery.hlb.json');
    const entry = store.gallery[0];
    expect(store.changePet('a', { type: 'delete', entry, confirmed: false })).toBe(false);
    expect(store.changePet('a', { type: 'delete', entry, confirmed: true })).toBe(true);
    await flushSave(store);
    expect(pets.parseGallery(saved())).toEqual([]);
    store.undo();
    await flushSave(store);
    expect(pets.parseGallery(saved())).toEqual([entry]);
    expect(events).not.toContain('character');
  });

  test('损坏收藏或快照失败不覆盖文件', async () => {
    const bad = await setup(fixture(), '{');
    expect(bad.store.galleryBlocker).toContain('损坏');
    expect(bad.store.changePet('a', { type: 'collect' })).toBe(false);
    const { store, events } = await setup();
    store.changePet('a', { type: 'collect' });
    vi.spyOn(store.platform, 'backupFolder').mockRejectedValueOnce(new Error('快照失败'));
    await flushSave(store);
    expect(events).toEqual([]);
    expect(store.hasPendingChanges).toBe(true);
    await flushSave(store);
    expect(events).toEqual(['snapshot','gallery']);
    const data = JSON.parse(pets.serializeGallery(store.gallery));
    data.pets[0].payload[115]++;
    expect(() => pets.parseGallery(JSON.stringify(data))).toThrow();
  });

  test('跨角色读回同一收藏，在副本保存失败时保留待写状态', async () => {
    const { store, saved, events } = await setup();
    store.changePet('a', { type: 'collect' });
    vi.spyOn(store.platform, 'writeVault').mockRejectedValueOnce(new Error('写入失败'));
    await flushSave(store);
    expect(store.hasPendingChanges).toBe(true);
    expect(events).toEqual(['snapshot']);
    await flushSave(store);
    expect(events).toEqual(['snapshot','gallery']);
    const second = await setup(fixture(new Uint8Array(), false, 1), saved());
    expect(second.store.gallery[0].sourceCharacter).toBe('Ab');
    expect(second.store.changePet('a', { type: 'collect' })).toBe(false);
    expect(second.store.gallery[0].payload).toEqual(payload());
  });

  test('空槽直接部署、替换可放弃旧宠物，收藏不消耗', async () => {
    const json = pets.serializeGallery(pets.collectPet([], parseCharacter(fixture(payload(42)))));
    for (const body of [new Uint8Array(), payload()]) {
      const { store, events, bytes } = await setup(fixture(body, false), json);
      const entry = store.gallery[0];
      expect(store.changePet('a', { type: 'deploy', entry, replace: body.length ? 'discard' : undefined })).toBe(true);
      await flushSave(store);
      expect(events).toEqual(['snapshot','character']);
      expect(store.gallery).toEqual([entry]);
      expect(bytes()).toEqual(fixture(payload(42), false));
    }
  });

  test('宠物页、非术士、只读与相同载荷拦截', async () => {
    expect(renderToStaticMarkup(createElement(SubTabs, { sub: 'pet', onSub: () => {} }))).toContain('宠物');
    const json = pets.serializeGallery(pets.collectPet([], parseCharacter(fixture())));
    for (const cls of [1,7]) {
      const { store, ch } = await setup(fixture(payload(), true, cls), json);
      const html = renderToStaticMarkup(createElement(StoreContext.Provider, { value: store },
        createElement(PetGallery, { ch, docId: 'a' })));
      expect(html).toContain('陈列室');
      expect(html).toContain(cls === 7 ? 'aria-current="true"' : '只有术士');
      expect(pets.deploymentBlocker(ch, store.gallery[0])).toContain(cls === 7 ? '已绑定' : '只有术士');
      expect(store.changePet('a', { type: 'deploy', entry: store.gallery[0], replace: 'discard' })).toBe(false);
      if (cls !== 7) expect(() => withDemon(ch, payload())).toThrow();
      store.settings.readOnly = true;
      expect(store.changePet('a', { type: 'delete', entry: store.gallery[0], confirmed: true })).toBe(false);
    }
  });

  test('替换前需确认且先保存旧宠物', async () => {
    const json = pets.serializeGallery(pets.collectPet([], parseCharacter(fixture(payload(42)))));
    const { store, events, bytes } = await setup(fixture(), json);
    const entry = store.gallery[0];
    expect(store.changePet('a', { type: 'deploy', entry })).toBe(false);
    expect(store.changePet('a', { type: 'deploy', entry, replace: 'keep' })).toBe(true);
    expect(store.changePet('a', { type: 'deploy', entry, replace: 'keep' })).toBe(false);
    await flushSave(store);
    expect(events).toEqual(['snapshot','gallery','character']);
    expect(bytes()).toEqual(fixture(payload(42)));
    expect(store.gallery.map(e => e.payload)).toEqual([payload(), payload(42)]);
    store.undo();
    await flushSave(store);
    expect(bytes()).toEqual(fixture());
    expect(store.gallery).toEqual([entry]);
  });
});

describe('monster identity, aura and stats (2026-12-18 anchors)', () => {
  const mk = (row: number, seed: number, mlvl: number, maxLife2: number, affixes: number[]) => {
    const p = new Uint8Array(116);
    setU16(p, 0, 24); setU16(p, 4, row); setU16(p, 6, seed & 0xffff);
    p[12] = 2; p[28] = mlvl;
    affixes.forEach((a, i) => { p[80 + i] = a; });
    setU16(p, 96, maxLife2);
    return p;
  };
  test('payload identity is hcIdx + 1', () => {
    expect(pets.monsterName(190)).toBe('乌达尔兽');
    expect(pets.monsterName(310)).toBe('深渊恶魔');
    expect(pets.monsterName(363)).toBe('邪魔之王');
    expect(pets.monsterName(724)).toBe('黑色长枪手');
    expect(pets.monsterArtKey(190)).toBe('monsters/pn-3');
    expect(pets.monsterArtKey(363)).toBe('monsters/dm-2');
  });
  test('concrete aura from name seed, in-game anchor Vigor Lv14', () => {
    expect(pets.demonAura([9, 25, 18, 5, 6, 27, 30], 3383, 85)).toEqual({ name: '活力', level: 14 });
    expect(pets.demonAura([30], 17247, 85)).toEqual({ name: '狂热', level: 10 });
    expect(pets.demonAura([30], 13747, 85)).toEqual({ name: '专注', level: 14 });
    expect(pets.demonAura([30], 44943, 83)).toEqual({ name: '活力', level: 13 });
    expect(pets.demonAura([5, 6, 27], 3383, 85)).toBeUndefined();
  });
  test('max life exact, base damage level-scaled', () => {
    const urdar = pets.petStats(mk(190, 3383, 85, 36720, [9, 25, 18, 5, 6, 27, 30]));
    expect(urdar.maxLife).toBe(18360);
    expect(urdar.baseDmg).toEqual([86, 148]);
    expect(pets.petStats(mk(310, 17247, 85, 36720, [30])).baseDmg).toEqual([81, 139]);
    const venom = pets.petStats(mk(363, 44943, 83, 40000, [30]));
    expect(venom.maxLife).toBe(20000);
    expect(venom.baseDmg).toEqual([94, 150]);
  });
});

describe('super unique bound demon', () => {
  test('Infector of Souls resolves by superunique index, class Venom Lord', () => {
    const p = new Uint8Array(116);
    setU16(p, 0, 24); setU16(p, 2, 2); setU16(p, 4, 37); // superunique hcIdx 36 + 1
    p[12] = 2; p[28] = 88;
    [28, 5, 6, 27, 30].forEach((a, i) => { p[80 + i] = a; });
    setU16(p, 96, 54000);
    expect(pets.petName(p)).toBe('灵魂传播者');
    expect(pets.petArtKey(p)).toBe('monsters/dm-2');
    expect(pets.petStats(p).maxLife).toBe(27000);
    expect(pets.petStats(p).baseDmg).toBeDefined();
  });
});

describe('monster kinds', () => {
  const mk = (affixes: number[]) => {
    const p = new Uint8Array(116);
    setU16(p, 0, 24); setU16(p, 2, 1); setU16(p, 4, 190);
    affixes.forEach((a, i) => { p[80 + i] = a; });
    return p;
  };
  test('champion subtypes, unique, minion names; internal mods hidden', () => {
    expect(pets.petName(mk([16, 5, 6, 27, 30]))).toBe('冠军 · 乌达尔兽');
    expect(pets.petName(mk([39, 5, 6, 27, 30]))).toBe('狂战士 · 乌达尔兽');
    expect(pets.petName(mk([37, 5, 6, 27, 30]))).toBe('狂热者 · 乌达尔兽');
    expect(pets.petName(mk([1, 17, 5, 6, 27, 30]))).toBe('暗金 · 乌达尔兽');
    expect(pets.petName(mk([2, 3, 5, 6, 27, 30]))).toBe('暗金小弟 · 乌达尔兽');
    expect(pets.petName(mk([9, 5, 6, 27, 30]))).toBe('乌达尔兽');
    expect(pets.groupAffixes([16, 1, 2, 3, 9, 5, 30]).own).toEqual(['火焰强化']);
  });
});
