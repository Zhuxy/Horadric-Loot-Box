import { GD } from './gamedata';
import { Quality, type D2Item } from './item';

export type ChronicleKind = 0 | 1;

export interface ChronicleRow {
  readonly kind: ChronicleKind;
  readonly tableId: number;
  readonly key: string;
  readonly code: string;
  readonly name: string;
}

/** 直接查品质表的 *ID。收藏统计的 noChronicle 不影响行定位。 */
export function chronicleRow(kind: number, tableId: number): ChronicleRow | undefined {
  if (kind !== 0 && kind !== 1) return;
  if (!Number.isInteger(tableId) || tableId < 0 || tableId > 0xfff) return;
  const row = kind === 1 ? GD.uniques[tableId] : GD.setItems[tableId];
  if (!row?.code || !GD.items[row.code] || ('disabled' in row && row.disabled)) return;
  return { kind, tableId, key: `${kind}:${tableId}`, code: row.code, name: row.name };
}

/** 只接受品质、件 ID 和底材完全吻合的实例，不猜测升级底材。 */
export function chronicleRowForItem(item: Pick<D2Item, 'quality' | 'uniqueId' | 'setId' | 'code'>): ChronicleRow | undefined {
  const { quality, uniqueId, setId, code } = item;
  let row: ChronicleRow | undefined;
  if (quality === Quality.Unique && uniqueId !== undefined && setId === undefined) {
    row = chronicleRow(1, uniqueId);
  } else if (quality === Quality.Set && setId !== undefined && uniqueId === undefined) {
    row = chronicleRow(0, setId);
  }
  return row?.code === code ? row : undefined;
}
