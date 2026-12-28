import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InpaintManager } from './InpaintManager';

const engines: Array<{ tier: string; init: ReturnType<typeof vi.fn>; inpaint: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }> = [];
let pendingInpaintResolve: ((value: ArrayBuffer) => void) | null = null;
let nextInitError: Error | null = null;
const platformMock = vi.hoisted(() => ({ failNext: false }));

/**
 * Creates a tracked mock engine for lifecycle assertions.
 *
 * @param tier - Engine tier label.
 * @returns Mock engine implementing inpaint contract.
 */
function makeEngine(tier: string) {
  const engine = {
    tier,
    init: vi.fn().mockImplementation(async () => {
      if (nextInitError) {
        const error = nextInitError;
        nextInitError = null;
        throw error;
      }
    }),
    inpaint: vi.fn().mockResolvedValue(new ArrayBuffer(1)),
    destroy: vi.fn().mockResolvedValue(undefined),
  };
  engines.push(engine);
  return engine;
}

vi.mock('ppu-paddle-ocr', () => ({ PaddleOcrService: class { platform = {}; } }));
vi.mock('ppu-paddle-ocr/web', () => ({
  PaddleOcrService: class {
    platform = {};
    constructor() {
      if (platformMock.failNext) {
        platformMock.failNext = false;
        throw new Error('platform init failed');
      }
    }
  },
}));
vi.mock('../engines/inpaint/SimpleInpaintEngine', () => ({ SimpleInpaintEngine: class { constructor() { return makeEngine('simple'); } } }));
vi.mock('../engines/inpaint/StrokeFillInpaintEngine', () => ({ StrokeFillInpaintEngine: class { constructor() { return makeEngine('stroke-fill'); } } }));
vi.mock('../engines/inpaint/TeleaInpaintEngine', () => ({ TeleaInpaintEngine: class { constructor() { return makeEngine('telea'); } } }));
vi.mock('../engines/inpaint/AotInpaintEngine', () => ({ AotInpaintEngine: class { constructor() { return makeEngine('aotgan'); } } }));
vi.mock('../engines/inpaint/LamaMangaInpaintEngine', () => ({ LamaMangaInpaintEngine: class { constructor() { return makeEngine('lama-manga'); } } }));
vi.mock('../engines/inpaint/LamaBaseInpaintEngine', () => ({ LamaBaseInpaintEngine: class {} }));
vi.mock('../engines/inpaint/NoneInpaintEngine', () => ({ NoneInpaintEngine: class { constructor() { return makeEngine('none'); } } }));

describe('InpaintManager lifecycle', () => {
  beforeEach(() => {
    engines.length = 0;
    pendingInpaintResolve = null;
    nextInitError = null;
    platformMock.failNext = false;
  });

  it('reuses same tier and canonicalizes aot to aotgan', async () => {
    const manager = new InpaintManager();
    await manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'aot');
    await manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'aotgan');
    expect(engines).toHaveLength(1);
  });

  it('deduplicates concurrent engine initialization', async () => {
    const manager = new InpaintManager();
    await Promise.all([
      manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'telea'),
      manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'telea'),
    ]);
    expect(engines).toHaveLength(1);
    expect(engines[0].init).toHaveBeenCalledTimes(1);
  });

  it('waits for active operation before destroying old tier', async () => {
    const manager = new InpaintManager();
    const polygons = [[{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]];
    await manager.eraseText(new ArrayBuffer(1), polygons, 'telea');
    const telea = engines[0];
    telea.inpaint.mockImplementation(() => new Promise<ArrayBuffer>(resolve => { pendingInpaintResolve = resolve; }));

    telea.inpaint.mockClear();
    const operation = manager.eraseText(new ArrayBuffer(1), polygons, 'telea');
    await vi.waitFor(() => expect(pendingInpaintResolve).not.toBeNull());
    const switchTier = manager.eraseText(new ArrayBuffer(1), polygons, 'simple');
    await Promise.resolve();
    expect(telea.destroy).not.toHaveBeenCalled();

    pendingInpaintResolve!(new ArrayBuffer(1));
    await operation;
    await switchTier;
    expect(telea.destroy).toHaveBeenCalledTimes(1);
    expect(engines.at(-1)?.tier).toBe('simple');
  });

  it('clears failed engine initialization so next request retries', async () => {
    const manager = new InpaintManager();
    nextInitError = new Error('init failed');
    await expect(manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'simple')).rejects.toThrow('init failed');
    await expect(manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'simple')).resolves.toBeDefined();
    expect(engines).toHaveLength(2);
    expect(engines[0].destroy).toHaveBeenCalledTimes(1);
  });

  it('recreates engine when isProviderCurrent reports false', async () => {
    const manager = new InpaintManager();
    await manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'lama-manga');
    expect(engines).toHaveLength(1);

    (engines[0] as any).isProviderCurrent = vi.fn().mockResolvedValue(false);

    await manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'lama-manga');
    expect(engines).toHaveLength(2);
    expect(engines[0].destroy).toHaveBeenCalledOnce();
    expect(engines[1].init).toHaveBeenCalledOnce();
  });

  it('unloads active engine and frees resources when destroy/cleanup is called', async () => {
    const manager = new InpaintManager();
    await manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'telea');
    expect(engines).toHaveLength(1);

    await manager.destroy();
    expect(engines[0].destroy).toHaveBeenCalledOnce();
  });

  it('returns the original buffer without acquiring an engine when there are no mask polygons', async () => {
    const manager = new InpaintManager();
    const buffer = new ArrayBuffer(4);

    await expect(manager.eraseText(buffer, [], 'telea')).resolves.toBe(buffer);
    expect(engines).toHaveLength(0);
  });

  it.each(['stroke-fill', 'none'] as const)('runs the %s tier through its engine', async (tier) => {
    const manager = new InpaintManager();

    const result = await manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], tier);

    expect(result).toBeInstanceOf(ArrayBuffer);
    expect(engines).toHaveLength(1);
    expect(engines[0].tier).toBe(tier);
  });

  it('throws for an unknown inpaint tier', async () => {
    const manager = new InpaintManager();

    await expect(manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'bogus' as any))
      .rejects.toThrow('Unknown inpainting tier');
  });

  it('cleanup waits for active eraseText calls to finish before destroying the engine', async () => {
    const manager = new InpaintManager();
    const polygons = [[{ x: 0, y: 0 }]];
    await manager.eraseText(new ArrayBuffer(1), polygons, 'telea');
    const telea = engines[0];
    telea.inpaint.mockImplementation(() => new Promise<ArrayBuffer>(resolve => { pendingInpaintResolve = resolve; }));

    const operation = manager.eraseText(new ArrayBuffer(1), polygons, 'telea');
    await vi.waitFor(() => expect(pendingInpaintResolve).not.toBeNull());
    const cleanup = manager.cleanup();
    await Promise.resolve();
    expect(telea.destroy).not.toHaveBeenCalled();

    pendingInpaintResolve!(new ArrayBuffer(1));
    await operation;
    await cleanup;
    expect(telea.destroy).toHaveBeenCalledTimes(1);
  });

  it('clears a failed platform initialization so the next call retries', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    platformMock.failNext = true;
    const manager = new InpaintManager();

    await expect(manager.init()).rejects.toThrow('platform init failed');
    await expect(manager.init()).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('reports started and finished around cold engine initialization', async () => {
    const manager = new InpaintManager();
    const onInitialization = vi.fn();

    await manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'simple', undefined, onInitialization);

    expect(onInitialization.mock.calls).toEqual([
      ['started', 'inpaint', 'simple'],
      ['finished', 'inpaint', 'simple'],
    ]);
  });

  it('serializes concurrent eraseText calls through one inference queue', async () => {
    const manager = new InpaintManager();
    const polygons = [[{ x: 0, y: 0 }]];
    await manager.eraseText(new ArrayBuffer(1), polygons, 'telea');
    const telea = engines[0];
    const resolvers: Array<(value: ArrayBuffer) => void> = [];
    telea.inpaint.mockImplementation(() => new Promise<ArrayBuffer>(resolve => { resolvers.push(resolve); }));
    telea.inpaint.mockClear();

    const first = manager.eraseText(new ArrayBuffer(1), polygons, 'telea');
    const second = manager.eraseText(new ArrayBuffer(1), polygons, 'telea');
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));
    expect(telea.inpaint).toHaveBeenCalledTimes(1);

    resolvers[0](new ArrayBuffer(1));
    await first;
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    resolvers[1](new ArrayBuffer(1));
    await second;

    expect(telea.inpaint).toHaveBeenCalledTimes(2);
  });

  it('propagates an isProviderCurrent failure instead of reusing the engine', async () => {
    const manager = new InpaintManager();
    await manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'lama-manga');
    (engines[0] as any).isProviderCurrent = vi.fn().mockRejectedValue(new Error('provider check failed'));

    await expect(manager.eraseText(new ArrayBuffer(1), [[{ x: 0, y: 0 }]], 'lama-manga'))
      .rejects.toThrow('provider check failed');
  });
});
