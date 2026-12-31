import { describe, it, expect } from 'vitest';
import { extractPolygons } from './extractPolygons';

/** Probability-map dimensions used by every case below. */
const MAP_W = 64;
const MAP_H = 64;

/**
 * Builds a probability map with a single solid rectangle of a uniform confidence value.
 *
 * @param x - Rectangle left edge.
 * @param y - Rectangle top edge.
 * @param w - Rectangle width in pixels.
 * @param h - Rectangle height in pixels.
 * @param prob - Probability assigned to every pixel inside the rectangle.
 * @returns A MAP_W x MAP_H probability map, zero everywhere outside the rectangle.
 */
function makeBlobMap(x: number, y: number, w: number, h: number, prob: number): Float32Array {
  const map = new Float32Array(MAP_W * MAP_H);
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      map[yy * MAP_W + xx] = prob;
    }
  }
  return map;
}

/**
 * Builds a probability map with a single rotated solid rectangle of uniform confidence.
 *
 * @param mapW - Map width in pixels.
 * @param mapH - Map height in pixels.
 * @param cx - Rectangle center x.
 * @param cy - Rectangle center y.
 * @param halfW - Half-extent along the rotated u axis.
 * @param halfH - Half-extent along the rotated v axis.
 * @param angleDeg - Rotation in degrees.
 * @param prob - Probability assigned to every pixel inside the rectangle.
 * @returns A mapW x mapH probability map, zero everywhere outside the rectangle.
 */
function makeRotatedBlobMap(
  mapW: number,
  mapH: number,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  angleDeg: number,
  prob: number,
): Float32Array {
  const map = new Float32Array(mapW * mapH);
  const cos = Math.cos((angleDeg * Math.PI) / 180);
  const sin = Math.sin((angleDeg * Math.PI) / 180);
  for (let y = 0; y < mapH; y++) {
    for (let x = 0; x < mapW; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const u = dx * cos + dy * sin;
      const v = -dx * sin + dy * cos;
      if (Math.abs(u) <= halfW && Math.abs(v) <= halfH) {
        map[y * mapW + x] = prob;
      }
    }
  }
  return map;
}

describe('extractPolygons DBPostProcess gates', () => {
  it('keeps a solid high-confidence blob and reports its box_score', () => {
    const map = makeBlobMap(20, 20, 20, 12, 0.95);
    const found = extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0);

    expect(found).toHaveLength(1);
    expect(found[0].points).toHaveLength(4);
    // Every pixel in the blob carries 0.95, so the mean must be 0.95.
    expect(found[0].score).toBeCloseTo(0.95, 5);
  });

  it('rejects a blob whose mean probability falls below box_threshold', () => {
    // 0.4 clears the 0.3 binarization threshold but not the 0.7 box_threshold gate.
    const map = makeBlobMap(20, 20, 20, 12, 0.4);
    const found = extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0);

    expect(found).toHaveLength(0);
  });

  it('rejects a hairline sliver thinner than min_size', () => {
    // 40x2 bar: plenty of pixels and high confidence, but a 2px short side.
    const map = makeBlobMap(10, 30, 40, 2, 0.95);
    const found = extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0);

    expect(found).toHaveLength(0);
  });

  it('rescales accepted boxes from model space into original image coordinates', () => {
    const map = makeBlobMap(20, 20, 20, 12, 0.95);
    // Original image is 2x the probability map on both axes.
    const found = extractPolygons(map, MAP_W, MAP_H, MAP_W * 2, MAP_H * 2, 0.3, 2.0);

    expect(found).toHaveLength(1);
    const xs = found[0].points.map(p => p.x);
    const ys = found[0].points.map(p => p.y);
    // The blob spans x 20..40 in model space; unclip expands it, and the 2x rescale
    // must push the box past the un-rescaled extents on both axes.
    expect(Math.max(...xs)).toBeGreaterThan(40 * 2 - 1);
    expect(Math.max(...ys)).toBeGreaterThan(32 * 2 - 1);
  });

  it('returns nothing when the map contains no pixels above the binarization threshold', () => {
    const found = extractPolygons(new Float32Array(MAP_W * MAP_H), MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0);
    expect(found).toEqual([]);
  });
});

describe('extractPolygons corner ordering', () => {
  it('returns corners as [topLeft, topRight, bottomRight, bottomLeft]', () => {
    // Regression guard for the ordering lost in b1927b2. PaddleOcrEngine.cropAndWarp derives
    // the crop rotation from the first edge (p0 -> p1), so a rotating-calipers order that
    // starts on the short side rotates the crop 90 degrees and the recogniser reads sideways.
    const map = makeBlobMap(20, 20, 24, 10, 0.95);
    const found = extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0);

    expect(found).toHaveLength(1);
    const [tl, tr, br, bl] = found[0].points;

    // Top pair above bottom pair, left pair left of right pair.
    expect(tl.y).toBeLessThan(bl.y);
    expect(tr.y).toBeLessThan(br.y);
    expect(tl.x).toBeLessThan(tr.x);
    expect(bl.x).toBeLessThan(br.x);

    // p0 -> p1 must run along the wide axis, which is what makes cropAndWarp's angle correct.
    const firstEdge = Math.hypot(tr.x - tl.x, tr.y - tl.y);
    const secondEdge = Math.hypot(br.x - tr.x, br.y - tr.y);
    expect(firstEdge).toBeGreaterThan(secondEdge);
  });

  it('maps model coordinates back through resizeRatio instead of the padded tensor fallback', () => {
    const map = makeBlobMap(20, 20, 24, 10, 0.95);
    const withRatio = extractPolygons(map, MAP_W, MAP_H, 256, 256, 0.3, 2.0, 0.5);
    const withoutRatio = extractPolygons(map, MAP_W, MAP_H, 256, 256, 0.3, 2.0);

    expect(withRatio).toHaveLength(1);
    const maxXRatio = Math.max(...withRatio[0].points.map(p => p.x));
    const maxXFallback = Math.max(...withoutRatio[0].points.map(p => p.x));
    expect(maxXRatio).toBeGreaterThan(40);
    expect(maxXRatio).toBeLessThan(maxXFallback * 0.6);
  });

  it('accepts a vertical column at the relaxed 0.35 threshold only when it is long and narrow enough', () => {
    const map = makeBlobMap(20, 10, 6, 40, 0.4);
    expect(extractPolygons(map, MAP_W, MAP_H, 256, 256, 0.3, 2.0)).toHaveLength(1);
    expect(extractPolygons(map, MAP_W, MAP_H, 64, 64, 0.3, 2.0)).toHaveLength(0);
    const belowRelaxed = makeBlobMap(20, 10, 6, 40, 0.34);
    expect(extractPolygons(belowRelaxed, MAP_W, MAP_H, 256, 256, 0.3, 2.0)).toHaveLength(0);
    const squat = makeBlobMap(20, 10, 30, 25, 0.4);
    expect(extractPolygons(squat, MAP_W, MAP_H, 256, 256, 0.3, 2.0)).toHaveLength(0);
  });

  it('rejects blobs below 15 pixels and accepts exactly 15 pixels', () => {
    const fifteen = makeBlobMap(20, 20, 4, 4, 0.95);
    fifteen[20 * MAP_W + 20] = 0;
    expect(extractPolygons(fifteen, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0)).toHaveLength(1);

    const fourteen = makeBlobMap(20, 20, 4, 4, 0.95);
    fourteen[20 * MAP_W + 20] = 0;
    fourteen[20 * MAP_W + 21] = 0;
    expect(extractPolygons(fourteen, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0)).toHaveLength(0);
  });

  it('rejects a blob whose post-unclip short side is below 5px', () => {
    const map = makeBlobMap(20, 20, 4, 5, 0.95);
    expect(extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 0.1)).toHaveLength(0);
    expect(extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0)).toHaveLength(1);
  });

  it('treats pixels exactly at the binarization threshold as text', () => {
    const atThreshold = makeBlobMap(20, 20, 20, 12, 0.5);
    expect(extractPolygons(atThreshold, MAP_W, MAP_H, MAP_W, MAP_H, 0.5, 2.0)).toHaveLength(1);
    const belowThreshold = makeBlobMap(20, 20, 20, 12, 0.49);
    expect(extractPolygons(belowThreshold, MAP_W, MAP_H, MAP_W, MAP_H, 0.5, 2.0)).toHaveLength(0);
  });

  it('expands the box further as unclipRatio increases', () => {
    const map = makeBlobMap(20, 20, 20, 12, 0.95);
    const small = extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 1.5);
    const large = extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 3.0);
    const width = (polygon: typeof small[number]) => {
      const xs = polygon.points.map(p => p.x);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(width(large[0])).toBeGreaterThan(width(small[0]));
  });

  it('clamps rescaled points to the original image bounds', () => {
    const map = makeBlobMap(50, 50, 12, 10, 0.95);
    const found = extractPolygons(map, MAP_W, MAP_H, 64, 64, 0.3, 2.0, 0.25);
    expect(found).toHaveLength(1);
    for (const point of found[0].points) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(64);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(64);
    }
    expect(Math.max(...found[0].points.map(p => p.x))).toBe(64);
  });

  it('averages background pixels between strokes inside the filled min-rect', () => {
    const map = makeBlobMap(20, 20, 20, 12, 0.95);
    for (let y = 23; y < 29; y++) {
      for (let x = 25; x < 35; x++) map[y * MAP_W + x] = 0;
    }
    const found = extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0);
    expect(found).toHaveLength(1);
    expect(found[0].score).toBeGreaterThan(0.6);
    expect(found[0].score).toBeLessThan(0.8);
  });
});

describe('extractPolygons edge-clamped box scoring', () => {
  it.each([
    ['bottom', 30, 62],
    ['right', 62, 30],
    ['bottom-right', 61, 61],
  ])('rejects a low-confidence rotated blob touching the %s map edge', (_edge, cx, cy) => {
    // Before clamping the AABB upper bound, an edge-touching min-box read past the map:
    // the bottom edge produced NaN and `NaN < threshold` let the blob through.
    const map = makeRotatedBlobMap(MAP_W, MAP_H, cx, cy, 5, 4, 45, 0.4);
    expect(extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0)).toHaveLength(0);
  });

  it('keeps a high-confidence rotated blob touching the bottom-right edge with a finite score', () => {
    const map = makeRotatedBlobMap(MAP_W, MAP_H, 57, 57, 8, 4, 45, 0.9);
    const found = extractPolygons(map, MAP_W, MAP_H, MAP_W, MAP_H, 0.3, 2.0);
    expect(found).toHaveLength(1);
    expect(Number.isFinite(found[0].score)).toBe(true);
    expect(found[0].score).toBeGreaterThan(0.5);
    expect(found[0].score).toBeLessThanOrEqual(0.9 + 1e-6);
  });

  it('clamps a rotated blob touching the bottom edge of a right-padded detection map', () => {
    // A 64x64 image padded to width 96 (multiple of 32) occupies the top-left corner; the
    // image's bottom edge is the map's bottom edge, so a blob there still hits the clamp.
    const paddedWidth = 96;
    const padded = new Float32Array(paddedWidth * MAP_H);
    const image = makeRotatedBlobMap(MAP_W, MAP_H, 30, 62, 5, 4, 45, 0.4);
    for (let y = 0; y < MAP_H; y++) {
      for (let x = 0; x < MAP_W; x++) padded[y * paddedWidth + x] = image[y * MAP_W + x];
    }
    expect(extractPolygons(padded, paddedWidth, MAP_H, MAP_W, MAP_H, 0.3, 2.0)).toHaveLength(0);

    const highConfidence = makeRotatedBlobMap(MAP_W, MAP_H, 57, 57, 8, 4, 45, 0.9);
    const paddedHigh = new Float32Array(paddedWidth * MAP_H);
    for (let y = 0; y < MAP_H; y++) {
      for (let x = 0; x < MAP_W; x++) paddedHigh[y * paddedWidth + x] = highConfidence[y * MAP_W + x];
    }
    const found = extractPolygons(paddedHigh, paddedWidth, MAP_H, MAP_W, MAP_H, 0.3, 2.0);
    expect(found).toHaveLength(1);
    expect(Number.isFinite(found[0].score)).toBe(true);
  });
});
