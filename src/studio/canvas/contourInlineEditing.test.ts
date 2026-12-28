import { describe, expect, it } from 'vitest';
import type { TextObject } from '../types';
import {
  canUseContourEditorGeometry, charIndexFromPoint, computeContourEditorGeometry, resolveCharFont, wordRangeAt,
} from './contourInlineEditing';

/** Monospace measurer: 10 units per character regardless of font. */
const measure = () => 10;

function contourObject(partial: Partial<TextObject> = {}): TextObject {
  return {
    id: 'g', x: 10, y: 20, width: 200, height: 120, text: 'STAND UP',
    lines: ['STAND', 'UP'],
    positionedLines: [
      { text: 'STAND', x: 20, y: 10, width: 100, height: 24, baseline: 28 },
      { text: 'UP', x: 40, y: 34, width: 60, height: 24, baseline: 52 },
    ],
    fontFamily: 'WildWords', fontSize: 20,
    ...partial,
  } as TextObject;
}

describe('contour inline editing geometry', () => {
  it.each([
    { name: 'valid placements', partial: {}, expected: true },
    { name: 'missing placements', partial: { positionedLines: undefined }, expected: false },
    {
      name: 'fewer placements than lines',
      partial: { positionedLines: [{ text: 'STAND', x: 0, y: 0, width: 10, height: 10 }] },
      expected: false,
    },
    {
      name: 'more placements than lines',
      partial: {
        positionedLines: [
          { text: 'STAND', x: 0, y: 0, width: 10, height: 10 },
          { text: 'UP', x: 0, y: 0, width: 10, height: 10 },
          { text: 'EXTRA', x: 0, y: 0, width: 10, height: 10 },
        ],
      },
      expected: false,
    },
    {
      name: 'non-finite placement coordinate',
      partial: {
        positionedLines: [
          { text: 'STAND', x: Number.NaN, y: 0, width: 10, height: 10 },
          { text: 'UP', x: 0, y: 0, width: 10, height: 10 },
        ],
      },
      expected: false,
    },
    {
      name: 'zero placement height',
      partial: {
        positionedLines: [
          { text: 'STAND', x: 0, y: 0, width: 10, height: 0 },
          { text: 'UP', x: 0, y: 0, width: 10, height: 10 },
        ],
      },
      expected: false,
    },
    {
      name: 'negative placement height',
      partial: {
        positionedLines: [
          { text: 'STAND', x: 0, y: 0, width: 10, height: -5 },
          { text: 'UP', x: 0, y: 0, width: 10, height: 10 },
        ],
      },
      expected: false,
    },
    { name: 'empty lines with empty placements', partial: { lines: [], positionedLines: [] }, expected: true },
  ])('canUseContourEditorGeometry returns $expected for $name', ({ partial, expected }) => {
    expect(canUseContourEditorGeometry(contourObject(partial))).toBe(expected);
  });

  it('centers per-char cells inside the scanline chord like the painter', () => {
    const geometry = computeContourEditorGeometry(contourObject(), 2, measure)!;
    expect(geometry.value).toBe('STAND\nUP');
    // Line width 5 * 10 = 50 inside a 100 chord starting at x=20: glyph run starts at
    // 20 + (100 - 50) / 2 = 45, zoomed x2.
    const firstCell = geometry.rects[0];
    expect(firstCell).toMatchObject({ start: 0, end: 1, x: 90, y: 20, height: 48, line: 0 });
    const fifthCell = geometry.rects[4];
    expect(fifthCell).toMatchObject({ start: 4, x: (45 + 40) * 2 });
    // Newline cell sits at the line end with zero width.
    const newlineCell = geometry.rects[5];
    expect(newlineCell).toMatchObject({ start: 5, width: 0, line: 0 });
    // Second line: 40 + (60 - 20) / 2 = 60, zoomed x2.
    expect(geometry.rects[6]).toMatchObject({ start: 6, x: 120, y: 68, line: 1 });
  });

  it('applies per-character font overrides to advances', () => {
    const obj = contourObject({
      charStyles: [null, null, null, { fontSize: 30 } as any],
    });
    const geometry = computeContourEditorGeometry(obj, 1, (font, _char) => font.includes('30px') ? 15 : 10)!;
    // 'S','T','A','D' at 10 and override 'N' at 15: total 55, run starts at 20 + (100 - 55) / 2 = 42.5.
    expect(geometry.rects[0].x).toBeCloseTo(42.5, 6);
    expect(geometry.rects[3].x).toBeCloseTo(42.5 + 30, 6);
    expect(geometry.rects[3].width).toBe(15);
  });

  it.each([
    { name: 'inside first glyph cell', x: 95, y: 40, expected: 0 },
    { name: 'second glyph cell', x: 120, y: 40, expected: 1 },
    { name: 'right of line end', x: 400, y: 40, expected: 5 },
    { name: 'left of line start', x: 0, y: 40, expected: 0 },
    { name: 'second line by vertical proximity', x: 130, y: 80, expected: 6 },
    { name: 'above the first line', x: 95, y: -100, expected: 0 },
    { name: 'below the last line', x: 130, y: 500, expected: 6 },
    { name: 'exactly on a cell boundary', x: 110, y: 40, expected: 1 },
    { name: 'beyond the last line end', x: 400, y: 80, expected: 8 },
  ])('maps pointer $name to offset $expected', ({ x, y, expected }) => {
    const geometry = computeContourEditorGeometry(contourObject(), 2, measure)!;
    expect(charIndexFromPoint(geometry, x, y)).toBe(expected);
  });

  it('returns 0 when geometry has no rects', () => {
    expect(charIndexFromPoint({ value: '', lines: [], rects: [] }, 50, 50)).toBe(0);
  });

  it.each([
    { name: 'word', value: 'STAND UP!', index: 2, expected: { start: 0, end: 5 } },
    { name: 'second word', value: 'STAND UP!', index: 7, expected: { start: 6, end: 8 } },
    { name: 'whitespace run', value: 'STAND  UP', index: 6, expected: { start: 5, end: 7 } },
    { name: 'past end clamps to trailing punctuation', value: 'STAND UP!', index: 99, expected: { start: 8, end: 9 } },
    { name: 'empty string', value: '', index: 0, expected: { start: 0, end: 0 } },
    { name: 'negative index clamps to first word', value: 'STAND UP!', index: -5, expected: { start: 0, end: 5 } },
    { name: 'index at value length', value: 'STAND UP!', index: 9, expected: { start: 8, end: 9 } },
    { name: 'CJK word', value: '日本語 テスト', index: 1, expected: { start: 0, end: 3 } },
    { name: 'apostrophe word', value: "don't stop", index: 2, expected: { start: 0, end: 5 } },
    { name: 'punctuation-only run', value: '...!', index: 1, expected: { start: 0, end: 4 } },
    { name: 'newline run', value: 'AB\nCD', index: 2, expected: { start: 2, end: 3 } },
  ])('wordRangeAt selects $name', ({ value, index, expected }) => {
    expect(wordRangeAt(value, index)).toEqual(expected);
  });

  it('returns null geometry for healed text that no longer matches placements', () => {
    // Lines count differs from placements after an unwrap rejoin: caller must fall back.
    const obj = contourObject({ lines: ['STAND UP'], text: 'STAND UP' });
    expect(computeContourEditorGeometry(obj, 2, measure)).toBeNull();
  });

  it.each([0, -1, Number.NaN])('returns null geometry for zoom %s', (zoom) => {
    expect(computeContourEditorGeometry(contourObject(), zoom, measure)).toBeNull();
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])('returns null geometry when measure returns %s', (advance) => {
    expect(computeContourEditorGeometry(contourObject(), 1, () => advance)).toBeNull();
  });

  it('resolves per-character font overrides for family, weight, and style', () => {
    const obj = contourObject({
      charStyles: [null, { bold: true, italic: true, fontFamily: 'Serif' } as any],
    });
    expect(resolveCharFont(obj, 0)).toBe('20px WildWords');
    expect(resolveCharFont(obj, 1)).toBe('italic bold 20px Serif');
  });

  it('measures display-cased glyphs while keeping raw editor offsets', () => {
    const chars: string[] = [];
    const geometry = computeContourEditorGeometry(
      contourObject({ lines: ['stand', 'up'], uppercase: true }),
      1,
      (_font, char) => { chars.push(char); return 10; },
    )!;
    expect(geometry.value).toBe('stand\nup');
    expect(chars).toEqual(['S', 'T', 'A', 'N', 'D', 'U', 'P']);
  });

  it('returns empty geometry for empty lines', () => {
    const geometry = computeContourEditorGeometry(contourObject({ lines: [], positionedLines: [] }), 2, measure);
    expect(geometry).toEqual({ value: '', lines: [], rects: [] });
  });
});
