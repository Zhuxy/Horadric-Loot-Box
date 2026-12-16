import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { concatBytes, setU32, setU16 } from '../src/core/bits';
import { checksum, parseCharacter } from '../src/core/d2s';
import { itemBytes, parseItemBytes, withPlacement, ItemMode, StorePage, ItemFlag, createCompactItem, transcodeItem } from '../src/core/item';
import { parseSwvault } from '../src/core/swvault';
import type { ChronicleGroup } from '../src/platform/types';
import { rehearseChronicle, type ChronicleJournal, type Move } from '../src/state/chronicle';

// 只用单件测试数据。角色、页头、尾部与所有容器由本测试构造。
const piece = parseItemBytes(new Uint8Array(readFileSync('tests/fixtures/d2r-items/set/0022_xar_Griswold_s_Heart.d2i')), 99);
const armor = withPlacement(piece, { mode: ItemMode.Stored, page: StorePage.Inventory, x: 0, y: 0 });
const partition = { mode: 3 as const, hardcore: false };
const deposit: Move = { action: 'deposit', key: '0:82', index: 0 };
const withdraw: Move = { action: 'withdraw', key: '0:82' };

function character(items = [armor], name = 'Alpha') {
  const head = new Uint8Array(16 + 319 + 430);
  setU32(head, 0, 0xaa55aa55);
  setU32(head, 4, 99);
  head[36] = 32;
  head.set(new TextEncoder().encode(name), 20);
  const data = concatBytes([head, Uint8Array.of(103, 102, 255, 1, 105, 102, 74, 77, items.length, 0),
    ...items.map(itemBytes), Uint8Array.of(74, 77, 0, 0, 106, 102, 107, 102, 0)]);
  setU32(data, 8, data.length);
  setU32(data, 12, checksum(data));
  return data;
}

function group(): ChronicleGroup {
  const base = 'SharedStashSoftCoreV2';
  const stash = new Uint8Array(68);
  setU32(stash, 0, 0xaa55aa55);
  setU32(stash, 8, 99);
  setU16(stash, 16, 68);
  stash.set([74, 77], 64);
  return { root: 'synthetic', base, stash_path: base + '.d2i', character_path: 'Alpha.d2s',
    character: character(), stash, side: null, pages: null };
}

// 每个持久化边界后可以断电。重启只继承磁盘模型，不保留计划或控制器状态。
class Disk implements ChronicleJournal {
  data = group();
  journal: string | null = null;
  receipts = new Set<string>();
  busy = false;
  stop = Infinity;
  writes = 0;
  space = Infinity;
  async exclusive<T>(run: () => Promise<T>) {
    if (this.busy) throw new Error('互斥');
    this.busy = true;
    try { return await run(); } finally { this.busy = false; }
  }
  read() { return structuredClone(this.data); }
  receipt(id: string) { return this.receipts.has(id); }
  pending() { return this.journal; }
  reserve(bytes: number) { if (bytes > this.space) throw new Error('空间不足'); }
  boundary() { if (++this.writes === this.stop) throw new Error('中断'); }
  persist(record: string) { this.journal = record; this.boundary(); }
  replace(target: 'character' | 'side', expected: ChronicleGroup, bytes: Uint8Array | null) {
    expect(this.data).toEqual(expected);
    this.data[target] = bytes?.slice() ?? null;
    this.boundary();
  }
  finish(id: string) { this.receipts.add(id); this.journal = null; this.boundary(); }
  restart() {
    const disk = new Disk();
    disk.data = this.read();
    disk.journal = this.journal;
    disk.receipts = new Set(this.receipts);
    return disk;
  }
}

function submit(d: Disk, move = deposit, id = 'T1', expected = d.read()) {
  return rehearseChronicle(d, { id, move, expected, partition: { ...partition, mode: 2 }, confirmed: true });
}

it('首次创建、重复提交、同分区换角色取空后保留空库', async () => {
  const d = new Disk();
  const original = d.read();
  await submit(d);
  const once = d.read();
  expect(parseSwvault(once.side!, 99).entries[0].bytes).toEqual(itemBytes(armor));
  expect(parseCharacter(once.character!).items).toHaveLength(0);
  expect(d.journal).toBeNull();
  await submit(d, deposit, 'T1', original);
  expect(d.data).toEqual(once);
  d.data.character = character([], 'Beta');
  d.data.character_path = 'Beta.d2s';
  await submit(d, withdraw, 'T2');
  expect(d.data.side).toEqual(Uint8Array.of(83,87,86,84,1,0,0,0));
  expect(d.data.stash).toEqual(original.stash);
  expect(itemBytes(parseCharacter(d.data.character!).items[0])).toEqual(itemBytes(armor));
});

it('同键交换保留镶嵌和无形差异，旧件不能借出让格', async () => {
  const d = new Disk();
  await submit(d);
  const other = structuredClone(armor);
  other.raw[2] ^= 0x40;
  d.data.character = character([other]);
  await expect(submit(d, deposit, 'T2')).rejects.toThrow('目标格');
  await submit(d, { ...deposit, action: 'exchange' }, 'T2');
  const received = parseCharacter(d.data.character!).items[0];
  expect(received.x).toBeGreaterThan(0);
  expect(received.sockets).toHaveLength(3);
  expect(parseSwvault(d.data.side!, 99).entries[0].bytes).toEqual(itemBytes(other));
  const fillers = Array.from({ length: 32 }, (_, i) => withPlacement(transcodeItem(createCompactItem('r01'), 99),
    { mode: ItemMode.Stored, page: StorePage.Inventory, x: 2 + i % 8, y: Math.floor(i / 8) }));
  d.data.character = character([armor, ...fillers]);
  await expect(submit(d, { ...deposit, action: 'exchange' }, 'T3')).rejects.toThrow('空格');
  await expect(submit(d, withdraw, 'T3')).rejects.toThrow('空格');
});

it.each([1,2,3,4,5,6,7])('第 %i 个持久化点中断后重复恢复', async stop => {
  const d = new Disk();
  const old = d.read();
  d.stop = stop;
  await expect(submit(d)).rejects.toThrow('中断');
  const next = d.restart();
  await rehearseChronicle(next);
  await rehearseChronicle(next);
  if (stop < 4) {
    expect(next.data).toEqual(old);
    expect(next.journal).not.toBeNull();
  } else {
    expect(next.journal).toBeNull();
    expect(next.data.stash).toEqual(old.stash);
    expect(parseCharacter(next.data.character!).items).toHaveLength(0);
    expect(parseSwvault(next.data.side!, 99).entries[0].bytes).toEqual(itemBytes(armor));
  }
});

it('恢复中断、快照损坏、依赖改变、外部覆盖均不丢失现场', async () => {
  const d = new Disk();
  d.stop = 2;
  await expect(submit(d)).rejects.toThrow();
  for (const change of ['manifest','stash','side']) {
    const next = d.restart();
    if (change === 'manifest') next.journal += '!';
    else if (change === 'stash') next.data.stash[18]++;
    else next.data.side![0]++;
    const old = next.read();
    await expect(rehearseChronicle(next)).rejects.toThrow();
    expect(next.data).toEqual(old);
    expect(next.journal).not.toBeNull();
  }
  const recovering = d.restart();
  recovering.stop = 1;
  await expect(rehearseChronicle(recovering)).rejects.toThrow();
  const restarted = recovering.restart();
  await rehearseChronicle(restarted);
  expect(restarted.data).toEqual(group());
  await expect(submit(restarted)).rejects.toThrow('快照');
});

it('拒绝空间不足、陈旧计划、未鉴定、分区错误和并发提交', async () => {
  const d = new Disk();
  d.space = 0;
  await expect(submit(d)).rejects.toThrow('空间不足');
  d.space = Infinity;
  const stale = d.read();
  stale.root = 'elsewhere';
  await expect(submit(d, deposit, 'X', stale)).rejects.toThrow('变化');
  const unidentified = structuredClone(armor);
  unidentified.raw[0] &= ~ItemFlag.Identified;
  d.data.character = character([unidentified]);
  await expect(submit(d)).rejects.toThrow('鉴定');
  d.data = group();
  await expect(rehearseChronicle(d, { id:'X', partition, expected:d.read(), move:deposit, confirmed:true })).rejects.toThrow('分区');
  expect(d.writes).toBe(0);
  const first = submit(d);
  await expect(submit(d)).rejects.toThrow('互斥');
  await first;
});

it('生产接口只预演，撤销和提交均不写入，视图副本不影响实例', async () => {
  const { Store } = await import('../src/state/store');
  const original = group();
  const store = new Store({
    readChronicleGroup: async () => structuredClone(original),
    writeFileAtomic: async () => { throw new Error('不应调用'); },
  } as unknown as import('../src/platform/types').Platform);
  store.folder = '/synthetic';
  store.docs.set('A', { id: 'A', path: '/synthetic/Alpha.d2s', name: 'Alpha', dirty: false,
    doc: parseCharacter(original.character!) });
  const ui = store.chronicle;
  await ui.load({ characterId:'A' });
  expect(ui.getSnapshot().character?.name).toBe('Alpha');
  ui.getSnapshot().backpack[0].item.raw.fill(0);
  const preview = ui.preview(deposit);
  expect(preview.creates).toBe(original.base + '.swvault');
  expect(itemBytes(preview.outgoing!)).toEqual(itemBytes(armor));
  expect(ui.cancel().status).toBe('cancelled');
  expect(ui.getSnapshot().preview).toBeUndefined();
  expect((await ui.commit(preview.id)).status).toBe('blocked');
  store.docs.get('A')!.dirty = true;
  expect(() => ui.preview(deposit)).toThrow('变化');
  expect(original).toEqual(group());
});

it('无确认、待处理个人页及版本冲突在写清单前拒绝', async () => {
  const d = new Disk();
  const request = { id:'T', partition: { mode: 2 as const, hardcore: false }, expected:d.read(), move:deposit, confirmed:true as const };
  await expect(rehearseChronicle(d, { ...request, confirmed: false as true })).rejects.toThrow('确认');
  d.data.pages = Uint8Array.from([83,87,80,71,2,0,1,0,0,0,0,0,0,0,0,0,0,0]);
  await expect(submit(d)).rejects.toThrow('未决');
  d.data = group();
  d.data.stash[8] = 98;
  await expect(submit(d)).rejects.toThrow('版本');
  expect(d.writes).toBe(0);
});

it.each([1, 2])('临时目录中第 %i 次替换后从已落盘清单重建并恢复', async crash => {
  const fs = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const root = fs.mkdtempSync(join(tmpdir(), 'hlb-swvt-synthetic-'));
  const before = group();
  const path = { character: join(root, 'Alpha.d2s'), side: join(root, before.base + '.swvault'),
    stash: join(root, before.stash_path), journal: join(root, '.journal'), receipt: join(root, '.receipt') };
  const sync = (name: string) => {
    const fd = fs.openSync(name, 'r');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  };
  function publish(name: string, data: string | Uint8Array, create = false) {
    const tmp = name + '.hlb-tmp';
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    sync(tmp);
    if (create) {
      fs.linkSync(tmp, name);
      fs.unlinkSync(tmp);
    } else fs.renameSync(tmp, name);
    sync(root);
  }
  function openDisk(failAt = Infinity): ChronicleJournal {
    let count = 0;
    return {
      async exclusive(run) {
        const lock = join(root, '.lock');
        fs.mkdirSync(lock);
        try { return await run(); } finally { fs.rmdirSync(lock); }
      },
      read: () => ({ ...before, character: new Uint8Array(fs.readFileSync(path.character)),
        stash: new Uint8Array(fs.readFileSync(path.stash)),
        side: fs.existsSync(path.side) ? new Uint8Array(fs.readFileSync(path.side)) : null }),
      receipt: id => fs.existsSync(path.receipt) && fs.readFileSync(path.receipt, 'utf8') === id,
      pending: () => fs.existsSync(path.journal) ? fs.readFileSync(path.journal, 'utf8') : null,
      reserve(bytes) {
        const stat = fs.statfsSync(root);
        if (stat.bavail * stat.bsize < bytes) throw new Error('空间不足');
      },
      persist: text => publish(path.journal, text),
      replace(target, expected, data) {
        expect(this.read()).toEqual(expected);
        if (data === null) {
          fs.unlinkSync(path[target]);
          sync(root);
        } else publish(path[target], data, expected[target] === null);
        if (++count === failAt) throw new Error('模拟中断');
      },
      finish(id) {
        publish(path.receipt, id);
        fs.unlinkSync(path.journal);
        sync(root);
      },
    };
  }
  try {
    publish(path.character, before.character!);
    publish(path.stash, before.stash);
    await expect(rehearseChronicle(openDisk(crash), { id: 'T', partition: { mode:2, hardcore:false },
      expected:before, move:deposit, confirmed:true })).rejects.toThrow('模拟中断');
    const fresh = openDisk();
    expect(fresh.pending()).not.toBeNull();
    const result = await rehearseChronicle(fresh);
    expect(result.status).toBe(crash === 1 ? 'restored' : 'committed');
    if (crash === 1) {
      expect(fresh.read()).toEqual(before);
      expect(fresh.pending()).not.toBeNull();
    } else {
      expect(fresh.pending()).toBeNull();
      expect(parseSwvault(fresh.read().side!, 99).entries[0].bytes).toEqual(itemBytes(armor));
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it('首个替换后依赖外改，禁止下一次替换和盲目回滚', async () => {
  const d = new Disk();
  const original = d.read();
  const persist = d.persist.bind(d);
  d.persist = record => {
    persist(record);
    if (d.writes === 3) d.data.stash[18]++;
  };
  await expect(submit(d)).rejects.toThrow('变化');
  expect(d.data.character).toEqual(original.character);
  const mixed = d.read();
  await expect(rehearseChronicle(d)).rejects.toThrow('依赖');
  expect(d.data).toEqual(mixed);
  expect(d.journal).not.toBeNull();
});

it('同款重复实例仅移动一件，未涉及的个人仓库与共享页不变', async () => {
  const d = new Disk();
  const second = withPlacement(armor, { mode:ItemMode.Stored, page:StorePage.Inventory, x:3, y:0 });
  d.data.character = character([armor, second]);
  d.data.pages = Uint8Array.from([83,87,80,71,2,0,0,0,0,0,0,0,0,0,0,0,0,0]);
  const original = d.read();
  await submit(d);
  expect(d.data.stash).toEqual(original.stash);
  expect(d.data.pages).toEqual(original.pages);
  expect(parseCharacter(d.data.character!).items.map(itemBytes)).toEqual([itemBytes(second)]);
  expect(parseSwvault(d.data.side!, 99).entries.map(e => e.bytes)).toEqual([itemBytes(armor)]);
});

it('验证清单备份复读失败时角色和侧文件均不变', async () => {
  const d = new Disk();
  const original = d.read();
  d.persist = record => { d.journal = record.slice(0, -1); };
  await expect(submit(d)).rejects.toThrow('快照复读');
  expect(d.data).toEqual(original);
  await expect(rehearseChronicle(d)).rejects.toThrow('清单');
  expect(d.data).toEqual(original);
});
