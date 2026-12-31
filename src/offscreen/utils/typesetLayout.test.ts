import { describe, it, expect } from 'vitest';
import {
  findHyphenationPoints,
  balancedWrapText,
  wrapText,
  fitFontSizeWithLines,
  decollideBoxes,
  isHardLineBreak,
  NO_LINE_START_RE,
  fontSpec,
  CJK_FONT_STACK,
} from './typesetLayout';
import { wrapTextContour } from './contourTypeset';
import { loadHyphenationLanguage, WRAP_HYPHEN_MARKER } from './hyphenation';

describe('typesetLayout', () => {
  describe('findHyphenationPoints', () => {
    it.each([
      { name: 'short words', words: ['tea', 'danger', 'ruined'] },
      { name: 'pure numeric strings', words: ['10000000', '20261016'] },
      { name: 'contractions at apostrophes', words: ["couldn't", "shouldn't"] },
    ])('never hyphenates $name', ({ words }) => {
      for (const word of words) {
        expect(findHyphenationPoints(word)).toEqual([]);
      }
    });

    it('identifies prefixes and double consonants for longer words', () => {
      const points = findHyphenationPoints('international');
      expect(points.length).toBeGreaterThan(0);
      expect(points).toContain(5); // "inter-"
    });

    it('respects explicit internal hyphens', () => {
      const points = findHyphenationPoints('twenty-five');
      expect(points).toContain(7); // After "twenty-"
    });

    it('returns no points for empty, single-character, or six-letter input', () => {
      expect(findHyphenationPoints('')).toEqual([]);
      expect(findHyphenationPoints('a')).toEqual([]);
      expect(findHyphenationPoints('testin')).toEqual([]);
    });

    it('hyphenates a seven-letter boundary word and ignores trailing punctuation', () => {
      expect(findHyphenationPoints('testing')).toContain(3);
      expect(findHyphenationPoints('international!')).toContain(5);
    });

    it('lowercases uppercase words before applying the same rules', () => {
      expect(findHyphenationPoints('INTERNATIONAL')).toEqual(findHyphenationPoints('international'));
    });

    it('uses the requested targetLang hyphenation data', async () => {
      await loadHyphenationLanguage('de');
      expect(findHyphenationPoints('Geschwindigkeit', 'de')).toContain(2);
      expect(findHyphenationPoints('Geschwindigkeit', 'en')).not.toContain(2);
    });

    it('returns no points for non-Latin text until its language data is loaded', async () => {
      expect(findHyphenationPoints('достопримечательность', 'en')).toEqual([]);
      await loadHyphenationLanguage('ru');
      expect(findHyphenationPoints('достопримечательность', 'ru').length).toBeGreaterThan(0);
    });
  });

  describe('balancedWrapText', () => {
    const mockCtx = {
      font: '16px sans-serif',
      measureText: (t: string) => ({ width: t.length * 8 })
    };

    it('never treats English text with apostrophes or ellipsis as CJK characters', () => {
      const apostropheText = "There's no other way to win!";
      const ellipsisText = "...I understand! But please don't force yourself!";
      
      const lines1 = balancedWrapText(mockCtx, apostropheText, 120);
      expect(lines1.some(l => l === "Ther" || l === "Ther-")).toBe(false);
      expect(lines1.some(l => l.includes("There's"))).toBe(true);

      const lines2 = balancedWrapText(mockCtx, ellipsisText, 120);
      expect(lines2.some(l => l.includes("und-") || l.includes("erst-"))).toBe(false);
    });

    it('never generates orphan punctuation lines', () => {
      const text = "Really?! You can't be serious!";
      // Test at various narrow widths where "Really?!" might break
      for (const w of [60, 70, 80, 90, 100]) {
        const lines = balancedWrapText(mockCtx, text, w);
        for (const line of lines) {
          // No line should consist solely of punctuation marks
          expect(/^[!?~.．…·:;,"'']+$/.test(line)).toBe(false);
        }
      }
    });

    it('binds opening marks forward without separation', () => {
      const spanishText = "¿Cómo estás hoy?";
      const lines = balancedWrapText(mockCtx, spanishText, 80);
      // '¿' must not be left alone at end of any line
      expect(lines.some(l => l.endsWith('¿'))).toBe(false);
      // '¿Cómo' must remain bound
      expect(lines.some(l => l.includes('¿Cómo'))).toBe(true);
    });

    it('enforces Kinsoku Shori prohibited line-start characters', () => {
      const cjkText = "問題ありませんよ！本当ですよ。";
      const lines = balancedWrapText(mockCtx, cjkText, 64);
      for (const line of lines.slice(1)) {
        // No line after the first should begin with prohibited punctuation
        expect(NO_LINE_START_RE.test(line[0])).toBe(false);
      }
    });

    it('handles standalone exclamation marks and shout punctuation', () => {
      const lines = balancedWrapText(mockCtx, '!', 80);
      expect(lines).toEqual(['!']);
      const cjkLines = balancedWrapText(mockCtx, '！？', 80);
      expect(cjkLines).toEqual(['！？']);
    });

    it.each(['', '   '])('returns no lines for blank text %j', (text) => {
      expect(balancedWrapText(mockCtx, text, 120)).toEqual([]);
    });

    it('keeps a single word wider than maxWidth on one line', () => {
      expect(balancedWrapText(mockCtx, 'extraordinary', 40)).toEqual(['extraordinary']);
    });

    it.each([0, -5])('returns greedy lines for non-positive maxWidth %s', (maxWidth) => {
      expect(balancedWrapText(mockCtx, 'Hello world', maxWidth)).toEqual(['Hello', 'world']);
    });

    it('preserves explicit newlines as separate lines', () => {
      expect(balancedWrapText(mockCtx, 'Hello\nworld', 120)).toEqual(['Hello', 'world']);
    });

    it('drops trailing whitespace from wrapped lines', () => {
      expect(balancedWrapText(mockCtx, 'Hello world   ', 120)).toEqual(['Hello world']);
    });
  });

  describe('wrapText character fallback', () => {
    const mockCtx = { measureText: (t: string) => ({ width: t.length * 10 }) };

    it('splits a long word when the maximal fitting split leaves a two-character suffix', () => {
      // 'abcdefg' is 70px wide; maxWidth 60-65 fits 'abcd-' (50px) but leaves 'efg' (3 chars).
      expect(wrapText(mockCtx, 'abcdefg', 60)).toEqual([`abcd${WRAP_HYPHEN_MARKER}`, 'efg']);
      expect(wrapText(mockCtx, 'abcdefg', 65)).toEqual([`abcd${WRAP_HYPHEN_MARKER}`, 'efg']);
    });

    it('uses a three-character prefix when it is the smallest fitting split', () => {
      expect(wrapText(mockCtx, 'abcdefg', 40)).toEqual([`abc${WRAP_HYPHEN_MARKER}`, 'defg']);
    });

    it('keeps a long word whole when no three-character prefix plus hyphen fits', () => {
      expect(wrapText(mockCtx, 'abcdefg', 30)).toEqual(['abcdefg']);
    });

    it('never splits words shorter than seven letters', () => {
      expect(wrapText(mockCtx, 'abcdef', 30)).toEqual(['abcdef']);
    });
  });

  describe('isHardLineBreak', () => {
    it.each([
      { prev: 'I wanted to', next: 'go home', expected: false },
      { prev: 'This is a great', next: 'opportunity', expected: false },
      { prev: 'I wanted to go.', next: 'Next topic', expected: true },
      { prev: 'Wait!', next: 'Who is there?', expected: true },
      { prev: 'Really?', next: 'Yes', expected: true },
      { prev: 'Hero:', next: 'I shall return.', expected: true },
      { prev: 'Items:', next: '- Sword', expected: true },
      { prev: '', next: 'go home', expected: true },
      { prev: 'I wanted to', next: '', expected: true },
      { prev: 'I wonder…', next: 'maybe', expected: true },
      { prev: 'He said "Stop!"', next: 'Then left', expected: true },
      { prev: 'Well,', next: 'let us go', expected: false },
      { prev: 'First;', next: 'second', expected: true },
      { prev: 'Some text', next: '- bullet', expected: true },
    ])('isHardLineBreak($prev, $next) → $expected', ({ prev, next, expected }) => {
      expect(isHardLineBreak(prev, next)).toBe(expected);
    });
  });

  describe('fitFontSizeWithLines', () => {
    const mockCtx = {
      font: '16px sans-serif',
      measureText: (t: string) => {
        const sizeMatch = mockCtx.font.match(/(\d+)px/);
        const sz = sizeMatch ? parseInt(sizeMatch[1], 10) : 16;
        return { width: t.length * (sz * 0.5) };
      }
    };

    it('fits font size and returns wrapped lines for Western dialogue', () => {
      const result = fitFontSizeWithLines(
        mockCtx,
        'Hello World Justice',
        'sans-serif',
        100,
        150,
        24,
        32
      );
      expect(result.size).toBe(25);
      expect(result.lines).toEqual(['Hello', 'World', 'Justice']);
    });

    it('enforces tall-narrow floor for vertical manga bubbles', () => {
      const result = fitFontSizeWithLines(
        mockCtx,
        'Wait for me!',
        'sans-serif',
        30,
        180,
        20,
        24
      );
      // Floor ensures it does not choke down to 6px
      expect(result.size).toBe(13);
      expect(result.lines).toEqual(['Wait', 'for', 'me!']);
    });

    it('scales up standalone exclamation mark to fill bubble', () => {
      const result = fitFontSizeWithLines(
        mockCtx,
        '!',
        'sans-serif',
        100,
        100,
        24,
        48
      );
      expect(result.lines).toEqual(['!']);
      expect(result.size).toBe(48);
    });

    it('reduces redundant measureText calls via MeasureCache', () => {
      let callCount = 0;
      const countingCtx = {
        font: '16px sans-serif',
        measureText: (t: string) => {
          callCount++;
          const sz = parseInt(countingCtx.font.match(/(\d+)px/)?.[1] || '16', 10);
          return { width: t.length * (sz * 0.5) };
        }
      };

      const text = "This is a longer paragraph with several repeated words that need to be measured during binary search.";
      fitFontSizeWithLines(countingCtx, text, 'sans-serif', 120, 160, 20, 28);
      expect(callCount).toBeLessThan(350);
    });

    it('does not collapse CJK font size when horizontally expanded', () => {
      const text = '也感谢您今天来到我们这里， BABYBOY';
      const cjkCtx = {
        font: '16px sans-serif',
        measureText: (t: string) => {
          const sz = parseInt(cjkCtx.font.match(/(\d+)px/)?.[1] || '16', 10);
          let w = 0;
          for (const ch of t) {
            w += /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(ch) ? sz : sz * 0.5;
          }
          return { width: w };
        }
      };

      const narrow = fitFontSizeWithLines(cjkCtx, text, 'sans-serif', 190, 250, 24, 48);
      const wider = fitFontSizeWithLines(cjkCtx, text, 'sans-serif', 210, 250, 24, 48);
      expect(wider.size).toBeGreaterThanOrEqual(narrow.size);
    });

    it('finds readable font size in tall narrow bubble with long words without binary search collapse', () => {
      const dialogue = "I'll be the one to hold on here. Teacher, please retreat quickly and get reinforcements!";
      const res = fitFontSizeWithLines(mockCtx, dialogue, 'sans-serif', 99, 193, 10, 48, 0.05, undefined, false, undefined, 'en');
      // Must not collapse to 11px micro-text floor; should find >= 13px filling the vertical chamber
      expect(res.size).toBeGreaterThanOrEqual(13);
      expect(res.lines.length).toBeGreaterThanOrEqual(8);
      expect(res.lines.some((l) => l.includes('reinfor-') || l.includes('reinforcements'))).toBe(true);
    });

    it('returns the floor size with no lines for empty text', () => {
      expect(fitFontSizeWithLines(mockCtx, '', 'sans-serif', 100, 100, 24, 32))
        .toEqual({ size: 6, lines: [] });
    });

    it.each([4, 0])('clamps a maxSize of %s up to the minimum font size', (maxSize) => {
      const result = fitFontSizeWithLines(mockCtx, 'Hello', 'sans-serif', 100, 100, 24, maxSize);
      expect(result).toEqual({ size: 6, lines: ['Hello'] });
    });

    it('falls back to the floor size for NaN dimensions', () => {
      const result = fitFontSizeWithLines(mockCtx, 'Hello', 'sans-serif', Number.NaN, Number.NaN, 24, 32);
      expect(result).toEqual({ size: 6, lines: ['Hello'] });
    });

    it('applies bold to the fitted font spec', () => {
      const ctx = { ...mockCtx, font: '16px sans-serif' };
      const result = fitFontSizeWithLines(ctx, 'Hello', 'sans-serif', 100, 100, 24, 32,
        undefined, undefined, true);
      expect(result.size).toBe(32);
      expect(ctx.font.startsWith('bold ')).toBe(true);
      expect(ctx.font).toContain('32px');
    });

    it('uses an explicit measureCache for all measurements', () => {
      const clear = { calls: 0 };
      const cache = { measure: () => 1000, clear: () => { clear.calls += 1; } };
      const cached = fitFontSizeWithLines(mockCtx, 'Hello', 'sans-serif', 100, 100, 24, 32,
        undefined, undefined, false, cache);
      const uncached = fitFontSizeWithLines(mockCtx, 'Hello', 'sans-serif', 100, 100, 24, 32);
      expect(cached.size).toBe(6);
      expect(uncached.size).toBe(32);
      expect(clear.calls).toBe(0);
    });

    it('forwards targetLang to hyphenation', async () => {
      await loadHyphenationLanguage('en');
      const english = fitFontSizeWithLines(mockCtx, 'extraordinary', 'sans-serif', 50, 150, 10, 20,
        0.05, undefined, false, undefined, 'en');
      const unsupported = fitFontSizeWithLines(mockCtx, 'extraordinary', 'sans-serif', 50, 150, 10, 20,
        0.05, undefined, false, undefined, 'xx');
      expect(english.size).not.toBe(unsupported.size);
    });

    it('returns the floor size when text cannot fit even at the minimum size', () => {
      const result = fitFontSizeWithLines(mockCtx, 'Supercalifragilisticexpialidocious', 'sans-serif',
        20, 20, 10, 20);
      expect(result.size).toBe(6);
      expect(result.lines.length).toBeGreaterThan(0);
    });
  });

  describe('CJK catalog family face consistency', () => {
    const CJK_TEXT = 'どこに行くの？待って！';

    /**
     * Recording context whose glyph width depends on whether the selected face leads ctx.font.
     * @param selectedEm - Width per character when the selected family leads the stack.
     * @param fallbackEm - Width per character when the system CJK stack leads the stack.
     * @returns The context and every font string assigned to it.
     */
    function faceAwareCtx(selectedEm: number, fallbackEm: number) {
      const fonts: string[] = [];
      const ctx = {
        _font: '16px sans-serif',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        get font(): string { return this._font; },
        set font(value: string) { this._font = value; fonts.push(value); },
        measureText(text: string) {
          const size = Number(this._font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? 16);
          const selected = /^(?:bold )?\d+(?:\.\d+)?px (?:"Klee One"|Klee One)(?:,|$)/.test(this._font);
          const em = selected ? selectedEm : fallbackEm;
          return {
            width: text.length * size * em,
            actualBoundingBoxAscent: size * 0.8,
            actualBoundingBoxDescent: size * 0.1,
          };
        },
      };
      return { ctx, fonts };
    }

    it('puts the selected CJK catalog family before the system CJK stack for CJK text', () => {
      const spec = fontSpec(16, 'Klee One', CJK_TEXT);
      expect(spec.startsWith('16px Klee One,')).toBe(true);
      expect(spec.indexOf('Klee One')).toBeLessThan(spec.indexOf('Microsoft YaHei'));
      expect(spec).toContain(CJK_FONT_STACK);
    });

    it('keeps the system CJK stack first for non-CJK families and Latin text', () => {
      expect(fontSpec(16, 'Bangers', CJK_TEXT).startsWith('16px "Microsoft YaHei Bold"')).toBe(true);
      expect(fontSpec(16, 'Bangers', 'Hello').startsWith('16px Bangers,')).toBe(true);
      expect(fontSpec(16, 'Klee One', 'Hello').startsWith('16px Klee One,')).toBe(true);
    });

    it('fits CJK text with the selected CJK catalog family on every measurement pass', () => {
      const selected = faceAwareCtx(0.5, 1);
      const system = faceAwareCtx(0.5, 1);
      const fitted = fitFontSizeWithLines(selected.ctx, CJK_TEXT, 'Klee One', 180, 140, 14, 48);
      const systemFit = fitFontSizeWithLines(system.ctx, CJK_TEXT, 'Not A Catalog CJK', 180, 140, 14, 48);
      expect(selected.fonts.length).toBeGreaterThan(0);
      expect(selected.fonts.every((font) => /^(?:bold )?\d+(?:\.\d+)?px Klee One(?:,|$)/.test(font))).toBe(true);
      expect(selected.ctx.font).toMatch(/^\d+(?:\.\d+)?px Klee One(?:,|$)/);
      expect(fitted.size).toBeGreaterThan(systemFit.size);
    });

    it('measures contour layout with the selected CJK catalog family and the same CJK fallback stack', () => {
      const { ctx, fonts } = faceAwareCtx(0.5, 1);
      const contour = Array.from({ length: 32 }, (_, i) => {
        const t = (i / 32) * Math.PI * 2;
        return { x: 90 + 86 * Math.cos(t), y: 70 + 66 * Math.sin(t) };
      });
      const result = wrapTextContour(CJK_TEXT, contour, ctx as any, 'Klee One', {
        frame: { width: 180, height: 140 }, minFontSize: 9, targetLang: 'ja', sizingPolicy: 'fill',
      });
      expect(result).not.toBeNull();
      expect(fonts.length).toBeGreaterThan(0);
      expect(fonts.every((font) => /^(?:bold )?\d+(?:\.\d+)?px "?Klee One"?(?:,|$)/.test(font))).toBe(true);
      expect(fonts.every((font) => font.includes(CJK_FONT_STACK))).toBe(true);
    });

    it('builds the contour measurement stack exactly like fontSpec paint', () => {
      const contour = Array.from({ length: 32 }, (_, i) => {
        const t = (i / 32) * Math.PI * 2;
        return { x: 100 + 90 * Math.cos(t), y: 80 + 70 * Math.sin(t) };
      });
      const cases = [
        { family: 'sans-serif', text: 'Hello there friend' },
        { family: 'monospace', text: 'Hello there friend' },
        { family: 'serif', text: 'Hello there friend' },
        { family: '"Comic Neue"', text: 'Hello there friend' },
        { family: 'Comic Neue', text: 'Hello there friend' },
        { family: 'Comic Neue', text: 'どこに行くの？' },
      ];
      for (const { family, text } of cases) {
        const fonts: string[] = [];
        const ctx = {
          _font: '16px sans-serif',
          textAlign: 'left',
          textBaseline: 'alphabetic',
          get font(): string { return this._font; },
          set font(value: string) { this._font = value; fonts.push(value); },
          measureText(s: string) {
            const size = Number(this._font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? 16);
            return {
              width: s.length * size * 0.6,
              actualBoundingBoxAscent: size * 0.8,
              actualBoundingBoxDescent: size * 0.1,
            };
          },
        };
        const result = wrapTextContour(text, contour, ctx as any, family, {
          frame: { width: 200, height: 160 }, minFontSize: 9, targetLang: 'en', sizingPolicy: 'fill',
        });
        expect(result, family).not.toBeNull();
        expect(ctx.font, family).toBe(fontSpec(result!.fontSize, family, text));
        expect(fonts.every((font) => !font.includes('"sans-serif"') && !font.includes('"monospace"'))).toBe(true);
        expect(fonts.every((font) => font.includes(CJK_FONT_STACK))).toBe(true);
      }
    });
  });

  describe('fontSpec style prefix', () => {
    it('prefixes italic before bold to match Studio paint', () => {
      expect(fontSpec(16, 'sans-serif', 'Hello', undefined, true, true).startsWith('italic bold 16px ')).toBe(true);
      expect(fontSpec(16, 'sans-serif', 'Hello', undefined, false, true).startsWith('italic 16px ')).toBe(true);
    });
  });

  describe('decollideBoxes', () => {
    it('nudges overlapping boxes apart', () => {
      const boxes = [
        { x: 10, y: 10, w: 50, h: 50 },
        { x: 10, y: 40, w: 50, h: 50 }
      ];
      const adjusted = decollideBoxes(boxes);
      expect(adjusted[0]).toEqual(boxes[0]);
      expect(adjusted[1].y).toBeGreaterThan(40);
      expect(adjusted[1].y - (adjusted[0].y + adjusted[0].h)).toBeGreaterThanOrEqual(4);
      expect(adjusted[1].h).toBe(50);
    });

    it('separates overlapping boxes by translation without resizing them', () => {
      const boxes = [
        { x: 0, y: 0, w: 100, h: 80 },
        { x: 60, y: 0, w: 100, h: 80 },
      ];
      const adjusted = decollideBoxes(boxes);
      expect(adjusted[0]).toEqual({ x: 0, y: 0, w: 100, h: 80 });
      expect(adjusted[1]).toEqual({ x: 104, y: 0, w: 100, h: 80 });
    });

    it('moves the opposite box when the forward move is blocked', () => {
      const boxes = [
        { x: 0, y: 0, w: 100, h: 80 },
        { x: 60, y: 0, w: 100, h: 80 },
      ];
      const adjusted = decollideBoxes(boxes, (candidate) => candidate.x >= 100);
      expect(adjusted[0]).toEqual({ x: -44, y: 0, w: 100, h: 80 });
      expect(adjusted[1]).toEqual({ x: 60, y: 0, w: 100, h: 80 });
    });

    it('returns an empty array for no boxes', () => {
      expect(decollideBoxes([])).toEqual([]);
    });

    it('leaves non-overlapping and touching boxes unchanged', () => {
      const boxes = [
        { x: 0, y: 0, w: 10, h: 10 },
        { x: 10, y: 0, w: 10, h: 10 },
        { x: 30, y: 30, w: 10, h: 10 },
      ];
      expect(decollideBoxes(boxes)).toEqual(boxes);
    });

    it('skips nested boxes whose overlap exceeds half of the smaller box', () => {
      const boxes = [
        { x: 0, y: 0, w: 100, h: 100 },
        { x: 10, y: 10, w: 20, h: 20 },
      ];
      expect(decollideBoxes(boxes)).toEqual(boxes);
    });

    it('separates three overlapping boxes without leaving overlaps', () => {
      const boxes = [
        { x: 0, y: 0, w: 50, h: 50 },
        { x: 0, y: 40, w: 50, h: 50 },
        { x: 0, y: 80, w: 50, h: 50 },
      ];
      const adjusted = decollideBoxes(boxes);
      expect(adjusted[1].y).toBeGreaterThan(40);
      expect(adjusted[2].y).toBeGreaterThan(80);
      for (let i = 0; i < adjusted.length; i++) {
        for (let j = i + 1; j < adjusted.length; j++) {
          const a = adjusted[i];
          const b = adjusted[j];
          const xOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
          const yOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
          expect(xOverlap > 0 && yOverlap > 0).toBe(false);
        }
      }
    });
  });
});
