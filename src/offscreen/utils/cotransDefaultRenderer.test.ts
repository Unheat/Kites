import { describe, it, expect, vi, beforeAll } from 'vitest';
import { createCanvas } from 'canvas';
import { calcHorizontal, compactSpecialSymbols, resizeRegionToFontSize, measureDefaultLayout, renderRegionDefault } from './cotransDefaultRenderer';
import { rotatePoint } from './renderer/regionGeometry';
import { fitFontSizeWithLines } from './typesetLayout';
import { sanitizeTypesetText } from '../../shared/utils/textCleaning';
import { loadHyphenationLanguage } from './hyphenation';

/** Minimal ctx: measureText returns 10px per character; font is a no-op setter. */
function mockCtx() {
  return {
    font: '',
    measureText: (t: string) => ({ width: t.length * 10 }),
  } as any;
}

/** Minimal ctx recording draw calls; measureText scales 0.6em per character. */
function recordingCtx() {
  const fills: Array<{ text: string; x: number; y: number; font: string; baseline: string }> = [];
  const strokes: Array<{ text: string; x: number; y: number }> = [];
  const fonts: string[] = [];
  let font = '';
  const ctx: any = {
    get font(): string { return font; },
    set font(value: string) { font = value; fonts.push(value); },
    textBaseline: '', textAlign: '', fillStyle: '', strokeStyle: '',
    lineJoin: '', miterLimit: 0, lineWidth: 0,
    measureText: (t: string) => {
      const match = ctx.font.match(/(\d+(?:\.\d+)?)px/);
      const size = match ? Number(match[1]) : 16;
      return { width: t.length * size * 0.6 };
    },
    save: () => {}, restore: () => {}, setTransform: () => {},
    fillText: (text: string, x: number, y: number) => {
      fills.push({ text, x, y, font: ctx.font, baseline: ctx.textBaseline });
    },
    strokeText: (text: string, x: number, y: number) => { strokes.push({ text, x, y }); },
  };
  return { ctx, fills, strokes, fonts };
}

describe('calcHorizontal', () => {
  it.each([
    { name: 'short text', text: 'Hello there', expected: ['Hello there'] },
    { name: 'long words in a wide box', text: 'the reinforcements arrive', expected: ['the reinforcements arrive'] },
  ])('keeps $name on a single line without hyphenation', ({ text, expected }) => {
    const { lineTexts } = calcHorizontal(mockCtx(), 10, text, 1000, 1000, true);
    expect(lineTexts).toEqual(expected);
  });

  it('hyphenates a long word that exceeds the line width', () => {
    // 'reinforcements' is 140px wide; box width 100px forces a syllable break.
    const { lineTexts } = calcHorizontal(mockCtx(), 10, 'the reinforcements arrive', 100, 80, true);
    expect(lineTexts.length).toBeGreaterThan(1);
    expect(lineTexts.some(l => l.endsWith('-'))).toBe(true);
    const joined = lineTexts.join('').replace(/[-\s]/g, '');
    expect(joined).toContain('reinforcements');
  });

  it.each(['', '   '])('returns no lines for blank text %j', (text) => {
    expect(calcHorizontal(mockCtx(), 10, text, 100, 100, true)).toEqual({ lineTexts: [], lineWidths: [] });
  });

  it('omits hyphen characters when hyphenate is false', () => {
    const { lineTexts } = calcHorizontal(mockCtx(), 10, 'the reinforcements arrive', 100, 80, false);
    expect(lineTexts.length).toBeGreaterThan(1);
    expect(lineTexts.every((line) => !line.endsWith('-'))).toBe(true);
  });

  it('expands maxWidth when maxHeight cannot hold the expected lines', () => {
    const { lineTexts, lineWidths } = calcHorizontal(mockCtx(), 10, 'aaaa bbbb cccc dddd', 50, 10, true);
    expect(Math.max(...lineWidths)).toBeGreaterThan(50);
    expect(lineTexts.length).toBeLessThan(4);
  });

  it('splits a single word wider than maxWidth into characters when no syllable break exists', () => {
    const { lineTexts, lineWidths } = calcHorizontal(mockCtx(), 10, 'abcdefghij', 50, 100, true, undefined, 'xx');
    expect(lineTexts).toEqual(['abcde', 'fghij']);
    expect(lineWidths).toEqual([50, 50]);
  });

  it('truncates fractional font sizes before measuring', () => {
    const ctx = mockCtx();
    const { lineTexts } = calcHorizontal(ctx, 10.9, 'Hello there', 1000, 1000, true);
    expect(lineTexts).toEqual(['Hello there']);
    expect(ctx.font).toContain('10px');
    expect(ctx.font).not.toContain('10.9px');
  });
});

describe('compactSpecialSymbols', () => {
  it.each([
    { input: '', expected: '' },
    { input: 'wait...', expected: 'wait…' },
    { input: 'really..', expected: 'really…' },
    { input: 'wait.', expected: 'wait.' },
    { input: '...wait', expected: '…wait' },
    { input: 'Stop!　Go', expected: 'Stop!Go' },
    { input: 'Stop!　　　Go', expected: 'Stop!Go' },
    { input: 'a　b', expected: 'a　b' },
    // Fusing "Teacher, please" caused mid-word char-slicing ("Teacher,p-"/"lease").
    { input: 'Teacher, please', expected: 'Teacher, please' },
    { input: 'Stop! Go', expected: 'Stop! Go' },
  ])('compacts $input to $expected', ({ input, expected }) => {
    expect(compactSpecialSymbols(input)).toBe(expected);
  });
});

/**
 * Builds an upright rectangular region at the origin.
 *
 * @param w - Box width in pixels.
 * @param h - Box height in pixels.
 * @param fontSize - Detected source font size.
 * @param originalText - Source text (character count drives the shrink loop).
 * @param translation - Translated text (character count drives the shrink loop).
 * @returns A region suitable for resizeRegionToFontSize.
 */
function region(w: number, h: number, fontSize: number, originalText: string, translation: string) {
  return {
    translation,
    originalText,
    fontSize,
    angle: 0,
    sourceLineCount: 1,
    polygon: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }],
    textColor: '#000000',
    strokeColor: '#FFFFFF',
    alignment: 'center' as const,
  };
}

describe('resizeRegionToFontSize (hybrid layout semantics)', () => {
  it('preserves detected font size for the measured multi-line layout engine', () => {
    // The old Cotrans grid loop reduced this 33px vertical region to 14px before
    // measuring English text. XianScan-style fitting owns that decision later.
    const r = region(33, 128, 33, '这样下去的话…', 'If this goes on...');
    const { fontSize } = resizeRegionToFontSize(r, 888, 1214);
    expect(fontSize).toBe(33);
  });

  it('never widens the box — the destination quad stays the detection min_rect', () => {
    const r = region(33, 128, 33, '这样下去的话…', 'If this goes on...');
    const { dstPoints } = resizeRegionToFontSize(r, 888, 1214);
    expect(dstPoints).toEqual(r.polygon);
  });

  it('leaves the font untouched when the translation is not longer than the source', () => {
    const r = region(120, 60, 24, 'aaaaaaaaaaaa', 'short');
    const { fontSize, dstPoints } = resizeRegionToFontSize(r, 888, 1214);
    expect(fontSize).toBe(24);
    expect(dstPoints).toEqual(r.polygon);
  });

  it('raises a sub-minimum font to font_size_minimum and scales the box to match', () => {
    // font_size_minimum = round((888 + 1214) / 200) = 11.
    // A tiny box forces the shrink loop below 11, so the box is scaled back up.
    const r = region(14, 14, 4, 'ab', 'a much longer translation than the source');
    const { fontSize, dstPoints } = resizeRegionToFontSize(r, 888, 1214);
    expect(fontSize).toBe(11);
    const width = Math.max(...dstPoints.map(p => p.x)) - Math.min(...dstPoints.map(p => p.x));
    expect(width).toBeGreaterThan(14);
  });

  it('clips the scaled destination quad to the page bounds', () => {
    const r = region(14, 14, 4, 'ab', 'a much longer translation than the source');
    // Page barely larger than the region: the upscaled quad must not escape it.
    const { dstPoints } = resizeRegionToFontSize(r, 20, 20);
    for (const p of dstPoints) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(20);
      expect(p.y).toBeLessThanOrEqual(20);
    }
  });

  it('preserves vertical source font size until measured line fitting', () => {
    const r = region(30, 150, 24, '先生', 'teacher');
    const { fontSize } = resizeRegionToFontSize(r, 1000, 1500);
    expect(fontSize).toBe(24);
  });

  it('unrotates a rotated region before scaling and rotates the scaled quad back', () => {
    const center = { x: 100, y: 100 };
    const base = [{ x: 93, y: 93 }, { x: 107, y: 93 }, { x: 107, y: 107 }, { x: 93, y: 107 }];
    const r = {
      ...region(14, 14, 4, 'ab', 'a much longer translation than the source'),
      angle: 30,
      polygon: base.map((p) => rotatePoint(p, center, -30)),
    };
    const { fontSize, dstPoints } = resizeRegionToFontSize(r, 888, 1214);
    expect(fontSize).toBe(11);
    expect(dstPoints).toHaveLength(4);
    const unrotated = dstPoints.map((p) => rotatePoint(p, center, 30));
    const xs = unrotated.map((p) => p.x);
    const ys = unrotated.map((p) => p.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(14 * (11 / 4), 4);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(14 * (11 / 4), 4);
  });

  it.each([0, -5])('falls back to the page minimum font size when fontSize is %s', (fontSize) => {
    const r = region(14, 14, fontSize, 'ab', 'a much longer translation than the source');
    const { fontSize: resolved, dstPoints } = resizeRegionToFontSize(r, 888, 1214);
    expect(resolved).toBe(11);
    expect(dstPoints).toEqual(r.polygon);
  });

  it('clips a scaled destination quad that extends past the page origin', () => {
    const r = {
      ...region(14, 14, 4, 'ab', 'a much longer translation than the source'),
      polygon: [{ x: -10, y: -10 }, { x: 4, y: -10 }, { x: 4, y: 4 }, { x: -10, y: 4 }],
    };
    const { fontSize, dstPoints } = resizeRegionToFontSize(r, 888, 1214);
    expect(fontSize).toBe(11);
    expect(dstPoints[0]).toEqual({ x: 0, y: 0 });
    for (const p of dstPoints) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(888);
      expect(p.y).toBeLessThanOrEqual(1214);
    }
  });
});

describe('shared default layout measurement', () => {
  it.each([undefined, 18])('matches the pre-existing exact renderer fit with cap %s', (cap) => {
    const ctx = createCanvas(400, 200).getContext('2d');
    const text = 'Wait... <br> Teacher, please stop!';
    const family = 'Georgia, serif';
    const expected = fitFontSizeWithLines(ctx, sanitizeTypesetText(compactSpecialSymbols(text)), family, 140, 100, 20, Math.min(48, cap ?? Infinity), 0.05);
    const measured = measureDefaultLayout(ctx, text, 140, 100, 20, cap, family);
    expect(measured).toEqual(expected);
    const metadata = region(140, 100, 20, '', text);
    const rendered = renderRegionDefault(ctx, metadata, metadata.polygon, 20, cap, family);
    expect(rendered).toMatchObject({ fontSize: measured.size, lineCount: measured.lines.length, lines: measured.lines });
    // Spacing must reproduce draw positions, not a rounded nominal multiplier.
    const drawCtx = createCanvas(400, 200).getContext('2d');
    const fillSpy = vi.spyOn(drawCtx, 'fillText');
    const drawn = renderRegionDefault(drawCtx, metadata, metadata.polygon, 20, cap, family)!;
    const draws = fillSpy.mock.calls;
    expect(draws.length).toBeGreaterThan(1);
    expect(draws[1][2] - draws[0][2]).toBeCloseTo(drawn.fontSize * drawn.lineSpacing);
  });

  it('lets a caller-supplied cap above 48px grow a previous fit', () => {
    // Regression: the cap used to be clamped to max(currentSize, 48), so an object already
    // fitted at 59px could never grow into a larger box even with a 120px slider ceiling.
    const ctx = createCanvas(800, 600).getContext('2d');
    const measured = measureDefaultLayout(ctx, 'A', 500, 500, 59, 120, 'Georgia, serif');
    expect(measured.size).toBeGreaterThan(48);
    expect(measured.size).toBeLessThanOrEqual(120);
  });
});

describe('CJK catalog family paint consistency', () => {
  const CJK_TEXT = 'どこに行くの？待って！';

  it.each([
    { name: 'Auto Balloon', fixed: false, typesetMode: undefined, isRounded: false, borderRadius: undefined },
    { name: 'Contour', fixed: true, typesetMode: 'contour' as const, isRounded: true, borderRadius: 60 },
  ])('paints $name CJK text with the selected CJK catalog family', ({ fixed, typesetMode, isRounded, borderRadius }) => {
    const { ctx, fills } = recordingCtx();
    const metadata: any = {
      translation: CJK_TEXT,
      originalText: CJK_TEXT,
      fontSize: 16,
      angle: 0,
      sourceLineCount: 1,
      polygon: [{ x: 0, y: 0 }, { x: 180, y: 0 }, { x: 180, y: 140 }, { x: 0, y: 140 }],
      textColor: '#000000',
      strokeColor: '#ffffff',
      alignment: 'center',
      fixed,
      typesetMode,
      isRounded,
      borderRadius,
    };
    const result = renderRegionDefault(ctx, metadata, metadata.polygon, 16, undefined, 'Klee One');
    expect(result).not.toBeNull();
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.every((fill) => /^(?:bold )?\d+(?:\.\d+)?px Klee One(?:,|$)/.test(fill.font))).toBe(true);
  });
});

describe('font family propagation', () => {
  it('measures text with custom fontFamily in calcHorizontal', () => {
    const ctx = mockCtx();
    const customFont = '"Comic Sans MS", "Comic Sans", cursive';
    calcHorizontal(ctx, 16, 'Hello world', 500, 500, true, customFont);
    expect(ctx.font).toContain(customFont);
  });

  it('preserves verbatim casing when rendering with any font family (no forced uppercase)', () => {
    const ctx = mockCtx();
    const comicFont = '"Anime Ace 2.0 BB", "Wild Words", sans-serif';
    const text = "I'm sorry, did you see him?";
    const measured = measureDefaultLayout(ctx, text, 300, 200, 16, undefined, comicFont);
    const fullText = measured.lines.join(' ');
    expect(fullText).toContain("I'm sorry");
    expect(fullText).toContain("did you see him?");
  });

  it('renders rotated speech bubble with ellipse typesetting and rigid affine transform', () => {
    const drawCtx = createCanvas(400, 400).getContext('2d');
    const transformSpy = vi.spyOn(drawCtx, 'setTransform');
    const fillSpy = vi.spyOn(drawCtx, 'fillText');

    // Create a 25-degree rotated quad for a speech bubble
    const angleRad = (25 * Math.PI) / 180;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    const cx = 150, cy = 150, w = 120, h = 80;
    const halfW = w / 2, halfH = h / 2;
    const rot = (x: number, y: number) => ({
      x: cx + x * cos - y * sin,
      y: cy + x * sin + y * cos,
    });
    const rotatedQuad = [
      rot(-halfW, -halfH),
      rot(halfW, -halfH),
      rot(halfW, halfH),
      rot(-halfW, halfH),
    ];

    const metadata: any = {
      translation: 'I cannot believe this is happening right now in this tilted manga panel',
      originalText: 'テスト',
      fontSize: 16,
      angle: 25,
      sourceLineCount: 2,
      polygon: rotatedQuad,
      textColor: '#000000',
      strokeColor: '#ffffff',
      alignment: 'center',
      sourceDirection: 'h',
      isRounded: true,
      borderRadius: 40,
    };

    const result = renderRegionDefault(drawCtx, metadata, rotatedQuad, 16);
    expect(result).not.toBeNull();
    expect(result!.lines.length).toBeGreaterThanOrEqual(2);
    expect(fillSpy).toHaveBeenCalled();
    // Verify affine transform was called with rotated basis vectors (non-zero b and c)
    expect(transformSpy).toHaveBeenCalled();
    const [a, b, c, d] = transformSpy.mock.calls[0];
    expect(Math.abs(b)).toBeGreaterThan(0.1); // sin(25deg) ≈ 0.42
    expect(Math.abs(c)).toBeGreaterThan(0.1);
    expect(a * d - b * c).toBeCloseTo(1.0, 2); // Rigid rotation determinant is 1.0
  });

  it('unfixed region strictly takes Route 1 Auto Balloon XianScan and ignores simple mode', () => {
    const drawCtx = createCanvas(400, 400).getContext('2d');
    const metadata: any = {
      translation: 'If this continues, we cannot win.',
      originalText: 'テスト',
      fontSize: 16,
      angle: 0,
      sourceLineCount: 1,
      polygon: [{ x: 5, y: 5 }, { x: 35, y: 5 }, { x: 35, y: 120 }, { x: 5, y: 120 }],
      textColor: '#000000',
      strokeColor: '#ffffff',
      alignment: 'center',
      fixed: false, // NOT fixed
      typesetMode: 'simple', // Stale or erroneous 'simple' flag must be ignored
      isRounded: false,
    };

    const result = renderRegionDefault(drawCtx, metadata, metadata.polygon, 16);
    expect(result).not.toBeNull();
    // Route 1 Auto Balloon XianScan fits with minSize = floor(16 * 0.5) = 8
    expect(result!.fontSize).toBe(8);
    expect(result!.lines.length).toBeGreaterThanOrEqual(4);
  });

  it('clamps left-edge line positioning to prevent off-canvas clipping', () => {
    const drawCtx = createCanvas(200, 200).getContext('2d');
    const fillSpy = vi.spyOn(drawCtx, 'fillText');
    const tlX = -2; // Polygon extends beyond or right at canvas boundary
    const metadata: any = {
      translation: 'Believe me',
      originalText: '信じて',
      fontSize: 16,
      angle: 0,
      sourceLineCount: 1,
      polygon: [{ x: tlX, y: 10 }, { x: tlX + 48, y: 10 }, { x: tlX + 48, y: 80 }, { x: tlX, y: 80 }],
      textColor: '#000000',
      strokeColor: '#ffffff',
      alignment: 'center',
      fixed: true,
      typesetMode: 'contour',
      isRounded: true,
      borderRadius: 15,
    };

    const result = renderRegionDefault(drawCtx, metadata, metadata.polygon, 16);
    expect(result).not.toBeNull();
    expect(fillSpy.mock.calls.length).toBeGreaterThan(0);
    // Verify all fillText draws have screen X (tl.x + lineX) >= 4
    for (const call of fillSpy.mock.calls) {
      const drawnX = call[1] as number;
      const screenX = tlX + drawnX;
      expect(screenX).toBeGreaterThanOrEqual(4);
    }
  });
});

describe('renderRegionDefault options', () => {
  it.each([
    { name: 'zero-width quad', dstPoints: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 }, { x: 0, y: 100 }] },
    { name: 'zero-height quad', dstPoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }] },
  ])('returns null for a $name', ({ dstPoints }) => {
    const { ctx } = recordingCtx();
    const metadata = region(100, 100, 16, 'テスト', 'Hello');
    expect(renderRegionDefault(ctx, metadata, dstPoints, 16)).toBeNull();
  });

  it('returns null for a whitespace-only translation', () => {
    const { ctx } = recordingCtx();
    const metadata = region(100, 100, 16, 'テスト', '   ');
    expect(renderRegionDefault(ctx, metadata, metadata.polygon, 16)).toBeNull();
  });

  it.each([
    { name: 'null', strokeColor: null, expectStroke: false },
    { name: 'transparent', strokeColor: 'transparent', expectStroke: false },
    { name: 'a color', strokeColor: '#ffffff', expectStroke: true },
  ])('handles strokeColor $name', ({ strokeColor, expectStroke }) => {
    const { ctx, fills, strokes } = recordingCtx();
    const metadata = { ...region(140, 100, 20, '', 'Hello world'), strokeColor };
    const result = renderRegionDefault(ctx, metadata, metadata.polygon, 20);
    expect(result).not.toBeNull();
    expect(fills.length).toBeGreaterThan(0);
    if (expectStroke) expect(strokes.length).toBeGreaterThan(0);
    else expect(strokes).toHaveLength(0);
  });

  it.each(['left', 'center', 'right'] as const)('positions lines with %s alignment', (alignment) => {
    const { ctx, fills } = recordingCtx();
    const metadata = { ...region(100, 100, 10, '', 'aa bbbbbbbbbb cccc'), alignment };
    const result = renderRegionDefault(ctx, metadata, metadata.polygon, 10);
    expect(result).not.toBeNull();
    expect(result!.lines).toEqual(['aa bbbbbbbbbb', 'cccc']);
    expect(result!.positionedLines).toBeUndefined();
    const widths = result!.lines.map((line) => line.length * result!.fontSize * 0.6);
    const maxWidth = Math.max(...widths);
    const base = (100 - maxWidth) / 2;
    fills.forEach((fill, index) => {
      const expected = base + (alignment === 'center' ? (maxWidth - widths[index]) / 2
        : alignment === 'right' ? maxWidth - widths[index] : 0);
      expect(fill.x).toBeCloseTo(expected, 4);
    });
  });

  it('draws contour positionedLines at their baselines and reports their spacing', () => {
    const { ctx, fills } = recordingCtx();
    const metadata = { ...region(200, 200, 16, '', 'Hello there friend'), fixed: true, typesetMode: 'contour' as const };
    const result = renderRegionDefault(ctx, metadata, metadata.polygon, 16);
    expect(result).not.toBeNull();
    expect(result!.positionedLines).toBeDefined();
    expect(result!.positionedLines!.length).toBe(result!.lineCount);
    expect(result!.lineCount).toBeGreaterThan(1);
    expect(result!.lineSpacing).toBeCloseTo(
      (result!.positionedLines![1].y - result!.positionedLines![0].y) / result!.fontSize, 4);
    fills.forEach((fill, index) => {
      expect(fill.y).toBeCloseTo(result!.positionedLines![index].baseline!, 4);
      expect(fill.baseline).toBe('alphabetic');
    });
  });

  it('keeps contour positioned baselines aligned when a blank line separates paragraphs', () => {
    const { ctx, fills } = recordingCtx();
    const metadata = { ...region(200, 200, 16, '', 'Hello\n\nWorld'), fixed: true, typesetMode: 'contour' as const };
    const result = renderRegionDefault(ctx, metadata, metadata.polygon, 16);
    expect(result).not.toBeNull();
    expect(result!.lines).toEqual(['Hello', 'World']);
    expect(result!.lineCount).toBe(2);
    expect(result!.positionedLines).toBeDefined();
    expect(result!.positionedLines!.length).toBe(2);
    expect(result!.positionedLines!.map((line) => line.text)).toEqual(['Hello', 'World']);
    fills.forEach((fill, index) => {
      expect(fill.y).toBeCloseTo(result!.positionedLines![index].baseline!, 4);
      expect(fill.baseline).toBe('alphabetic');
    });
    expect(result!.lineSpacing).toBeCloseTo(
      (result!.positionedLines![1].y - result!.positionedLines![0].y) / result!.fontSize, 4);
    expect(result!.lineSpacing).toBeGreaterThan(2);
  });

  it.each(['contour', 'simple'] as const)('honors the min font size override for fixed %s regions', (typesetMode) => {
    const metadata = { ...region(110, 90, 16, '', 'This is a much longer translation for a fixed contour box'), fixed: true, typesetMode };
    const defaultResult = renderRegionDefault(recordingCtx().ctx, metadata, metadata.polygon, 16);
    const overrideResult = renderRegionDefault(recordingCtx().ctx, metadata, metadata.polygon, 16,
      undefined, 'sans-serif', false, undefined, 'en', undefined, 18);
    expect(defaultResult).not.toBeNull();
    expect(overrideResult).not.toBeNull();
    expect(defaultResult!.fontSize).toBeLessThan(18);
    expect(overrideResult!.fontSize).toBeGreaterThanOrEqual(18);
  });

  it('renders bold text when isBold is set', () => {
    const { ctx, fills } = recordingCtx();
    const metadata = { ...region(200, 200, 16, '', 'Hello there friend'), fixed: true, typesetMode: 'contour' as const };
    const result = renderRegionDefault(ctx, metadata, metadata.polygon, 16, undefined, 'sans-serif', true);
    expect(result).not.toBeNull();
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.every((fill) => fill.font.startsWith('bold '))).toBe(true);
  });

  it('renders italic text when the region requests italic, matching Studio order before bold', () => {
    const { ctx, fills } = recordingCtx();
    const metadata = {
      ...region(200, 200, 16, '', 'Hello there friend'),
      fixed: true,
      typesetMode: 'contour' as const,
      isItalic: true,
    };
    const result = renderRegionDefault(ctx, metadata, metadata.polygon, 16, undefined, 'sans-serif', true);
    expect(result).not.toBeNull();
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.every((fill) => fill.font.startsWith('italic bold '))).toBe(true);
  });

  it('measures italic contour layout with the italic face it paints', () => {
    const { ctx, fills, fonts } = recordingCtx();
    const metadata = {
      ...region(200, 200, 16, '', 'Hello there friend'),
      fixed: true,
      typesetMode: 'contour' as const,
      isItalic: true,
    };
    const result = renderRegionDefault(ctx, metadata, metadata.polygon, 16);
    expect(result).not.toBeNull();
    expect(fills.length).toBeGreaterThan(0);
    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts.every((font) => font.startsWith('italic '))).toBe(true);
    expect(fills.every((fill) => fill.font.startsWith('italic '))).toBe(true);
  });

  it('uses an explicit frame instead of the destination quad dimensions', () => {
    const metadata = { ...region(200, 200, 16, '', 'Hello there friend'), fixed: true, typesetMode: 'contour' as const };
    const withoutFrame = renderRegionDefault(recordingCtx().ctx, metadata, metadata.polygon, 16)!;
    const withFrame = renderRegionDefault(recordingCtx().ctx, metadata, metadata.polygon, 16,
      undefined, 'sans-serif', false, undefined, 'en', { width: 50, height: 50 })!;
    expect(withFrame.fontSize).toBeLessThan(withoutFrame.fontSize);
  });

  it('uses the injected measure cache for contour layout', () => {
    const metadata = { ...region(200, 200, 16, '', 'Hello there friend'), fixed: true, typesetMode: 'contour' as const };
    const uncached = renderRegionDefault(recordingCtx().ctx, metadata, metadata.polygon, 16)!;
    const cached = renderRegionDefault(recordingCtx().ctx, metadata, metadata.polygon, 16,
      undefined, 'sans-serif', false, { measure: () => 1000, clear: () => {} })!;
    expect(uncached.fontSize).toBeGreaterThan(9);
    expect(cached.fontSize).toBe(9);
  });

  it('derives fixed mode from typesetMode when fixed is omitted', () => {
    const metadata = { ...region(200, 200, 30, '', 'Hi'), typesetMode: 'contour' as const };
    const derived = renderRegionDefault(recordingCtx().ctx, metadata, metadata.polygon, 30)!;
    const unfixed = renderRegionDefault(recordingCtx().ctx, { ...metadata, fixed: false }, metadata.polygon, 30)!;
    expect(derived.fontSize).toBeGreaterThan(60);
    expect(unfixed.fontSize).toBeLessThanOrEqual(48);
  });
});

describe('renderRegionDefault hyphenation targetLang', () => {
  beforeAll(async () => {
    await loadHyphenationLanguage('en');
  });

  it('forwards targetLang to the contour typesetter', () => {
    const metadata = { ...region(200, 200, 16, '', 'the reinforcements'), fixed: true, typesetMode: 'contour' as const };
    const english = renderRegionDefault(recordingCtx().ctx, metadata, metadata.polygon, 16,
      undefined, 'sans-serif', false, undefined, 'en')!;
    const unsupported = renderRegionDefault(recordingCtx().ctx, metadata, metadata.polygon, 16,
      undefined, 'sans-serif', false, undefined, 'xx')!;
    expect(english.fontSize).toBeGreaterThan(29.9);
    expect(unsupported.fontSize).toBeLessThan(20);
  });
});
