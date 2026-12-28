import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CACHE_KEY = 'hardware_webgpu_supported';

/**
 * Installs minimal Chrome storage and WebGPU mocks for one probe scenario.
 *
 * @param cachedValue - Existing capability cache value, when present.
 * @param gpu - WebGPU implementation exposed through navigator.
 * @returns Storage spies used to verify cache behavior.
 */
function installEnvironment(cachedValue: unknown, gpu?: object) {
  const get = vi.fn().mockResolvedValue(cachedValue === undefined ? {} : { [CACHE_KEY]: cachedValue });
  const set = vi.fn().mockResolvedValue(undefined);
  const remove = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('chrome', { storage: { local: { get, set, remove } } });
  vi.stubGlobal('navigator', gpu ? { gpu } : {});
  return { get, set, remove };
}

/** Builds a WebGPU adapter whose device creation succeeds. */
function workingAdapter() {
  const destroy = vi.fn();
  const requestDevice = vi.fn().mockResolvedValue({ destroy });
  return { adapter: { requestDevice }, requestDevice, destroy };
}

describe('WebGPU hardware validation', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ignores legacy false and validates a high-performance adapter device', async () => {
    const { adapter, requestDevice, destroy } = workingAdapter();
    const requestAdapter = vi.fn().mockResolvedValue(adapter);
    const storage = installEnvironment(false, { requestAdapter });
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).resolves.toBe(true);
    expect(storage.remove).toHaveBeenCalledWith(CACHE_KEY);
    expect(requestAdapter).toHaveBeenCalledWith({ powerPreference: 'high-performance' });
    expect(requestDevice).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
    expect(storage.set).toHaveBeenCalledWith({ [CACHE_KEY]: true });
  });

  it('does not persist a failed validation', async () => {
    const requestAdapter = vi.fn().mockResolvedValue(null);
    const storage = installEnvironment(undefined, { requestAdapter });
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).resolves.toBe(false);
    expect(storage.set).not.toHaveBeenCalled();
  });

  it('uses a cached true without requesting another adapter', async () => {
    const requestAdapter = vi.fn();
    installEnvironment(true, { requestAdapter });
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).resolves.toBe(true);
    expect(requestAdapter).not.toHaveBeenCalled();
  });

  it('returns false when navigator.gpu is unavailable', async () => {
    const storage = installEnvironment(undefined, undefined);
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).resolves.toBe(false);
    expect(storage.set).not.toHaveBeenCalled();
  });

  it('returns false and warns when requestAdapter rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = new Error('adapter unavailable');
    const requestAdapter = vi.fn().mockRejectedValue(error);
    installEnvironment(undefined, { requestAdapter });
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith('[HardwareDetector] High-performance WebGPU validation failed:', error);
  });

  it('returns false and warns when requestDevice rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = new Error('device creation failed');
    const requestAdapter = vi.fn().mockResolvedValue({ requestDevice: vi.fn().mockRejectedValue(error) });
    installEnvironment(undefined, { requestAdapter });
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith('[HardwareDetector] High-performance WebGPU validation failed:', error);
  });

  it('clears the cache and re-probes when force is true', async () => {
    const { adapter } = workingAdapter();
    const requestAdapter = vi.fn().mockResolvedValue(adapter);
    const storage = installEnvironment(true, { requestAdapter });
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability(true)).resolves.toBe(true);
    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.remove).toHaveBeenCalledWith(CACHE_KEY);
    expect(requestAdapter).toHaveBeenCalledOnce();
    expect(storage.set).toHaveBeenCalledWith({ [CACHE_KEY]: true });
  });

  it('reuses the in-memory success on a second call without re-probing', async () => {
    const { adapter } = workingAdapter();
    const requestAdapter = vi.fn().mockResolvedValue(adapter);
    const storage = installEnvironment(undefined, { requestAdapter });
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).resolves.toBe(true);
    await expect(checkWebGPUAvailability()).resolves.toBe(true);
    expect(requestAdapter).toHaveBeenCalledOnce();
    expect(storage.get).toHaveBeenCalledOnce();
  });

  it('probes without chrome storage when chrome is undefined', async () => {
    const { adapter } = workingAdapter();
    const requestAdapter = vi.fn().mockResolvedValue(adapter);
    vi.stubGlobal('chrome', undefined);
    vi.stubGlobal('navigator', { gpu: { requestAdapter } });
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).resolves.toBe(true);
    expect(requestAdapter).toHaveBeenCalledOnce();
  });

  it('probes without chrome storage when chrome.storage.local is missing', async () => {
    const { adapter } = workingAdapter();
    const requestAdapter = vi.fn().mockResolvedValue(adapter);
    vi.stubGlobal('chrome', { storage: {} });
    vi.stubGlobal('navigator', { gpu: { requestAdapter } });
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).resolves.toBe(true);
    expect(requestAdapter).toHaveBeenCalledOnce();
  });

  it('rejects when reading the capability cache fails', async () => {
    const { adapter } = workingAdapter();
    const requestAdapter = vi.fn().mockResolvedValue(adapter);
    const storage = installEnvironment(undefined, { requestAdapter });
    storage.get.mockRejectedValue(new Error('storage failed'));
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).rejects.toThrow('storage failed');
  });

  it('ignores a non-boolean cached value and probes the adapter', async () => {
    const { adapter } = workingAdapter();
    const requestAdapter = vi.fn().mockResolvedValue(adapter);
    const storage = installEnvironment('yes', { requestAdapter });
    const { checkWebGPUAvailability } = await import('./hardware');

    await expect(checkWebGPUAvailability()).resolves.toBe(true);
    expect(storage.remove).not.toHaveBeenCalled();
    expect(requestAdapter).toHaveBeenCalledOnce();
  });
});

describe('probeWebGPUAdapter', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports the adapter features and buffer limit the preflight checks against', async () => {
    const requestDevice = vi.fn().mockResolvedValue({ destroy: vi.fn() });
    const requestAdapter = vi.fn().mockResolvedValue({
      requestDevice,
      features: new Set(['shader-f16']),
      limits: { maxStorageBufferBindingSize: 192 * 1024 * 1024 },
    });
    installEnvironment(undefined, { requestAdapter });

    const { probeWebGPUAdapter } = await import('./hardware');
    const probe = await probeWebGPUAdapter();

    expect(probe.supported).toBe(true);
    expect(probe.features?.has('shader-f16')).toBe(true);
    expect(probe.maxStorageBufferBindingSize).toBe(192 * 1024 * 1024);
  });

  it('reports unsupported without pretending to know the device', async () => {
    installEnvironment(undefined, undefined);

    const { probeWebGPUAdapter } = await import('./hardware');
    const probe = await probeWebGPUAdapter();

    expect(probe).toEqual({ supported: false });
  });

  it('re-requests the adapter for capabilities after a cached-true storage hit', async () => {
    const requestAdapter = vi.fn().mockResolvedValue({
      features: new Set(['shader-f16']),
      limits: { maxStorageBufferBindingSize: 1024 },
    });
    installEnvironment(true, { requestAdapter });

    const { probeWebGPUAdapter } = await import('./hardware');
    const probe = await probeWebGPUAdapter();

    expect(requestAdapter).toHaveBeenCalledOnce();
    expect(probe.supported).toBe(true);
    expect(probe.features?.has('shader-f16')).toBe(true);
    expect(probe.maxStorageBufferBindingSize).toBe(1024);
  });

  it('reports supported without capabilities when navigator.gpu is missing after a cached hit', async () => {
    installEnvironment(true, undefined);

    const { probeWebGPUAdapter } = await import('./hardware');
    const probe = await probeWebGPUAdapter();

    expect(probe).toEqual({ supported: true });
  });

  it('reports supported without capabilities when the capability adapter is null', async () => {
    const requestAdapter = vi.fn().mockResolvedValue(null);
    installEnvironment(true, { requestAdapter });

    const { probeWebGPUAdapter } = await import('./hardware');
    const probe = await probeWebGPUAdapter();

    expect(requestAdapter).toHaveBeenCalledOnce();
    expect(probe).toEqual({ supported: true });
  });

  it('reports supported and warns when reading adapter capabilities throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = new Error('capability read failed');
    const requestAdapter = vi.fn().mockRejectedValue(error);
    installEnvironment(true, { requestAdapter });

    const { probeWebGPUAdapter } = await import('./hardware');
    const probe = await probeWebGPUAdapter();

    expect(probe).toEqual({ supported: true });
    expect(warn).toHaveBeenCalledWith('[HardwareDetector] Could not read adapter capabilities:', error);
  });

  it('falls back to empty features and zero buffer limit when the adapter omits them', async () => {
    const requestAdapter = vi.fn().mockResolvedValue({});
    installEnvironment(true, { requestAdapter });

    const { probeWebGPUAdapter } = await import('./hardware');
    const probe = await probeWebGPUAdapter();

    expect(probe.supported).toBe(true);
    expect(probe.features).toBeInstanceOf(Set);
    expect(probe.features?.size).toBe(0);
    expect(probe.maxStorageBufferBindingSize).toBe(0);
  });

  it('reuses cached capabilities on a second call without another adapter request', async () => {
    const requestAdapter = vi.fn().mockResolvedValue({
      features: new Set(['shader-f16']),
      limits: { maxStorageBufferBindingSize: 1024 },
    });
    installEnvironment(true, { requestAdapter });

    const { probeWebGPUAdapter } = await import('./hardware');
    const first = await probeWebGPUAdapter();
    const second = await probeWebGPUAdapter();

    expect(requestAdapter).toHaveBeenCalledOnce();
    expect(second).toEqual(first);
  });
});

describe('forceRecheckWebGPU', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  it('clears the cache and re-runs validation', async () => {
    const { adapter } = workingAdapter();
    const requestAdapter = vi.fn().mockResolvedValue(adapter);
    const storage = installEnvironment(true, { requestAdapter });
    const { forceRecheckWebGPU } = await import('./hardware');

    await expect(forceRecheckWebGPU()).resolves.toBe(true);
    expect(storage.remove).toHaveBeenCalledWith(CACHE_KEY);
    expect(requestAdapter).toHaveBeenCalledOnce();
    expect(storage.set).toHaveBeenCalledWith({ [CACHE_KEY]: true });
  });
});
