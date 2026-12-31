import { describe, it, expect, vi } from 'vitest';
import { applyTextObjectUpdates, getTypesetDisplayText, getTypesetMeasureContext, prepareInitialTextObject, recalculateBlockTypeset, resetContourFitMemo } from './studioTypeset';
import { fontSpec } from '../../offscreen/utils/typesetLayout';
import { availableTypesetModesFor, hasBubbleContour } from './typesetModes';
import type { TextObject } from '../types';

const object: TextObject = {
  id: 'dialogue', x: 0, y: 0, width: 200, height: 150,
  text: 'Hello world, this is dialogue with several words.',
  lines: ['canonical', 'pipeline lines'], fontSize: 16, fontFamily: 'sans-serif', color: '#000',
};

describe('Studio layout ownership', () => {
  it('retains canonical lines and fitted font on first display despite simple editing preference', () => {
    const initial = { ...object, typesetMode: 'simple' as const };
    expect(prepareInitialTextObject(initial)).toBe(initial);
  });

  it('initializes an object whose lines array is empty', () => {
    const empty = { ...object, lines: [] };
    const prepared = prepareInitialTextObject(empty);
    expect(prepared).not.toBe(empty);
    expect(prepared.lines?.length).toBeGreaterThan(0);
    expect(prepared.lines!.join(' ')).toBe(empty.text);
    expect(prepared.fontSize).toBeGreaterThan(0);
  });

  it('initializes missing layout with the object own engine, defaulting to balloon', () => {
    const simple = { ...object, lines: undefined, typesetMode: 'simple' as const };
    expect(prepareInitialTextObject(simple)).toMatchObject(recalculateBlockTypeset(
      simple.text, simple.fontFamily, simple.width, simple.height, simple.fontSize, 'simple'
    ));
    expect(prepareInitialTextObject(simple).typesetMode).toBe('simple');
    const noMode = { ...object, lines: undefined };
    expect(prepareInitialTextObject(noMode)).toMatchObject(recalculateBlockTypeset(
      noMode.text, noMode.fontFamily, noMode.width, noMode.height, noMode.fontSize, 'balloon'
    ));
  });

  it('does not reflow selection, paint, no-op edits, or engine changes', () => {
    expect(applyTextObjectUpdates(object, {}, 'simple')).toBe(object);
    expect(applyTextObjectUpdates(object, { text: object.text }, 'simple')).toBe(object);
    for (const updates of [{ color: '#fff' }, { x: 50 }, { typesetMode: 'simple' as const }]) {
      const updated = applyTextObjectUpdates(object, updates, 'simple');
      expect(updated.lines).toBe(object.lines);
      expect(updated.fontSize).toBe(object.fontSize);
    }
  });

  it('uses explicit engine, then object preference, then global mode on actual edits', () => {
    const text = 'New dialogue with enough words to wrap inside this box.';
    const expectedSimple = recalculateBlockTypeset(text, object.fontFamily, object.width, object.height, 16, 'simple');
    expect(applyTextObjectUpdates(object, { text }, 'simple')).toMatchObject(expectedSimple);
    expect(applyTextObjectUpdates({ ...object, typesetMode: 'simple' }, { text }, 'balloon')).toMatchObject(expectedSimple);
    const override = applyTextObjectUpdates({ ...object, typesetMode: 'simple' }, { text }, 'simple', 'balloon');
    expect(override).toMatchObject(recalculateBlockTypeset(text, object.fontFamily, object.width, object.height, 16, 'balloon'));
  });

  it.each([
    { fontFamily: 'serif' }, { fontSize: 20 }, { bold: true }, { italic: true },
    { uppercase: true }, { lowercase: true }, { width: 180 }, { height: 120 },
    { charStyles: [{ fontSize: 24 }] }, { charStyles: [{ bold: true }] }, { charStyles: [{ italic: true }] },
    { lineSpacing: 1.5 }, { letterSpacing: 2 },
    { text: 'New text' },
  ])('invalidates measured lines for layout edit %j', (updates) => {
    const updated = applyTextObjectUpdates(object, updates);
    expect(updated.lines).not.toBe(object.lines);
  });

  it('does not reflow rich color/stroke-only edits, including null style slots', () => {
    const charStyles = [{ color: '#fff', strokeColor: '#000', strokeWidth: 4 }, null];
    expect(applyTextObjectUpdates(object, { charStyles }).lines).toBe(object.lines);
    const bold = { ...object, charStyles: [{ bold: true }] };
    expect(applyTextObjectUpdates(bold, { charStyles: [{ bold: true, color: '#fff' }] }).lines).toBe(object.lines);
  });

  it.each(['simple', 'balloon'] as const)('measures object-level bold, italic, and tracking in %s mode', (mode) => {
    const ctx = getTypesetMeasureContext()!;
    const fonts: string[] = [];
    const tracking: string[] = [];
    const measure = ctx.measureText.bind(ctx);
    const spy = vi.spyOn(ctx, 'measureText').mockImplementation((text) => {
      fonts.push(ctx.font);
      tracking.push(ctx.letterSpacing);
      return measure(text);
    });
    try {
      recalculateBlockTypeset(object.text, 'sans-serif', 200, 150, 16, mode, {
        bold: true, italic: true, letterSpacing: 2,
      });
      expect(fonts.length).toBeGreaterThan(0);
      expect(fonts.every((font) => font.startsWith('italic bold '))).toBe(true);
      expect(tracking.every((value) => value === '2px')).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    { fontFamily: 'sans-serif', text: 'Hello world from a simple caption' },
    { fontFamily: 'Comic Neue', text: 'Hello world from a simple caption' },
    { fontFamily: 'Comic Neue', text: 'どこに行くの？' },
  ])('measures simple mode with the shared font stack for $fontFamily', ({ fontFamily, text }) => {
    const ctx = getTypesetMeasureContext()!;
    const fonts: string[] = [];
    const spy = vi.spyOn(ctx, 'measureText').mockImplementation((value: string) => {
      fonts.push(ctx.font);
      return { width: value.length * 10 } as TextMetrics;
    });
    try {
      recalculateBlockTypeset(text, fontFamily, 200, 150, 16, 'simple');
    } finally {
      spy.mockRestore();
    }
    expect(fonts.length).toBeGreaterThan(0);
    const expectedStack = fontSpec(16, fontFamily, text).replace(/^16px /, '');
    // Canvas font parsers may re-quote multi-word family names; compare unquoted tokens.
    const normalize = (value: string) => value.replace(/"([^"]+)"/g, '$1');
    expect(fonts.every((font) =>
      normalize(font.replace(/^\d+(?:\.\d+)?px /, '')) === normalize(expectedStack))).toBe(true);
    if (fontFamily === 'sans-serif') {
      expect(fonts.every((font) => !font.includes('"sans-serif"'))).toBe(true);
    }
  });

  it('measures casing before layout and keeps object source text intact', () => {
    const updated = applyTextObjectUpdates(object, { uppercase: true }, 'simple');
    expect(updated.lines?.join(' ')).toBe(object.text.toUpperCase());
    expect(updated.text).toBe(object.text);
    expect(getTypesetDisplayText('MiXeD', { uppercase: true, lowercase: true })).toBe('MIXED');
    expect(getTypesetDisplayText('MiXeD', { lowercase: true })).toBe('mixed');
  });

  it('pins contour reflow to a manual fontSize so the size slider holds its value', () => {
    const contourStyle = { borderRadius: 0 };
    const pinnedUp = recalculateBlockTypeset(object.text, 'sans-serif', 200, 150, 16, 'contour', contourStyle, 24);
    const pinnedDown = recalculateBlockTypeset(object.text, 'sans-serif', 200, 150, 16, 'contour', contourStyle, 11);
    // The solver renders exactly the dragged size in both directions instead of
    // auto-fitting and snapping the slider back.
    expect(pinnedUp.fontSize).toBe(24);
    expect(pinnedDown.fontSize).toBe(11);
    expect(pinnedUp.lines).not.toEqual(pinnedDown.lines);
  });

  it('keeps contour auto-fit when no manual size pin is supplied', () => {
    const contourStyle = { borderRadius: 0 };
    const auto = recalculateBlockTypeset(object.text, 'sans-serif', 200, 150, 16, 'contour', contourStyle);
    expect(auto.fontSize).toBeGreaterThan(0);
    // Auto-fit is not the pinned value: the floor stays the readability minimum.
    expect(auto.fontSize).not.toBe(11);
  });

  it('preserves a dragged fontSize through applyTextObjectUpdates on contour objects', () => {
    // Contour fitting is only available to objects that actually own a bubble polygon.
    const contour = {
      ...object, typesetMode: 'contour' as const, lines: undefined,
      contourPoints: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 150 }, { x: 0, y: 150 }],
    };
    const updated = applyTextObjectUpdates(contour, { fontSize: 24 }, 'contour');
    expect(updated.fontSize).toBe(24);
    // Later geometry edits drop the pin and auto-fit again from the readability floor.
    const resized = applyTextObjectUpdates(updated, { width: 180 }, 'contour');
    expect(resized.fontSize).not.toBe(24);
  });
});

describe('Studio Algorithmic Typeset & Line Reflow', () => {
  const sampleVietnamese =
    'Tôi không thể tin, nhưng C&C là một tổ chức, không thể được coi là một kẻ tự do.';

  it('automatically reflows lines and adjusts font size when box aspect ratio changes', () => {
    // Narrow and tall box (e.g. 100 x 300)
    const tall = recalculateBlockTypeset(sampleVietnamese, 'WildWords', 100, 300, 16);
    expect(tall.lines.length).toBeGreaterThanOrEqual(6);
    expect(tall.fontSize).toBeGreaterThanOrEqual(8);

    // Wide and short box (e.g. 350 x 100)
    const wide = recalculateBlockTypeset(sampleVietnamese, 'WildWords', 350, 100, 16);
    expect(wide.lines.length).toBeLessThan(tall.lines.length);
    expect(wide.lines.length).toBeLessThanOrEqual(4);

    // Large box (e.g. 500 x 400) should yield larger font size than tall narrow box
    const large = recalculateBlockTypeset(sampleVietnamese, 'WildWords', 500, 400, 16);
    expect(large.fontSize).toBeGreaterThan(tall.fontSize);
  });

  it('lets Auto Balloon scale past the legacy 48px ceiling up to the slider maximum', () => {
    // The reported regression: a short title in a big free box snapped back to 48px.
    const big = recalculateBlockTypeset('BIG TITLE!', 'WildWords', 500, 400, 90, 'balloon');
    expect(big.fontSize).toBeGreaterThan(48);
  });

  it('handles empty or blank text gracefully with fallback', () => {
    const res = recalculateBlockTypeset('', 'WildWords', 100, 100, 18);
    expect(res.fontSize).toBe(18);
    expect(res.lines).toEqual([]);
  });

  it.each([
    { width: 5, height: 5 },
    { width: 0, height: 100 },
    { width: 100, height: 0 },
    { width: -10, height: 100 },
    { width: 100, height: -5 },
  ])('safeguards against zero, negative, or tiny dimensions ($width x $height)', ({ width, height }) => {
    const res = recalculateBlockTypeset('Hello', 'WildWords', width, height, 14);
    expect(res.fontSize).toBe(14);
    expect(res.lines).toEqual(['Hello']);
  });

  it('reflows dialogue containing soft newlines when stretched wide', () => {
    const textWithNewlines = 'How\nabout\nplaying\nBabu\nBabu\ngame?';
    // Tall and narrow (80 x 300)
    const tall = recalculateBlockTypeset(textWithNewlines, 'WildWords', 80, 300, 16);
    expect(tall.lines.length).toBeGreaterThanOrEqual(4);

    // Stretched wide (450 x 100) -> should reflow into fewer lines (1 or 2 lines)
    const wide = recalculateBlockTypeset(textWithNewlines, 'WildWords', 450, 100, 16);
    expect(wide.lines.length).toBeLessThan(tall.lines.length);
    expect(wide.lines.length).toBeLessThanOrEqual(2);
  });

  it.each(['balloon', 'simple', 'contour'] as const)(
    'un-hyphenates soft line-break syllables when box is widened in %s mode',
    (mode) => {
      const textWithHyphen = 'Summer at the\ncom-\nmunity pool with my\nsisters';
      // Persisted pipeline lines set this marker; authored text keeps its newlines instead.
      const generated = { textFromGeneratedLines: true };
      // Widened box (300 x 200) where "community" fits comfortably on one line
      const wide = recalculateBlockTypeset(textWithHyphen, 'sans-serif', 300, 200, 18, mode, generated);
      const joined = wide.lines.join(' ');
      expect(joined).toContain('community');
      expect(joined).not.toContain('com-munity');
      expect(joined).not.toContain('com- munity');
    },
  );

  it('does not heal soft hyphen line breaks in authored text', () => {
    const authored = 'Summer at the com-\nmunity pool';
    const result = recalculateBlockTypeset(authored, 'sans-serif', 400, 300, 16, 'simple', {
      textFromGeneratedLines: false,
    });
    expect(result.lines).toEqual(['Summer at the com-', 'munity pool']);
  });

  it('rejects whitespace-only text with the fallback size and original lines', () => {
    const result = recalculateBlockTypeset('   ', 'sans-serif', 200, 150, 18, 'simple');
    expect(result).toEqual({ fontSize: 18, lines: ['   '] });
  });

  it('applies bold, italic, tracking, and casing during contour reflow', () => {
    const ctx = getTypesetMeasureContext()!;
    const fonts: string[] = [];
    const tracking: string[] = [];
    const measure = ctx.measureText.bind(ctx);
    const spy = vi.spyOn(ctx, 'measureText').mockImplementation((text) => {
      fonts.push(ctx.font);
      tracking.push(ctx.letterSpacing);
      return measure(text);
    });
    try {
      recalculateBlockTypeset(object.text, 'sans-serif', 200, 150, 16, 'contour', {
        bold: true, italic: true, letterSpacing: 2,
      });
      expect(fonts.length).toBeGreaterThan(0);
      expect(fonts.every((font) => font.startsWith('italic bold '))).toBe(true);
      expect(tracking.every((value) => value === '2px')).toBe(true);
    } finally {
      spy.mockRestore();
    }
    const contour = {
      ...object, typesetMode: 'contour' as const, lines: undefined,
      contourPoints: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 150 }, { x: 0, y: 150 }],
    };
    const uppercased = applyTextObjectUpdates(contour, { uppercase: true }, 'contour');
    expect(uppercased.lines?.join(' ')).toBe(object.text.toUpperCase());
  });

  it('reflows contour objects when lineSpacing or charStyles metrics change', () => {
    const contour = {
      ...object, typesetMode: 'contour' as const,
      contourPoints: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 150 }, { x: 0, y: 150 }],
    };
    const spaced = applyTextObjectUpdates(contour, { lineSpacing: 1.5 }, 'contour');
    expect(spaced.lines).not.toBe(contour.lines);
    const styled = applyTextObjectUpdates(contour, { charStyles: [{ fontSize: 24 }] }, 'contour');
    expect(styled.lines).not.toBe(contour.lines);
  });

  it('fits vertical CJK columns in contour mode', () => {
    const text = 'こんにちは、元気ですか？今日もいい天気ですね。';
    const result = recalculateBlockTypeset(text, 'sans-serif', 100, 120, 16, 'contour', { isVertical: true });
    expect(result.lines.length).toBeGreaterThan(1);
    expect(result.lines.join('')).toBe(text);
  });

  it('un-hyphenates WRAP_HYPHEN_MARKER marker splits when box is widened in Auto Balloon mode', () => {
    // Regression: the Balanced Fit route used to run a lowercase-only regex that missed
    // the Word Joiner marker, letting wrapText glue "Every-\u2060" + "one" into a
    // permanently hyphenated "Every-one" on a single line after widening.
    const markerText = 'Every-\u2060\none else is also\nin a state of being\nunable to fight.';
    const wide = recalculateBlockTypeset(markerText, 'sans-serif', 300, 200, 18, 'balloon', {
      textFromGeneratedLines: true,
    });
    const joined = wide.lines.join(' ');
    expect(joined).not.toContain('\u2060');
    expect(joined).not.toContain('Every-');
    expect(joined.replace(/\s+/g, ' ')).toContain('Everyone else is also');
  });

  it('preserves box height on manual resize and updates reflowed lines when width changes', () => {
    const multiLineObject: TextObject = {
      ...object,
      width: 100,
      height: 200,
      text: 'This is a long sentence that occupies multiple lines inside a narrow speech bubble container.',
      typesetMode: 'contour',
    };
    // Widening from 100 to 400 reduces line count while preserving height
    const widened = applyTextObjectUpdates(multiLineObject, { width: 400 });
    expect(widened.width).toBe(400);
    expect(widened.height).toBe(200);
    expect(widened.lines?.length).toBeLessThan(recalculateBlockTypeset(multiLineObject.text, multiLineObject.fontFamily, 100, 200, 16, 'contour').lines.length);

    // Height can be resized independently in any direction
    const resizedHeight = applyTextObjectUpdates(multiLineObject, { height: 350 });
    expect(resizedHeight.height).toBe(350);
  });

  it('fits dialogue into Koharu contour using generated bubble contour when contourPoints is omitted', () => {
    const text = 'Wait... Teacher, please stop right now before it is too late!';
    const result = recalculateBlockTypeset(text, 'sans-serif', 220, 160, 16, 'contour', {
      borderRadius: 40,
    });
    expect(result.lines.length).toBeGreaterThanOrEqual(2);
    expect(result.fontSize).toBeGreaterThanOrEqual(8);
  });

  it('fits dialogue into exact custom contour polygon when contourPoints are provided', () => {
    const text = 'Hello world from custom contour';
    const customContour = [
      { x: 10, y: 10 },
      { x: 200, y: 10 },
      { x: 200, y: 150 },
      { x: 10, y: 150 },
    ];
    const result = recalculateBlockTypeset(text, 'sans-serif', 200, 150, 16, 'contour', {
      contourPoints: customContour,
    });
    expect(result.lines.length).toBeGreaterThanOrEqual(1);
    expect(result.fontSize).toBeGreaterThanOrEqual(8);
  });

  it('returns Koharu scanline placements from contour routes and drops them elsewhere', () => {
    const text = 'Wait... Teacher, please stop right now before it is too late!';
    const contour = recalculateBlockTypeset(text, 'sans-serif', 220, 160, 16, 'contour', {
      borderRadius: 40,
    });
    expect(contour.positionedLines).toBeDefined();
    expect(contour.positionedLines!.length).toBe(contour.lines.length);
    for (const pl of contour.positionedLines!) {
      expect([pl.x, pl.y, pl.width, pl.height].every((v) => Number.isFinite(v))).toBe(true);
      // Baseline is optional but, when supplied by the solver, must be finite.
      if (pl.baseline !== undefined) expect(Number.isFinite(pl.baseline)).toBe(true);
    }
    // Simple/balloon routes keep even spacing (Koharu's non-balloon fallback).
    const simple = recalculateBlockTypeset(text, 'sans-serif', 220, 160, 16, 'simple');
    expect(simple.positionedLines).toBeUndefined();
  });

  it('keeps authored newlines when text did not come from generated layout lines', () => {
    const authored = 'First thought\nSecond thought';
    const simple = recalculateBlockTypeset(authored, 'sans-serif', 400, 300, 16, 'simple');
    expect(simple.lines).toEqual(['First thought', 'Second thought']);

    const contour = recalculateBlockTypeset(authored, 'sans-serif', 400, 300, 16, 'contour');
    expect(contour.lines.length).toBeGreaterThanOrEqual(2);
    expect(contour.lines.some((line) => line.includes('thought Second'))).toBe(false);
  });

  it('grows Caption Box glyphs while keeping the persisted word-to-line structure', () => {
    const lines = ['A short caption', 'with two lines'];
    const text = lines.join('\n');
    const small = recalculateBlockTypeset(text, 'sans-serif', 120, 80, 10, 'simple', { lines });
    const large = recalculateBlockTypeset(text, 'sans-serif', 400, 240, 10, 'simple', { lines });
    expect(small.lines).toEqual(lines);
    expect(large.lines).toEqual(lines);
    expect(large.fontSize).toBeGreaterThan(small.fontSize);
    expect(large.fontSize).toBeGreaterThan(10);
  });

  it('keeps a manually pinned Caption Box size instead of auto-growing it', () => {
    const lines = ['A short caption', 'with two lines'];
    const updated = applyTextObjectUpdates(
      { ...object, typesetMode: 'simple', text: lines.join('\n'), lines }, { fontSize: 20 }, 'simple'
    );
    expect(updated.fontSize).toBe(20);
    expect(updated.lines).toEqual(lines);
  });

  it('re-wraps Bubble Contour words when the box changes, even if persisted lines exist', () => {
    const lines = ['The quick brown fox', 'jumps over the lazy dog', 'while everyone watches.'];
    const text = lines.join('\n');
    const narrow = recalculateBlockTypeset(text, 'sans-serif', 130, 260, 16, 'contour', { lines });
    const wide = recalculateBlockTypeset(text, 'sans-serif', 360, 120, 16, 'contour', { lines });
    expect(narrow.lines.join(' ')).toBe(lines.join(' '));
    expect(wide.lines.join(' ')).toBe(lines.join(' '));
    expect(narrow.lines).not.toEqual(lines);
    expect(wide.lines).not.toEqual(narrow.lines);
  });

  it('heals soft hyphen line breaks only for generated layout text', () => {
    const generated = 'Summer at the com-\nmunity pool';
    const healed = recalculateBlockTypeset(generated, 'sans-serif', 400, 300, 16, 'simple', {
      textFromGeneratedLines: true,
    });
    expect(healed.lines.join(' ')).toContain('community');
    expect(healed.lines.join(' ')).not.toContain('com-');
  });

  it('clears the generated-text marker when the user edits text', () => {
    const generated: TextObject = { ...object, textFromGeneratedLines: true };
    const edited = applyTextObjectUpdates(generated, { text: 'Typed\nlines' }, 'simple');
    expect(edited.textFromGeneratedLines).toBe(false);
    expect(edited.text).toBe('Typed\nlines');
  });

  describe('CJK Vertical Layout & Column Wrapping', () => {
    const japaneseDialogue = 'こんにちは、元気ですか？今日もいい天気ですね。';

    it('wraps CJK text into vertical columns based on box height when isVertical is true', () => {
      // In a tall box of height 120 and width 100, wrapping by height creates multiple vertical columns
      const vertical = recalculateBlockTypeset(japaneseDialogue, 'sans-serif', 100, 120, 16, 'simple', {
        isVertical: true,
      });

      expect(vertical.lines.length).toBeGreaterThan(1);
      // Each column height must not exceed the vertical character capacity
      for (const col of vertical.lines) {
        expect(col.length).toBeLessThanOrEqual(Math.ceil((120 - 8) / (16 * 1.15)));
      }
    });

    it('stays in horizontal layout for Latin text even when isVertical is true', () => {
      const englishText = 'This is an English dialogue that should never be stacked vertically.';
      const horizontal = recalculateBlockTypeset(englishText, 'WildWords', 100, 200, 16, 'simple', {
        isVertical: true,
      });

      // Horizontal wrapping produces word-based lines, not character chunks
      expect(horizontal.lines[0]).toContain(' ');
    });

    it('respects explicit newlines as manual column breaks', () => {
      const forcedColumns = 'こんにち\nは世界';
      const res = recalculateBlockTypeset(forcedColumns, 'sans-serif', 200, 300, 16, 'simple', {
        isVertical: true,
      });

      expect(res.lines.length).toBe(2);
      expect(res.lines[0]).toBe('こんにち');
      expect(res.lines[1]).toBe('は世界');
    });

    it('adapts font size in balloon mode so columns fit within container bounds', () => {
      // Narrow vertical manga bubble (60 x 200)
      const res = recalculateBlockTypeset('こんにちは世界', 'sans-serif', 60, 200, 24, 'balloon', {
        isVertical: true,
      });

      expect(res.lines.length).toBeGreaterThanOrEqual(1);
      // Total column width must fit within container width
      const colWidth = res.fontSize * 1.3;
      expect(res.lines.length * colWidth).toBeLessThanOrEqual(60);
    });

    it('reflows CJK text into vertical columns when isVertical is updated on TextObject', () => {
      const cjkObj: TextObject = {
        id: 'cjk-bubble', x: 0, y: 0, width: 80, height: 200,
        text: '我不知道你在说什么',
        lines: ['我不知道你在说什么'], fontSize: 16, fontFamily: 'sans-serif', color: '#000',
      };

      const updated = applyTextObjectUpdates(cjkObj, { isVertical: true }, 'balloon');
      expect(updated.isVertical).toBe(true);
      expect(updated.lines!.length).toBeGreaterThan(1);
      expect(updated.lines!.join('')).toBe(cjkObj.text);
      expect(updated.lines!.every((column) => column.length <= 6)).toBe(true);
    });

    it('returns to horizontal wrapping when isVertical is toggled back to false', () => {
      const cjkObj: TextObject = {
        id: 'cjk-bubble', x: 0, y: 0, width: 80, height: 200,
        text: '我不知道你在说什么', lines: undefined,
        isVertical: true, fontSize: 16, fontFamily: 'sans-serif', color: '#000',
      };
      const updated = applyTextObjectUpdates(cjkObj, { isVertical: false }, 'simple');
      expect(updated.isVertical).toBe(false);
      expect(updated.lines).toEqual(['我不知道你在说什么']);
    });
  });
});

describe('live resize contour refit', () => {
  /** @returns Rectangular chamber outline used as the detected bubble polygon. */
  function chamber(scale = 1): Array<{ x: number; y: number }> {
    return [
      { x: Math.round(10 * scale), y: Math.round(10 * scale) },
      { x: Math.round(190 * scale), y: Math.round(10 * scale) },
      { x: Math.round(190 * scale), y: Math.round(140 * scale) },
      { x: Math.round(10 * scale), y: Math.round(140 * scale) },
    ];
  }

  const text = 'The fresh armpits of a high school girl are so delicious.';

  it('reuses one solve for an identical request', () => {
    resetContourFitMemo();
    const style = { contourPoints: chamber() };
    const first = recalculateBlockTypeset(text, 'sans-serif', 200, 150, 16, 'contour', style);
    const second = recalculateBlockTypeset(text, 'sans-serif', 200, 150, 16, 'contour', style);
    // The memo answers instead of paying a second binary search + DP pass.
    expect(second).toBe(first);
  });

  it('re-fits when the box and its contour scale together, as a resize drag produces', () => {
    resetContourFitMemo();
    const base = recalculateBlockTypeset(text, 'sans-serif', 200, 150, 16, 'contour', { contourPoints: chamber(1) });
    // Studio scales contourPoints with the box on every resize frame.
    const scaled = recalculateBlockTypeset(text, 'sans-serif', 300, 225, 16, 'contour', { contourPoints: chamber(1.5) });
    expect(scaled).not.toBe(base);
    expect(scaled.fontSize).toBeGreaterThan(base.fontSize);
    // Text keeps filling the outline instead of only the frame: same number of lines, bigger glyphs.
    expect(scaled.lines.length).toBe(base.lines.length);
  });

  it('re-fits after a frame change so the committed layout is not a stale solve', () => {
    resetContourFitMemo();
    const style = { contourPoints: chamber() };
    const first = recalculateBlockTypeset(text, 'sans-serif', 200, 150, 16, 'contour', style);
    const narrower = recalculateBlockTypeset(text, 'sans-serif', 60, 150, 16, 'contour', style);
    expect(narrower).not.toBe(first);
    expect(narrower.fontSize).toBeLessThan(first.fontSize);
  });

  it('re-fits when only the contour polygon changes', () => {
    resetContourFitMemo();
    const first = recalculateBlockTypeset(text, 'sans-serif', 200, 150, 16, 'contour', { contourPoints: chamber() });
    const narrowerContour = [
      { x: 30, y: 10 }, { x: 170, y: 10 }, { x: 170, y: 140 }, { x: 30, y: 140 },
    ];
    const second = recalculateBlockTypeset(text, 'sans-serif', 200, 150, 16, 'contour', { contourPoints: narrowerContour });
    expect(second).not.toBe(first);
    expect(second.fontSize).toBeLessThan(first.fontSize);
  });

  it('re-fits after resetContourFitMemo even when text and style are unchanged', () => {
    resetContourFitMemo();
    const style = { contourPoints: chamber() };
    const first = recalculateBlockTypeset(text, 'sans-serif', 200, 150, 16, 'contour', style);
    resetContourFitMemo();
    const second = recalculateBlockTypeset(text, 'sans-serif', 200, 150, 16, 'contour', style);
    expect(second).not.toBe(first);
    expect(second.lines).toEqual(first.lines);
  });

  it('re-fits when the text changes with the same style', () => {
    resetContourFitMemo();
    const style = { contourPoints: chamber() };
    const first = recalculateBlockTypeset(text, 'sans-serif', 200, 150, 16, 'contour', style);
    const second = recalculateBlockTypeset('A different line of dialogue entirely.', 'sans-serif', 200, 150, 16, 'contour', style);
    expect(second).not.toBe(first);
    expect(second.lines).not.toEqual(first.lines);
  });

  it('moves never re-run typeset', () => {
    const moved = applyTextObjectUpdates({ ...object, typesetMode: 'contour', contourPoints: chamber() }, { x: 40, y: 30 });
    expect(moved.lines).toBe(object.lines);
    expect(moved.fontSize).toBe(object.fontSize);
  });
});

describe('engine availability from bubble evidence', () => {
  const chamber = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 150 }, { x: 0, y: 150 }];
  const text = 'Region text that is not inside any speech bubble outline at all.';

  it('offers all three engines for a detected bubble and two for free text', () => {
    expect(availableTypesetModesFor({ contourPoints: chamber })).toEqual(['contour', 'balloon', 'simple']);
    expect(availableTypesetModesFor({ contourPoints: undefined })).toEqual(['balloon', 'simple']);
    expect(availableTypesetModesFor(null)).toEqual(['balloon', 'simple']);
  });

  it('counts a two-point polygon as no contour', () => {
    expect(hasBubbleContour({ contourPoints: [{ x: 0, y: 0 }, { x: 10, y: 10 }] })).toBe(false);
  });

  it('counts a three-point polygon as a bubble contour', () => {
    const triangle = [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }];
    expect(hasBubbleContour({ contourPoints: triangle })).toBe(true);
    expect(availableTypesetModesFor({ contourPoints: triangle })).toEqual(['contour', 'balloon', 'simple']);
  });

  it('treats null and undefined contours as free text', () => {
    expect(hasBubbleContour(null)).toBe(false);
    expect(hasBubbleContour(undefined)).toBe(false);
    expect(hasBubbleContour({ contourPoints: undefined })).toBe(false);
    expect(availableTypesetModesFor(undefined)).toEqual(['balloon', 'simple']);
  });

  it('never contour-fits free text even when contour is requested', () => {
    const caption: TextObject = { ...object, typesetMode: undefined, contourPoints: undefined };
    const updated = applyTextObjectUpdates(caption, { text }, 'contour');
    const balloon = recalculateBlockTypeset(text, object.fontFamily, object.width, object.height, object.fontSize, 'balloon');
    expect(updated.lines).toEqual(balloon.lines);
  });

  it('keeps contour fitting for a bubble that was switched to another engine', () => {
    const bubble: TextObject = { ...object, typesetMode: 'simple', contourPoints: chamber };
    const updated = applyTextObjectUpdates(bubble, { text }, 'simple', 'contour');
    const contour = recalculateBlockTypeset(text, object.fontFamily, object.width, object.height, object.fontSize, 'contour', {
      contourPoints: chamber,
    });
    expect(updated.lines).toEqual(contour.lines);
    expect(updated.contourPoints).toHaveLength(4);
  });
});
