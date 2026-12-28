import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { SimpleInpaintEngine } from './SimpleInpaintEngine';
import type { Point2D } from './BaseInpaintEngine';

/**
 * Creates a mock platform backed by node-canvas for testing SimpleInpaintEngine.
 *
 * @param sourceCanvas - The source canvas containing pre-rendered test pixels.
 * @returns Mock platform object matching the engine's interface.
 */
function createMockPlatform(sourceCanvas: any) {
  return {
    canvas: {
      prepareCanvas: async () => sourceCanvas,
    },
    createCanvas: (width: number, height: number) => createCanvas(width, height),
  };
}

describe('SimpleInpaintEngine (Issue #12)', () => {
  it('returns original buffer when maskPolygons is empty', async () => {
    const canvas = createCanvas(50, 50);
    const platform = createMockPlatform(canvas);
    const engine = new SimpleInpaintEngine(platform);

    const dummyBuffer = new ArrayBuffer(8);
    const result = await engine.inpaint(dummyBuffer, []);
    expect(result).toBe(dummyBuffer);
  });

  it.each([
    ['white paper for standard manga dialogue', '#FFFFFF', '#000000', 250, 255],
    ['dark paper for dark speech bubbles', '#050505', '#FFFFFF', 0, 10],
    ['mid-tone screentone paper', 'rgb(128, 128, 128)', '#000000', 120, 136],
  ])('samples %s', async (_label, background, textColor, min, max) => {
    const width = 100;
    const height = 100;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = textColor;
    ctx.fillRect(40, 30, 20, 40);

    const platform = createMockPlatform(canvas);
    const engine = new SimpleInpaintEngine(platform);

    let outputCanvas: any;
    (engine as any).canvasToArrayBuffer = async (c: any) => {
      outputCanvas = c;
      return new ArrayBuffer(1);
    };

    const polygon: Point2D[] = [
      { x: 30, y: 20 },
      { x: 70, y: 20 },
      { x: 70, y: 80 },
      { x: 30, y: 80 },
    ];

    await engine.inpaint(new ArrayBuffer(1), [polygon]);

    expect(outputCanvas).toBeDefined();
    const outCtx = outputCanvas.getContext('2d');
    const pixel = outCtx.getImageData(50, 50, 1, 1).data;
    expect(pixel[0]).toBeGreaterThanOrEqual(min);
    expect(pixel[0]).toBeLessThanOrEqual(max);
    expect(pixel[1]).toBeGreaterThanOrEqual(min);
    expect(pixel[1]).toBeLessThanOrEqual(max);
    expect(pixel[2]).toBeGreaterThanOrEqual(min);
    expect(pixel[2]).toBeLessThanOrEqual(max);
  });

  it('replaces only masked stroke pixels when a strokeMaskCanvas is provided', async () => {
    const width = 80;
    const height = 80;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#E6E6FA';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#000000';
    ctx.fillRect(35, 30, 10, 20);
    ctx.fillRect(55, 30, 5, 20);

    const maskCanvas = createCanvas(width, height);
    const maskCtx = maskCanvas.getContext('2d');
    maskCtx.fillStyle = '#000000';
    maskCtx.fillRect(0, 0, width, height);
    maskCtx.fillStyle = '#FFFFFF';
    maskCtx.fillRect(35, 30, 10, 20);

    const engine = new SimpleInpaintEngine(createMockPlatform(canvas));
    let outputCanvas: any;
    (engine as any).canvasToArrayBuffer = async (c: any) => {
      outputCanvas = c;
      return new ArrayBuffer(1);
    };

    const polygon: Point2D[] = [
      { x: 20, y: 20 },
      { x: 70, y: 20 },
      { x: 70, y: 60 },
      { x: 20, y: 60 },
    ];
    await engine.inpaint(new ArrayBuffer(1), [polygon], maskCanvas);

    const outCtx = outputCanvas.getContext('2d');
    const textPixel = outCtx.getImageData(40, 40, 1, 1).data;
    expect(textPixel[0]).toBeGreaterThanOrEqual(220);
    expect(textPixel[1]).toBeGreaterThanOrEqual(220);
    expect(textPixel[2]).toBeGreaterThanOrEqual(235);

    const unmaskedDarkPixel = outCtx.getImageData(57, 40, 1, 1).data;
    expect(unmaskedDarkPixel[0]).toBeLessThan(30);

    const paperPixel = outCtx.getImageData(25, 25, 1, 1).data;
    expect(paperPixel[0]).toBe(230);
    expect(paperPixel[1]).toBe(230);
    expect(paperPixel[2]).toBe(250);
  });

  it('skips polygons fully outside the image, zero-area polygons, and empty polygon arrays', async () => {
    const width = 40;
    const height = 40;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#000000';
    ctx.fillRect(10, 10, 10, 10);

    const engine = new SimpleInpaintEngine(createMockPlatform(canvas));
    let outputCanvas: any;
    (engine as any).canvasToArrayBuffer = async (c: any) => {
      outputCanvas = c;
      return new ArrayBuffer(1);
    };

    const outside: Point2D[] = [
      { x: -100, y: -100 },
      { x: -50, y: -100 },
      { x: -50, y: -50 },
      { x: -100, y: -50 },
    ];
    const zeroArea: Point2D[] = [
      { x: 10, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 10 },
    ];

    await engine.inpaint(new ArrayBuffer(1), [outside, zeroArea, []]);

    const outCtx = outputCanvas.getContext('2d');
    expect(outCtx.getImageData(15, 15, 1, 1).data[0]).toBe(0);
    expect(outCtx.getImageData(5, 5, 1, 1).data[0]).toBe(255);
  });

  it('reads the stroke mask through the strokeMaskCanvas.ctx fallback when getContext is unavailable', async () => {
    const width = 80;
    const height = 80;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#000000';
    ctx.fillRect(35, 30, 10, 20);

    const fakeMask = {
      ctx: {
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4).fill(255),
        }),
      },
    };

    const engine = new SimpleInpaintEngine(createMockPlatform(canvas));
    let outputCanvas: any;
    (engine as any).canvasToArrayBuffer = async (c: any) => {
      outputCanvas = c;
      return new ArrayBuffer(1);
    };

    const polygon: Point2D[] = [
      { x: 20, y: 20 },
      { x: 60, y: 20 },
      { x: 60, y: 60 },
      { x: 20, y: 60 },
    ];
    await engine.inpaint(new ArrayBuffer(1), [polygon], fakeMask);

    const outCtx = outputCanvas.getContext('2d');
    expect(outCtx.getImageData(40, 40, 1, 1).data[0]).toBe(255);
  });
});
