import { describe, expect, it } from 'vitest';
import { smoothCorners } from './smoothCorners';

const points = (path: string) => path.match(/-?[\d.]+ -?[\d.]+/g)!.map((pair) => pair.split(' ').map(Number));

describe('smooth corners', () => {
  it('stays inside the box and is the same from every side', () => {
    const outline = points(smoothCorners(400, 300, 32));
    const keys = new Set(outline.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`));
    for (const [x, y] of outline) {
      expect(x >= 0 && x <= 400 && y >= 0 && y <= 300).toBe(true);
      expect(keys).toContain(`${(400 - x).toFixed(1)},${y.toFixed(1)}`);
      expect(keys).toContain(`${x.toFixed(1)},${(300 - y).toFixed(1)}`);
    }
  });

  it('shrinks the radius for a box too small to hold it', () => {
    for (const [x, y] of points(smoothCorners(40, 20, 32))) expect(x >= 0 && x <= 40 && y >= 0 && y <= 20).toBe(true);
  });
});
