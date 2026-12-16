import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { concatBytes, setU16, setU32, writeBitsAt } from '../src/core/bits';
import { parseStash, serializeStash } from '../src/core/d2i';
import { itemBytes, parseItemBytes, transcodeItem } from '../src/core/item';
import { parseSwvault, serializeSwvault, SwvaultError } from '../src/core/swvault';

// 单件来自项目测试集。容器全部合成，只验证协议边界。
function fixture(file: string) {
  return new Uint8Array(readFileSync(join(__dirname, 'fixtures/d2r-items', file)));
}
const unique = fixture('unique/0009_8rx_Demon_Machine.d2i');
const piece = fixture('set/0022_xar_Griswold_s_Heart.d2i');

function entry(kind: number, id: number, bytes: Uint8Array) {
  const head = new Uint8Array(6);
  head[0] = kind;
  setU16(head, 2, id);
  setU16(head, 4, bytes.length);
  return concatBytes([head, bytes]);
}

function vault(...entries: Uint8Array[]) {
  const head = Uint8Array.of(83, 87, 86, 84, 1, 0, 0, 0);
  setU16(head, 6, entries.length);
  return concatBytes([head, ...entries]);
}

function rejects(data: Uint8Array, code: string, offset: number, version = 99, entryIndex?: number) {
  expect(() => parseSwvault(data, version)).toThrowError(expect.objectContaining({ code, offset, entryIndex }));
}

const first = entry(1, 199, unique);
const second = entry(0, 82, piece);

it.each([97, 99, 105])('v%i 原序往返包含镶嵌物的两件装备', (version) => {
  const convert = (bytes: Uint8Array) => itemBytes(transcodeItem(parseItemBytes(bytes, 99), version));
  const data = vault(entry(1, 199, convert(unique)), entry(0, 82, convert(piece)));
  const parsed = parseSwvault(data, version);
  expect(parsed.entries.map(e => e.key)).toEqual(['1:199', '0:82']);
  expect(parsed.entries.map(e => e.item.sockets.length)).toEqual([1, 3]);
  for (const e of parsed.entries) {
    expect(parsed.byKey.get(e.key)).toBe(e);
    expect(itemBytes(e.item)).toEqual(e.bytes);
    expect(e.item.sockets.every(child => child.saveVersion === version)).toBe(true);
  }
  expect(serializeSwvault(parsed)).toEqual(data);
});

it('原件独立于输入、输出与解析视图', () => {
  const input = vault(first);
  const doc = parseSwvault(input, 99);
  input.fill(0);
  doc.entries[0].bytes.fill(0);
  doc.entries[0].item.raw.fill(0);
  serializeSwvault(doc).fill(0);
  expect(serializeSwvault(doc)).toEqual(vault(first));
});

it('空库、头部、条数和外部版本', () => {
  expect(serializeSwvault(parseSwvault(vault(), 99))).toEqual(vault());
  rejects(vault().slice(0, 7), 'SHORT_HEADER', 7);
  rejects(new Uint8Array(8), 'MAGIC', 0);
  const data = vault();
  setU16(data, 4, 2);
  rejects(data, 'VERSION', 4);
  for (const version of [96, 106, 99.5, NaN]) rejects(vault(), 'SAVE_VERSION', 0, version);
  for (const count of [1, 1024, 1025]) {
    const head = vault();
    setU16(head, 6, count);
    if (count > 1024) rejects(head, 'COUNT', 6);
    else rejects(head, 'SHORT_ENTRY', 8, 99, 0);
  }
});

it('条目字段、位流长度、截断、尾随与错键', () => {
  for (const [pos, value, code] of [[8, 2, 'KIND'], [9, 1, 'RESERVED'], [10, 65535, 'UNKNOWN_ROW']] as const) {
    const data = vault(first);
    setU16(data, pos, value);
    rejects(data, code, pos, 99, 0);
  }
  for (const len of [0, 1, 1024, 1025]) {
    const data = vault(entry(1, 199, new Uint8Array(len)));
    if (!len || len > 1024) rejects(data, 'LENGTH', 12, 99, 0);
    else rejects(data, 'ITEM', 14, 99, 0);
  }
  const short = vault(first).slice(0, -1);
  rejects(short, 'SHORT_PAYLOAD', short.length, 99, 0);
  rejects(vault(entry(1, 199, unique.slice(0, -1))), 'ITEM', 14, 99, 0);
  rejects(vault(entry(1, 199, Uint8Array.of(...unique, 0))), 'ITEM', 14, 99, 0);
  rejects(Uint8Array.of(...vault(first), 0), 'TRAILING', vault(first).length);
  rejects(vault(entry(1, 222, piece)), 'MISMATCH', 14, 99, 0);
  rejects(vault(entry(1, 0, unique)), 'MISMATCH', 14, 99, 0);
});

it('无形和等级不同仍为重复键，坏尾拒绝整库', () => {
  const changed = unique.slice();
  changed[2] ^= 0x40;
  const original = parseItemBytes(unique, 99);
  writeBitsAt(changed, original.idBit! + 32, 7, original.itemLevel === 1 ? 2 : 1);
  const variant = entry(1, 199, changed);
  const item = parseSwvault(vault(variant), 99).entries[0].item;
  expect(item.ethereal).not.toBe(original.ethereal);
  expect(item.itemLevel).not.toBe(original.itemLevel);
  rejects(vault(first, variant), 'DUPLICATE', vault(first).length, 99, 1);
  expect(() => parseSwvault(vault(first, second.slice(0, 4)), 99)).toThrow(SwvaultError);
});

it('合成 d2i 编年史页体及页后数据逐字节不变', () => {
  const data = new Uint8Array(70);
  setU32(data, 0, 0xaa55aa55);
  setU32(data, 4, 2);
  setU32(data, 8, 99);
  setU16(data, 16, 68);
  setU16(data, 18, 3);
  data[20] = 2;
  data.set([0, 255, 17, 42, 77, 88], 64);
  const stash = parseStash(data);
  const body = data.slice(64, 68);
  expect(serializeSwvault(parseSwvault(vault(first), stash.tabs[0].version))).toEqual(vault(first));
  expect(stash.tabs[0].rawBody).toEqual(body);
  expect(serializeStash(stash)).toEqual(data);
});

it('不试读其它版本，也不接受表号与位流相同但底材冲突的条目', () => {
  const amulet = fixture('unique/0001_amu_The_Cat_s_Eye.d2i');
  const data = vault(entry(1, 269, amulet));
  expect(parseSwvault(data, 98).entries[0].key).toBe('1:269');
  rejects(data, 'ITEM', 14, 105, 0);
  const item = parseItemBytes(unique, 99);
  const changed = unique.slice();
  const tableBit = item.idBit! + 32 + 7 + 4 + 2 + (item.gfx === undefined ? 0 : 3)
    + (item.autoAffix === undefined ? 0 : 11);
  writeBitsAt(changed, tableBit, 12, 0);
  expect(parseItemBytes(changed, 99).uniqueId).toBe(0);
  rejects(vault(entry(1, 0, changed)), 'MISMATCH', 14, 99, 0);
});

it.each([true, false])('保留 v105 发现字段，紧凑标志为 %s', (compact) => {
  const item = transcodeItem(parseItemBytes(unique, 99), 105);
  // 在高级堆叠位前插入发现字段。该弩无堆叠量，末位写零。
  const start = item.advBit!;
  const recipient = start + 16 + (compact ? 0 : 36);
  const raw = new Uint8Array(Math.ceil((recipient + 64 + 1) / 8));
  raw.set(item.raw);
  writeBitsAt(raw, 28, 2, compact ? 3 : 1);
  writeBitsAt(raw, start, 16, 1234);
  if (!compact) {
    writeBitsAt(raw, start + 16, 32, 42);
    writeBitsAt(raw, start + 48, 4, 1);
  }
  writeBitsAt(raw, recipient, 16, 777);
  const bytes = concatBytes([raw, ...item.sockets.map(itemBytes)]);
  const data = vault(entry(1, 199, bytes));
  const parsed = parseSwvault(data, 105);
  expect(parsed.byKey.get('1:199')?.item.chronicle).toEqual({
    id: 1234, recipients: 1, timestamp: compact ? undefined : 42,
  });
  expect(serializeSwvault(parsed)).toEqual(data);
});
