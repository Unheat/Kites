import { createCanvas } from 'canvas';
import { describe, expect, it, vi } from 'vitest';
import { AotInpaintEngine } from './AotInpaintEngine';

const SOURCE_COLOR = 20;
const GENERATED_COLOR = 128;

/**
 * Creates a model-free AOT engine backed by node-canvas and disposable tensor spies.
 *
 * @param width - Source image width.
 * @param height - Source image height.
 * @returns Engine, inference spies, tensor records, and encoded output canvas reference.
 */
function createMockEngine(width: number, height: number) {
  const source = createCanvas(width, height);
  const sourceContext = source.getContext('2d');
  sourceContext.fillStyle = `rgb(${SOURCE_COLOR}, ${SOURCE_COLOR}, ${SOURCE_COLOR})`;
  sourceContext.fillRect(0, 0, width, height);

  const tensorRecords: Array<{ dimensions: number[]; dispose: ReturnType<typeof vi.fn> }> = [];
  class MockTensor {
    data: Float32Array;
    dimensions: number[];
    dispose = vi.fn();

    /**
     * Records tensor dimensions and payload without invoking ONNX Runtime.
     *
     * @param _type - ONNX scalar type.
     * @param data - Tensor payload.
     * @param dimensions - Tensor shape.
     */
    constructor(_type: string, data: Float32Array, dimensions: number[]) {
      this.data = data;
      this.dimensions = dimensions;
      tensorRecords.push(this);
    }
  }

  const engine = new AotInpaintEngine({ canvas: { prepareCanvas: vi.fn().mockResolvedValue(source) } }) as any;
  engine.ort = { Tensor: MockTensor };
  engine.activeProvider = 'wasm';
  engine.session = { outputNames: ['output'] };
  const runPatch = vi.fn(async (feeds: any) => {
    const [, , patchHeight, patchWidth] = feeds.image.dimensions;
    return {
      output: {
        data: new Float32Array(3 * patchWidth * patchHeight),
        dispose: vi.fn(),
      },
    };
  });
  engine.runPatch = runPatch;
  const createCanvasSpy = vi.spyOn(engine, 'createCanvas').mockImplementation((...args: unknown[]) => createCanvas(args[0] as number, args[1] as number));
  let outputCanvas: any;
  engine.canvasToArrayBuffer = vi.fn(async (canvas: any) => {
    outputCanvas = canvas;
    return new ArrayBuffer(1);
  });

  return { engine, runPatch, tensorRecords, createCanvasSpy, getOutputCanvas: () => outputCanvas };
}

/**
 * Creates a rectangular polygon in clockwise point order.
 *
 * @param left - Left edge coordinate.
 * @param top - Top edge coordinate.
 * @param right - Right edge coordinate.
 * @param bottom - Bottom edge coordinate.
 * @returns Four polygon corners.
 */
function rectangle(left: number, top: number, right: number, bottom: number) {
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
}

describe('AotInpaintEngine localized dynamic patches', () => {
  it('uses 128px minimum and 64px dynamic buckets while maximizing boundary context', async () => {
    const { engine, runPatch } = createMockEngine(300, 220);

    await engine.inpaint(new ArrayBuffer(1), [
      rectangle(0, 0, 10, 10),
      rectangle(120, 100, 210, 170),
    ]);

    expect(runPatch).toHaveBeenCalledTimes(2);
    expect(runPatch.mock.calls[0][0].image.dimensions).toEqual([1, 3, 128, 128]);
    expect(runPatch.mock.calls[1][0].image.dimensions).toEqual([1, 3, 128, 192]);
    expect(runPatch.mock.calls[0][0].image.dimensions[3] % 4).toBe(0);
  });

  it('runs separated components sequentially with exactly three reusable grow-only scratch canvases', async () => {
    const { engine, runPatch, createCanvasSpy, tensorRecords } = createMockEngine(500, 300);
    let activeRuns = 0;
    let maximumActiveRuns = 0;
    runPatch.mockImplementation(async (feeds: any) => {
      activeRuns++;
      maximumActiveRuns = Math.max(maximumActiveRuns, activeRuns);
      await Promise.resolve();
      activeRuns--;
      const [, , patchHeight, patchWidth] = feeds.image.dimensions;
      return { output: { data: new Float32Array(3 * patchWidth * patchHeight), dispose: vi.fn() } };
    });

    await engine.inpaint(new ArrayBuffer(1), [rectangle(10, 10, 30, 30), rectangle(300, 150, 430, 260)]);

    expect(runPatch).toHaveBeenCalledTimes(2);
    expect(maximumActiveRuns).toBe(1);
    expect(createCanvasSpy).toHaveBeenCalledTimes(4); // final canvas plus exactly three scratch canvases
    expect(createCanvasSpy.mock.calls.slice(1)).toEqual([[1, 1], [1, 1], [1, 1]]);
    expect(tensorRecords.every((tensor) => tensor.dispose.mock.calls.length === 1)).toBe(true);
  });

  it('blends generated pixels only inside the polygon mask and preserves page-edge pixels', async () => {
    const { engine, getOutputCanvas } = createMockEngine(80, 80);

    await engine.inpaint(new ArrayBuffer(1), [rectangle(0, 0, 12, 12)]);

    const outputContext = getOutputCanvas().getContext('2d');
    expect(outputContext.getImageData(5, 5, 1, 1).data[0]).toBe(GENERATED_COLOR);
    expect(outputContext.getImageData(60, 60, 1, 1).data[0]).toBe(SOURCE_COLOR);
  });

  it('throws when the model session is not initialized', async () => {
    const engine = new AotInpaintEngine({}) as any;
    await expect(engine.inpaint(new ArrayBuffer(1), [])).rejects.toThrow('Model not initialized');
  });

  it('returns the original buffer when no polygons and no stroke mask are supplied', async () => {
    const { engine, runPatch } = createMockEngine(80, 80);
    const buffer = new ArrayBuffer(1);

    await expect(engine.inpaint(buffer, [])).resolves.toBe(buffer);
    expect(runPatch).not.toHaveBeenCalled();
  });

  it('filters polygons with fewer than three points and merges overlapping boxes within 24px context', async () => {
    const { engine, runPatch } = createMockEngine(300, 220);

    await engine.inpaint(new ArrayBuffer(1), [
      [{ x: 0, y: 0 }, { x: 10, y: 10 }],
      rectangle(120, 100, 210, 170),
      rectangle(200, 120, 260, 180),
    ]);

    expect(runPatch).toHaveBeenCalledTimes(1);
    expect(runPatch.mock.calls[0][0].image.dimensions).toEqual([1, 3, 128, 192]);
  });

  it('uses the strokeMaskCanvas as a full-page mask when no polygons are supplied', async () => {
    const { engine, runPatch, getOutputCanvas } = createMockEngine(80, 80);
    const maskCanvas = createCanvas(80, 80);
    const maskCtx = maskCanvas.getContext('2d');
    maskCtx.fillStyle = '#000000';
    maskCtx.fillRect(0, 0, 80, 80);
    maskCtx.fillStyle = '#FFFFFF';
    maskCtx.fillRect(30, 30, 10, 10);

    await engine.inpaint(new ArrayBuffer(1), [], maskCanvas);

    expect(runPatch).toHaveBeenCalledTimes(1);
    expect(runPatch.mock.calls[0][0].image.dimensions).toEqual([1, 3, 128, 128]);
    const outputContext = getOutputCanvas().getContext('2d');
    expect(outputContext.getImageData(35, 35, 1, 1).data[0]).toBe(GENERATED_COLOR);
    expect(outputContext.getImageData(5, 5, 1, 1).data[0]).toBe(SOURCE_COLOR);
  });

  it('clamps the source crop and pads transparent pixels for pages smaller than the 128px bucket', async () => {
    const { engine, runPatch } = createMockEngine(80, 80);

    await engine.inpaint(new ArrayBuffer(1), [rectangle(10, 10, 20, 20)]);

    expect(runPatch).toHaveBeenCalledTimes(1);
    const feeds = runPatch.mock.calls[0][0];
    expect(feeds.image.dimensions).toEqual([1, 3, 128, 128]);
    expect(feeds.mask.dimensions).toEqual([1, 1, 128, 128]);
    expect(feeds.image.data[80]).toBe(-1);
    expect(feeds.mask.data[10 * 128 + 10]).toBe(1);
    expect(feeds.mask.data[100 * 128 + 100]).toBe(0);
  });

  it('propagates runPatch rejection and disposes tensors', async () => {
    const { engine, runPatch, tensorRecords } = createMockEngine(80, 80);
    runPatch.mockRejectedValueOnce(new Error('inference failed'));

    await expect(engine.inpaint(new ArrayBuffer(1), [rectangle(10, 10, 20, 20)])).rejects.toThrow('inference failed');

    expect(tensorRecords).toHaveLength(2);
    expect(tensorRecords.every((tensor) => tensor.dispose.mock.calls.length === 1)).toBe(true);
  });

  it('normalizes and denormalizes pixel boundaries', () => {
    const { engine } = createMockEngine(10, 10);
    expect(engine.normalizeImagePixel(0)).toBe(-1);
    expect(engine.normalizeImagePixel(255)).toBe(1);
    expect(engine.normalizeImagePixel(127.5)).toBe(0);
    expect(engine.denormalizeImagePixel(-1)).toBe(0);
    expect(engine.denormalizeImagePixel(1)).toBe(255);
    expect(engine.denormalizeImagePixel(0)).toBe(127.5);
  });
});
