import { describe, expect, test } from 'vitest';
import { actWaypointProgress, withActWaypoints } from '../src/core/waypoints';

// Minimal character: reuse pet-gallery style fixture via real parse of a
// hand-built save is heavy; instead test against a synthetic head through
// the public API shape.
function fakeCh(bits: number[][]) {
  const head = new Uint8Array(16 + 387 + 298 + 80 + 64);
  const off = 16 + 387 + 298;
  head[off] = 0x57; head[off + 1] = 0x53;
  bits.forEach((bytes, d) => {
    head[off + 8 + d * 24] = 2; head[off + 8 + d * 24 + 1] = 1;
    bytes.forEach((b, i) => { head[off + 8 + d * 24 + 2 + i] = b; });
  });
  return { version: 105, head } as never;
}

describe('waypoints', () => {
  test('act3 progress and lighting, other acts untouched', () => {
    const ch = fakeCh([[0xff, 0x01], [0x01], [0xff, 0xef, 0xef, 0x1f]]);
    expect(actWaypointProgress(ch, 3)).toEqual({ lit: 8, total: 27 });
    const lit = withActWaypoints(ch, 3);
    expect(actWaypointProgress(lit, 3)).toEqual({ lit: 27, total: 27 });
    expect(actWaypointProgress(lit, 1).lit).toBe(actWaypointProgress(ch, 1).lit);
    expect(actWaypointProgress(lit, 4).lit).toBe(actWaypointProgress(ch, 4).lit);
  });
});
