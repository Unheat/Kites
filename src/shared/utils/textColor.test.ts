import { describe, it, expect } from 'vitest';
import {
  pickTextColor,
  relativeLuminance,
  snapTextColor,
  pickInkColor,
  deriveStrokeColor,
  rgbToHexString,
  colorLuminance601,
  colorDistanceSquared,
  medianColor,
  colorLiesBetween,
  colorPalette,
  extremePaletteColor,
  distantPaletteColor,
  colorClusters,
  clusterInkScore,
  representativeInkColor,
  inferOutline,
  inferTextPaint,
  ColorBin,
  ColorAccumulator,
  MIN_INK_PIXELS,
  MIN_EXTREME_COLOR_PIXELS,
  COLOR_SNAP_DARK_LUMINANCE,
  COLOR_SNAP_LIGHT_LUMINANCE,
  INK_MIN_COLOR_DISTANCE_SQUARED,
  type MaskPixel,
} from './textColor';

describe('pickTextColor', () => {
  it('picks white text on dark backgrounds', () => {
    expect(pickTextColor({ r: 10, g: 10, b: 10 })).toEqual({ fill: 'white', stroke: 'black' });
    expect(pickTextColor({ r: 30, g: 30, b: 34 })).toEqual({ fill: 'white', stroke: 'black' });
  });

  it('picks black text on light backgrounds', () => {
    expect(pickTextColor({ r: 255, g: 255, b: 255 })).toEqual({ fill: 'black', stroke: 'white' });
    expect(pickTextColor({ r: 230, g: 230, b: 228 })).toEqual({ fill: 'black', stroke: 'white' });
  });

  it('handles saturated mid-luminance colors', () => {
    // Pure red: linearized luminance ~0.21 -> black text
    expect(pickTextColor({ r: 255, g: 0, b: 0 })).toEqual({ fill: 'black', stroke: 'white' });
    // Dark blue: linearized luminance ~0.07 -> white text
    expect(pickTextColor({ r: 0, g: 0, b: 139 })).toEqual({ fill: 'white', stroke: 'black' });
  });

  it('switches fill at the 0.18 relative-luminance threshold', () => {
    expect(relativeLuminance(117, 117, 117)).toBeLessThan(0.18);
    expect(relativeLuminance(118, 118, 118)).toBeGreaterThanOrEqual(0.18);
    expect(pickTextColor({ r: 117, g: 117, b: 117 })).toEqual({ fill: 'white', stroke: 'black' });
    expect(pickTextColor({ r: 118, g: 118, b: 118 })).toEqual({ fill: 'black', stroke: 'white' });
  });

  it('uses the linear sRGB branch at and below 0.03928 and the gamma branch above', () => {
    expect(relativeLuminance(0, 0, 0)).toBe(0);
    expect(relativeLuminance(255, 255, 255)).toBeCloseTo(1, 10);
    expect(relativeLuminance(10, 0, 0)).toBeCloseTo(0.2126 * (10 / 255) / 12.92, 10);
    expect(relativeLuminance(11, 0, 0)).toBeCloseTo(0.2126 * Math.pow((11 / 255 + 0.055) / 1.055, 2.4), 10);
  });
});

describe('snapTextColor', () => {
  it('snaps slightly-off black tones to pure black', () => {
    // Reference calibrations from the donor technique mapping.
    expect(snapTextColor({ r: 20, g: 31, b: 24 })).toEqual({ r: 0, g: 0, b: 0 });
    expect(snapTextColor({ r: 40, g: 70, b: 40 })).toEqual({ r: 0, g: 0, b: 0 });
    expect(snapTextColor({ r: 0, g: 0, b: 0 })).toEqual({ r: 0, g: 0, b: 0 });
  });

  it('snaps slightly-off white tones to pure white', () => {
    expect(snapTextColor({ r: 230, g: 240, b: 250 })).toEqual({ r: 255, g: 255, b: 255 });
    expect(snapTextColor({ r: 255, g: 255, b: 255 })).toEqual({ r: 255, g: 255, b: 255 });
  });

  it('preserves genuinely colored text', () => {
    expect(snapTextColor({ r: 0, g: 255, b: 0 })).toEqual({ r: 0, g: 255, b: 0 });
    expect(snapTextColor({ r: 20, g: 115, b: 235 })).toEqual({ r: 20, g: 115, b: 235 });
  });

  it('accepts the documented saturated-red tradeoff (snaps to black)', () => {
    // Red Rec.601 luminance is 54/255 — below the dark cutoff by design.
    expect(snapTextColor({ r: 255, g: 0, b: 0 })).toEqual({ r: 0, g: 0, b: 0 });
  });

  it('snaps at the inclusive dark and light luminance boundaries and preserves just inside', () => {
    const atDark = { r: 0, g: 67, b: 217 };
    const aboveDark = { r: 0, g: 75, b: 140 };
    const atLight = { r: 0, g: 243, b: 233 };
    const belowLight = { r: 0, g: 254, b: 127 };
    expect(colorLuminance601(atDark)).toBe(COLOR_SNAP_DARK_LUMINANCE);
    expect(colorLuminance601(aboveDark)).toBe(COLOR_SNAP_DARK_LUMINANCE + 1);
    expect(colorLuminance601(atLight)).toBe(COLOR_SNAP_LIGHT_LUMINANCE);
    expect(colorLuminance601(belowLight)).toBe(COLOR_SNAP_LIGHT_LUMINANCE - 1);
    expect(snapTextColor(atDark)).toEqual({ r: 0, g: 0, b: 0 });
    expect(snapTextColor(aboveDark)).toEqual(aboveDark);
    expect(snapTextColor(atLight)).toEqual({ r: 255, g: 255, b: 255 });
    expect(snapTextColor(belowLight)).toEqual(belowLight);
  });
});

describe('colorLuminance601', () => {
  it('uses integer Rec.601 weights summing to a 0-65280 scale', () => {
    expect(colorLuminance601({ r: 0, g: 0, b: 0 })).toBe(0);
    expect(colorLuminance601({ r: 255, g: 255, b: 255 })).toBe(255 * 256);
    // 54/183/19 weights: pure green dominates.
    expect(colorLuminance601({ r: 255, g: 0, b: 0 })).toBe(255 * 54);
    expect(colorLuminance601({ r: 0, g: 255, b: 0 })).toBe(255 * 183);
  });

  it('applies the blue weight and sums mixed channels', () => {
    expect(colorLuminance601({ r: 0, g: 0, b: 255 })).toBe(255 * 19);
    expect(colorLuminance601({ r: 10, g: 20, b: 30 })).toBe(4770);
  });
});

describe('pickInkColor', () => {
  const white = { r: 255, g: 255, b: 255 };

  it('returns the median ink color while ignoring background pixels', () => {
    const pixels = [
      ...Array.from({ length: 30 }, () => ({ r: 255, g: 255, b: 255 })), // bubble interior
      ...Array.from({ length: 25 }, () => ({ r: 10, g: 12, b: 14 })), // ink body
      { r: 128, g: 128, b: 128 }, // antialiased edge blend (outlier)
      { r: 200, g: 190, b: 180 }, // JPEG noise (outlier)
    ];
    // Median of ink candidates (both outliers are ink candidates too, but the
    // median per channel stays at the ink body values).
    expect(pickInkColor(pixels, white)).toEqual({ r: 10, g: 12, b: 14 });
  });

  it('returns null when too few ink candidates exist', () => {
    const pixels = Array.from({ length: MIN_INK_PIXELS - 1 }, () => ({ r: 5, g: 5, b: 5 }));
    expect(pickInkColor(pixels, white)).toBeNull();
  });

  it('returns null for a uniform region (no ink at all)', () => {
    const pixels = Array.from({ length: 100 }, () => ({ ...white }));
    expect(pickInkColor(pixels, white)).toBeNull();
  });

  it('finds light ink on a dark seed', () => {
    const black = { r: 0, g: 0, b: 0 };
    const pixels = [
      ...Array.from({ length: 40 }, () => ({ r: 0, g: 0, b: 0 })),
      ...Array.from({ length: 20 }, () => ({ r: 250, g: 248, b: 245 })),
    ];
    expect(pickInkColor(pixels, black)).toEqual({ r: 250, g: 248, b: 245 });
  });

  it('accepts exactly MIN_INK_PIXELS candidates and rejects one fewer', () => {
    const exact = Array.from({ length: MIN_INK_PIXELS }, () => ({ r: 5, g: 5, b: 5 }));
    expect(pickInkColor(exact, white)).toEqual({ r: 5, g: 5, b: 5 });
  });

  it('excludes pixels at the exact minimum distance and includes pixels just beyond it', () => {
    const atBoundary = { r: 223, g: 255, b: 255 };
    const beyondBoundary = { r: 222, g: 255, b: 255 };
    expect(colorDistanceSquared(atBoundary, white)).toBe(INK_MIN_COLOR_DISTANCE_SQUARED);
    expect(colorDistanceSquared(beyondBoundary, white)).toBe(INK_MIN_COLOR_DISTANCE_SQUARED + 65);
    expect(pickInkColor(Array.from({ length: MIN_INK_PIXELS }, () => atBoundary), white)).toBeNull();
    expect(pickInkColor(Array.from({ length: MIN_INK_PIXELS }, () => beyondBoundary), white)).toEqual(beyondBoundary);
  });

  it('averages the two central samples for an even candidate count', () => {
    const pixels = Array.from({ length: 16 }, (_, i) => ({ r: i * 10, g: 0, b: 0 }));
    expect(pickInkColor(pixels, white)).toEqual({ r: 75, g: 0, b: 0 });
  });

  it('returns null for an empty pixel list', () => {
    expect(pickInkColor([], white)).toBeNull();
  });
});

describe('deriveStrokeColor', () => {
  it('strokes dark fills with white', () => {
    expect(deriveStrokeColor({ r: 0, g: 0, b: 0 })).toBe('#ffffff');
    expect(deriveStrokeColor({ r: 20, g: 115, b: 235 })).toBe('#ffffff');
  });

  it('strokes light fills with black', () => {
    expect(deriveStrokeColor({ r: 255, g: 255, b: 255 })).toBe('#000000');
  });

  it('switches stroke at the 128 * 256 luminance boundary', () => {
    const below = { r: 0, g: 164, b: 145 };
    const at = { r: 0, g: 153, b: 251 };
    expect(colorLuminance601(below)).toBe(128 * 256 - 1);
    expect(colorLuminance601(at)).toBe(128 * 256);
    expect(deriveStrokeColor(below)).toBe('#ffffff');
    expect(deriveStrokeColor(at)).toBe('#000000');
  });
});

describe('rgbToHexString', () => {
  it('formats clamped lowercase hex', () => {
    expect(rgbToHexString({ r: 0, g: 0, b: 0 })).toBe('#000000');
    expect(rgbToHexString({ r: 255, g: 255, b: 255 })).toBe('#ffffff');
    expect(rgbToHexString({ r: 18, g: 52, b: 86 })).toBe('#123456');
    expect(rgbToHexString({ r: -5, g: 300, b: 10.4 })).toBe('#00ff0a');
  });

  it('rounds half values and renders a NaN channel as NaN', () => {
    expect(rgbToHexString({ r: 10.5, g: 0, b: 0 })).toBe('#0b0000');
    expect(rgbToHexString({ r: NaN, g: 0, b: 0 })).toBe('#NaN0000');
  });
});

describe('color helpers', () => {
  it('ColorBin accumulates count and sums and rounds the mean', () => {
    const bin = new ColorBin();
    expect(bin.color()).toEqual({ r: 0, g: 0, b: 0 });
    bin.add({ r: 10, g: 20, b: 30 });
    bin.add({ r: 11, g: 21, b: 31 });
    expect(bin.count).toBe(2);
    expect(bin.sums).toEqual([21, 41, 61]);
    expect(bin.color()).toEqual({ r: 11, g: 21, b: 31 });
  });

  it('ColorAccumulator returns null when empty and weights bins by count', () => {
    const acc = new ColorAccumulator();
    expect(acc.color()).toBeNull();
    const small = new ColorBin();
    small.add({ r: 10, g: 0, b: 0 });
    const large = new ColorBin();
    large.add({ r: 20, g: 0, b: 0 });
    large.add({ r: 20, g: 0, b: 0 });
    large.add({ r: 20, g: 0, b: 0 });
    acc.add(small);
    acc.add(large);
    expect(acc.count).toBe(4);
    expect(acc.color()).toEqual({ r: 18, g: 0, b: 0 });
  });

  it('colorPalette groups pixels into 16-level bins', () => {
    const pixels: MaskPixel[] = [
      { x: 0, y: 0, color: { r: 10, g: 10, b: 10 }, insideMask: true },
      { x: 1, y: 0, color: { r: 15, g: 15, b: 15 }, insideMask: true },
      { x: 2, y: 0, color: { r: 16, g: 0, b: 0 }, insideMask: true },
    ];
    const palette = colorPalette(pixels);
    expect(palette).toHaveLength(2);
    expect(palette.map((bin) => bin.count).sort()).toEqual([1, 2]);
  });

  it('extremePaletteColor prefers significant bins and falls back to insignificant ones', () => {
    const significant = colorPalette([
      ...Array.from({ length: MIN_EXTREME_COLOR_PIXELS }, () => ({ x: 0, y: 0, color: { r: 20, g: 20, b: 20 }, insideMask: true })),
      { x: 1, y: 0, color: { r: 0, g: 0, b: 0 }, insideMask: true },
    ]);
    expect(extremePaletteColor(significant, true)).toEqual({ r: 20, g: 20, b: 20 });
    expect(extremePaletteColor(significant, false)).toEqual({ r: 20, g: 20, b: 20 });

    const insignificant = colorPalette([
      { x: 0, y: 0, color: { r: 0, g: 0, b: 0 }, insideMask: true },
      { x: 1, y: 0, color: { r: 255, g: 255, b: 255 }, insideMask: true },
    ]);
    expect(extremePaletteColor(insignificant, true)).toEqual({ r: 0, g: 0, b: 0 });
    expect(extremePaletteColor(insignificant, false)).toEqual({ r: 255, g: 255, b: 255 });
    expect(extremePaletteColor([], true)).toEqual({ r: 0, g: 0, b: 0 });
    expect(extremePaletteColor([], false)).toEqual({ r: 255, g: 255, b: 255 });
  });

  it('distantPaletteColor weights distance by count capped at 64', () => {
    const bin = (color: { r: number; g: number; b: number }, count: number): ColorBin => {
      const b = new ColorBin();
      for (let i = 0; i < count; i++) b.add(color);
      return b;
    };
    expect(distantPaletteColor([bin({ r: 100, g: 0, b: 0 }, 1), bin({ r: 50, g: 0, b: 0 }, 3)], [{ r: 0, g: 0, b: 0 }])).toEqual({ r: 100, g: 0, b: 0 });
    expect(distantPaletteColor([bin({ r: 100, g: 0, b: 0 }, 1), bin({ r: 50, g: 0, b: 0 }, 100)], [{ r: 0, g: 0, b: 0 }])).toEqual({ r: 50, g: 0, b: 0 });
    expect(distantPaletteColor([], [{ r: 0, g: 0, b: 0 }])).toEqual({ r: 0, g: 0, b: 0 });
  });

  it('clusterInkScore adds inside-mask evidence only from eight inside pixels and caps at 4096', () => {
    const background = { r: 255, g: 255, b: 255 };
    const pixel = (insideMask: boolean): MaskPixel => ({ x: 0, y: 0, color: { r: 0, g: 0, b: 0 }, insideMask });
    const distance = colorDistanceSquared({ r: 0, g: 0, b: 0 }, background);
    const eightInside = { color: { r: 0, g: 0, b: 0 }, pixels: [...Array.from({ length: 8 }, () => pixel(true)), ...Array.from({ length: 2 }, () => pixel(false))] };
    const sevenInside = { color: { r: 0, g: 0, b: 0 }, pixels: [...Array.from({ length: 7 }, () => pixel(true)), ...Array.from({ length: 3 }, () => pixel(false))] };
    const capped = { color: { r: 0, g: 0, b: 0 }, pixels: Array.from({ length: 5000 }, () => pixel(true)) };
    expect(clusterInkScore(eightInside, background)).toBe(distance * 18);
    expect(clusterInkScore(sevenInside, background)).toBe(distance * 10);
    expect(clusterInkScore(capped, background)).toBe(distance * 4096);
  });

  it('representativeInkColor uses inside pixels when at least eight exist, else all pixels, else cluster color', () => {
    const pixel = (r: number, insideMask: boolean): MaskPixel => ({ x: 0, y: 0, color: { r, g: 0, b: 0 }, insideMask });
    const manyInside = { color: { r: 0, g: 0, b: 0 }, pixels: [...Array.from({ length: 8 }, () => pixel(10, true)), ...Array.from({ length: 2 }, () => pixel(200, false))] };
    const fewInside = { color: { r: 0, g: 0, b: 0 }, pixels: [...Array.from({ length: 4 }, () => pixel(10, true)), ...Array.from({ length: 4 }, () => pixel(200, false))] };
    const empty = { color: { r: 7, g: 8, b: 9 }, pixels: [] };
    expect(representativeInkColor(manyInside)).toEqual({ r: 10, g: 0, b: 0 });
    expect(representativeInkColor(fewInside)).toEqual({ r: 105, g: 0, b: 0 });
    expect(representativeInkColor(empty)).toEqual({ r: 7, g: 8, b: 9 });
  });

  it('colorLiesBetween accepts points on the segment within tolerance and rejects outside or degenerate cases', () => {
    const start = { r: 0, g: 0, b: 0 };
    const end = { r: 100, g: 0, b: 0 };
    expect(colorLiesBetween({ r: 50, g: 0, b: 0 }, start, end)).toBe(true);
    expect(colorLiesBetween({ r: 50, g: 41, b: 0 }, start, end)).toBe(true);
    expect(colorLiesBetween({ r: 50, g: 42, b: 0 }, start, end)).toBe(false);
    expect(colorLiesBetween({ r: -10, g: 0, b: 0 }, start, end)).toBe(false);
    expect(colorLiesBetween({ r: 110, g: 0, b: 0 }, start, end)).toBe(false);
    expect(colorLiesBetween({ r: 0, g: 0, b: 0 }, start, start)).toBe(false);
  });

  it('medianColor returns the middle sample for odd counts and the rounded central average for even counts', () => {
    expect(medianColor([{ r: 0, g: 0, b: 0 }, { r: 10, g: 20, b: 30 }, { r: 100, g: 100, b: 100 }])).toEqual({ r: 10, g: 20, b: 30 });
    expect(medianColor([{ r: 0, g: 0, b: 0 }, { r: 11, g: 21, b: 31 }])).toEqual({ r: 6, g: 11, b: 16 });
  });

  it('colorDistanceSquared sums squared channel differences', () => {
    expect(colorDistanceSquared({ r: 0, g: 0, b: 0 }, { r: 1, g: 2, b: 3 })).toBe(14);
    expect(colorDistanceSquared({ r: 5, g: 5, b: 5 }, { r: 5, g: 5, b: 5 })).toBe(0);
    expect(colorDistanceSquared({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })).toBe(195075);
  });
});

describe('inferTextPaint (Koharu 1:1 color clustering)', () => {
  it('correctly detects thin black manga text despite heavy antialiased grey edge pixels', () => {
    // Exact user failure reproduction:
    // 80% white background (255)
    // 15% antialiased grey fringe pixels (130-150)
    // 5% black stroke core pixels (20-30)
    const white = { r: 255, g: 255, b: 255 };
    const pixels: MaskPixel[] = [
      ...Array.from({ length: 80 }, (_, i) => ({
        x: i,
        y: 0,
        color: { r: 255, g: 255, b: 255 },
        insideMask: false,
      })),
      ...Array.from({ length: 15 }, (_, i) => ({
        x: i,
        y: 1,
        color: { r: 140, g: 140, b: 140 },
        insideMask: true,
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        x: i,
        y: 2,
        color: { r: 25, g: 25, b: 25 },
        insideMask: true,
      })),
    ];

    const result = inferTextPaint(pixels, white);
    // Koharu's quadratic ink score ensures the black core cluster wins over the grey
    // antialiasing cluster by 5x, and snaps cleanly to pure black [0, 0, 0].
    expect(result.color).toEqual({ r: 0, g: 0, b: 0 });
  });

  it('preserves genuinely colored text under clustering', () => {
    const white = { r: 255, g: 255, b: 255 };
    const blue = { r: 20, g: 115, b: 235 };
    const pixels: MaskPixel[] = [
      ...Array.from({ length: 80 }, (_, i) => ({
        x: i,
        y: 0,
        color: { r: 255, g: 255, b: 255 },
        insideMask: false,
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        x: i,
        y: 1,
        color: { ...blue },
        insideMask: true,
      })),
    ];

    const result = inferTextPaint(pixels, white);
    expect(result.color).toEqual(blue);
  });

  it('snaps white text on a dark bubble to pure white', () => {
    const dark = { r: 15, g: 15, b: 15 };
    const offWhite = { r: 245, g: 248, b: 250 };
    const pixels: MaskPixel[] = [
      ...Array.from({ length: 80 }, (_, i) => ({
        x: i,
        y: 0,
        color: { ...dark },
        insideMask: false,
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        x: i,
        y: 1,
        color: { ...offWhite },
        insideMask: true,
      })),
    ];

    const result = inferTextPaint(pixels, dark);
    expect(result.color).toEqual({ r: 255, g: 255, b: 255 });
  });

  it('preserves genuinely grey text when no darker core exists', () => {
    const white = { r: 255, g: 255, b: 255 };
    const intentionalGrey = { r: 110, g: 110, b: 110 };
    const pixels: MaskPixel[] = [
      ...Array.from({ length: 80 }, (_, i) => ({
        x: i,
        y: 0,
        color: { ...white },
        insideMask: false,
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        x: i,
        y: 1,
        color: { ...intentionalGrey },
        insideMask: true,
      })),
    ];

    const result = inferTextPaint(pixels, white);
    // When there is no darker core, intentional mid-luminance grey is preserved
    expect(result.color).toEqual(intentionalGrey);
  });

  it('returns the snapped background seed for empty pixels', () => {
    expect(inferTextPaint([], { r: 10, g: 10, b: 10 })).toEqual({ color: { r: 0, g: 0, b: 0 } });
  });

  it('returns the snapped cluster color when only one cluster is non-empty', () => {
    const white = { r: 255, g: 255, b: 255 };
    const blue = { r: 20, g: 115, b: 235 };
    const pixels: MaskPixel[] = Array.from({ length: 20 }, (_, i) => ({ x: i, y: 0, color: { ...blue }, insideMask: true }));
    expect(inferTextPaint(pixels, white)).toEqual({ color: blue });
  });

  it('detects an enclosing stroke outline when width and height are provided', () => {
    const white = { r: 255, g: 255, b: 255 };
    const blue = { r: 20, g: 115, b: 235 };
    const pixels: MaskPixel[] = [];
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const border = x === 0 || x === 7 || y === 0 || y === 7;
        pixels.push({ x, y, color: border ? { r: 0, g: 0, b: 0 } : { ...blue }, insideMask: true });
      }
    }
    expect(inferTextPaint(pixels, white, 8, 8)).toEqual({
      color: blue,
      strokeColor: { r: 0, g: 0, b: 0 },
      strokeWidth: 2,
    });
  });

  it('returns null from inferOutline when either dimension is below eight', () => {
    const clusters = colorClusters([], { r: 255, g: 255, b: 255 });
    expect(inferOutline(clusters, { r: 255, g: 255, b: 255 }, 7, 8)).toBeNull();
    expect(inferOutline(clusters, { r: 255, g: 255, b: 255 }, 8, 7)).toBeNull();
  });

  it('penalizes a fringe cluster lying between core ink and the background', () => {
    const white = { r: 255, g: 255, b: 255 };
    const make = (count: number, color: { r: number; g: number; b: number }): MaskPixel[] =>
      Array.from({ length: count }, (_, i) => ({ x: i, y: 0, color: { ...color }, insideMask: false }));
    const pixels: MaskPixel[] = [
      ...make(40, white),
      ...make(20, { r: 0, g: 0, b: 0 }),
      ...make(200, { r: 128, g: 128, b: 128 }),
    ];
    expect(inferTextPaint(pixels, white)).toEqual({ color: { r: 0, g: 0, b: 0 } });
  });
});
