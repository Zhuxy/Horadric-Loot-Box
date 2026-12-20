import type { D2Character } from './d2s';

// Waypoint section: 'WS' + 6 bytes, then 24 bytes per difficulty:
// [02 01 <waypoint bits...>]. Bits in act order: Act1 9, Act2 9, Act3 9,
// Act4 3, Act5 9 (39 total), LSB first.
const ACT_START = [0, 9, 18, 27, 30];
const ACT_COUNT = [9, 9, 9, 3, 9];

function sectionOffset(ch: D2Character): number {
  const charSize = ch.version >= 104 ? 387 : 319;
  const off = 16 + charSize + 298;
  if (ch.head[off] !== 0x57 || ch.head[off + 1] !== 0x53) throw new Error('Waypoint section (WS) not found');
  return off;
}

function bitAt(head: Uint8Array, off: number, difficulty: number, bit: number): boolean {
  const byte = head[off + 8 + difficulty * 24 + 2 + (bit >> 3)];
  return (byte & (1 << (bit & 7))) !== 0;
}

/** Lit/total Act waypoints summed over all three difficulties. */
export function actWaypointProgress(ch: D2Character, act: number): { lit: number; total: number } {
  const off = sectionOffset(ch);
  let lit = 0;
  for (let d = 0; d < 3; d++)
    for (let i = 0; i < ACT_COUNT[act - 1]; i++)
      if (bitAt(ch.head, off, d, ACT_START[act - 1] + i)) lit++;
  return { lit, total: ACT_COUNT[act - 1] * 3 };
}

/** Copy of the character with every waypoint of `act` lit on all difficulties. */
export function withActWaypoints(ch: D2Character, act: number): D2Character {
  const off = sectionOffset(ch);
  const head = ch.head.slice();
  for (let d = 0; d < 3; d++)
    for (let i = 0; i < ACT_COUNT[act - 1]; i++) {
      const bit = ACT_START[act - 1] + i;
      head[off + 8 + d * 24 + 2 + (bit >> 3)] |= 1 << (bit & 7);
    }
  return { ...ch, head };
}

export const WAYPOINT_NAMES: string[][] = [
  ['罗格营地', '冰冷之原', '石块旷野', '黑暗森林', '黑色荒地', '外侧回廊', '监牢第一层', '内侧回廊', '地下墓穴第二层'],
  ['鲁·高因', '下水道第二层', '干燥的高地', '死亡之殿第二层', '遥远的绿洲', '遗失的城市', '皇宫地窖第一层', '神秘庇难所', '术士的峡谷'],
  ['库拉斯特海港', '蜘蛛森林', '庞大湿地', '剥皮丛林', '库拉斯特下层', '库拉斯特商场', '库拉斯特上层', '崔凡克', '憎恨的囚牢第二层'],
  ['群魔堡垒', '神罚之城', '火焰之河'],
  ['哈洛加斯', '冰冻高地', '亚瑞特高原', '水晶通道', '冰川之径', '痛苦之厅', '冰冻苔原', '远古之路', '世界之石要塞第二层'],
];

export function waypointLit(ch: D2Character, act: number, index: number, difficulty: number): boolean {
  return bitAt(ch.head, sectionOffset(ch), difficulty, ACT_START[act - 1] + index);
}

/** Copy with one waypoint set lit or unlit. */
export function withWaypoint(ch: D2Character, act: number, index: number, difficulty: number, lit = true): D2Character {
  const off = sectionOffset(ch);
  const head = ch.head.slice();
  const bit = ACT_START[act - 1] + index;
  const byte = off + 8 + difficulty * 24 + 2 + (bit >> 3);
  head[byte] = lit ? head[byte] | (1 << (bit & 7)) : head[byte] & ~(1 << (bit & 7));
  return { ...ch, head };
}
