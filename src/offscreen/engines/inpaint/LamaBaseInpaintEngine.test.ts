import { describe, expect, it, vi } from 'vitest';
import { LamaBaseInpaintEngine } from './LamaBaseInpaintEngine';

/**
 * Creates an engine with injected sessions so provider fallback can be tested without model files.
 *
 * @param webGpuRun - Mock WebGPU inference call.
 * @param wasmRun - Mock WASM inference call.
 * @returns Engine internals plus session lifecycle spies.
 */
function createEngineWithSessions(webGpuRun: ReturnType<typeof vi.fn>, wasmRun: ReturnType<typeof vi.fn>) {
  const engine = new LamaBaseInpaintEngine({}) as any;
  const release = vi.fn().mockResolvedValue(undefined);
  engine.activeProvider = 'webgpu';
  engine.session = { run: webGpuRun, release };
  engine.browserModelBuffer = new ArrayBuffer(1);
  engine.ort = {
    InferenceSession: {
      create: vi.fn().mockResolvedValue({ run: wasmRun, outputNames: ['output'] }),
    },
  };
  return { engine, release, create: engine.ort.InferenceSession.create };
}

describe('LaMa provider fallback', () => {
  it('switches one-way to WASM and retries a failed WebGPU patch once', async () => {
    const webGpuError = new Error('GPU device lost');
    const webGpuRun = vi.fn().mockRejectedValue(webGpuError);
    const wasmResult = { output: 'recovered' };
    const wasmRun = vi.fn().mockResolvedValue(wasmResult);
    const { engine, release, create } = createEngineWithSessions(webGpuRun, wasmRun);

    await expect(engine.runPatch({ image: 1 })).resolves.toBe(wasmResult);
    expect(release).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(expect.any(ArrayBuffer), expect.objectContaining({ executionProviders: ['wasm'] }));
    expect(wasmRun).toHaveBeenCalledOnce();
    expect(engine.activeProvider).toBe('wasm');
  });

  it('propagates WASM patch failure without another fallback', async () => {
    const wasmError = new Error('WASM failed');
    const engine = new LamaBaseInpaintEngine({}) as any;
    engine.activeProvider = 'wasm';
    engine.session = { run: vi.fn().mockRejectedValue(wasmError) };

    await expect(engine.runPatch({ image: 1 })).rejects.toBe(wasmError);
  });

  it('throws from inpaint when the session is not initialized', async () => {
    const engine = new LamaBaseInpaintEngine({}) as any;
    await expect(engine.inpaint(new ArrayBuffer(1), [])).rejects.toThrow('Model not initialized');
  });

  it('returns the original buffer from inpaint when no polygons and no stroke mask are supplied', async () => {
    const engine = new LamaBaseInpaintEngine({}) as any;
    engine.session = { run: vi.fn() };
    const buffer = new ArrayBuffer(1);
    await expect(engine.inpaint(buffer, [])).resolves.toBe(buffer);
  });

  it('fallbackToWasm swallows release errors and switches to WASM', async () => {
    const wasmRun = vi.fn().mockResolvedValue({ output: 'ok' });
    const engine = new LamaBaseInpaintEngine({}) as any;
    engine.activeProvider = 'webgpu';
    engine.session = { run: vi.fn(), release: vi.fn().mockRejectedValue(new Error('release failed')) };
    engine.browserModelBuffer = new ArrayBuffer(1);
    engine.ort = {
      InferenceSession: { create: vi.fn().mockResolvedValue({ run: wasmRun, outputNames: ['output'] }) },
    };

    await expect(engine.fallbackToWasm()).resolves.toBeUndefined();

    expect(engine.activeProvider).toBe('wasm');
    expect(engine.forcedProvider).toBe('wasm');
    expect(engine.ort.InferenceSession.create).toHaveBeenCalledWith(
      expect.any(ArrayBuffer),
      expect.objectContaining({ executionProviders: ['wasm'] })
    );
  });

  it('fallbackToWasm is a no-op when the active provider is already WASM', async () => {
    const release = vi.fn();
    const engine = new LamaBaseInpaintEngine({}) as any;
    engine.activeProvider = 'wasm';
    engine.session = { release };
    engine.ort = { InferenceSession: { create: vi.fn() } };

    await engine.fallbackToWasm();

    expect(release).not.toHaveBeenCalled();
    expect(engine.ort.InferenceSession.create).not.toHaveBeenCalled();
    expect(engine.activeProvider).toBe('wasm');
  });

  it('createBrowserSession propagates a WASM session creation failure', async () => {
    const engine = new LamaBaseInpaintEngine({}) as any;
    engine.browserModelBuffer = new ArrayBuffer(1);
    engine.ort = { InferenceSession: { create: vi.fn().mockRejectedValue(new Error('wasm create failed')) } };

    await expect(engine.createBrowserSession('wasm')).rejects.toThrow('wasm create failed');
  });

  it('isProviderCurrent honors forcedProvider over the requested provider', async () => {
    const engine = new LamaBaseInpaintEngine({}) as any;
    engine.activeProvider = 'wasm';
    engine.forcedProvider = 'wasm';
    await expect(engine.isProviderCurrent()).resolves.toBe(true);

    engine.forcedProvider = 'webgpu';
    await expect(engine.isProviderCurrent()).resolves.toBe(false);
  });

  it('destroy releases the session and clears provider state', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const engine = new LamaBaseInpaintEngine({}) as any;
    engine.session = { release };
    engine.activeProvider = 'wasm';
    engine.forcedProvider = 'wasm';
    engine.browserModelBuffer = new ArrayBuffer(1);

    await engine.destroy();

    expect(release).toHaveBeenCalledOnce();
    expect(engine.session).toBeNull();
    expect(engine.activeProvider).toBeNull();
    expect(engine.forcedProvider).toBeNull();
    expect(engine.browserModelBuffer).toBeNull();
  });

  it('planWindows returns an empty list for empty polygons', () => {
    const engine = new LamaBaseInpaintEngine({}) as any;
    expect(engine.planWindows([], 1200, 600)).toEqual([]);
  });

  it('planWindows clusters nearby polygons and separates distant ones', () => {
    const engine = new LamaBaseInpaintEngine({}) as any;
    const rect = (x: number, y: number, w: number, h: number) => [
      { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
    ];
    const windows = engine.planWindows(
      [rect(10, 10, 50, 50), rect(70, 10, 50, 50), rect(900, 400, 50, 50)],
      1200,
      600
    );
    expect(windows).toHaveLength(2);
    expect(windows[0].polyIndices).toEqual([0, 1]);
    expect(windows[1].polyIndices).toEqual([2]);
  });

  it('planWindows absorbs a polygon that fits the window but not the cluster limit', () => {
    const engine = new LamaBaseInpaintEngine({}) as any;
    const rect = (x: number, y: number, w: number, h: number) => [
      { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
    ];
    const windows = engine.planWindows([rect(0, 0, 100, 100), rect(400, 0, 100, 100)], 1200, 600);
    expect(windows).toHaveLength(1);
    expect(windows[0].polyIndices).toEqual([0, 1]);
  });

  it('planWindows returns no windows for a single polygon larger than the 512px patch', () => {
    const engine = new LamaBaseInpaintEngine({}) as any;
    const rect = (x: number, y: number, w: number, h: number) => [
      { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
    ];
    expect(engine.planWindows([rect(0, 0, 1200, 100)], 1200, 600)).toEqual([]);
  });
});
