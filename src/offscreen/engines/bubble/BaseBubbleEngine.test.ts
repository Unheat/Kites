import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HeuristicBubbleEngine } from './HeuristicBubbleEngine';
import { NeuralBubbleEngine } from './NeuralBubbleEngine';
import { BubbleManager } from '../../services/BubbleManager';
import { NeuralBubbleDetector } from './NeuralBubbleDetector';

vi.mock('./NeuralBubbleDetector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./NeuralBubbleDetector')>();
  return {
    NeuralBubbleDetector: {
      ensureSession: vi.fn(),
      isProviderCurrent: vi.fn(),
      detect: vi.fn(),
      detectFull: vi.fn(),
      matchBubble: actual.NeuralBubbleDetector.matchBubble.bind(actual.NeuralBubbleDetector),
      matchBubbleIndex: actual.NeuralBubbleDetector.matchBubbleIndex.bind(actual.NeuralBubbleDetector),
      dispose: vi.fn(),
    },
  };
});

const image = { width: 200, height: 200, data: new Uint8ClampedArray(200 * 200 * 4) };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(NeuralBubbleDetector.ensureSession).mockResolvedValue(true);
  vi.mocked(NeuralBubbleDetector.isProviderCurrent).mockResolvedValue(true);
  vi.mocked(NeuralBubbleDetector.dispose).mockResolvedValue(undefined);
});

describe('HeuristicBubbleEngine', () => {
  it('returns empty bubbles when no text boxes are supplied', async () => {
    const engine = new HeuristicBubbleEngine();
    await engine.init();
    const result = await engine.detect({ width: 100, height: 100 } as any, []);
    expect(result).toEqual({ bubbles: [] });
    await engine.destroy();
  });
});

describe('NeuralBubbleEngine', () => {
  it('throws from init when the detector session cannot be ensured', async () => {
    vi.mocked(NeuralBubbleDetector.ensureSession).mockResolvedValueOnce(false);
    await expect(new NeuralBubbleEngine().init()).rejects.toThrow('YOLO bubble model is not cached');
  });

  it('queries detect directly when no text boxes are supplied', async () => {
    const bubbles = [{ x: 10, y: 10, w: 50, h: 50 }];
    vi.mocked(NeuralBubbleDetector.detect).mockResolvedValue(bubbles);

    const result = await new NeuralBubbleEngine().detect({ width: 200, height: 200 } as any);

    expect(result).toEqual({ bubbles });
    expect(NeuralBubbleDetector.detectFull).not.toHaveBeenCalled();
  });

  it('uses detectFull when text boxes are supplied', async () => {
    const bubbles = [{ x: 0, y: 0, w: 100, h: 100 }];
    vi.mocked(NeuralBubbleDetector.detectFull).mockResolvedValue({ bubbles, scores: [0.9], items: [] });

    const result = await new NeuralBubbleEngine().detect(
      { width: 200, height: 200 } as any,
      [{ x: 10, y: 10, w: 20, h: 20 }]
    );

    expect(result).toEqual({ bubbles, scores: [0.9] });
    expect(NeuralBubbleDetector.detect).not.toHaveBeenCalled();
  });

  it('returns null from buildGeometry when canvas is null and no precomputed detection is supplied', async () => {
    const geometry = await NeuralBubbleEngine.buildGeometry(null, image, [{ x: 10, y: 10, w: 20, h: 20 }]);
    expect(geometry).toBeNull();
  });

  it('assigns null proposal and null carrier to a free-text box', async () => {
    const bubbles = [{ x: 0, y: 0, w: 50, h: 50 }];
    const boxes = [
      { x: 10, y: 10, w: 20, h: 20 },
      { x: 200, y: 200, w: 20, h: 20 },
    ];

    const geometry = await NeuralBubbleEngine.buildGeometry(null, image, boxes, undefined, { bubbles });

    expect(geometry!.proposals[0]).toBe(bubbles[0]);
    expect(geometry!.proposals[1]).toBeNull();
    expect(geometry!.carriers[1]).toBeNull();
    expect(geometry!.shapes[1]).toBeUndefined();
  });

  it('uses the precomputed shape carrierBox as the carrier', async () => {
    const bubbles = [{ x: 0, y: 0, w: 100, h: 100 }];
    const carrierBox = { x: 5, y: 5, w: 90, h: 90 };
    const mask = new Uint8Array(100 * 100).fill(1);
    const shape = {
      x: 0, y: 0, scale: 1, width: 100, height: 100,
      interior: mask, observedInterior: mask, eroded: mask, carrierBox,
    };

    const geometry = await NeuralBubbleEngine.buildGeometry(
      null,
      image,
      [{ x: 10, y: 10, w: 20, h: 20 }],
      undefined,
      { bubbles, shapes: [shape] }
    );

    expect(geometry!.carriers[0]).toBe(carrierBox);
    expect(geometry!.shapes[0]).toBe(shape);
    expect(geometry!.proposals[0]).toBe(bubbles[0]);
  });
});

describe('BubbleManager', () => {
  it('destroys the previous engine when switching modes', async () => {
    const manager = new BubbleManager();
    const lease1 = await manager.acquireEngine('heuristic');
    const oldEngine = lease1.engine!;
    const spyDestroy = vi.spyOn(oldEngine, 'destroy');
    lease1.release();

    const lease2 = await manager.acquireEngine('neural');

    expect(spyDestroy).toHaveBeenCalledOnce();
    expect(lease2.engine).toBeInstanceOf(NeuralBubbleEngine);
    lease2.release();
    await manager.destroy();
  });

  it('returns null from detect for off mode without acquiring an engine', async () => {
    const manager = new BubbleManager();
    const spyAcquire = vi.spyOn(manager, 'acquireEngine');

    const result = await manager.detect({ width: 10, height: 10 } as any, [], 'off');

    expect(result).toBeNull();
    expect(spyAcquire).not.toHaveBeenCalled();
  });

  it('keeps release idempotent without underflowing active users', async () => {
    const manager = new BubbleManager();
    const lease = await manager.acquireEngine('heuristic');
    lease.release();
    lease.release();
    expect((manager as any).activeUsers).toBe(0);
    await manager.destroy();
  });

  it('marks neural unavailable after init failure and returns a null engine on later neural requests', async () => {
    vi.mocked(NeuralBubbleDetector.ensureSession).mockResolvedValueOnce(false);
    const manager = new BubbleManager();

    await expect(manager.acquireEngine('neural')).rejects.toThrow('YOLO bubble model is not cached');
    const lease = await manager.acquireEngine('neural');

    expect(lease.engine).toBeNull();
    lease.release();
    await manager.destroy();
  });

  it('resetNeural destroys the active neural engine and blocks later neural acquisition', async () => {
    const manager = new BubbleManager();
    const lease = await manager.acquireEngine('neural');
    const engine = lease.engine!;
    const spyDestroy = vi.spyOn(engine, 'destroy');
    lease.release();

    await manager.resetNeural();

    expect(spyDestroy).toHaveBeenCalledOnce();
    const next = await manager.acquireEngine('neural');
    expect(next.engine).toBeNull();
    next.release();
    await manager.destroy();
  });

  it('reports initialization lifecycle callbacks for neural engine acquisition', async () => {
    const manager = new BubbleManager();
    const onInitialization = vi.fn();

    const lease = await manager.acquireEngine('neural', undefined, onInitialization);

    expect(onInitialization).toHaveBeenNthCalledWith(1, 'started', 'bubble', 'neural');
    expect(onInitialization).toHaveBeenNthCalledWith(2, 'finished', 'bubble', 'neural');
    lease.release();
    await manager.destroy();
  });

  it('recreates engine when isProviderCurrent reports false', async () => {
    const manager = new BubbleManager();
    const lease1 = await manager.acquireEngine('neural');
    expect(lease1.engine).toBeInstanceOf(NeuralBubbleEngine);
    lease1.release();

    const oldEngine = lease1.engine as NeuralBubbleEngine;
    const spyDestroy = vi.spyOn(oldEngine, 'destroy');
    vi.spyOn(oldEngine, 'isProviderCurrent').mockResolvedValue(false);

    const lease2 = await manager.acquireEngine('neural');
    expect(spyDestroy).toHaveBeenCalledOnce();
    expect(lease2.engine).not.toBe(oldEngine);
    lease2.release();

    await manager.destroy();
  });

  it('waits for active users to drain before destroying', async () => {
    const manager = new BubbleManager();
    let resolveDetect!: (val: any) => void;
    const pendingDetect = new Promise<any>((resolve) => {
      resolveDetect = resolve;
    });

    const seedLease = await manager.acquireEngine('heuristic');
    const engine = seedLease.engine!;
    seedLease.release();

    vi.spyOn(engine, 'detect').mockImplementation(() => pendingDetect);
    const spyDestroy = vi.spyOn(engine, 'destroy');

    const detectOp = manager.detect({ width: 10, height: 10 } as any, [], 'heuristic');

    let switchFinished = false;
    const switchPromise = manager.acquireEngine('neural').then((l) => {
      switchFinished = true;
      l.release();
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(switchFinished).toBe(false);
    expect(spyDestroy).not.toHaveBeenCalled();

    resolveDetect({ bubbles: [] });
    await detectOp;
    await switchPromise;

    expect(switchFinished).toBe(true);
    expect(spyDestroy).toHaveBeenCalledOnce();
    await manager.destroy();
  });
});
