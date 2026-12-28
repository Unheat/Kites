import { describe, it, expect, beforeAll } from 'vitest';
import type { Point2D } from '../../../shared/utils/geometry';
import { largestFittingFontSize, searchFillPolicy, searchLastResort } from './fontSearch';
import { exactProfiledLineBreaks, optimalUniformLineBreaks, betterLineBreak, breaksOverflow } from './lineBreaks';
import { comicLineCapacity, resolveBalloonAir } from './profiles';
import { buildSegmentTemplates, buildSegmentMeasures } from './segments';
import { wrapTextContour } from './layout';
import { polygonInlineSpans } from './geometry';
import { loadHyphenationLanguage } from '../hyphenation';
import { WRAP_HYPHEN_MARKER } from '../typography/lineJoin';
import type { LineBreakResult, LineProfile, SegmentMeasure, WrapContourOptions } from './types';

/** Deterministic width-only mock; intentionally lacks actual/font bounds. */
function mockCanvas(seenFonts: string[] = []): CanvasRenderingContext2D {
  const ctx: any = {
    font: '', textAlign: 'start', textBaseline: 'alphabetic',
    measureText(text: string) {
      seenFonts.push(ctx.font);
      const match = ctx.font.match(/(\d+(?:\.\d+)?)px/);
      const size = match ? Number(match[1]) : 16;
      return { width: text.length * size * 0.6 };
    },
  };
  return ctx as CanvasRenderingContext2D;
}

/** Single rectangular contour in frame-local coordinates. */
function rect(width: number, height: number): Point2D[] {
  return [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
}

/** Fabricate a measured segment for DP tests. */
function segment(advance: number, extra: Partial<SegmentMeasure> = {}): SegmentMeasure {
  return { text: 'x', advance, trailingAdvance: 0, breakSuffixAdvance: 0,
    isMandatory: false, isHyphenBreak: false, breakPenalty: 0, ...extra };
}

/** Fabricate a profile for DP/comparator tests. */
function profile(width: number): LineProfile {
  return { y: 0, height: 10, left: 0, right: width, width, baseline: 8 };
}

/** Runs the solver for a valid frame and narrows away its null invalid-frame result. */
function mustWrap(...args: Parameters<typeof wrapTextContour>) {
  const result = wrapTextContour(...args);
  if (!result) throw new Error('Expected a layout for a valid frame');
  return result;
}

describe('contour core donor semantics', () => {
  beforeAll(async () => {
    await loadHyphenationLanguage('en');
    await loadHyphenationLanguage('de');
  });

  it('searches eight downward intervals then refines to 0.01px without rounding', () => {
    const result = largestFittingFontSize(9, 30, (size) => ({ size }), (candidate) => candidate.size <= 20.3);
    expect(result).not.toBeNull();
    expect(result!.size).toBeGreaterThan(20.2);
    expect(result!.size).toBeLessThanOrEqual(20.3 + 1e-6);
    expect(Number.isInteger(result!.size)).toBe(false);
  });

  it('evaluates the single candidate at maximum when minimum equals maximum', () => {
    expect(largestFittingFontSize(10, 10, (size) => ({ size }), (candidate) => candidate.size <= 10))
      .toEqual({ size: 10 });
    expect(largestFittingFontSize(10, 10, (size) => ({ size }), (candidate) => candidate.size < 10)).toBeNull();
  });

  it('evaluates only the maximum when maximum is below minimum', () => {
    expect(largestFittingFontSize(20, 10, (size) => ({ size }), (candidate) => candidate.size <= 10))
      .toEqual({ size: 10 });
  });

  it('returns the maximum immediately when the first probe fits', () => {
    expect(largestFittingFontSize(9, 30, (size) => ({ size }), (candidate) => candidate.size <= 30))
      .toEqual({ size: 30 });
  });

  it('returns null when no probe fits or every layout is null', () => {
    expect(largestFittingFontSize(9, 30, (size) => ({ size }), () => false)).toBeNull();
    expect(largestFittingFontSize(9, 30, () => null, () => true)).toBeNull();
  });

  it('retains clean text when it clears the minimum raster bucket without probing hyphenation', () => {
    const policies: boolean[] = [];
    const result = searchLastResort(9, 30, (size, lastResort) => {
      policies.push(lastResort);
      const limit = lastResort ? 20 : 14;
      return { fontSize: size, overflowed: size > limit };
    });
    expect(result.fontSize).toBeGreaterThan(13.9);
    expect(result.fontSize).toBeLessThanOrEqual(14 + 1e-6);
    expect(policies).not.toContain(true);
  });

  it('recovers a larger raster bucket with hyphenation when clean is pinned to the floor bucket', () => {
    const result = searchLastResort(9, 30, (size, lastResort) => ({
      fontSize: size,
      overflowed: size > (lastResort ? 12.4 : 9.4),
    }));
    expect(result.fontSize).toBeGreaterThan(12);
    expect(result.fontSize).toBeLessThanOrEqual(12.4 + 1e-6);
  });

  it('keeps clean text on a same-bucket tie (9.x versus 9.y)', () => {
    const result = searchLastResort(9, 30, (size, lastResort) => ({
      fontSize: size,
      overflowed: size > (lastResort ? 9.9 : 9.8),
    }));
    expect(result.fontSize).toBeGreaterThan(9.7);
    expect(result.fontSize).toBeLessThanOrEqual(9.8 + 1e-6);
  });

  it('uses hyphenation when clean never fits', () => {
    const result = searchLastResort(9, 30, (size, lastResort) => ({
      fontSize: size,
      overflowed: lastResort ? size > 12 : true,
    }));
    expect(result.fontSize).toBeGreaterThan(11.9);
    expect(result.fontSize).toBeLessThanOrEqual(12 + 1e-6);
  });

  it('returns the LastResort evaluation at the floor when nothing fits', () => {
    const result = searchLastResort(9, 30, (size, lastResort) => ({
      fontSize: size,
      overflowed: true,
      cost: lastResort ? 1 : 2,
    }));
    expect(result.fontSize).toBe(9);
    expect(result.cost).toBe(1);
  });

  it('fill policy takes a meaningfully larger split even far above the floor', () => {
    // Clean fits at ~12, split fits at ~15: +25% gain clears the fill threshold where the
    // donor policy would return the unbroken 12px line ("reinforcements" regression class).
    const evaluate = (size: number, lastResort: boolean) => ({
      fontSize: size,
      overflowed: size > (lastResort ? 15.2 : 12.2),
    });
    expect(searchFillPolicy(9, 30, evaluate).fontSize).toBeGreaterThan(15);
    expect(searchLastResort(9, 30, evaluate).fontSize).toBeLessThanOrEqual(12.2 + 1e-6);
  });

  it.each([
    { name: 'negligible gain (+9%)', splitLimit: 13.3, cleanLimit: 12.2, expectedMax: 12.2 },
    { name: 'exactly at the gain threshold boundary', splitLimit: 12, cleanLimit: 10, expectedMax: 10 },
    { name: 'split that only exists as overflow', splitLimit: 0, cleanLimit: 12.2, expectedMax: 12.2 },
  ])('fill policy keeps the clean fit for $name', ({ splitLimit, cleanLimit, expectedMax }) => {
    const evaluate = (size: number, lastResort: boolean) => ({
      fontSize: size,
      overflowed: size > (lastResort ? splitLimit : cleanLimit),
    });
    expect(searchFillPolicy(9, 30, evaluate).fontSize).toBeLessThanOrEqual(expectedMax + 1e-6);
  });

  it.each([
    { name: 'taxes each extra cut so spray-cut layouts need far more gain', splitLimit: 13, cleanLimit: 11, expectSplit: false },
    { name: 'accepts a multi-cut split only when it clears the taxed threshold', splitLimit: 22.6, cleanLimit: 11, expectSplit: true },
  ])('fill policy $name', ({ splitLimit, cleanLimit, expectSplit }) => {
    const evaluate = (size: number, lastResort: boolean) => ({
      fontSize: size,
      overflowed: size > (lastResort ? splitLimit : cleanLimit),
      discretionaryCuts: lastResort ? 5 : 0,
    });
    const fontSize = searchFillPolicy(9, 30, evaluate).fontSize;
    if (expectSplit) expect(fontSize).toBeGreaterThan(splitLimit - 0.1);
    else expect(fontSize).toBeLessThanOrEqual(cleanLimit + 1e-6);
  });

  it('fill policy charges the single long-word cut only the base threshold', () => {
    // One cut (the REINFORCEMENTS case): required stays at the base 0.2.
    const evaluate = (size: number, lastResort: boolean) => ({
      fontSize: size,
      overflowed: size > (lastResort ? 12.5 : 10),
      discretionaryCuts: lastResort ? 1 : 0,
    });
    expect(searchFillPolicy(9, 30, evaluate).fontSize).toBeGreaterThan(12.4);
  });

  it('fill policy uses the split when clean never fits', () => {
    const evaluate = (size: number, lastResort: boolean) => ({
      fontSize: size,
      overflowed: lastResort ? size > 13 : true,
    });
    expect(searchFillPolicy(9, 30, evaluate).fontSize).toBeGreaterThan(12.9);
  });

  it('fill policy preserves the donor uniform fallback when nothing fits', () => {
    const evaluate = (size: number, lastResort: boolean) => ({
      fontSize: size,
      overflowed: true,
      cost: lastResort ? 1 : 2,
    });
    const result = searchFillPolicy(9, 30, evaluate);
    expect(result.fontSize).toBe(9);
    expect(result.cost).toBe(1);
  });

  it('accepts a split that clears a custom minGain', () => {
    const evaluate = (size: number, lastResort: boolean) => ({
      fontSize: size,
      overflowed: size > (lastResort ? 12 : 10),
    });
    expect(searchFillPolicy(9, 30, evaluate).fontSize).toBeLessThanOrEqual(10 + 1e-6);
    expect(searchFillPolicy(9, 30, evaluate, 0.1).fontSize).toBeGreaterThan(11.9);
  });

  it('requires more gain per extra cut with a custom extraCutPenalty', () => {
    const evaluate = (size: number, lastResort: boolean) => ({
      fontSize: size,
      overflowed: size > (lastResort ? 15 : 10),
      discretionaryCuts: lastResort ? 2 : 0,
    });
    // Default 0.2 + 1 × 0.2 = 0.4 required: 15 > 10 × 1.4 = 14, so the split wins.
    expect(searchFillPolicy(9, 30, evaluate).fontSize).toBeGreaterThan(14.9);
    // Custom 0.2 + 1 × 0.6 = 0.8 required: 15 <= 10 × 1.8 = 18, so clean stays.
    expect(searchFillPolicy(9, 30, evaluate, 0.2, 0.6).fontSize).toBeLessThanOrEqual(10 + 1e-6);
  });

  it('treats a missing discretionaryCuts count as zero cuts', () => {
    const evaluate = (size: number, lastResort: boolean) => ({
      fontSize: size,
      overflowed: size > (lastResort ? 15 : 10),
    });
    expect(searchFillPolicy(9, 30, evaluate).fontSize).toBeGreaterThan(14.9);
  });

  it('orders candidates by overflow, then line count for all candidates, then cost', () => {
    const base = (overflowed: boolean, lines: number, cost: number): LineBreakResult => ({
      breaks: [], profiles: Array.from({ length: lines }, () => profile(10)), lines: [],
      width: 10, height: 10, overflowed, cost,
    });
    expect(betterLineBreak(base(false, 5, 100), base(true, 1, 1))).toBe(true);
    expect(betterLineBreak(base(true, 2, 100), base(true, 3, 1))).toBe(true);
    expect(betterLineBreak(base(false, 2, 50), base(false, 2, 60))).toBe(true);
    expect(betterLineBreak(base(false, 2, 70), base(false, 2, 60))).toBe(false);
  });

  it('prefers any candidate over a missing incumbent and rejects equal cost', () => {
    const base = (overflowed: boolean, lines: number, cost: number): LineBreakResult => ({
      breaks: [], profiles: Array.from({ length: lines }, () => profile(10)), lines: [],
      width: 10, height: 10, overflowed, cost,
    });
    expect(betterLineBreak(base(false, 1, 10), null)).toBe(true);
    expect(betterLineBreak(base(false, 2, 60), base(false, 2, 60))).toBe(false);
  });

  it('detects overflow with f32 epsilon, not a pixel tolerance', () => {
    expect(breaksOverflow([segment(100)], [1], [100])).toBe(false);
    // f32::EPSILON is below one ULP at 100; a distinct representable excess overflows.
    expect(breaksOverflow([segment(100 + 1e-5)], [1], [100])).toBe(true);
  });

  it('treats an empty breaks array as no overflow', () => {
    expect(breaksOverflow([segment(100)], [], [100])).toBe(false);
  });

  it('reports overflow when no widths are available', () => {
    expect(breaksOverflow([segment(50)], [1], [])).toBe(true);
  });

  it('reuses widths[0] for lines beyond the supplied widths', () => {
    expect(breaksOverflow([segment(50), segment(50)], [1, 2], [100])).toBe(false);
    expect(breaksOverflow([segment(50), segment(50)], [1, 2], [40])).toBe(true);
  });

  it('returns null when profiles are empty or request more lines than segments', () => {
    expect(exactProfiledLineBreaks([segment(10)], [], false)).toBeNull();
    expect(exactProfiledLineBreaks([segment(10)], [profile(100), profile(100)], false)).toBeNull();
  });

  it('allows suffix cuts only when hyphenation is enabled', () => {
    const segments = [segment(60, { breakSuffixAdvance: 10 }), segment(60)];
    expect(exactProfiledLineBreaks(segments, [profile(100), profile(100)], false)).toBeNull();
    const result = exactProfiledLineBreaks(segments, [profile(100), profile(100)], true);
    expect(result).not.toBeNull();
    expect(result!.breaks).toEqual([1, 2]);
    expect(result!.lines).toEqual([`x${WRAP_HYPHEN_MARKER}`, 'x']);
    expect(result!.overflowed).toBe(false);
  });

  it('stops extending a line at a mandatory break', () => {
    const segments = [segment(60, { isMandatory: true }), segment(60)];
    expect(exactProfiledLineBreaks(segments, [profile(100)], false)).toBeNull();
    const result = exactProfiledLineBreaks(segments, [profile(100), profile(100)], false);
    expect(result!.breaks).toEqual([1, 2]);
    expect(result!.lines).toEqual(['x', 'x']);
  });

  it('stops extending a line once raw advance exceeds the chord width', () => {
    expect(exactProfiledLineBreaks([segment(150), segment(10)], [profile(100)], false)).toBeNull();
    const result = exactProfiledLineBreaks([segment(150), segment(10)], [profile(100), profile(100)], false);
    expect(result!.breaks).toEqual([1, 2]);
    expect(result!.overflowed).toBe(true);
  });

  it('falls back to uniform cubic-badness DP, not a single synthetic line', () => {
    const segments = [segment(60), segment(60)];
    const result = optimalUniformLineBreaks(segments, 100, false);
    expect(result.breaks).toEqual([1, 2]);
    expect(result.overflowed).toBe(false);
    expect(result.lines).toHaveLength(2);
    // Donor uniform badness is raw cubic slack: 2 * (100 - 60)^3.
    expect(result.cost).toBeCloseTo(128000, 3);
  });

  it('marks a genuinely over-wide uniform fallback as overflowing', () => {
    const result = optimalUniformLineBreaks([segment(150)], 100, false);
    expect(result.breaks).toEqual([1]);
    expect(result.overflowed).toBe(true);
    expect(Number.isFinite(result.cost)).toBe(true);
  });

  it('returns an empty result for an empty segment stream', () => {
    const result = optimalUniformLineBreaks([], 100, false);
    expect(result.breaks).toEqual([]);
    expect(result.lines).toEqual([]);
    expect(result.overflowed).toBe(false);
    expect(result.width).toBe(0);
    expect(result.height).toBe(0);
  });

  it.each([0, -5, Number.NaN])('returns one non-overflowing line for extent %s', (extent) => {
    const result = optimalUniformLineBreaks([segment(150)], extent, false);
    expect(result.breaks).toEqual([1]);
    expect(result.lines).toEqual(['x']);
    expect(result.overflowed).toBe(false);
  });

  it('allows suffix cuts in the uniform fallback only when hyphenation is enabled', () => {
    const segments = [segment(60, { breakSuffixAdvance: 10 }), segment(60)];
    const clean = optimalUniformLineBreaks(segments, 100, false);
    expect(clean.breaks).toEqual([2]);
    expect(clean.overflowed).toBe(true);
    const hyphenated = optimalUniformLineBreaks(segments, 100, true);
    expect(hyphenated.breaks).toEqual([1, 2]);
    expect(hyphenated.lines).toEqual([`x${WRAP_HYPHEN_MARKER}`, 'x']);
    expect(hyphenated.overflowed).toBe(false);
  });

  it('preserves mandatory newline breaks and source offsets', () => {
    const templates = buildSegmentTemplates('AB\nCD', false);
    expect(templates).toHaveLength(2);
    // Donor marks the segment ending at a mandatory break as mandatory.
    expect(templates[0]).toMatchObject({ range: { start: 0, end: 2 }, nextOffset: 3, isMandatory: true });
    expect(templates[1]).toMatchObject({ range: { start: 3, end: 5 }, nextOffset: 5, isMandatory: false });
    const segments = buildSegmentMeasures('AB\nCD', (text) => text.length * 10, false);
    const result = exactProfiledLineBreaks(segments, [profile(1000), profile(1000)], false);
    expect(result!.lines).toEqual(['AB', 'CD']);
    expect(result!.breaks).toEqual([1, 2]);

    // CRLF is one mandatory suffix run, as in donor trim_mandatory_break_suffix.
    const crlf = buildSegmentTemplates('AB\r\nCD', false);
    expect(crlf).toHaveLength(2);
    expect(crlf[0]).toMatchObject({ range: { start: 0, end: 2 }, nextOffset: 4, isMandatory: true });
    expect(crlf[1]).toMatchObject({ range: { start: 4, end: 6 }, nextOffset: 6, isMandatory: false });
  });

  it('returns a single empty template and zero-advance measure for empty text', () => {
    expect(buildSegmentTemplates('', false)).toEqual([{
      range: { start: 0, end: 0 }, nextOffset: 0, isMandatory: false, breakSuffix: null,
      sourceText: '', text: '', trailingSpace: false, hyphenSuffix: false, isHyphenBreak: false,
      breakPenalty: 100,
    }]);
    const measures = buildSegmentMeasures('', (text) => text.length * 10, false);
    expect(measures).toHaveLength(1);
    expect(measures[0]).toMatchObject({ advance: 0, trailingAdvance: 0, breakSuffixAdvance: 0 });
  });

  it('splits a long word into hyphenated templates when hyphenation is enabled', () => {
    const templates = buildSegmentTemplates('extraordinary', true);
    expect(templates.length).toBeGreaterThan(1);
    expect(templates.slice(0, -1).every((template) => template.hyphenSuffix)).toBe(true);
    expect(templates.map((template) => template.sourceText).join('')).toBe('extraordinary');
    expect(buildSegmentTemplates('extraordinary', false)).toHaveLength(1);
  });

  it('forwards targetLang to hyphenation', () => {
    const german = buildSegmentTemplates('Geschwindigkeit', true, 'de');
    expect(german.length).toBeGreaterThan(1);
    expect(german.map((template) => template.sourceText).join('')).toBe('Geschwindigkeit');
    // Unsupported language tags stay whole even for a hyphenatable English word.
    expect(buildSegmentTemplates('extraordinary', true, 'xx')).toHaveLength(1);
  });

  it.each([
    { name: 'caps at the donor 64-line limit', frameHeight: 10_000, air: 0, ink: { before: 1, after: 0 }, lineHeight: 1, segmentCount: 1000, expected: 64 },
    { name: 'fits two lines in the available block', frameHeight: 100, air: 10, ink: { before: 50, after: 0 }, lineHeight: 20, segmentCount: 100, expected: 2 },
    { name: 'returns zero when the ink band exceeds the available block', frameHeight: 100, air: 10, ink: { before: 90, after: 0 }, lineHeight: 20, segmentCount: 100, expected: 0 },
  ])('comicLineCapacity $name', ({ frameHeight, air, ink, lineHeight, segmentCount, expected }) => {
    expect(comicLineCapacity(frameHeight, air, ink, lineHeight, segmentCount)).toBe(expected);
  });

  it('returns zero capacity for non-positive line height and caps at segmentCount', () => {
    expect(comicLineCapacity(100, 10, { before: 10, after: 0 }, 0, 100)).toBe(0);
    expect(comicLineCapacity(100, 10, { before: 10, after: 0 }, -5, 100)).toBe(0);
    expect(comicLineCapacity(10_000, 0, { before: 1, after: 0 }, 1, 3)).toBe(3);
  });

  it.each([
    { name: 'measured ink thickness', minimumAir: 4, ink: { before: 20, after: 5 }, expected: 25 },
    { name: 'configured minimum air', minimumAir: 30, ink: { before: 20, after: 5 }, expected: 30 },
  ])('resolveBalloonAir uses max(configured minimum air, measured ink thickness): $name', ({ minimumAir, ink, expected }) => {
    expect(resolveBalloonAir(minimumAir, ink)).toBe(expected);
  });

  it('measures fractional probe sizes without rounding the font string or result', () => {
    const seenFonts: string[] = [];
    const ctx = mockCanvas(seenFonts);
    const result = mustWrap('Hi', rect(200, 200), ctx, 'sans-serif', {
      minFontSize: 9, maxFontSize: 20.5, frame: { width: 200, height: 200 },
    });
    expect(result.fontSize).toBe(20.5);
    expect(seenFonts.some((font) => font.includes('20.5px'))).toBe(true);
  });

  it('uses injected measured metrics and reports actual-ink provenance with a baseline', () => {
    const result = mustWrap('Hi', rect(200, 200), mockCanvas(), 'sans-serif', {
      minFontSize: 9, maxFontSize: 20.5, frame: { width: 200, height: 200 },
      measureMetrics: (text, size) => ({ width: text.length * size * 0.6,
        actualBoundingBoxAscent: size * 0.7, actualBoundingBoxDescent: size * 0.2,
        actualBoundingBoxLeft: 0, actualBoundingBoxRight: text.length * size * 0.6 }),
    });
    expect(result.metricsSource).toBe('actual-ink');
    const line = result.positionedLines![0];
    expect(line.baseline! - line.y).toBeCloseTo(20.5 * 0.7, 4);
    expect(line.baseline).toBeGreaterThan(line.y);
    expect(line.baseline).toBeLessThan(line.y + line.height);
  });

  it('tags width-only Canvas mocks as advance-only fallback rather than claiming ink parity', () => {
    const result = mustWrap('Hi', rect(200, 200), mockCanvas(), 'sans-serif', {
      minFontSize: 9, maxFontSize: 20.5, frame: { width: 200, height: 200 },
    });
    expect(result.metricsSource).toBe('advance-only-fallback');
  });

  it('does not apply a 48px automatic ceiling', () => {
    const result = mustWrap('Hi', rect(600, 400), mockCanvas(), 'sans-serif', {
      minFontSize: 9, frame: { width: 600, height: 400 },
    });
    expect(result.fontSize).toBeGreaterThan(48);
  });

  it.each([
    { name: 'explicit zero-width frame', contour: rect(0, 0), options: { minFontSize: 9, frame: { width: 0, height: 100 } } },
    { name: 'explicit zero-height frame', contour: rect(200, 0), options: { minFontSize: 9, frame: { width: 200, height: 0 } } },
    { name: 'degenerate contour without a frame', contour: [{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }], options: { minFontSize: 9 } },
  ] as Array<{ name: string; contour: Point2D[]; options: WrapContourOptions }>)(
    'returns null when the resolved frame has no usable area: $name',
    ({ contour, options }) => {
      expect(wrapTextContour('Hi', contour, mockCanvas(), 'sans-serif', options)).toBeNull();
    }
  );

  it.each([
    { name: 'empty text', text: '', contour: rect(100, 100), expectedLines: [''] },
    { name: 'whitespace-only text', text: '   ', contour: rect(100, 100), expectedLines: [''] },
    { name: 'contour with fewer than three points', text: 'Hi', contour: [{ x: 0, y: 0 }, { x: 10, y: 10 }], expectedLines: ['Hi'] },
  ])('returns the fixed fallback layout for $name', ({ text, contour, expectedLines }) => {
    expect(wrapTextContour(text, contour, mockCanvas(), 'sans-serif')).toEqual({
      lines: expectedLines, fontSize: 14, width: 50, height: 20, overflowed: false,
    });
  });

  it('uses the fill policy to pick a larger hyphenated split', () => {
    const donor = mustWrap('the reinforcements', rect(200, 200), mockCanvas(), 'sans-serif', {
      minFontSize: 9, maxFontSize: 30, frame: { width: 200, height: 200 },
    });
    const fill = mustWrap('the reinforcements', rect(200, 200), mockCanvas(), 'sans-serif', {
      minFontSize: 9, maxFontSize: 30, frame: { width: 200, height: 200 }, sizingPolicy: 'fill',
    });
    expect(donor.fontSize).toBeLessThan(20);
    expect(fill.fontSize).toBe(30);
  });

  it('forwards targetLang to hyphenation', () => {
    const unsupported = mustWrap('the reinforcements', rect(200, 200), mockCanvas(), 'sans-serif', {
      minFontSize: 9, maxFontSize: 30, frame: { width: 200, height: 200 }, sizingPolicy: 'fill', targetLang: 'xx',
    });
    const english = mustWrap('the reinforcements', rect(200, 200), mockCanvas(), 'sans-serif', {
      minFontSize: 9, maxFontSize: 30, frame: { width: 200, height: 200 }, sizingPolicy: 'fill', targetLang: 'en',
    });
    expect(unsupported.fontSize).toBeLessThan(20);
    expect(english.fontSize).toBe(30);
  });

  it('applies bold and italic to every measured font spec', () => {
    const seenFonts: string[] = [];
    const result = mustWrap('Hi', rect(200, 200), mockCanvas(seenFonts), 'sans-serif', {
      minFontSize: 9, maxFontSize: 20.5, frame: { width: 200, height: 200 }, isBold: true, isItalic: true,
    });
    expect(result.fontSize).toBe(20.5);
    expect(seenFonts.length).toBeGreaterThan(0);
    expect(seenFonts.every((font) => font.startsWith('italic bold '))).toBe(true);
  });

  it('uses the injected measure cache for segment advances', () => {
    const result = mustWrap('Hi', rect(200, 200), mockCanvas(), 'sans-serif', {
      minFontSize: 9, maxFontSize: 20.5, frame: { width: 200, height: 200 },
      measureCache: { measure: () => 1000, clear: () => {} },
    });
    expect(result.fontSize).toBe(9);
  });

  it('uses linePitch for positioned line height', () => {
    const result = mustWrap('Hi', rect(200, 200), mockCanvas(), 'sans-serif', {
      minFontSize: 9, maxFontSize: 20.5, frame: { width: 200, height: 200 }, linePitch: 2,
    });
    expect(result.fontSize).toBe(20.5);
    expect(result.positionedLines![0].height).toBeCloseTo(20.5 * 2, 4);
  });

  it('uses inlineAir as the minimum clearance per side', () => {
    const result = mustWrap('Hi', rect(100, 100), mockCanvas(), 'sans-serif', {
      minFontSize: 9, maxFontSize: 20.5, frame: { width: 100, height: 100 }, inlineAir: 40,
    });
    expect(result.fontSize).toBeGreaterThan(16.6);
    expect(result.fontSize).toBeLessThanOrEqual(20 / 1.2 + 1e-4);
  });

  it('clamps maxFontSize up to minFontSize', () => {
    const result = mustWrap('Hi', rect(200, 200), mockCanvas(), 'sans-serif', {
      minFontSize: 20, maxFontSize: 10, frame: { width: 200, height: 200 },
    });
    expect(result.fontSize).toBe(20);
  });

  it('translates a non-zero-origin contour back to source coordinates without an explicit frame', () => {
    const contour = rect(100, 100).map((point) => ({ x: point.x + 100, y: point.y + 50 }));
    const result = mustWrap('Hi', contour, mockCanvas(), 'sans-serif', { minFontSize: 9, maxFontSize: 20.5 });
    const line = result.positionedLines![0];
    expect(line.x).toBeGreaterThanOrEqual(100);
    expect(line.y).toBeGreaterThanOrEqual(50);
    expect(line.x + line.width).toBeLessThanOrEqual(200);
    expect(line.y + line.height).toBeLessThanOrEqual(150);
  });
});

describe('polygonInlineSpans', () => {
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
});
