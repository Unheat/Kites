import { describe, it, expect } from 'vitest';
import { createCanvas } from 'canvas';
import { renderTextBlocksBatch, type TextBlockItem } from './canvasTypesetting';

const block: TextBlockItem = {
  text: 'Hello world this is a test',
  polygon: [{ x: 20, y: 20 }, { x: 220, y: 20 }, { x: 220, y: 120 }, { x: 20, y: 120 }],
  direction: 'h'
};

function bake(bg: string, item: TextBlockItem = block) {
  const canvas = createCanvas(400, 200);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 400, 200);
  return renderTextBlocksBatch(ctx as any, [{ ...item }], 'en', { width: 400, height: 200 });
}

describe('background-adaptive text color (renderTextBlocksBatch)', () => {
  it.each([
    { name: 'white background picks black text', bg: '#ffffff', textColor: 'black', strokeColor: 'white' },
    { name: 'near-black background picks white text', bg: '#111111', textColor: 'white', strokeColor: 'black' },
  ])('$name', ({ bg, textColor, strokeColor }) => {
    const info = bake(bg)[0];
    expect(info?.textColor).toBe(textColor);
    expect(info?.strokeColor).toBe(strokeColor);
  });

  it('picks black text on a mid-gray background above the luminance threshold', () => {
    const info = bake('#808080')[0];
    expect(info?.textColor).toBe('black');
    expect(info?.strokeColor).toBe('white');
  });

  it('picks white text on a dark-gray background below the luminance threshold', () => {
    const info = bake('#6b6b6b')[0];
    expect(info?.textColor).toBe('white');
    expect(info?.strokeColor).toBe('black');
  });

  it('respects explicit color overrides over sampling', () => {
    const info = bake('#111111', { ...block, textColor: 'red', strokeColor: 'blue' })[0];
    expect(info?.textColor).toBe('red');
    expect(info?.strokeColor).toBe('blue');
  });

  it('skips sampling when only textColor is set and keeps the default white stroke', () => {
    const info = bake('#111111', { ...block, textColor: 'red' })[0];
    expect(info?.textColor).toBe('red');
    expect(info?.strokeColor).toBe('#FFFFFF');
  });

  it('falls back to the full box when the inset sample window collapses at the canvas edge', () => {
    const edgeBlock: TextBlockItem = {
      ...block,
      polygon: [{ x: -5, y: 20 }, { x: 1, y: 20 }, { x: 1, y: 120 }, { x: -5, y: 120 }],
    };
    const info = bake('#111111', edgeBlock)[0];
    expect(info?.textColor).toBe('white');
  });

  it('falls back to white when the quad lies entirely outside the canvas', () => {
    const outsideBlock: TextBlockItem = {
      ...block,
      polygon: [{ x: -50, y: 20 }, { x: -40, y: 20 }, { x: -40, y: 120 }, { x: -50, y: 120 }],
    };
    const info = bake('#111111', outsideBlock)[0];
    expect(info?.textColor).toBe('black');
  });

  it('returns an empty array for no blocks', () => {
    const canvas = createCanvas(400, 200);
    const ctx = canvas.getContext('2d');
    expect(renderTextBlocksBatch(ctx as any, [], 'en', { width: 400, height: 200 })).toEqual([]);
  });

  it('returns null for a block whose polygon has fewer than three points', () => {
    const results = bake('#ffffff', {
      ...block,
      polygon: [{ x: 20, y: 20 }, { x: 220, y: 20 }],
    });
    expect(results).toEqual([null]);
  });

  it('samples background colors for non-Western targets in the shared batch wrapper', () => {
    const canvas = createCanvas(400, 200);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#111111';
    ctx.fillRect(0, 0, 400, 200);
    const info = renderTextBlocksBatch(
      ctx as any,
      [{ ...block, text: 'これはテストです', direction: 'v' }],
      'ja',
      { width: 400, height: 200 }
    )[0];
    expect(info?.textColor).toBe('white');
    expect(info?.strokeColor).toBe('black');
  });
});
