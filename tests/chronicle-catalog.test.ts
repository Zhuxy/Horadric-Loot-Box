import { expect, it } from 'vitest';
import { chronicleRow, chronicleRowForItem } from '../src/core/chronicleCatalog';
import { ItemFlag, Quality } from '../src/core/item';

it('按品质表分开同号的暗金和套装件，保留零号及非统计行', () => {
  expect(chronicleRow(1, 0)).toMatchObject({ key: '1:0', code: 'hax' });
  expect(chronicleRow(0, 0)).toMatchObject({ key: '0:0', code: 'lrg' });
  expect(chronicleRow(1, 29)?.code).toBe('crs');
  expect(chronicleRow(0, 127)?.code).toBe('hgl');
  for (const id of [-1, 0.5, 295, 4095, 65535]) expect(chronicleRow(1, id)).toBeUndefined();
  expect(chronicleRow(2, 0)).toBeUndefined();
});

it('忽略发现标志、无形和属性，拒绝错误或含糊的品质表映射', () => {
  const piece = { quality: Quality.Set, setId: 82, code: 'xar' };
  const variant = { ...piece, flags: ItemFlag.Chronicle, chronicle: { id: 3 }, ethereal: true, defense: 999 };
  expect(chronicleRowForItem(piece)?.key).toBe('0:82');
  expect(chronicleRowForItem(variant)).toEqual(chronicleRowForItem(piece));
  expect(chronicleRowForItem({ quality: Quality.Unique, uniqueId: 222, code: 'xar' })?.key).toBe('1:222');
  for (const change of [{ code: 'amu' }, { quality: Quality.Unique }, { quality: Quality.Rare },
    { uniqueId: 222 }, { setId: undefined }, { setId: 65535 }]) {
    expect(chronicleRowForItem({ ...piece, ...change })).toBeUndefined();
  }
});
