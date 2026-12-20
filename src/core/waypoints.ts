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
