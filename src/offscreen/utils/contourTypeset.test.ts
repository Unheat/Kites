import { describe, it, expect, beforeEach } from 'vitest';
import {
  polygonInlineSpans,
  computeContourProfiles,
  exactProfiledLineBreaks,
  buildSegmentMeasures,
  largestFittingFontSize,
  wrapTextContour,
  generateBubbleContour,
} from './contourTypeset';
import type { Point2D } from '../../shared/utils/geometry';

/** Runs the solver for a valid frame and narrows away its null invalid-frame result. */
function mustWrap(...args: Parameters<typeof wrapTextContour>) {
  const result = wrapTextContour(...args);
  if (!result) throw new Error('Expected a layout for a valid frame');
  return result;
}

/** Single rectangular contour in frame-local coordinates. */
function rect(width: number, height: number): Point2D[] {
  return [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
}

describe('Koharu contourTypeset', () => {
  let mockCtx: any;

  beforeEach(() => {
    mockCtx = {
      font: '',
      measureText: (text: string) => {
        const match = mockCtx.font.match(/(\d+)px/);
        const fontSize = match ? parseInt(match[1], 10) : 16;
        // Mock standard font advance ~0.6 * fontSize per char
        return { width: text.length * fontSize * 0.6 };
      }
    };
  });

  it('computes exact polygon horizontal inline spans across a rectangular contour', () => {
    // 100x100 square from (0,0) to (100,100)
    const rect: Point2D[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 }
    ];

    const spansMid = polygonInlineSpans(rect, 50);
    expect(spansMid).toHaveLength(1);
    expect(spansMid[0][0]).toBeCloseTo(0);
    expect(spansMid[0][1]).toBeCloseTo(100);

    const spansOutside = polygonInlineSpans(rect, 150);
    expect(spansOutside).toHaveLength(0);
  });

  it('computes exact chord spans across a circular / oval contour', () => {
    // 16-point circle centered at (50, 50) with radius 50
    const points: Point2D[] = [];
    const n = 16;
    for (let i = 0; i < n; i++) {
      const angle = (i * 2 * Math.PI) / n;
      points.push({
        x: 50 + 50 * Math.cos(angle),
        y: 50 + 50 * Math.sin(angle)
      });
    }

    // Midline span at Y=50 should span approximately from 0 to 100 (width ~ 100)
    const spansMid = polygonInlineSpans(points, 50);
    expect(spansMid).toHaveLength(1);
    expect(spansMid[0][1] - spansMid[0][0]).toBeGreaterThan(95);

    // High scanline at Y=15 should have narrower chord width
    const spansTop = polygonInlineSpans(points, 15);
    expect(spansTop).toHaveLength(1);
    expect(spansTop[0][1] - spansTop[0][0]).toBeLessThan(spansMid[0][1] - spansMid[0][0]);
  });

  it('computes symmetric line profiles with glyph ink band sampling', () => {
    const rect: Point2D[] = [
      { x: 10, y: 10 },
      { x: 110, y: 10 },
      { x: 110, y: 110 },
      { x: 10, y: 110 }
    ];

    const profiles = computeContourProfiles(rect, 3, 16, 1.25, 4.0);
    expect(profiles).not.toBeNull();
    expect(profiles).toHaveLength(3);
    // 100px width - 2 * 4px air = 92px
    expect(profiles![0].width).toBeCloseTo(92);
  });

  it('returns null profiles for non-positive line count and narrow frames', () => {
    expect(computeContourProfiles(rect(100, 100), 0, 16, 1.25, 4)).toBeNull();
    expect(computeContourProfiles(rect(100, 100), 1, 16, 1.25, 4, undefined, undefined, {
      frame: { width: 8, height: 100 }, ink: { before: 16, after: 0 }, airX: 4, airY: 4,
    })).toBeNull();
  });

  it('uses explicit metrics frame, ink band, and air overrides', () => {
    const profiles = computeContourProfiles(rect(100, 100), 1, 16, 1.25, 4, undefined, undefined, {
      frame: { width: 100, height: 100 }, ink: { before: 10, after: 2 }, airX: 6, airY: 8,
    })!;
    expect(profiles[0].width).toBe(88);
    expect(profiles[0].baseline).toBe(54);
    expect(profiles[0].y).toBe(44);
    expect(profiles[0].height).toBe(20);
  });

  it('returns null profiles for a degenerate contour', () => {
    expect(computeContourProfiles([{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }], 1, 16, 1.25, 4)).toBeNull();
  });

  it('breaks lines optimally with 2D Dynamic Programming without overflowing chords', () => {
    const text = 'If this continues we will not last five minutes';
    const measure = (s: string) => s.length * 8; // 8px per char
    const segments = buildSegmentMeasures(text, measure, false);

    const profiles = [
      { y: 10, height: 20, left: 10, right: 150, width: 140 },
      { y: 30, height: 20, left: 10, right: 150, width: 140 },
      { y: 50, height: 20, left: 10, right: 150, width: 140 }
    ];

    const res = exactProfiledLineBreaks(segments, profiles, false);
    expect(res).not.toBeNull();
    expect(res!.lines).toHaveLength(3);
    expect(res!.overflowed).toBe(false);
  });

  it('applies non-monotonic font search to fill tall bubbles without clipping', () => {
    const fitted = largestFittingFontSize(
      8,
      24,
      (size) => {
        // Fits between 12 and 18, fails above 18
        if (size <= 18) return { size };
        return null;
      },
      (res) => res !== null
    );

    expect(fitted).not.toBeNull();
    expect(fitted!.size).toBeGreaterThanOrEqual(17.5);
  });

  it('wraps text inside polygon contour end-to-end via wrapTextContour', () => {
    // Burst balloon polygon (100w x 200h)
    const contour: Point2D[] = [
      { x: 50, y: 0 },
      { x: 100, y: 40 },
      { x: 90, y: 100 },
      { x: 100, y: 160 },
      { x: 50, y: 200 },
      { x: 0, y: 160 },
      { x: 10, y: 100 },
      { x: 0, y: 40 }
    ];

    const text = 'IF THIS CONTINUES, WE CANNOT LAST ANOTHER FIVE MINUTES!';
    const result = mustWrap(text, contour, mockCtx, 'CCWildWords', {
      minFontSize: 8,
      maxFontSize: 24
    });

    expect(result.lines.length).toBeGreaterThanOrEqual(4);
    expect(result.fontSize).toBeGreaterThanOrEqual(10);
    expect(result.overflowed).toBe(false);
  });

  describe('generateBubbleContour', () => {
    it.each([
      { name: 'a smooth 32-vertex ellipse when radius is omitted', width: 200, height: 100, radius: undefined, expectedLength: 32, mode: 'ellipse' },
      { name: 'a smooth 32-vertex ellipse when radius spans half dimension', width: 200, height: 100, radius: 50, expectedLength: 32, mode: 'ellipse' },
      { name: 'a 36-vertex rounded rectangle when radius is smaller than half dimension', width: 200, height: 100, radius: 20, expectedLength: 36, mode: 'rounded' },
      { name: 'a sharp 4-vertex rectangle when radius is 0', width: 200, height: 100, radius: 0, expectedLength: 4, mode: 'rect' },
    ])('generates $name', ({ width, height, radius, expectedLength, mode }) => {
      const contour = generateBubbleContour(width, height, radius);
      expect(contour).toHaveLength(expectedLength);
      const xs = contour.map((p) => p.x);
      const ys = contour.map((p) => p.y);
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...xs)).toBeLessThanOrEqual(width);
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...ys)).toBeLessThanOrEqual(height);
      if (mode === 'ellipse') {
        expect(Math.min(...xs)).toBeCloseTo(0, 1);
        expect(Math.max(...xs)).toBeCloseTo(width, 1);
        expect(Math.min(...ys)).toBeCloseTo(0, 1);
        expect(Math.max(...ys)).toBeCloseTo(height, 1);
      } else if (mode === 'rounded') {
        // Rounded corners never touch the sharp rectangle corner.
        expect(contour.some((p) => p.x === 0 && p.y === 0)).toBe(false);
        expect(Math.min(...ys)).toBeCloseTo(0, 5);
        expect(Math.max(...ys)).toBeCloseTo(height, 5);
      } else {
        expect(contour).toEqual([
          { x: 0, y: 0 },
          { x: width, y: 0 },
          { x: width, y: height },
          { x: 0, y: height },
        ]);
      }
    });

    it('clamps a negative radius to a sharp rectangle and an oversized radius to an ellipse', () => {
      expect(generateBubbleContour(200, 100, -10)).toEqual([
        { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 },
      ]);
      expect(generateBubbleContour(200, 100, 500)).toHaveLength(32);
    });

    it('returns a degenerate rectangle for zero width or negative height', () => {
      expect(generateBubbleContour(0, 100)).toEqual([
        { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 }, { x: 0, y: 100 },
      ]);
      expect(generateBubbleContour(200, -100)).toEqual([
        { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: -100 }, { x: 0, y: -100 },
      ]);
    });
  });

  describe('wrapTextContour positionedLines fallback guarantee', () => {
    it('returns positioned uniform fallback lines and reports severe overflow honestly', () => {
      const tinyContour = [
        { x: 10, y: 50 },
        { x: 30, y: 50 },
        { x: 30, y: 70 },
        { x: 10, y: 70 },
      ];
      const hugeText = 'VERY LONG SENTENCE THAT CANNOT FIT IN A TINY TWENTY PIXEL BOX AT ALL';
      const result = mustWrap(hugeText, tinyContour, mockCtx, 'sans-serif', {
        minFontSize: 9,
      });

      expect(result.positionedLines).toBeDefined();
      expect(result.positionedLines!.length).toBeGreaterThanOrEqual(1);
      const line = result.positionedLines![0];
      expect(Number.isFinite(line.x)).toBe(true);
      expect(Number.isFinite(line.y)).toBe(true);
      expect(result.overflowed).toBe(true);
      expect(result.positionedLines!.length).toBeGreaterThan(1);
      expect(result.positionedLines![1].baseline).toBeGreaterThan(line.baseline!);
      expect(result.height).toBeGreaterThan(20);
    });

    it('allows font size to expand above 18px in large speech bubbles without artificial clamps', () => {
      // 300px wide x 200px tall rectangular bubble contour
      const largeContour: Point2D[] = [
        { x: 0, y: 0 },
        { x: 300, y: 0 },
        { x: 300, y: 200 },
        { x: 0, y: 200 },
      ];
      const dialogueText = 'I will stand up to the teacher here! Retreat and get reinforcements!';

      const result = mustWrap(dialogueText, largeContour, mockCtx, 'sans-serif', {
        minFontSize: 9,
        maxFontSize: 48,
      });

      expect(result.overflowed).toBe(false);
      // Previously, dialogueCeil clamped dense dialogue to 18.0px.
      // Now it should scale up into the 20s or 30s to fit the large container.
      expect(result.fontSize).toBeGreaterThan(18.0);
    });

  });
});
