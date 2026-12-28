import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  normalizeSelection,
  calculateCaptureSourceRect,
  computeCropBounds,
  cropCapturedDataUrl,
  waitForCleanFrames,
  saveLastCropSelection,
  loadLastCropSelection,
  MAX_CAPTURE_DIMENSION_PX,
  MIN_CROP_SIZE_PX,
} from './captureArea';

describe('captureArea - normalizeSelection', () => {
  const viewport = { width: 1920, height: 1080 };

  it.each([
    ['top-left to bottom-right', { x: 100, y: 150 }, { x: 300, y: 450 }, { left: 100, top: 150, width: 200, height: 300 }],
    ['bottom-right to top-left', { x: 400, y: 500 }, { x: 150, y: 200 }, { left: 150, top: 200, width: 250, height: 300 }],
  ])('normalizes drag from %s', (_label, start, current, expected) => {
    expect(normalizeSelection(start, current, viewport)).toEqual(expected);
  });

  it('clamps coordinates outside viewport bounds', () => {
    const sel = normalizeSelection({ x: -50, y: -20 }, { x: 2000, y: 1200 }, viewport);
    expect(sel).toEqual({
      left: 0,
      top: 0,
      width: 1920,
      height: 1080,
    });
  });

  it.each([
    ['width below minimum', { x: 100, y: 100 }, { x: 100 + MIN_CROP_SIZE_PX - 1, y: 200 }, null],
    ['height below minimum', { x: 100, y: 100 }, { x: 200, y: 100 + MIN_CROP_SIZE_PX - 1 }, null],
    [
      'both dimensions at minimum',
      { x: 100, y: 100 },
      { x: 100 + MIN_CROP_SIZE_PX, y: 100 + MIN_CROP_SIZE_PX },
      { left: 100, top: 100, width: MIN_CROP_SIZE_PX, height: MIN_CROP_SIZE_PX },
    ],
  ])('normalizes a selection with %s', (_label, start, current, expected) => {
    expect(normalizeSelection(start, current, viewport)).toEqual(expected);
  });
});

describe('captureArea - computeCropBounds', () => {
  const initial = { left: 100, top: 100, width: 200, height: 150 };
  const bounds = { width: 800, height: 600 };

  it('moves while preserving size and clamping to document bounds', () => {
    expect(computeCropBounds(initial, 'move', 50, 75, bounds)).toEqual({
      left: 150,
      top: 175,
      width: 200,
      height: 150,
    });
    expect(computeCropBounds(initial, 'move', 1000, 1000, bounds)).toEqual({
      left: 600,
      top: 450,
      width: 200,
      height: 150,
    });
  });

  it('clamps a move at the top-left origin', () => {
    expect(computeCropBounds(initial, 'move', -1000, -1000, bounds)).toEqual({
      left: 0,
      top: 0,
      width: 200,
      height: 150,
    });
  });

  it('resizes east and south edges within bounds', () => {
    expect(computeCropBounds(initial, 'se', 100, 50, bounds)).toEqual({
      left: 100,
      top: 100,
      width: 300,
      height: 200,
    });
  });

  it('resizes west and north while preserving opposite edges', () => {
    expect(computeCropBounds(initial, 'nw', 40, 30, bounds)).toEqual({
      left: 140,
      top: 130,
      width: 160,
      height: 120,
    });
  });

  it.each([
    ['n', 0, 30, { left: 100, top: 130, width: 200, height: 120 }],
    ['e', 50, 0, { left: 100, top: 100, width: 250, height: 150 }],
    ['s', 0, 50, { left: 100, top: 100, width: 200, height: 200 }],
    ['w', 40, 0, { left: 140, top: 100, width: 160, height: 150 }],
    ['ne', 50, 30, { left: 100, top: 130, width: 250, height: 120 }],
    ['sw', 40, 50, { left: 140, top: 100, width: 160, height: 200 }],
  ])('resizes the %s handle', (handle, deltaX, deltaY, expected) => {
    expect(computeCropBounds(initial, handle as any, deltaX, deltaY, bounds)).toEqual(expected);
  });

  it('clamps a resize to the bounds', () => {
    expect(computeCropBounds(initial, 'se', 1000, 1000, bounds)).toEqual({
      left: 100,
      top: 100,
      width: 700,
      height: 500,
    });
  });

  it('clamps an oversized initial rectangle to the bounds on resize', () => {
    const oversized = { left: 0, top: 0, width: 1000, height: 800 };
    expect(computeCropBounds(oversized, 'se', 0, 0, bounds)).toEqual({
      left: 0,
      top: 0,
      width: 800,
      height: 600,
    });
  });

  it('enforces minimum dimensions', () => {
    expect(computeCropBounds(initial, 'nw', 500, 500, bounds)).toEqual({
      left: 270,
      top: 220,
      width: MIN_CROP_SIZE_PX,
      height: MIN_CROP_SIZE_PX,
    });
  });
});

describe('captureArea - calculateCaptureSourceRect', () => {
  it('scales selection coordinates correctly for 2x Retina display', () => {
    const selection = { left: 100, top: 150, width: 200, height: 300 };
    const viewport = { width: 1000, height: 800 };
    const naturalWidth = 2000;
    const naturalHeight = 1600;

    const sourceRect = calculateCaptureSourceRect(selection, viewport, naturalWidth, naturalHeight);
    expect(sourceRect).toEqual({
      sx: 200,
      sy: 300,
      sw: 400,
      sh: 600,
    });
  });

  it('clamps source rect within natural bitmap boundaries', () => {
    const selection = { left: 900, top: 700, width: 200, height: 200 };
    const viewport = { width: 1000, height: 800 };
    const naturalWidth = 1000;
    const naturalHeight = 800;

    const sourceRect = calculateCaptureSourceRect(selection, viewport, naturalWidth, naturalHeight);
    expect(sourceRect.sx).toBe(900);
    expect(sourceRect.sy).toBe(700);
    expect(sourceRect.sw).toBe(100);
    expect(sourceRect.sh).toBe(100);
  });

  it('falls back to a scale of 1 when the viewport has zero dimensions', () => {
    const selection = { left: 10, top: 20, width: 30, height: 40 };
    const sourceRect = calculateCaptureSourceRect(selection, { width: 0, height: 0 }, 100, 200);

    expect(sourceRect).toEqual({ sx: 10, sy: 20, sw: 30, sh: 40 });
  });

  it('floors the source size at 1 when the selection starts beyond the natural bounds', () => {
    const selection = { left: 1000, top: 800, width: 100, height: 100 };
    const sourceRect = calculateCaptureSourceRect(selection, { width: 1000, height: 800 }, 1000, 800);

    expect(sourceRect).toEqual({ sx: 1000, sy: 800, sw: 1, sh: 1 });
  });

  it('rounds fractional scaled coordinates', () => {
    const selection = { left: 10.4, top: 20.6, width: 30.4, height: 40.6 };
    const sourceRect = calculateCaptureSourceRect(selection, { width: 100, height: 100 }, 200, 200);

    expect(sourceRect).toEqual({ sx: 21, sy: 41, sw: 61, sh: 81 });
  });
});

describe('captureArea - cropCapturedDataUrl', () => {
  const originalImage = globalThis.Image;

  const installFakeImage = (outcome: 'load' | 'error') => {
    class FakeImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      crossOrigin = '';
      set src(_value: string) {
        queueMicrotask(() => {
          if (outcome === 'load') this.onload?.();
          else this.onerror?.();
        });
      }
    }
    (globalThis as any).Image = FakeImage;
  };

  afterEach(() => {
    (globalThis as any).Image = originalImage;
    vi.restoreAllMocks();
  });

  it('rejects invalid source crop dimensions', async () => {
    installFakeImage('load');

    await expect(cropCapturedDataUrl('data:image/png;base64,src', { sx: 0, sy: 0, sw: 0, sh: 10 }))
      .rejects.toThrow('Invalid source crop dimensions');
  });

  it('rejects when the image fails to load', async () => {
    installFakeImage('error');

    await expect(cropCapturedDataUrl('data:image/png;base64,src', { sx: 0, sy: 0, sw: 10, sh: 10 }))
      .rejects.toThrow('Failed to load captured image for cropping');
  });

  it('rejects when the 2D canvas context is unavailable', async () => {
    installFakeImage('load');
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    await expect(cropCapturedDataUrl('data:image/png;base64,src', { sx: 0, sy: 0, sw: 10, sh: 10 }))
      .rejects.toThrow('Failed to obtain 2D canvas context');
  });

  it('crops the requested source rectangle onto a canvas', async () => {
    installFakeImage('load');
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as any);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,cropped');

    const result = await cropCapturedDataUrl('data:image/png;base64,src', { sx: 10, sy: 20, sw: 100, sh: 50 });

    expect(result).toBe('data:image/png;base64,cropped');
    expect(drawImage).toHaveBeenCalledWith(expect.any(Object), 10, 20, 100, 50, 0, 0, 100, 50);
  });

  it('downscales crops that exceed the maximum capture dimension', async () => {
    installFakeImage('load');
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as any);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,cropped');

    await cropCapturedDataUrl('data:image/png;base64,src', { sx: 0, sy: 0, sw: 5000, sh: 5000 });

    expect(drawImage).toHaveBeenCalledWith(
      expect.any(Object),
      0,
      0,
      5000,
      5000,
      0,
      0,
      MAX_CAPTURE_DIMENSION_PX,
      MAX_CAPTURE_DIMENSION_PX
    );
  });
});

describe('captureArea - waitForCleanFrames', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits for two animation frames when requestAnimationFrame is available', async () => {
    const originalRaf = globalThis.requestAnimationFrame;
    const raf = vi.fn((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    (globalThis as any).requestAnimationFrame = raf;
    try {
      await waitForCleanFrames();
      expect(raf).toHaveBeenCalledTimes(2);
    } finally {
      (globalThis as any).requestAnimationFrame = originalRaf;
    }
  });

  it('falls back to a 50ms timeout when requestAnimationFrame is unavailable', async () => {
    vi.useFakeTimers();
    const originalRaf = globalThis.requestAnimationFrame;
    (globalThis as any).requestAnimationFrame = undefined;
    try {
      let resolved = false;
      const pending = waitForCleanFrames().then(() => {
        resolved = true;
      });
      await vi.advanceTimersByTimeAsync(49);
      expect(resolved).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(resolved).toBe(true);
    } finally {
      (globalThis as any).requestAnimationFrame = originalRaf;
    }
  });
});

describe('captureArea - last crop selection storage', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('round-trips the last crop selection through sessionStorage', () => {
    const selection = { left: 10, top: 20, width: 300, height: 400 };
    saveLastCropSelection(selection);

    expect(loadLastCropSelection()).toEqual(selection);
  });

  it('returns null when the stored selection is missing or corrupted', () => {
    expect(loadLastCropSelection()).toBeNull();

    sessionStorage.setItem('kites_last_screen_crop', '{not-json');
    expect(loadLastCropSelection()).toBeNull();

    sessionStorage.setItem('kites_last_screen_crop', JSON.stringify({ left: 'x', width: 10 }));
    expect(loadLastCropSelection()).toBeNull();
  });

  it('swallows sessionStorage write and read failures', () => {
    const originalStorage = globalThis.sessionStorage;
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        setItem: () => {
          throw new Error('quota exceeded');
        },
        getItem: () => {
          throw new Error('storage restricted');
        },
      },
    });
    try {
      expect(() => saveLastCropSelection({ left: 0, top: 0, width: 10, height: 10 })).not.toThrow();
      expect(loadLastCropSelection()).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        value: originalStorage,
      });
    }
  });
});
