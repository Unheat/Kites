import { createCanvas } from 'canvas';
import { describe, expect, it, vi } from 'vitest';
import { groupInkRows, PaddleOcrEngine } from './PaddleOcrEngine';

/**
 * Builds a per-row ink flag array from run descriptions.
 *
 * @param runs - Alternating `[inked, blank]` row counts, starting with inked.
 * @returns Per-row ink flags.
 */
function rowsFromRuns(...runs: number[]): boolean[] {
  const flags: boolean[] = [];
  runs.forEach((count, index) => {
    for (let i = 0; i < count; i++) flags.push(index % 2 === 0);
  });
  return flags;
}

describe('groupInkRows', () => {
  it('returns one band for a single text line', () => {
    expect(groupInkRows(rowsFromRuns(40, 6))).toEqual([{ y: 0, height: 40 }]);
  });

  it('separates two columns that arrive as stacked rows in a deskewed crop', () => {
    // The reported bubble: two vertical columns fused into one detection box. After the CCW
    // rotation they are two ink bands, and reading them as one line interleaves the columns.
    expect(groupInkRows(rowsFromRuns(40, 8, 40, 5))).toEqual([
      { y: 0, height: 40 },
      { y: 48, height: 40 },
    ]);
  });

  it('keeps gaps shorter than the column separator as part of the same band', () => {
    // One-row gaps between glyph rows must not split a single column into pieces.
    expect(groupInkRows(rowsFromRuns(20, 1, 20, 6))).toEqual([{ y: 0, height: 41 }]);
  });

  it('drops bands thinner than the minimum band height', () => {
    expect(groupInkRows(rowsFromRuns(40, 6, 3, 6, 40))).toEqual([
      { y: 0, height: 40 },
      { y: 55, height: 40 },
    ]);
  });

  it('returns no bands for a blank crop', () => {
    expect(groupInkRows(rowsFromRuns(0, 50))).toEqual([]);
  });

  it('returns no bands for an empty row array', () => {
    expect(groupInkRows([])).toEqual([]);
  });

  it('splits on a gap of exactly three rows but not two', () => {
    expect(groupInkRows(rowsFromRuns(10, 3, 10))).toEqual([
      { y: 0, height: 10 },
      { y: 13, height: 10 },
    ]);
    expect(groupInkRows(rowsFromRuns(10, 2, 10))).toEqual([{ y: 0, height: 22 }]);
  });

  it('keeps a band of exactly eight rows and drops a seven-row band', () => {
    expect(groupInkRows(rowsFromRuns(8, 5, 7))).toEqual([{ y: 0, height: 8 }]);
    expect(groupInkRows(rowsFromRuns(7, 5, 8))).toEqual([{ y: 12, height: 8 }]);
  });

  it('returns one band for an all-ink row array', () => {
    expect(groupInkRows(new Array(20).fill(true))).toEqual([{ y: 0, height: 20 }]);
  });
});

interface RecognitionBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface RecognitionReading {
  text: string;
  confidence: number;
}

interface RecordedReadBoxCall {
  width: number;
  height: number;
  box: RecognitionBox;
  dictionary: unknown;
}

/**
 * Builds a recognizer double exposing only the ppu-paddle-ocr 6.12 recognition contract:
 * `readBoxes` builds a context through `buildContext()` and runs inference through
 * `this.runInference`, exactly like the installed library.
 *
 * @param readings - Text and confidence returned for each successive readBoxes call.
 * @returns The recognizer double, recorded calls, and created output tensors.
 */
function createRecognizer(readings: RecognitionReading[]) {
  const calls: RecordedReadBoxCall[] = [];
  const tensors: { dispose: ReturnType<typeof vi.fn> }[] = [];
  const recognizer = {
    options: { imageHeight: 48 },
    debugging: {},
    engine: 'canvas-native',
    session: {},
    platform: null as unknown,
    runInference: vi.fn(async (_tensor: unknown) => {
      const tensor = { dispose: vi.fn() };
      tensors.push(tensor);
      return tensor;
    }),
    buildContext() {
      return {
        platform: this.platform,
        options: this.options,
        debugging: this.debugging,
        engine: this.engine,
        runInference: (tensor: unknown) => this.runInference(tensor),
      };
    },
    async readBoxes(canvas: { width: number; height: number }, boxes: RecognitionBox[], dictionary: unknown) {
      const context = this.buildContext();
      await context.runInference({});
      const reading = readings[calls.length];
      if (!reading) throw new Error(`Unexpected readBoxes call #${calls.length + 1}`);
      return boxes.map((box) => {
        calls.push({ width: canvas.width, height: canvas.height, box, dictionary });
        return { ...reading, box };
      });
    },
  };
  return { recognizer, calls, tensors };
}

/**
 * Creates a PaddleOcrEngine wired to a recognizer double and real node canvases.
 *
 * @param recognizer - Recognizer double implementing the 6.12 readBoxes contract.
 * @param dictionary - Character dictionary passed through to recognition.
 * @returns Engine ready for recognizeCropsFromCanvas.
 */
function createEngineWithRecognizer(recognizer: unknown, dictionary: string[] = ['こ', 'ん', 'に', 'ち', 'は']) {
  const engine = new PaddleOcrEngine('v6-small');
  (engine as any).service = {
    platform: { createCanvas: (width: number, height: number) => createCanvas(width, height) },
    recognitor: recognizer,
    options: { recognition: { charactersDictionary: dictionary } },
  };
  return engine;
}

/**
 * Draws a white page with black ink bands at the given vertical ranges.
 *
 * @param width - Canvas width in pixels.
 * @param height - Canvas height in pixels.
 * @param bands - Ink band top and height pairs.
 * @returns Canvas with black bands on white.
 */
function createBandedCanvas(width: number, height: number, bands: { y: number; height: number }[]) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#000000';
  for (const band of bands) {
    context.fillRect(0, band.y, width, band.height);
  }
  return canvas;
}

/**
 * Builds the quadrilateral covering a whole canvas.
 *
 * @param width - Canvas width in pixels.
 * @param height - Canvas height in pixels.
 * @returns Four corners in clockwise order.
 */
function fullCanvasPolygon(width: number, height: number) {
  return [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
}

describe('PaddleOcrEngine recognition through ppu-paddle-ocr 6.12 readBoxes', () => {
  it('recognizes a single-band crop through readBoxes with the active dictionary', async () => {
    const { recognizer, calls } = createRecognizer([{ text: 'こんにちは', confidence: 0.92 }]);
    const engine = createEngineWithRecognizer(recognizer);
    const source = createBandedCanvas(120, 40, [{ y: 10, height: 20 }]);

    const result = await engine.recognizeCropsFromCanvas(source, [fullCanvasPolygon(120, 40)]);

    expect(result).toEqual({ texts: ['こんにちは'], scores: [0.92] });
    expect(calls).toHaveLength(1);
    expect(calls[0].box).toEqual({ x: 0, y: 0, width: 120, height: 40 });
    expect(calls[0].dictionary).toEqual(['こ', 'ん', 'に', 'ち', 'は']);
  });

  it('reads each ink band separately and averages their confidence', async () => {
    const { recognizer, calls } = createRecognizer([
      { text: '右列', confidence: 0.9 },
      { text: '左列', confidence: 0.7 },
    ]);
    const engine = createEngineWithRecognizer(recognizer);
    const source = createBandedCanvas(120, 100, [
      { y: 10, height: 30 },
      { y: 55, height: 30 },
    ]);

    const result = await engine.recognizeCropsFromCanvas(source, [fullCanvasPolygon(120, 100)]);

    expect(result.texts).toEqual(['右列左列']);
    expect(result.scores).toEqual([0.8]);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.box.x).toBe(0);
      expect(call.box.y).toBe(0);
      expect(call.box.width).toBe(120);
      expect(call.box.height).toBeGreaterThanOrEqual(8);
      expect(call.box.height).toBeLessThan(50);
    }
    expect(calls[0].box.height).toBe(calls[1].box.height);
  });

  it('returns empty results for an empty polygon list', async () => {
    const { recognizer, calls } = createRecognizer([]);
    const engine = createEngineWithRecognizer(recognizer);
    const source = createBandedCanvas(120, 40, [{ y: 10, height: 20 }]);

    const result = await engine.recognizeCropsFromCanvas(source, []);

    expect(result).toEqual({ texts: [], scores: [] });
    expect(calls).toHaveLength(0);
  });

  it('recognizes each polygon sequentially on the WebGPU path', async () => {
    const { recognizer, calls } = createRecognizer([
      { text: '一', confidence: 0.9 },
      { text: '二', confidence: 0.8 },
    ]);
    const engine = createEngineWithRecognizer(recognizer);
    (engine as any).isWebGpuActive = true;
    const source = createBandedCanvas(120, 40, [{ y: 10, height: 20 }]);

    const result = await engine.recognizeCropsFromCanvas(source, [
      fullCanvasPolygon(120, 40),
      fullCanvasPolygon(120, 40),
    ]);

    expect(result).toEqual({ texts: ['一', '二'], scores: [0.9, 0.8] });
    expect(calls).toHaveLength(2);
  });

  it('recognizes multiple WASM crops sequentially and disposes each output tensor once', async () => {
    const readings: RecognitionReading[] = [
      { text: '一', confidence: 0.9 },
      { text: '二', confidence: 0.8 },
    ];
    const calls: RecordedReadBoxCall[] = [];
    const tensors: Array<{ id: number; dispose: ReturnType<typeof vi.fn> }> = [];
    const inUse = new Set<number>();
    const disposedWhileInUse: number[] = [];
    let nextTensorId = 0;
    const recognizer = {
      options: { imageHeight: 48 },
      debugging: {},
      engine: 'canvas-native',
      session: {},
      platform: null as unknown,
      runInference: vi.fn(async (_tensor: unknown) => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const id = ++nextTensorId;
        const tensor = {
          id,
          dispose: vi.fn(() => {
            if (inUse.has(id)) disposedWhileInUse.push(id);
          }),
        };
        tensors.push(tensor);
        return tensor;
      }),
      buildContext() {
        return {
          platform: this.platform,
          options: this.options,
          debugging: this.debugging,
          engine: this.engine,
          runInference: (tensor: unknown) => this.runInference(tensor),
        };
      },
      async readBoxes(canvas: { width: number; height: number }, boxes: RecognitionBox[], dictionary: unknown) {
        const context = this.buildContext();
        const output = await context.runInference({}) as { id: number };
        inUse.add(output.id);
        await new Promise((resolve) => setTimeout(resolve, 0));
        inUse.delete(output.id);
        const reading = readings[calls.length];
        if (!reading) throw new Error(`Unexpected readBoxes call #${calls.length + 1}`);
        return boxes.map((box) => {
          calls.push({ width: canvas.width, height: canvas.height, box, dictionary });
          return { ...reading, box };
        });
      },
    };
    const engine = createEngineWithRecognizer(recognizer);
    const source = createBandedCanvas(120, 40, [{ y: 10, height: 20 }]);

    const result = await engine.recognizeCropsFromCanvas(source, [
      fullCanvasPolygon(120, 40),
      fullCanvasPolygon(120, 40),
    ]);

    expect(result).toEqual({ texts: ['一', '二'], scores: [0.9, 0.8] });
    expect(calls).toHaveLength(2);
    expect(tensors).toHaveLength(2);
    expect(disposedWhileInUse).toEqual([]);
    for (const tensor of tensors) {
      expect(tensor.dispose).toHaveBeenCalledTimes(1);
    }
  });

  it('recognizes a short crop as a single band without splitting', async () => {
    const { recognizer, calls } = createRecognizer([{ text: '短', confidence: 0.9 }]);
    const engine = createEngineWithRecognizer(recognizer);
    const source = createBandedCanvas(120, 10, [{ y: 2, height: 6 }]);

    const result = await engine.recognizeCropsFromCanvas(source, [fullCanvasPolygon(120, 10)]);

    expect(result).toEqual({ texts: ['短'], scores: [0.9] });
    expect(calls).toHaveLength(1);
    expect(calls[0].box.height).toBe(10);
  });

  it('propagates a readBoxes rejection', async () => {
    const recognizer = {
      runInference: vi.fn(),
      readBoxes: vi.fn().mockRejectedValue(new Error('read failed')),
    };
    const engine = createEngineWithRecognizer(recognizer);
    const source = createBandedCanvas(120, 40, [{ y: 10, height: 20 }]);

    await expect(engine.recognizeCropsFromCanvas(source, [fullCanvasPolygon(120, 40)]))
      .rejects.toThrow('read failed');
  });

  it('recognizes crops from an ArrayBuffer through recognizeCrops', async () => {
    const { recognizer } = createRecognizer([{ text: 'こんにちは', confidence: 0.92 }]);
    const engine = createEngineWithRecognizer(recognizer);
    const source = createBandedCanvas(120, 40, [{ y: 10, height: 20 }]);
    (engine as any).isInitialized = true;
    (engine as any).service.platform.canvas = { prepareCanvas: async () => source };

    const result = await engine.recognizeCrops(new ArrayBuffer(1), [fullCanvasPolygon(120, 40)]);

    expect(result).toEqual({ texts: ['こんにちは'], scores: [0.92] });
  });

  it('reports provider currency from initialization and active WebGPU state', async () => {
    const engine = new PaddleOcrEngine('v6-small');
    await expect(engine.isProviderCurrent()).resolves.toBe(true);

    (engine as any).isInitialized = true;
    (engine as any).isWebGpuActive = false;
    await expect(engine.isProviderCurrent()).resolves.toBe(true);

    (engine as any).isWebGpuActive = true;
    await expect(engine.isProviderCurrent()).resolves.toBe(false);
  });

  it('destroy releases the service and resets initialization and WebGPU state', async () => {
    const engine = new PaddleOcrEngine('v6-small');
    const destroyService = vi.fn().mockResolvedValue(undefined);
    (engine as any).service = { destroy: destroyService };
    (engine as any).isInitialized = true;
    (engine as any).isWebGpuActive = true;

    await engine.destroy();

    expect(destroyService).toHaveBeenCalledOnce();
    expect((engine as any).service).toBeNull();
    expect((engine as any).isInitialized).toBe(false);
    expect((engine as any).isWebGpuActive).toBe(false);
  });

  it('disposes each recognition output tensor and leaves the shared recognizer untouched', async () => {
    const { recognizer, tensors } = createRecognizer([
      { text: '一', confidence: 0.9 },
      { text: '二', confidence: 0.8 },
    ]);
    const originalRunInference = recognizer.runInference;
    const engine = createEngineWithRecognizer(recognizer);
    const source = createBandedCanvas(120, 100, [
      { y: 10, height: 30 },
      { y: 55, height: 30 },
    ]);

    await engine.recognizeCropsFromCanvas(source, [fullCanvasPolygon(120, 100)]);

    expect(tensors).toHaveLength(2);
    expect(tensors[0].dispose).toHaveBeenCalledTimes(1);
    expect(tensors[1].dispose).toHaveBeenCalledTimes(1);
    expect(recognizer.runInference).toBe(originalRunInference);
  });
});
