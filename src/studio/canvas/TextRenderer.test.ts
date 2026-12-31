import { describe, it, expect, vi } from 'vitest';
import { TextRenderer } from './TextRenderer';
import type { TextObject } from '../types';

describe('TextRenderer Rich Text (charStyles)', () => {
  const createMockContext = () => {
    return {
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      measureText: vi.fn((str: string) => ({ width: str.length * 8 })),
      strokeText: vi.fn(),
      fillText: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      fill: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    } as unknown as CanvasRenderingContext2D;
  };

  it('renders uniform text in fast-path when charStyles is absent', () => {
    const ctx = createMockContext();
    const obj: TextObject = {
      id: 't-1',
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      text: 'Simple line',
      fontSize: 16,
      fontFamily: 'sans-serif',
      color: '#000',
    };

    TextRenderer.renderText(ctx, obj);
    expect(ctx.fillText).toHaveBeenCalledWith('Simple line', expect.any(Number), expect.any(Number));
  });

  it('decomposes text into styled runs when charStyles contains overrides', () => {
    const ctx = createMockContext();
    // 'Hello World' -> 'Hello ' is normal, 'World' is italic
    const charStyles = new Array(11).fill(null);
    for (let i = 6; i < 11; i++) {
      charStyles[i] = { italic: true };
    }

    const obj: TextObject = {
      id: 't-2',
      x: 0,
      y: 0,
      width: 150,
      height: 50,
      text: 'Hello World',
      fontSize: 16,
      fontFamily: 'sans-serif',
      color: '#000',
      charStyles,
    };

    TextRenderer.renderText(ctx, obj);
    // Should have drawn 'Hello ' and 'World' as separate runs
    expect(ctx.fillText).toHaveBeenCalledWith('Hello ', expect.any(Number), expect.any(Number));
    expect(ctx.fillText).toHaveBeenCalledWith('World', expect.any(Number), expect.any(Number));
  });

  it('paints exact pipeline lines without width checks or a second layout pass', () => {
    const ctx = createMockContext();
    const lines = ['ABCDEFGHIJKL', 'second'];
    // Persisted lines intentionally differ from source text and exceed editor width.
    // Paint owns neither line validity nor layout invalidation.
    TextRenderer.renderText(ctx, {
      id: 'pipeline', x: 0, y: 0, width: 30, height: 100,
      text: 'raw translation', lines, fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    });
    expect(vi.mocked(ctx.fillText).mock.calls.map((call) => call[0])).toEqual(lines);
    expect(ctx.measureText).not.toHaveBeenCalled();
  });

  it('keeps rendered CJK lines horizontal when the persisted layout says horizontal', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'translated-cjk', x: 0, y: 0, width: 100, height: 80,
      text: '这里不热吗\n我们走吧', lines: ['这里不热吗', '我们走吧'],
      fontSize: 20, fontFamily: 'sans-serif', color: '#000',
      isVertical: false, lineSpacing: 1.15,
    });
    expect(ctx.fillText).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(ctx.fillText).mock.calls;
    expect(calls[0][0]).toBe('这里不热吗');
    expect(calls[1][0]).toBe('我们走吧');
    expect(calls[1][2] - calls[0][2]).toBeCloseTo(23);
  });

  it('applies casing to measured lines rather than painting stale original-case lines', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'uppercase', x: 0, y: 0, width: 100, height: 100,
      text: 'Hello World', lines: ['Hello', 'World'], uppercase: true,
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    });
    expect(vi.mocked(ctx.fillText).mock.calls.map((call) => call[0])).toEqual(['HELLO', 'WORLD']);
    expect(ctx.measureText).not.toHaveBeenCalled();
  });

  it('does not greedily wrap unprepared text as a renderer fallback', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'legacy', x: 0, y: 0, width: 10, height: 100,
      text: 'Hello World\nsecond line', fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    });
    expect(vi.mocked(ctx.fillText).mock.calls.map((call) => call[0])).toEqual(['Hello World', 'second line']);
    expect(ctx.measureText).not.toHaveBeenCalled();
  });

  it('paints vertical columns from canonical lines too', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'vertical', x: 0, y: 0, width: 100, height: 100,
      text: 'raw', lines: ['原文', '文字'], isVertical: true,
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    });
    expect(vi.mocked(ctx.fillText).mock.calls.map((call) => call[0])).toEqual(['原', '文', '文', '字']);
  });

  it('renders vertical CJK with centered RTL columns within bounding box', () => {
    const ctx = createMockContext();
    const obj: TextObject = {
      id: 'vertical-cjk',
      x: 0,
      y: 0,
      width: 100,
      height: 120,
      text: 'こんにちは世界',
      lines: ['こんに', 'ちは世', '界'],
      fontSize: 16,
      fontFamily: 'sans-serif',
      color: '#000',
      isVertical: true,
      lineSpacing: 1.15,
    };

    TextRenderer.renderText(ctx, obj);

    const calls = vi.mocked(ctx.fillText).mock.calls;
    expect(calls.length).toBe(7); // 7 characters rendered individually

    // All X coordinates must be strictly within bounding box (0 to 100)
    for (const call of calls) {
      const x = call[1] as number;
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(100);
    }

    // Column 0 ('こ') must be to the right of Column 1 ('ち') (RTL)
    const col0X = calls[0][1] as number; // 'こ'
    const col1X = calls[3][1] as number; // 'ち'
    expect(col0X).toBeGreaterThan(col1X);
  });

  it('maps CJK punctuation to vertical Unicode presentation forms', () => {
    const ctx = createMockContext();
    const obj: TextObject = {
      id: 'vertical-punct',
      x: 0,
      y: 0,
      width: 80,
      height: 100,
      text: '「あー…」',
      lines: ['「あー…」'],
      fontSize: 16,
      fontFamily: 'sans-serif',
      color: '#000',
      isVertical: true,
    };

    TextRenderer.renderText(ctx, obj);

    const renderedChars = vi.mocked(ctx.fillText).mock.calls.map((c) => c[0]);
    expect(renderedChars).toContain('\ufe41'); // 「 mapped to ﹁
    expect(renderedChars).toContain('\ufe31'); // ー mapped to ︱
    expect(renderedChars).toContain('\ufe19'); // … mapped to ︙
    expect(renderedChars).toContain('\ufe42'); // 」 mapped to ﹂
  });

  it.each([
    {
      name: 'legacy ink-top y when a placement has no baseline',
      baselines: [undefined, undefined] as Array<number | undefined>,
      expectedY: [6, 32],
      expectedBaseline: 'top',
    },
    {
      name: 'alphabetic baseline when the solver supplies one',
      baselines: [18.25, 47.75] as Array<number | undefined>,
      expectedY: [18.25, 47.75],
      expectedBaseline: 'alphabetic',
    },
  ])('paints positioned lines at the $name', ({ baselines, expectedY, expectedBaseline }) => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'positioned', x: 0, y: 0, width: 200, height: 100,
      text: 'Line one\nLine two', lines: ['Line one', 'Line two'],
      positionedLines: [
        { text: 'Line one', x: 4, y: 6, width: 180, height: 20, baseline: baselines[0] },
        { text: 'Line two', x: 8, y: 32, width: 170, height: 20, baseline: baselines[1] },
      ],
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    });

    const calls = vi.mocked(ctx.fillText).mock.calls;
    expect(calls.map((call) => call[2])).toEqual(expectedY);
    expect(ctx.textBaseline).toBe(expectedBaseline);
  });

  it('paints fractional font sizes without rounding the font string', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'fractional', x: 0, y: 0, width: 200, height: 100,
      text: 'Fractional', lines: ['Fractional'],
      fontSize: 15.5, fontFamily: 'sans-serif', color: '#000',
    });

    expect(ctx.font).toContain('15.5px');
  });

  it('keeps the positioned scanline path for styled runs instead of rectangular fallback', () => {
    const ctx = createMockContext();
    // One oversized styled span previously forced the whole block back to rectangular
    // layout, spilling sized text outside the contour. It must stay chord-centered.
    TextRenderer.renderText(ctx, {
      id: 'styled-positioned', x: 0, y: 0, width: 200, height: 100,
      text: 'AB\nCD', lines: ['AB', 'CD'],
      positionedLines: [
        { text: 'AB', x: 10, y: 6, width: 100, height: 20, baseline: 18 },
        { text: 'CD', x: 12, y: 32, width: 90, height: 20, baseline: 44 },
      ],
      charStyles: [null, { fontSize: 24 } as any],
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    });

    const fills = vi.mocked(ctx.fillText).mock.calls;
    // Styled runs paint per run: 'A' (base) and 'B' (sized override) at chord-centered X.
    // Run widths use the mock's 8/char: total 16 → start at 10 + (100 - 16) / 2 = 52.
    const firstLineFills = fills.filter((call) => call[2] === 18);
    expect(firstLineFills.map((call) => call[0])).toEqual(['A', 'B']);
    expect(firstLineFills[0][1]).toBe(52);
    expect(firstLineFills[1][1]).toBe(60);
    // Baselines stay at the solver placements for both lines.
    expect(fills.map((call) => call[2])).toEqual(expect.arrayContaining([18, 44]));
    expect(ctx.textBaseline).toBe('alphabetic');
  });

  it('strokes text when strokeColor and strokeWidth are set', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'stroke', x: 0, y: 0, width: 100, height: 50, text: 'Outline',
      fontSize: 16, fontFamily: 'sans-serif', color: '#000', strokeColor: '#ffffff', strokeWidth: 2,
    });
    expect(ctx.strokeText).toHaveBeenCalledWith('Outline', expect.any(Number), expect.any(Number));
    expect(ctx.lineWidth).toBe(4);
    expect(ctx.fillText).toHaveBeenCalledWith('Outline', expect.any(Number), expect.any(Number));
  });

  it('rotates around the object center when rotation is set', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'rotated', x: 10, y: 20, width: 100, height: 50, text: 'Tilted',
      fontSize: 16, fontFamily: 'sans-serif', color: '#000', rotation: 90,
    });
    expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2);
    expect(ctx.translate).toHaveBeenNthCalledWith(1, 10, 20);
    expect(ctx.translate).toHaveBeenNthCalledWith(2, 50, 25);
    expect(ctx.translate).toHaveBeenNthCalledWith(3, -50, -25);
  });

  it('applies opacity below 1 through globalAlpha', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'opacity', x: 0, y: 0, width: 100, height: 50, text: 'Faded',
      fontSize: 16, fontFamily: 'sans-serif', color: '#000', opacity: 0.4,
    });
    expect(ctx.globalAlpha).toBe(0.4);
  });

  it('applies shadow offsets to the stroke pass when shadowDistance is set', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'shadow', x: 0, y: 0, width: 100, height: 50, text: 'Shadow',
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
      strokeColor: '#fff', strokeWidth: 1, shadowDistance: 4, shadowAngle: 0, shadowBlur: 3, shadowColor: '#123456',
    });
    expect(ctx.shadowOffsetX).toBeCloseTo(4);
    expect(ctx.shadowOffsetY).toBeCloseTo(0);
    expect(ctx.shadowBlur).toBe(3);
    expect(ctx.shadowColor).toBe('#123456');
  });

  it('fills with a linear gradient when isGradient and color2 are set', () => {
    const ctx = createMockContext();
    const gradient = { addColorStop: vi.fn() };
    vi.mocked(ctx.createLinearGradient).mockReturnValue(gradient as unknown as CanvasGradient);
    TextRenderer.renderText(ctx, {
      id: 'gradient', x: 0, y: 0, width: 100, height: 50, text: 'Fade',
      fontSize: 16, fontFamily: 'sans-serif', color: '#ff0000', color2: '#0000ff',
      isGradient: true, gradientAngle: 90,
    });
    expect(ctx.createLinearGradient).toHaveBeenCalledWith(50, 0, 50, 50);
    expect(gradient.addColorStop).toHaveBeenCalledWith(0, '#ff0000');
    expect(gradient.addColorStop).toHaveBeenCalledWith(1, '#0000ff');
    expect(ctx.fillStyle).toBe(gradient);
  });

  it.each([
    ['left', 4],
    ['right', 96],
  ] as const)('anchors horizontal text for %s alignment', (align, expectedX) => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'align', x: 0, y: 0, width: 100, height: 50, text: 'Aligned',
      fontSize: 16, fontFamily: 'sans-serif', color: '#000', align,
    });
    expect(ctx.textAlign).toBe(align);
    expect(ctx.fillText).toHaveBeenCalledWith('Aligned', expectedX, expect.any(Number));
  });

  it('applies per-character bold, color, fontFamily, and strokeColor overrides', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'styled', x: 0, y: 0, width: 100, height: 50, text: 'AB',
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
      charStyles: [null, { bold: true, color: '#ff0000', fontFamily: 'serif', strokeColor: '#00ff00', strokeWidth: 2 }],
    });
    expect(vi.mocked(ctx.fillText).mock.calls.map((call) => call[0])).toEqual(['A', 'B']);
    expect(ctx.strokeText).toHaveBeenCalledTimes(1);
    expect(ctx.strokeText).toHaveBeenCalledWith('B', expect.any(Number), expect.any(Number));
    expect(ctx.font).toBe('bold 16px serif');
    expect(ctx.fillStyle).toBe('#ff0000');
    expect(ctx.strokeStyle).toBe('#00ff00');
  });

  it('applies uppercase to non-CJK vertical text without vertical column layout', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'upper-vertical', x: 0, y: 0, width: 100, height: 100, text: 'abc',
      fontSize: 16, fontFamily: 'sans-serif', color: '#000', isVertical: true, uppercase: true,
    });
    expect(vi.mocked(ctx.fillText).mock.calls.map((call) => call[0])).toEqual(['ABC']);
  });

  it('paints vertical CJK per character even when positionedLines are present', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'vertical-positioned', x: 0, y: 0, width: 100, height: 100,
      text: '原文', lines: ['原文'], isVertical: true,
      positionedLines: [{ text: '原文', x: 0, y: 0, width: 100, height: 20 }],
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    });
    expect(vi.mocked(ctx.fillText).mock.calls.map((call) => call[0])).toEqual(['原', '文']);
  });

  it.each([
    { name: 'empty text', text: '', lines: undefined as string[] | undefined },
    { name: 'empty lines with empty text', text: '', lines: [] as string[] },
  ])('paints nothing for $name', ({ text, lines }) => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'empty', x: 0, y: 0, width: 100, height: 50, text, lines,
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    });
    expect(ctx.save).not.toHaveBeenCalled();
    expect(ctx.fillText).not.toHaveBeenCalled();
  });

  it('falls back to text lines when lines is empty', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'empty-lines', x: 0, y: 0, width: 100, height: 50, text: 'raw',
      lines: [], fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    });
    expect(ctx.fillText).toHaveBeenCalledWith('raw', expect.any(Number), expect.any(Number));
  });

  it('applies charStyles only up to its length and keeps the rest in the base style', () => {
    const ctx = createMockContext();
    TextRenderer.renderText(ctx, {
      id: 'short-styles', x: 0, y: 0, width: 100, height: 50, text: 'ABC',
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
      charStyles: [{ bold: true }],
    });
    expect(vi.mocked(ctx.fillText).mock.calls.map((call) => call[0])).toEqual(['A', 'BC']);
  });

  it('maps charStyles editor offsets across hyphenated wrapped lines', () => {
    const ctx = createMockContext();
    const fills: Array<{ text: string; font: string }> = [];
    vi.mocked(ctx.fillText).mockImplementation((text: string) => {
      fills.push({ text, font: String(ctx.font) });
    });
    const charStyles = new Array(9).fill(null);
    for (let i = 3; i < 9; i++) charStyles[i] = { bold: true };
    TextRenderer.renderText(ctx, {
      id: 'hyphenated', x: 0, y: 0, width: 100, height: 50,
      text: 'Wonderful', lines: ['Won-\u2060', 'derful'],
      fontSize: 16, fontFamily: 'sans-serif', color: '#000', charStyles,
    });
    // Editor offsets select "derful"; the wrap hyphen inherits the preceding base style.
    expect(fills).toEqual([
      { text: 'Won-\u2060', font: '16px sans-serif' },
      { text: 'derful', font: 'bold 16px sans-serif' },
    ]);
  });

  it('maps charStyles editor offsets across continuous-script soft wraps', () => {
    const ctx = createMockContext();
    const fills: Array<{ text: string; font: string }> = [];
    vi.mocked(ctx.fillText).mockImplementation((text: string) => {
      fills.push({ text, font: String(ctx.font) });
    });
    TextRenderer.renderText(ctx, {
      id: 'continuous', x: 0, y: 0, width: 100, height: 50,
      text: 'ここです', lines: ['ここ', 'です'],
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
      charStyles: [null, null, { bold: true }, { bold: true }],
    });
    expect(fills).toEqual([
      { text: 'ここ', font: '16px sans-serif' },
      { text: 'です', font: 'bold 16px sans-serif' },
    ]);
  });
});
