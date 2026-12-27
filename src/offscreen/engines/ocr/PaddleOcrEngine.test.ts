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
