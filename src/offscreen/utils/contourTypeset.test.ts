import { describe, it, expect, beforeEach, beforeAll } from 'vitest';
import {
  polygonInlineSpans,
  computeContourProfiles,
  exactProfiledLineBreaks,
  buildSegmentMeasures,
  largestFittingFontSize,
  wrapTextContour,
  generateBubbleContour,
  extractStemAndPunct,
  WRAP_HYPHEN_MARKER,
} from './contourTypeset';
import { loadHyphenationLanguage } from './hyphenation';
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
  let seenFonts: string[];

  beforeAll(async () => {
    await loadHyphenationLanguage('en');
  });

  beforeEach(() => {
    seenFonts = [];
    mockCtx = {
      font: '',
      measureText: (text: string) => {
        seenFonts.push(mockCtx.font);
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

  it('returns no spans for a contour with fewer than three points', () => {
    expect(polygonInlineSpans([{ x: 0, y: 0 }, { x: 10, y: 10 }], 5)).toEqual([]);
  });

  it('returns multiple spans for a concave contour', () => {
    const uShape: Point2D[] = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 70, y: 100 },
      { x: 70, y: 30 }, { x: 30, y: 30 }, { x: 30, y: 100 }, { x: 0, y: 100 },
    ];
    expect(polygonInlineSpans(uShape, 50)).toEqual([[0, 30], [70, 100]]);
  });

  it('applies the half-open edge rule at horizontal edges and vertices', () => {
    expect(polygonInlineSpans(rect(100, 100), 0)).toEqual([[0, 100]]);
    expect(polygonInlineSpans(rect(100, 100), 100)).toEqual([]);
    const triangle: Point2D[] = [{ x: 0, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 100 }];
    expect(polygonInlineSpans(triangle, 50)).toEqual([[0, 100]]);
  });

  it('returns no spans above the contour', () => {
    expect(polygonInlineSpans(rect(100, 100), -1)).toEqual([]);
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

  it('returns null profiles for a degenerate contour and uses the ellipse for an empty contour with explicit metrics', () => {
    expect(computeContourProfiles([{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }], 1, 16, 1.25, 4)).toBeNull();
    const ellipse = computeContourProfiles([], 1, 16, 1.25, 4, undefined, undefined, {
      frame: { width: 200, height: 100 }, ink: { before: 10, after: 10 }, airX: 10, airY: 10,
    })!;
    expect(ellipse[0].baseline).toBe(50);
    expect(ellipse[0].width).toBeCloseTo(180 * Math.sqrt(1 - 0.25 ** 2), 4);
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

  it('returns null when profiles are empty or request more lines than segments', () => {
    const segments = buildSegmentMeasures('AB CD', (s) => s.length * 8, false);
    expect(exactProfiledLineBreaks(segments, [], false)).toBeNull();
    const tooMany = Array.from({ length: segments.length + 1 }, () => (
      { y: 0, height: 20, left: 0, right: 200, width: 200 }
    ));
    expect(exactProfiledLineBreaks(segments, tooMany, false)).toBeNull();
  });

  it('uses hyphenated suffix cuts only when hyphenation is enabled', () => {
    const segments = buildSegmentMeasures('extraordinary', (s) => s.length * 8, true);
    const profiles = [
      { y: 0, height: 20, left: 0, right: 100, width: 100 },
      { y: 20, height: 20, left: 0, right: 100, width: 100 },
    ];
    expect(exactProfiledLineBreaks(segments, profiles, false)).toBeNull();
    const result = exactProfiledLineBreaks(segments, profiles, true);
    expect(result).not.toBeNull();
    expect(result!.lines).toHaveLength(2);
    expect(result!.lines[0].endsWith(WRAP_HYPHEN_MARKER)).toBe(true);
    expect(result!.lines.join('').split(WRAP_HYPHEN_MARKER).join('')).toBe('extraordinary');
    expect(result!.overflowed).toBe(false);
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

  it('evaluates the single candidate when minimum equals maximum and returns null when nothing fits', () => {
    expect(largestFittingFontSize(12, 12, (size) => ({ size }), (res) => res.size <= 12)).toEqual({ size: 12 });
    expect(largestFittingFontSize(12, 12, (size) => ({ size }), (res) => res.size < 12)).toBeNull();
    expect(largestFittingFontSize(8, 24, (size) => ({ size }), () => false)).toBeNull();
    expect(largestFittingFontSize(8, 24, () => null, () => true)).toBeNull();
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

  describe('extractStemAndPunct', () => {
    it.each([
      { input: 'hello!', stem: 'hello', trailingPunct: '!' },
      { input: 'wait...', stem: 'wait', trailingPunct: '...' },
      { input: 'plain', stem: 'plain', trailingPunct: '' },
      { input: '…', stem: '', trailingPunct: '…' },
    ])('splits $input into stem and trailing punctuation', ({ input, stem, trailingPunct }) => {
      expect(extractStemAndPunct(input)).toEqual({ stem, trailingPunct });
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

    it.each([
      { name: 'empty text', text: '', contour: rect(100, 100), expectedLines: [''] },
      { name: 'whitespace-only text', text: '   ', contour: rect(100, 100), expectedLines: [''] },
      { name: 'contour with fewer than three points', text: 'Hi', contour: [{ x: 0, y: 0 }, { x: 10, y: 10 }], expectedLines: ['Hi'] },
    ])('returns the fixed fallback layout for $name', ({ text, contour, expectedLines }) => {
      expect(wrapTextContour(text, contour, mockCtx, 'sans-serif')).toEqual({
        lines: expectedLines, fontSize: 14, width: 50, height: 20, overflowed: false,
      });
    });

    it('uses the fill policy to pick a larger hyphenated split', () => {
      const donor = mustWrap('the reinforcements', rect(200, 200), mockCtx, 'sans-serif', {
        minFontSize: 9, maxFontSize: 30, frame: { width: 200, height: 200 },
      });
      const fill = mustWrap('the reinforcements', rect(200, 200), mockCtx, 'sans-serif', {
        minFontSize: 9, maxFontSize: 30, frame: { width: 200, height: 200 }, sizingPolicy: 'fill',
      });
      expect(donor.fontSize).toBeLessThan(20);
      expect(fill.fontSize).toBe(30);
    });

    it('forwards targetLang to hyphenation', () => {
      const unsupported = mustWrap('the reinforcements', rect(200, 200), mockCtx, 'sans-serif', {
        minFontSize: 9, maxFontSize: 30, frame: { width: 200, height: 200 }, sizingPolicy: 'fill', targetLang: 'xx',
      });
      const english = mustWrap('the reinforcements', rect(200, 200), mockCtx, 'sans-serif', {
        minFontSize: 9, maxFontSize: 30, frame: { width: 200, height: 200 }, sizingPolicy: 'fill', targetLang: 'en',
      });
      expect(unsupported.fontSize).toBeLessThan(20);
      expect(english.fontSize).toBe(30);
    });

    it('applies bold and italic to every measured font spec', () => {
      const result = mustWrap('Hi', rect(200, 200), mockCtx, 'sans-serif', {
        minFontSize: 9, maxFontSize: 20.5, frame: { width: 200, height: 200 }, isBold: true, isItalic: true,
      });
      expect(result.fontSize).toBe(20.5);
      expect(seenFonts.length).toBeGreaterThan(0);
      expect(seenFonts.every((font) => font.startsWith('italic bold '))).toBe(true);
    });

    it('uses the injected measure cache for segment advances', () => {
      const result = mustWrap('Hi', rect(200, 200), mockCtx, 'sans-serif', {
        minFontSize: 9, maxFontSize: 20.5, frame: { width: 200, height: 200 },
        measureCache: { measure: () => 1000, clear: () => {} },
      });
      expect(result.fontSize).toBe(9);
    });

    it('uses linePitch for positioned line height', () => {
      const result = mustWrap('Hi', rect(200, 200), mockCtx, 'sans-serif', {
        minFontSize: 9, maxFontSize: 20.5, frame: { width: 200, height: 200 }, linePitch: 2,
      });
      expect(result.fontSize).toBe(20.5);
      expect(result.positionedLines![0].height).toBeCloseTo(20.5 * 2, 4);
    });

    it('uses inlineAir as the minimum clearance per side', () => {
      const ctx: any = {
        font: '',
        measureText: (text: string) => {
          const match = ctx.font.match(/(\d+(?:\.\d+)?)px/);
          const size = match ? Number(match[1]) : 16;
          return { width: text.length * size * 0.6 };
        },
      };
      const result = mustWrap('Hi', rect(100, 100), ctx, 'sans-serif', {
        minFontSize: 9, maxFontSize: 20.5, frame: { width: 100, height: 100 }, inlineAir: 40,
      });
      expect(result.fontSize).toBeGreaterThan(16.6);
      expect(result.fontSize).toBeLessThanOrEqual(20 / 1.2 + 1e-4);
    });

    it('clamps maxFontSize up to minFontSize', () => {
      const result = mustWrap('Hi', rect(200, 200), mockCtx, 'sans-serif', {
        minFontSize: 20, maxFontSize: 10, frame: { width: 200, height: 200 },
      });
      expect(result.fontSize).toBe(20);
    });

    it('translates a non-zero-origin contour back to source coordinates without an explicit frame', () => {
      const contour = rect(100, 100).map((point) => ({ x: point.x + 100, y: point.y + 50 }));
      const result = mustWrap('Hi', contour, mockCtx, 'sans-serif', { minFontSize: 9, maxFontSize: 20.5 });
      const line = result.positionedLines![0];
      expect(line.x).toBeGreaterThanOrEqual(100);
      expect(line.y).toBeGreaterThanOrEqual(50);
      expect(line.x + line.width).toBeLessThanOrEqual(200);
      expect(line.y + line.height).toBeLessThanOrEqual(150);
    });
  });
});
