import { describe, it, expect, vi } from 'vitest';
import { createCanvas } from 'canvas';
import { detectBlockTextColors, detectBlockTextColorsFromContext } from './textColorDetection';
import type { OcrBox } from '../engines/ocr/BaseOcrEngine';

const CANVAS_W = 400;
const CANVAS_H = 200;
const BOX: OcrBox = { x: 100, y: 60, w: 200, h: 80 };

/**
 * Bakes a synthetic original-artwork scene and runs per-box detection on it.
 *
 * @param bg - Bubble/page background fill.
 * @param ink - Optional ink fill; when omitted the box interior stays background (no text).
 * @param box - OCR box to detect (defaults to the standard centered box).
 * @returns Detection result for the first box.
 */
function bake(bg: string, ink?: string, box: OcrBox = BOX) {
  const canvas = createCanvas(CANVAS_W, CANVAS_H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  if (ink) {
    ctx.fillStyle = ink;
    // Five glyph-like bars inside the box; node-canvas fillRect is unantialiased.
    for (let i = 0; i < 5; i++) {
      ctx.fillRect(box.x + 10 + i * 30, box.y + 15, 20, box.h - 30);
    }
  }
  return detectBlockTextColorsFromContext(ctx as any, [box], CANVAS_W, CANVAS_H)[0];
}

describe('detectBlockTextColorsFromContext', () => {
  it.each([
    { name: 'black ink on a white bubble and snaps it to pure black', bg: '#ffffff', ink: '#1a1a1a', expected: { textColor: '#000000', strokeColor: '#ffffff' } },
    { name: 'white ink on a black panel', bg: '#0d0d0d', ink: '#f5f5f2', expected: { textColor: '#ffffff', strokeColor: '#000000' } },
    // rgb(20,115,235) has mid Rec.601 luminance and must pass through unsnapped.
    { name: 'genuinely colored ink', bg: '#ffffff', ink: 'rgb(20,115,235)', expected: { textColor: '#1473eb', strokeColor: '#ffffff' } },
    // Off-white ink is distinguishable only against a non-white background; the snap then forces pure white.
    { name: 'slightly-off white ink on a colored bubble', bg: '#808080', ink: 'rgb(250,248,245)', expected: { textColor: '#ffffff', strokeColor: '#000000' } },
    { name: 'the documented saturated-red tradeoff (snaps to black)', bg: '#ffffff', ink: 'rgb(255,0,0)', expected: { textColor: '#000000', strokeColor: '#ffffff' } },
    // Off-white text on a white bubble sits inside the ink distance threshold — undetectable by design.
    { name: 'ink indistinguishable from the bubble', bg: '#ffffff', ink: 'rgb(250,248,245)', expected: null },
  ])('detects $name', ({ bg, ink, expected }) => {
    expect(bake(bg, ink)).toEqual(expected);
  });

  it('returns null for a box with no ink (uniform bubble)', () => {
    expect(bake('#ffffff')).toBeNull();
  });

  it('returns null for degenerate boxes', () => {
    const canvas = createCanvas(CANVAS_W, CANVAS_H);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    const results = detectBlockTextColorsFromContext(
      ctx as any,
      [{ x: 10, y: 10, w: 3, h: 3 }],
      CANVAS_W,
      CANVAS_H,
    );
    expect(results).toEqual([null]);
  });

  it('strides large windows without losing the ink majority', () => {
    // Window area far above MAX_SAMPLED_PIXELS forces the stride path; the ink
    // bars still dominate the far-from-seed candidate set.
    const canvas = createCanvas(1200, 1600);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 1200, 1600);
    ctx.fillStyle = '#101010';
    for (let i = 0; i < 20; i++) {
      ctx.fillRect(120 + i * 45, 400, 30, 800);
    }
    const box: OcrBox = { x: 100, y: 380, w: 1000, h: 840 };
    const result = detectBlockTextColorsFromContext(ctx as any, [box], 1200, 1600)[0];
    expect(result).toEqual({ textColor: '#000000', strokeColor: '#ffffff' });
  });

  it('detects thin black text even when surrounded by wider antialiased grey halo', () => {
    const canvas = createCanvas(CANVAS_W, CANVAS_H);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

    // Draw wide grey antialiasing halo (RGB 145)
    ctx.fillStyle = 'rgb(145, 145, 145)';
    ctx.fillRect(BOX.x + 20, BOX.y + 10, 40, 50);

    // Draw thin black core inside (RGB 20)
    ctx.fillStyle = 'rgb(20, 20, 20)';
    ctx.fillRect(BOX.x + 30, BOX.y + 20, 10, 30);

    const result = detectBlockTextColorsFromContext(ctx as any, [BOX], CANVAS_W, CANVAS_H)[0];
    // Koharu 1:1 color clustering rejects the grey halo as an antialiasing blend and snaps black core to #000000
    expect(result).toEqual({ textColor: '#000000', strokeColor: '#ffffff' });
  });

  it('returns an empty array for no boxes', () => {
    const ctx = createCanvas(CANVAS_W, CANVAS_H).getContext('2d');
    expect(detectBlockTextColorsFromContext(ctx as any, [], CANVAS_W, CANVAS_H)).toEqual([]);
  });

  it('returns results aligned by box index', () => {
    const canvas = createCanvas(CANVAS_W, CANVAS_H);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    ctx.fillStyle = '#101010';
    for (let i = 0; i < 5; i++) {
      ctx.fillRect(BOX.x + 10 + i * 30, BOX.y + 15, 20, BOX.h - 30);
    }
    const emptyBox: OcrBox = { x: 10, y: 10, w: 50, h: 50 };
    const results = detectBlockTextColorsFromContext(ctx as any, [BOX, emptyBox], CANVAS_W, CANVAS_H);
    expect(results).toEqual([
      { textColor: '#000000', strokeColor: '#ffffff' },
      null,
    ]);
  });

  it.each([
    { name: 'right of the canvas', box: { x: 410, y: 60, w: 50, h: 50 } },
    { name: 'below the canvas', box: { x: 100, y: 210, w: 50, h: 50 } },
  ])('returns null for a box $name', ({ box }) => {
    const ctx = createCanvas(CANVAS_W, CANVAS_H).getContext('2d');
    expect(detectBlockTextColorsFromContext(ctx as any, [box], CANVAS_W, CANVAS_H)).toEqual([null]);
  });

  it('clamps negative box coordinates to the canvas origin', () => {
    const canvas = createCanvas(CANVAS_W, CANVAS_H);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    ctx.fillStyle = '#101010';
    ctx.fillRect(2, 2, 10, 10);
    const result = detectBlockTextColorsFromContext(
      ctx as any,
      [{ x: -2, y: -2, w: 20, h: 20 }],
      CANVAS_W,
      CANVAS_H,
    )[0];
    expect(result).toEqual({ textColor: '#000000', strokeColor: '#ffffff' });
  });

  it('samples a box exactly at the minimum box size and rejects one pixel smaller', () => {
    const canvas = createCanvas(CANVAS_W, CANVAS_H);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    ctx.fillStyle = '#101010';
    ctx.fillRect(100, 60, 4, 4);
    const atMinimum = detectBlockTextColorsFromContext(
      ctx as any,
      [{ x: 100, y: 60, w: 4, h: 4 }],
      CANVAS_W,
      CANVAS_H,
    )[0];
    expect(atMinimum).toEqual({ textColor: '#000000', strokeColor: '#ffffff' });
    const belowMinimum = detectBlockTextColorsFromContext(
      ctx as any,
      [{ x: 100, y: 60, w: 3, h: 4 }],
      CANVAS_W,
      CANVAS_H,
    )[0];
    expect(belowMinimum).toBeNull();
  });

  it('returns null and warns when reading pixels throws', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = new Error('read failed');
    const ctx = { getImageData: () => { throw error; } };
    const results = detectBlockTextColorsFromContext(ctx as any, [BOX], CANVAS_W, CANVAS_H);
    expect(results).toEqual([null]);
    expect(warn).toHaveBeenCalledWith(
      '[textColorDetection] Box color detection failed; falling back for this block:', error);
    warn.mockRestore();
  });
});

describe('detectBlockTextColors', () => {
  it('returns nulls when OffscreenCanvas is unavailable', async () => {
    expect(typeof OffscreenCanvas).toBe('undefined');
    const results = await detectBlockTextColors({} as ImageBitmap, [BOX, BOX]);
    expect(results).toEqual([null, null]);
  });

  it('returns an empty array for no boxes', async () => {
    expect(await detectBlockTextColors({} as ImageBitmap, [])).toEqual([]);
  });
});
