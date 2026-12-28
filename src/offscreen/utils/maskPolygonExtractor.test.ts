import { describe, it, expect } from 'vitest';
import { extractMaskPolygons } from './maskPolygonExtractor';

describe('extractMaskPolygons', () => {
  it('returns empty array when mask image is completely transparent', () => {
    const width = 50;
    const height = 50;
    const data = new Uint8ClampedArray(width * height * 4); // all zeros
    const imgData = { width, height, data } as unknown as ImageData;

    const polygons = extractMaskPolygons(imgData);
    expect(polygons).toEqual([]);
  });

  it('ignores tiny sub-threshold specks below MIN_MASK_BLOB_PIXELS', () => {
    const width = 20;
    const height = 20;
    const data = new Uint8ClampedArray(width * height * 4);
    // Draw 2 isolated pixels
    data[(5 * width + 5) * 4 + 3] = 255;
    data[(5 * width + 6) * 4 + 3] = 255;
    const imgData = { width, height, data } as unknown as ImageData;

    const polygons = extractMaskPolygons(imgData);
    expect(polygons).toEqual([]);
  });

  it('extracts padded 4-point bounding polygon for a drawn stroke blob', () => {
    const width = 100;
    const height = 100;
    const data = new Uint8ClampedArray(width * height * 4);

    // Draw a 10x10 block from (20, 30) to (29, 39)
    for (let y = 30; y < 40; y++) {
      for (let x = 20; x < 30; x++) {
        data[(y * width + x) * 4 + 3] = 255;
      }
    }
    const imgData = { width, height, data } as unknown as ImageData;

    const polygons = extractMaskPolygons(imgData);
    expect(polygons.length).toBe(1);

    const poly = polygons[0];
    expect(poly.length).toBe(4);
    // Bounds: x in [20, 29] -> padded by 2 -> [18, 32]
    // y in [30, 39] -> padded by 2 -> [28, 42]
    expect(poly[0]).toEqual({ x: 18, y: 28 });
    expect(poly[1]).toEqual({ x: 32, y: 28 });
    expect(poly[2]).toEqual({ x: 32, y: 42 });
    expect(poly[3]).toEqual({ x: 18, y: 42 });
  });

  it('extracts multiple separate polygons for disconnected strokes', () => {
    const width = 100;
    const height = 100;
    const data = new Uint8ClampedArray(width * height * 4);

    // Stroke 1: (10, 10) to (15, 15)
    for (let y = 10; y <= 15; y++) {
      for (let x = 10; x <= 15; x++) {
        data[(y * width + x) * 4 + 3] = 255;
      }
    }

    // Stroke 2: (60, 60) to (65, 65)
    for (let y = 60; y <= 65; y++) {
      for (let x = 60; x <= 65; x++) {
        data[(y * width + x) * 4 + 3] = 255;
      }
    }

    const imgData = { width, height, data } as unknown as ImageData;
    const polygons = extractMaskPolygons(imgData);
    expect(polygons.length).toBe(2);
  });

  it('keeps a blob of exactly four pixels and drops a three-pixel blob', () => {
    const width = 20;
    const height = 20;
    const make = (pixels: Array<[number, number]>) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (const [x, y] of pixels) data[(y * width + x) * 4 + 3] = 255;
      return extractMaskPolygons({ width, height, data } as unknown as ImageData);
    };
    const four = make([[5, 5], [6, 5], [5, 6], [6, 6]]);
    expect(four).toEqual([[{ x: 3, y: 3 }, { x: 9, y: 3 }, { x: 9, y: 9 }, { x: 3, y: 9 }]]);
    expect(make([[5, 5], [6, 5], [5, 6]])).toEqual([]);
  });

  it.each([
    { alpha: 20, expected: 0 },
    { alpha: 21, expected: 1 },
  ])('treats alpha $alpha as $expected blobs', ({ alpha, expected }) => {
    const width = 20;
    const height = 20;
    const data = new Uint8ClampedArray(width * height * 4);
    for (const [x, y] of [[5, 5], [6, 5], [5, 6], [6, 6]] as Array<[number, number]>) {
      data[(y * width + x) * 4 + 3] = alpha;
    }
    const polygons = extractMaskPolygons({ width, height, data } as unknown as ImageData);
    expect(polygons).toHaveLength(expected);
  });

  it('treats diagonally touching pixels as separate 4-connected blobs', () => {
    const width = 20;
    const height = 20;
    const data = new Uint8ClampedArray(width * height * 4);
    for (const [x, y] of [
      [5, 5], [6, 5], [5, 6], [6, 6],
      [7, 7], [8, 7], [7, 8], [8, 8],
    ] as Array<[number, number]>) {
      data[(y * width + x) * 4 + 3] = 255;
    }
    const polygons = extractMaskPolygons({ width, height, data } as unknown as ImageData);
    expect(polygons).toEqual([
      [{ x: 3, y: 3 }, { x: 9, y: 3 }, { x: 9, y: 9 }, { x: 3, y: 9 }],
      [{ x: 5, y: 5 }, { x: 11, y: 5 }, { x: 11, y: 11 }, { x: 5, y: 11 }],
    ]);
  });

  it('clamps padding at the image edges', () => {
    const width = 10;
    const height = 10;
    const data = new Uint8ClampedArray(width * height * 4);
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1], [8, 8], [9, 8], [8, 9], [9, 9]] as Array<[number, number]>) {
      data[(y * width + x) * 4 + 3] = 255;
    }
    const polygons = extractMaskPolygons({ width, height, data } as unknown as ImageData);
    expect(polygons).toEqual([
      [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }],
      [{ x: 6, y: 6 }, { x: 10, y: 6 }, { x: 10, y: 10 }, { x: 6, y: 10 }],
    ]);
  });

  it.each([
    { width: 0, height: 0 },
    { width: 0, height: 5 },
    { width: 5, height: 0 },
  ])('returns no polygons for an empty $width×$height image', ({ width, height }) => {
    const data = new Uint8ClampedArray(width * height * 4);
    expect(extractMaskPolygons({ width, height, data } as unknown as ImageData)).toEqual([]);
  });
});
