import { describe, expect, it, vi } from 'vitest';
import { NeuralBubbleDetector } from './NeuralBubbleDetector';
import { BubbleCacheManager } from '../../services/BubbleCacheManager';

vi.mock('../../services/BubbleCacheManager', () => ({
  BubbleCacheManager: {
    isModelCached: vi.fn(),
    getModelBuffer: vi.fn(),
  },
}));

describe('NeuralBubbleDetector container safety', () => {
  it('accepts only class 0, never text_bubble or text_free', () => {
    const result = NeuralBubbleDetector.parseDetections([0n, 1n, 2n],
      [0, 0, 100, 100, 0, 0, 90, 90, 0, 0, 80, 80], [0.9, 0.99, 0.99]);
    expect(result).toEqual({ bubbles: [{ x: 0, y: 0, w: 100, h: 100 }], scores: [0.9] });
  });

  it('rejects invalid coordinates and inverted rectangles', () => {
    expect(NeuralBubbleDetector.parseDetections([0, 0, 0],
      [NaN, 0, 100, 100, 20, 0, 10, 100, 0, 0, 100, 100], [0.9, 0.9, NaN]).bubbles).toEqual([]);
  });

  it('rejects scores below the default 0.30 threshold and honors a custom threshold', () => {
    const boxes = [0, 0, 100, 100, 0, 0, 100, 100, 0, 0, 100, 100];
    expect(NeuralBubbleDetector.parseDetections([0, 0, 0], boxes, [0.29, 0.30, 0.5]).scores).toEqual([0.30, 0.5]);
    expect(NeuralBubbleDetector.parseDetections([0, 0, 0], boxes, [0.29, 0.30, 0.5], 0.6).scores).toEqual([]);
    expect(NeuralBubbleDetector.parseDetections([0, 0, 0], boxes, [0.29, 0.30, 0.5], 0.2).scores).toEqual([0.29, 0.30, 0.5]);
    expect(NeuralBubbleDetector.parseDetections([0, 0], boxes, [Infinity, NaN]).bubbles).toEqual([]);
  });

  it('keeps proposal object identity and enforces .50 coverage even with center inside', () => {
    const text = { x: 0, y: 0, w: 100, h: 100 };
    const low = { x: 30, y: 0, w: 40, h: 100 };
    const enough = { x: 25, y: 0, w: 50, h: 100 };
    expect(NeuralBubbleDetector.matchBubble(text, [low])).toBeNull();
    expect(NeuralBubbleDetector.matchBubble(text, [enough])).toBe(enough);
  });

  it('returns -1 from matchBubbleIndex for empty candidates', () => {
    expect(NeuralBubbleDetector.matchBubbleIndex({ x: 0, y: 0, w: 10, h: 10 }, [])).toBe(-1);
  });

  it('honors a custom minCoverage in matchBubbleIndex', () => {
    const text = { x: 0, y: 0, w: 100, h: 100 };
    const half = { x: 25, y: 0, w: 50, h: 100 };
    expect(NeuralBubbleDetector.matchBubbleIndex(text, [half], 0.5)).toBe(0);
    expect(NeuralBubbleDetector.matchBubbleIndex(text, [half], 0.6)).toBe(-1);
    const fortyPercent = { x: 30, y: 0, w: 40, h: 100 };
    expect(NeuralBubbleDetector.matchBubbleIndex(text, [fortyPercent], 0.4)).toBe(0);
  });

  it('returns -1 from matchBubbleIndex for a zero-area box', () => {
    expect(NeuralBubbleDetector.matchBubbleIndex({ x: 50, y: 50, w: 0, h: 0 }, [{ x: 0, y: 0, w: 100, h: 100 }])).toBe(-1);
  });

  it('accepts a center exactly on the balloon edge in matchBubbleIndex', () => {
    const text = { x: 0, y: 0, w: 100, h: 100 };
    const edge = { x: 50, y: 0, w: 50, h: 100 };
    expect(NeuralBubbleDetector.matchBubbleIndex(text, [edge])).toBe(0);
  });

  it('keeps the first balloon on equal coverage in matchBubbleIndex', () => {
    const text = { x: 0, y: 0, w: 100, h: 100 };
    const first = { x: 0, y: 0, w: 100, h: 100 };
    const second = { x: 0, y: 0, w: 100, h: 100 };
    expect(NeuralBubbleDetector.matchBubbleIndex(text, [first, second])).toBe(0);
  });

  it('dispose swallows a release error and clears the cached session', async () => {
    (NeuralBubbleDetector as any).session = { release: vi.fn(async () => { throw new Error('release failed'); }) };
    (NeuralBubbleDetector as any).activeProvider = 'wasm';
    expect(NeuralBubbleDetector.hasActiveSession()).toBe(true);

    await expect(NeuralBubbleDetector.dispose()).resolves.toBeUndefined();

    expect(NeuralBubbleDetector.hasActiveSession()).toBe(false);
    expect((NeuralBubbleDetector as any).activeProvider).toBeNull();
  });

  it('isProviderCurrent returns true without a session and compares the active provider with a session', async () => {
    expect(NeuralBubbleDetector.isProviderCurrent({ preferGpu: true })).toBe(true);

    (NeuralBubbleDetector as any).session = { release: vi.fn(async () => {}) };
    (NeuralBubbleDetector as any).activeProvider = 'wasm';
    expect(NeuralBubbleDetector.isProviderCurrent()).toBe(true);
    expect(NeuralBubbleDetector.isProviderCurrent({ preferGpu: true })).toBe(false);

    await NeuralBubbleDetector.dispose();
  });

  it('ensureSession returns false when the model is not cached', async () => {
    vi.mocked(BubbleCacheManager.isModelCached).mockResolvedValue(false);
    await expect(NeuralBubbleDetector.ensureSession()).resolves.toBe(false);
    expect(BubbleCacheManager.getModelBuffer).not.toHaveBeenCalled();
  });

  it('decodes prototype mask via linear combination of 32 channels and logit threshold >= 0', () => {
    const protoDim = 256;
    const protoData = new Float32Array(32 * protoDim * protoDim).fill(-1.0);
    for (let y = 10; y <= 20; y++) {
      for (let x = 10; x <= 20; x++) {
        protoData[0 * protoDim * protoDim + y * protoDim + x] = 2.0;
      }
    }

    const coeffs = new Float32Array(32);
    coeffs[0] = 1.0;

    const rawBox = { cx: 60, cy: 60, w: 40, h: 40 };
    const decoded = NeuralBubbleDetector.decodeProtoMask(rawBox, coeffs, protoData, protoDim, 1024);

    expect(decoded).not.toBeNull();
    if (decoded) {
      expect(decoded.pw).toBeGreaterThan(0);
      expect(decoded.ph).toBeGreaterThan(0);
      let hasOne = false;
      for (let i = 0; i < decoded.mask.length; i++) {
        if (decoded.mask[i] === 1) hasOne = true;
      }
      expect(hasOne).toBe(true);
    }
  });

  it('decodeProtoMask returns null for a zero-width or zero-height box', () => {
    const protoData = new Float32Array(32 * 256 * 256);
    const coeffs = new Float32Array(32);
    expect(NeuralBubbleDetector.decodeProtoMask({ cx: 60, cy: 60, w: 0, h: 40 }, coeffs, protoData)).toBeNull();
    expect(NeuralBubbleDetector.decodeProtoMask({ cx: 60, cy: 60, w: 40, h: 0 }, coeffs, protoData)).toBeNull();
  });

  it('decodeProtoMask keeps pixels with negative logits at 0', () => {
    const protoData = new Float32Array(32 * 256 * 256).fill(-1);
    const coeffs = new Float32Array(32);
    coeffs[0] = 1;
    const decoded = NeuralBubbleDetector.decodeProtoMask({ cx: 60, cy: 60, w: 40, h: 40 }, coeffs, protoData);
    expect(decoded).not.toBeNull();
    expect(decoded!.mask.every((value) => value === 0)).toBe(true);
  });

  it('preprocessImage writes normalized planar RGB channels', () => {
    const raw = new Uint8ClampedArray([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 255, 255,
    ]);
    const result = NeuralBubbleDetector.preprocessImage(raw, 2);
    expect(Array.from(result.slice(0, 4))).toEqual([1, 0, 0, 1]);
    expect(Array.from(result.slice(4, 8))).toEqual([0, 1, 0, 1]);
    expect(Array.from(result.slice(8, 12))).toEqual([0, 0, 1, 1]);
  });
});

describe('NeuralBubbleDetector parseYolo11Output', () => {
  function yoloOutput(anchors: Array<{ cx: number; cy: number; w: number; h: number; score: number; coeffs?: number[] }>) {
    const numAnchors = anchors.length;
    const data = new Float32Array(37 * numAnchors);
    anchors.forEach((anchor, i) => {
      data[0 * numAnchors + i] = anchor.cx;
      data[1 * numAnchors + i] = anchor.cy;
      data[2 * numAnchors + i] = anchor.w;
      data[3 * numAnchors + i] = anchor.h;
      data[4 * numAnchors + i] = anchor.score;
      for (let k = 0; k < 32; k++) data[(5 + k) * numAnchors + i] = anchor.coeffs?.[k] ?? 0;
    });
    return { dims: [1, 37, numAnchors], data };
  }

  it('suppresses overlapping lower-scoring anchors via NMS', () => {
    const output = yoloOutput([
      { cx: 100, cy: 100, w: 50, h: 50, score: 0.9 },
      { cx: 102, cy: 100, w: 50, h: 50, score: 0.8 },
    ]);
    const result = NeuralBubbleDetector.parseYolo11Output(output, 1024, 1024, 1024);
    expect(result.bubbles).toEqual([{ x: 75, y: 75, w: 50, h: 50 }]);
    expect(result.scores).toHaveLength(1);
    expect(result.scores[0]).toBeCloseTo(0.9);
  });

  it('rejects boxes of 10px or smaller and boxes with negative coordinates', () => {
    const output = yoloOutput([
      { cx: 100, cy: 100, w: 10, h: 50, score: 0.9 },
      { cx: 100, cy: 100, w: 50, h: 10, score: 0.9 },
      { cx: 5, cy: 100, w: 50, h: 50, score: 0.9 },
      { cx: 100, cy: 5, w: 50, h: 50, score: 0.9 },
      { cx: 100, cy: 100, w: 11, h: 11, score: 0.9 },
    ]);
    const result = NeuralBubbleDetector.parseYolo11Output(output, 1024, 1024, 1024);
    expect(result.bubbles).toEqual([{ x: 95, y: 95, w: 11, h: 11 }]);
  });

  it('decodes proto masks when output1 is supplied', () => {
    const protoDim = 256;
    const protoData = new Float32Array(32 * protoDim * protoDim).fill(-1);
    for (let y = 10; y < 20; y++) {
      for (let x = 10; x < 20; x++) {
        protoData[y * protoDim + x] = 2;
      }
    }
    const coeffs = new Array(32).fill(0);
    coeffs[0] = 1;
    const output = yoloOutput([{ cx: 60, cy: 60, w: 40, h: 40, score: 0.9, coeffs }]);
    const output1 = { dims: [1, 32, protoDim, protoDim], data: protoData };

    const result = NeuralBubbleDetector.parseYolo11Output(output, 1024, 1024, 1024, 0.35, 0.45, output1);

    expect(result.items).toHaveLength(1);
    expect(result.items![0].protoMask).toBeDefined();
    expect(result.items![0].protoMask!.pw).toBe(10);
    expect(result.items![0].protoMask!.ph).toBe(10);
    expect(result.items![0].protoMask!.px1).toBe(10);
    expect(result.items![0].protoMask!.py1).toBe(10);
    expect(result.items![0].protoMask!.mask.some((value) => value === 1)).toBe(true);
  });
});
