import { describe, it, expect } from 'vitest';
import {
  traceMaskBoundary,
  extractMaskContour
} from './maskContourExtractor';

describe('maskContourExtractor', () => {
  it('traces the outer boundary of a solid rectangle mask', () => {
    const w = 20;
    const h = 20;
    const mask = new Uint8Array(w * h);
    // Fill a 10x10 rect from (5,5) to (14,14)
    for (let y = 5; y <= 14; y++) {
      for (let x = 5; x <= 14; x++) {
        mask[y * w + x] = 1;
      }
    }

    const boundary = traceMaskBoundary(mask, w, h);
    expect(boundary).not.toBeNull();
    expect(boundary!.length).toBeGreaterThanOrEqual(10);

    // Bounding box of boundary must match the filled rect
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of boundary!) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    expect(minX).toBe(5);
    expect(maxX).toBe(14);
    expect(minY).toBe(5);
    expect(maxY).toBe(14);
  });

  it('simplifies a dense boundary with Douglas-Peucker into corners', () => {
    const w = 30;
    const h = 30;
    const mask = new Uint8Array(w * h);
    for (let y = 5; y <= 25; y++) {
      for (let x = 5; x <= 25; x++) {
        mask[y * w + x] = 1;
      }
    }

    const contour = extractMaskContour(mask, w, h, 100, 200, 1.0, 1.0);
    expect(contour).not.toBeNull();
    expect(contour!.length).toBeGreaterThanOrEqual(4);
    expect(contour!.length).toBeLessThanOrEqual(12);

    // Transformed coordinates should offset by (100, 200)
    expect(contour![0].x).toBeGreaterThanOrEqual(105);
    expect(contour![0].y).toBeGreaterThanOrEqual(205);
  });

  it('extracts contour for an hourglass shape with reflex waists', () => {
    const w = 40;
    const h = 40;
    const mask = new Uint8Array(w * h);
    // Top lobe: 20x15
    for (let y = 2; y <= 16; y++) {
      for (let x = 10; x <= 30; x++) {
        mask[y * w + x] = 1;
      }
    }
    // Narrow waist at y=17..22: width 6 (x=17..23)
    for (let y = 17; y <= 22; y++) {
      for (let x = 17; x <= 23; x++) {
        mask[y * w + x] = 1;
      }
    }
    // Bottom lobe: 20x15
    for (let y = 23; y <= 37; y++) {
      for (let x = 10; x <= 30; x++) {
        mask[y * w + x] = 1;
      }
    }

    const contour = extractMaskContour(mask, w, h, 0, 0, 1.0, 1.0);
    expect(contour).not.toBeNull();
    expect(contour!.length).toBeGreaterThanOrEqual(6);

    // Verify waist indentation exists in contour strictly inside the neck
    const waistPoints = contour!.filter(p => p.y >= 17 && p.y <= 22);
    expect(waistPoints.length).toBeGreaterThan(0);
    const minWaistX = Math.min(...waistPoints.map(p => p.x));
    const maxWaistX = Math.max(...waistPoints.map(p => p.x));
    expect(minWaistX).toBeGreaterThanOrEqual(16);
    expect(maxWaistX).toBeLessThanOrEqual(24);
  });

  it('preserves curved oval contour without collapsing into a triangle', () => {
    const w = 100;
    const h = 200;
    const mask = new Uint8Array(w * h);
    // Draw vertical oval centered at (50, 100) with rx = 35, ry = 80
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (((x - 50) / 35) ** 2 + ((y - 100) / 80) ** 2 <= 1.0) {
          mask[y * w + x] = 1;
        }
      }
    }

    const contour = extractMaskContour(mask, w, h, 0, 0, 1.0, 1.0);
    expect(contour).not.toBeNull();
    // A smooth oval must retain at least 12 vertices (not collapsed to 3-5 triangular chords)
    expect(contour!.length).toBeGreaterThanOrEqual(12);

    // Verify vertices exist across all 4 quadrants (top, right, bottom, left)
    const rightPoints = contour!.filter(p => p.x >= 75);
    const leftPoints = contour!.filter(p => p.x <= 25);
    const topPoints = contour!.filter(p => p.y <= 35);
    const bottomPoints = contour!.filter(p => p.y >= 165);

    expect(rightPoints.length).toBeGreaterThanOrEqual(2);
    expect(leftPoints.length).toBeGreaterThanOrEqual(2);
    expect(topPoints.length).toBeGreaterThanOrEqual(2);
    expect(bottomPoints.length).toBeGreaterThanOrEqual(2);
  });
});

/** Fills an inclusive rectangle of foreground pixels in a mask. */
function fillRect(mask: Uint8Array, width: number, x0: number, y0: number, x1: number, y1: number, value = 1): void {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      mask[y * width + x] = value;
    }
  }
}

/** Bounding box of a contour. */
function bounds(points: Array<{ x: number; y: number }>) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

describe('traceMaskBoundary edge cases', () => {
  it.each([
    { name: 'zero width', mask: new Uint8Array(0), width: 0, height: 5 },
    { name: 'zero height', mask: new Uint8Array(0), width: 5, height: 0 },
    { name: 'negative width', mask: new Uint8Array(10), width: -1, height: 5 },
    { name: 'short mask array', mask: new Uint8Array(10), width: 5, height: 5 },
  ])('returns null for $name', ({ mask, width, height }) => {
    expect(traceMaskBoundary(mask, width, height)).toBeNull();
  });

  it('returns null for an empty mask', () => {
    expect(traceMaskBoundary(new Uint8Array(25), 5, 5)).toBeNull();
  });

  it('returns null for a single foreground pixel', () => {
    const mask = new Uint8Array(25);
    mask[2 * 5 + 2] = 1;
    expect(traceMaskBoundary(mask, 5, 5)).toBeNull();
  });

  it('traces a mask that touches the image edges', () => {
    const mask = new Uint8Array(25);
    fillRect(mask, 5, 0, 0, 4, 4);
    const boundary = traceMaskBoundary(mask, 5, 5)!;
    expect(bounds(boundary)).toEqual({ minX: 0, maxX: 4, minY: 0, maxY: 4 });
    const corner = new Uint8Array(25);
    fillRect(corner, 5, 2, 2, 4, 4);
    expect(bounds(traceMaskBoundary(corner, 5, 5)!)).toEqual({ minX: 2, maxX: 4, minY: 2, maxY: 4 });
  });

  it('traces the first blob by default and the seeded blob when a seed is given', () => {
    const mask = new Uint8Array(100);
    fillRect(mask, 10, 1, 1, 3, 3);
    fillRect(mask, 10, 6, 6, 8, 8);
    expect(bounds(traceMaskBoundary(mask, 10, 10)!)).toEqual({ minX: 1, maxX: 3, minY: 1, maxY: 3 });
    expect(bounds(traceMaskBoundary(mask, 10, 10, 7, 7)!)).toEqual({ minX: 6, maxX: 8, minY: 6, maxY: 8 });
  });

  it('clamps out-of-range seeds before the spiral search', () => {
    const mask = new Uint8Array(100);
    fillRect(mask, 10, 6, 6, 8, 8);
    expect(bounds(traceMaskBoundary(mask, 10, 10, 100, 100)!)).toEqual({ minX: 6, maxX: 8, minY: 6, maxY: 8 });
    expect(bounds(traceMaskBoundary(mask, 10, 10, -50, -50)!)).toEqual({ minX: 6, maxX: 8, minY: 6, maxY: 8 });
  });
});

describe('extractMaskContour edge cases', () => {
  it('returns null for an empty mask', () => {
    expect(extractMaskContour(new Uint8Array(0), 0, 0, 0, 0, 1, 1)).toBeNull();
    expect(extractMaskContour(new Uint8Array(100), 10, 10, 0, 0, 1, 1)).toBeNull();
  });

  it('inverse-scales coordinates by scaleX and scaleY', () => {
    const mask = new Uint8Array(400);
    fillRect(mask, 20, 5, 5, 14, 14);
    const contour = extractMaskContour(mask, 20, 20, 0, 0, 2, 4)!;
    expect(bounds(contour)).toEqual({ minX: 3, maxX: 7, minY: 1, maxY: 4 });
  });

  it('treats non-positive scales as identity', () => {
    const mask = new Uint8Array(400);
    fillRect(mask, 20, 5, 5, 14, 14);
    const contour = extractMaskContour(mask, 20, 20, 0, 0, 0, -1)!;
    expect(bounds(contour)).toEqual({ minX: 5, maxX: 14, minY: 5, maxY: 14 });
  });

  it('applies negative minX and minY offsets', () => {
    const mask = new Uint8Array(400);
    fillRect(mask, 20, 5, 5, 14, 14);
    const contour = extractMaskContour(mask, 20, 20, -10, -20, 1, 1)!;
    expect(bounds(contour)).toEqual({ minX: -5, maxX: 4, minY: -15, maxY: -6 });
  });

  it('ignores an interior hole and traces only the outer boundary', () => {
    const mask = new Uint8Array(400);
    fillRect(mask, 20, 4, 4, 15, 15);
    fillRect(mask, 20, 8, 8, 11, 11, 0);
    const contour = extractMaskContour(mask, 20, 20, 0, 0, 1, 1)!;
    expect(bounds(contour)).toEqual({ minX: 4, maxX: 15, minY: 4, maxY: 15 });
    expect(contour.length).toBeLessThanOrEqual(12);
    expect(contour.some((p) => p.x >= 8 && p.x <= 11 && p.y >= 8 && p.y <= 11)).toBe(false);
  });

  it('clamps simplification tolerance between 0.6 and 1.5 pixels', () => {
    const buildWedge = (size: number) => {
      const mask = new Uint8Array(size * size);
      for (let x = 0; x <= 18; x++) {
        for (let y = 0; y <= Math.floor(x / 3); y++) {
          mask[y * size + x] = 1;
        }
      }
      return mask;
    };
    const small = extractMaskContour(buildWedge(20), 20, 20, 0, 0, 1, 1)!;
    const large = extractMaskContour(buildWedge(1000), 1000, 1000, 0, 0, 1, 1)!;
    expect(small.length).toBeGreaterThan(large.length);
  });
});
