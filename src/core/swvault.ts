import { u16 } from './bits';
import { chronicleRow, chronicleRowForItem, type ChronicleRow } from './chronicleCatalog';
import { itemBytes, parseItemBytes, type D2Item } from './item';

export type SwvaultErrorCode =
  | 'SAVE_VERSION' | 'SHORT_HEADER' | 'MAGIC' | 'VERSION' | 'COUNT'
  | 'SHORT_ENTRY' | 'KIND' | 'RESERVED' | 'UNKNOWN_ROW' | 'DUPLICATE'
  | 'LENGTH' | 'SHORT_PAYLOAD' | 'ITEM' | 'MISMATCH' | 'ROUND_TRIP' | 'TRAILING';

export class SwvaultError extends Error {
  constructor(
    readonly code: SwvaultErrorCode,
    readonly offset: number,
    readonly entryIndex?: number,
  ) {
    super(`SWVT ${code} @${offset}`);
    this.name = 'SwvaultError';
  }
}

export interface SwvaultEntry extends ChronicleRow {
  readonly offset: number;
  readonly bytes: Uint8Array;
  readonly item: D2Item;
}

export interface Swvault {
  readonly version: 1;
  readonly saveVersion: number;
  readonly entries: readonly SwvaultEntry[];
  readonly byKey: ReadonlyMap<string, SwvaultEntry>;
  readonly originalBytes: () => Uint8Array;
}

function validSockets(item: D2Item): boolean {
  return item.filledSockets <= item.socketCount && item.sockets.every(validSockets);
}

/** 版本由外部关联档提供。任一条失败即抛错，不暴露前缀，也不尝试其它版本。 */
export function parseSwvault(data: Uint8Array, saveVersion: number): Swvault {
  if (!Number.isInteger(saveVersion) || saveVersion < 97 || saveVersion > 105) {
    throw new SwvaultError('SAVE_VERSION', 0);
  }
  if (data.length < 8) throw new SwvaultError('SHORT_HEADER', data.length);
  if (u16(data, 0) !== 0x5753 || u16(data, 2) !== 0x5456) throw new SwvaultError('MAGIC', 0);
  if (u16(data, 4) !== 1) throw new SwvaultError('VERSION', 4);
  const count = u16(data, 6);
  if (count > 1024) throw new SwvaultError('COUNT', 6);

  const byKey = new Map<string, SwvaultEntry>();
  let pos = 8;
  for (let i = 0; i < count; i++) {
    if (data.length - pos < 6) throw new SwvaultError('SHORT_ENTRY', data.length, i);
    const kind = data[pos];
    if (kind > 1) throw new SwvaultError('KIND', pos, i);
    if (data[pos + 1] !== 0) throw new SwvaultError('RESERVED', pos + 1, i);
    const row = chronicleRow(kind, u16(data, pos + 2));
    if (!row) throw new SwvaultError('UNKNOWN_ROW', pos + 2, i);
    if (byKey.has(row.key)) throw new SwvaultError('DUPLICATE', pos, i);
    const length = u16(data, pos + 4);
    if (length < 1 || length > 1024) throw new SwvaultError('LENGTH', pos + 4, i);
    const start = pos + 6;
    const end = start + length;
    if (end > data.length) throw new SwvaultError('SHORT_PAYLOAD', data.length, i);

    const bytes = new Uint8Array(data.subarray(start, end));
    let item: D2Item;
    try {
      item = parseItemBytes(bytes, saveVersion);
    } catch {
      throw new SwvaultError('ITEM', start, i);
    }
    if (!validSockets(item)) throw new SwvaultError('ITEM', start, i);
    if (chronicleRowForItem(item)?.key !== row.key) throw new SwvaultError('MISMATCH', start, i);
    const encoded = itemBytes(item);
    if (encoded.length !== length || encoded.some((b, j) => b !== bytes[j])) {
      throw new SwvaultError('ROUND_TRIP', start, i);
    }
    byKey.set(row.key, { ...row, offset: pos, bytes, item });
    pos = end;
  }
  if (pos !== data.length) throw new SwvaultError('TRAILING', pos);
  const original = new Uint8Array(data);
  return { version: 1, saveVersion, entries: [...byKey.values()], byKey, originalBytes: () => original.slice() };
}

/** 只读快照往返。外部修改解析视图不会改变原件，也不会被保存。 */
export function serializeSwvault(vault: Swvault): Uint8Array {
  return vault.originalBytes();
}
