import { describe, expect, it, vi, afterEach } from 'vitest';
import { StudioSourceSampler } from './StudioSourceSampler';
import { BACKGROUND_LAYER_ID, RASTER_LAYER_ID, imageLayerId, textLayerId } from '../layers/tree';
import type { PageLayerTree } from '../layers/types';
import type { BoundingBox, ImageLayer, TextObject } from '../types';

afterEach(() => vi.restoreAllMocks());

/** Stubs every canvas 2D context lookup with the supplied drawing surface. */
function mock2dContext(context: Record<string, unknown> | null): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) =>
    contextId === '2d' ? context : null) as any);
}

describe('StudioSourceSampler', () => {
  it('extracts crops from original image when source is original', () => {
    const original = new Image();
    Object.defineProperties(original, {
      complete: { value: true },
      naturalWidth: { value: 200 },
      naturalHeight: { value: 300 },
    });

    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({ drawImage } as any) : null;
    }) as any);

    const bounds: BoundingBox = { x: 10, y: 20, width: 50, height: 60 };
    const patch = StudioSourceSampler.extractCrop('original', bounds, {
      originalImage: original,
      backgroundCanvas: bgCanvas,
    });

    expect(patch.width).toBe(50);
    expect(patch.height).toBe(60);
    expect(drawImage).toHaveBeenCalledWith(original, 10, 20, 50, 60, 0, 0, 50, 60);
  });

  it('falls back to background canvas if original image is not ready', () => {
    const original = new Image(); // incomplete
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({ drawImage } as any) : null;
    }) as any);

    const bounds: BoundingBox = { x: 5, y: 15, width: 40, height: 40 };
    StudioSourceSampler.extractCrop('original', bounds, {
      originalImage: original,
      backgroundCanvas: bgCanvas,
    });

    expect(drawImage).toHaveBeenCalledWith(bgCanvas, 5, 15, 40, 40, 0, 0, 40, 40);
  });

  it('extracts crops from background canvas when source is background', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({ drawImage } as any) : null;
    }) as any);

    const bounds: BoundingBox = { x: 0, y: 0, width: 30, height: 30 };
    StudioSourceSampler.extractCrop('background', bounds, {
      originalImage: null,
      backgroundCanvas: bgCanvas,
    });

    expect(drawImage).toHaveBeenCalledWith(bgCanvas, 0, 0, 30, 30, 0, 0, 30, 30);
  });

  it('extracts composition from background and rendered overlay when overlay is active', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;
    const overlay = document.createElement('canvas');
    overlay.width = 200;
    overlay.height = 300;

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({ drawImage } as any) : null;
    }) as any);

    const bounds: BoundingBox = { x: 10, y: 10, width: 40, height: 40 };
    StudioSourceSampler.extractCrop('composition', bounds, {
      originalImage: null,
      backgroundCanvas: bgCanvas,
      overlayCanvas: overlay,
      isOverlayRendered: true,
    });

    expect(drawImage).toHaveBeenCalledWith(bgCanvas, 10, 10, 40, 40, 0, 0, 40, 40);
    expect(drawImage).toHaveBeenCalledWith(overlay, 10, 10, 40, 40, 0, 0, 40, 40);
  });

  it('composites intersecting text objects when overlay is hidden (in original or inpainted view modes)', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;

    const drawImage = vi.fn();
    const save = vi.fn();
    const restore = vi.fn();
    const translate = vi.fn();
    const fillText = vi.fn();

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({
        drawImage,
        save,
        restore,
        translate,
        fillText,
        measureText: () => ({ width: 40 }),
      } as any) : null;
    }) as any);

    const textObjects: TextObject[] = [
      {
        id: 'tb-1',
        x: 15,
        y: 15,
        width: 30,
        height: 20,
        text: 'Hello world',
        fontSize: 14,
        fontFamily: 'sans-serif',
        color: '#000000',
      },
      {
        id: 'tb-2',
        x: 150,
        y: 150,
        width: 30,
        height: 20,
        text: 'Far away',
        fontSize: 14,
        fontFamily: 'sans-serif',
        color: '#000000',
      },
    ];

    const bounds: BoundingBox = { x: 10, y: 10, width: 50, height: 50 };
    StudioSourceSampler.extractCrop('composition', bounds, {
      originalImage: null,
      backgroundCanvas: bgCanvas,
      isOverlayRendered: false,
      textObjects,
    });

    expect(drawImage).toHaveBeenCalledWith(bgCanvas, 10, 10, 50, 50, 0, 0, 50, 50);
    expect(translate).toHaveBeenCalledWith(-10, -10);
    expect(fillText).toHaveBeenCalledTimes(1);
    expect(fillText).toHaveBeenCalledWith('Hello world', 15, 10);
  });

  it('falls back to background canvas when original image is null', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;
    const drawImage = vi.fn();
    mock2dContext({ drawImage });

    StudioSourceSampler.extractCrop('original', { x: 5, y: 15, width: 40, height: 40 }, {
      originalImage: null,
      backgroundCanvas: bgCanvas,
    });

    expect(drawImage).toHaveBeenCalledWith(bgCanvas, 5, 15, 40, 40, 0, 0, 40, 40);
  });

  it('draws only the background for composition when overlay is hidden and there are no text objects', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;
    const drawImage = vi.fn();
    const save = vi.fn();
    const translate = vi.fn();
    const fillText = vi.fn();
    mock2dContext({ drawImage, save, translate, fillText });

    StudioSourceSampler.extractCrop('composition', { x: 10, y: 10, width: 40, height: 40 }, {
      originalImage: null,
      backgroundCanvas: bgCanvas,
      overlayCanvas: null,
      isOverlayRendered: false,
    });

    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(drawImage).toHaveBeenCalledWith(bgCanvas, 10, 10, 40, 40, 0, 0, 40, 40);
    expect(save).not.toHaveBeenCalled();
    expect(fillText).not.toHaveBeenCalled();
  });

  it('renders text objects when overlay is flagged rendered but the overlay canvas is missing', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;
    const drawImage = vi.fn();
    const fillText = vi.fn();
    mock2dContext({
      drawImage, save: vi.fn(), restore: vi.fn(), translate: vi.fn(), fillText,
      measureText: () => ({ width: 40 }),
    });
    const textObjects: TextObject[] = [{
      id: 'tb-1', x: 15, y: 15, width: 30, height: 20, text: 'Hello world',
      fontSize: 14, fontFamily: 'sans-serif', color: '#000000',
    }];

    StudioSourceSampler.extractCrop('composition', { x: 10, y: 10, width: 50, height: 50 }, {
      originalImage: null,
      backgroundCanvas: bgCanvas,
      isOverlayRendered: true,
      textObjects,
    });

    expect(fillText).toHaveBeenCalledWith('Hello world', 15, 10);
  });

  it('warps intersecting text objects through the mesh renderer', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;
    const drawImage = vi.fn();
    const transform = vi.fn();
    const fillText = vi.fn();
    mock2dContext({
      drawImage, save: vi.fn(), restore: vi.fn(), translate: vi.fn(), transform, fillText,
      clearRect: vi.fn(),
      measureText: () => ({ width: 40 }),
    });
    const textObjects: TextObject[] = [{
      id: 'tb-warp', x: 15, y: 15, width: 30, height: 20, text: 'Hello world',
      fontSize: 14, fontFamily: 'sans-serif', color: '#000000',
      warpPreset: 'arch', quadPoints: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 20 }, { x: 0, y: 20 }],
    }];

    StudioSourceSampler.extractCrop('composition', { x: 10, y: 10, width: 50, height: 50 }, {
      originalImage: null,
      backgroundCanvas: bgCanvas,
      isOverlayRendered: false,
      textObjects,
    });

    expect(fillText).toHaveBeenCalledWith('Hello world', 15, 10);
    expect(transform).toHaveBeenCalledTimes(20);
    expect(drawImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 0, 0, 30, 1, 0, 0, 30, 1);
  });

  it('skips text objects marked invisible when compositing', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;
    const fillText = vi.fn();
    mock2dContext({
      drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(), fillText,
      measureText: () => ({ width: 40 }),
    });
    const textObjects: TextObject[] = [{
      id: 'tb-hidden', x: 15, y: 15, width: 30, height: 20, text: 'Hello world',
      fontSize: 14, fontFamily: 'sans-serif', color: '#000000', isVisible: false,
    }];

    StudioSourceSampler.extractCrop('composition', { x: 10, y: 10, width: 50, height: 50 }, {
      originalImage: null,
      backgroundCanvas: bgCanvas,
      isOverlayRendered: false,
      textObjects,
    });

    expect(fillText).not.toHaveBeenCalled();
  });

  it('skips skipped and artwork text when compositing composition crops', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;
    const fillText = vi.fn();
    mock2dContext({
      drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(), translate: vi.fn(), fillText,
      measureText: () => ({ width: 40 }),
    });
    const base = {
      x: 15, y: 15, width: 30, height: 20, fontSize: 14, fontFamily: 'sans-serif', color: '#000000',
    };
    const textObjects: TextObject[] = [
      { id: 'tb-skip', ...base, text: 'Text skipped', isSkipped: true },
      { id: 'tb-art', ...base, text: 'Text artwork', isArtwork: true },
      { id: 'tb-normal', ...base, text: 'Normal text' },
    ];

    StudioSourceSampler.extractCrop('composition', { x: 10, y: 10, width: 50, height: 50 }, {
      originalImage: null,
      backgroundCanvas: bgCanvas,
      isOverlayRendered: false,
      textObjects,
    });

    expect(fillText).toHaveBeenCalledTimes(1);
    expect(fillText).toHaveBeenCalledWith('Normal text', expect.any(Number), expect.any(Number));
  });

  it('paints sticker layers in layer-tree order with their opacity and blend mode', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 200;
    bgCanvas.height = 300;
    const stickerBitmap = document.createElement('canvas');
    stickerBitmap.width = 10;
    stickerBitmap.height = 10;
    const events: string[] = [];
    const alphas: number[] = [];
    const composites: string[] = [];
    const mockCtx: Record<string, any> = {
      save: vi.fn(), restore: vi.fn(), translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(),
      clearRect: vi.fn(),
      measureText: () => ({ width: 40 }),
      fillText: vi.fn(() => events.push('text')),
    };
    mockCtx.drawImage = vi.fn((source: unknown) => {
      if (source === stickerBitmap) {
        events.push('sticker');
        alphas.push(mockCtx.globalAlpha);
        composites.push(mockCtx.globalCompositeOperation);
      }
    });
    mock2dContext(mockCtx);
    const normalText: TextObject = {
      id: 'tb-normal', x: 15, y: 15, width: 30, height: 20, text: 'Normal text',
      fontSize: 14, fontFamily: 'sans-serif', color: '#000000',
    };
    const imageLayers: ImageLayer[] = [{
      id: 'sticker', src: 'blob:sticker', imageBitmap: stickerBitmap as unknown as ImageBitmap,
      x: 20, y: 30, width: 40, height: 50, rotation: 0, opacity: 0.6, flipH: false, flipV: false,
    }];
    const layerTree: PageLayerTree = {
      version: 1,
      layers: [
        { id: BACKGROUND_LAYER_ID, kind: 'background', name: 'background', visible: true, locked: true, opacity: 1, blendMode: 'normal' },
        { id: RASTER_LAYER_ID, kind: 'raster', name: 'raster', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
        { id: textLayerId('tb-normal'), kind: 'text', name: 'text', refId: 'tb-normal', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
        { id: imageLayerId('sticker'), kind: 'image', name: 'sticker', refId: 'sticker', visible: true, locked: false, opacity: 0.6, blendMode: 'screen' },
      ],
    };

    StudioSourceSampler.extractCrop('composition', { x: 10, y: 10, width: 100, height: 100 }, {
      originalImage: null,
      backgroundCanvas: bgCanvas,
      isOverlayRendered: false,
      textObjects: [normalText],
      imageLayers,
      layerTree,
    });

    expect(events).toEqual(['text', 'sticker']);
    expect(mockCtx.translate).toHaveBeenCalledWith(40, 55);
    expect(mockCtx.drawImage).toHaveBeenCalledWith(stickerBitmap, -20, -25, 40, 50);
    expect(alphas[0]).toBeCloseTo(0.6, 5);
    expect(composites[0]).toBe('screen');
  });

  it('throws when the patch canvas 2D context is unavailable', () => {
    mock2dContext(null);
    expect(() => StudioSourceSampler.extractCrop('background', { x: 0, y: 0, width: 10, height: 10 }, {
      originalImage: null,
      backgroundCanvas: document.createElement('canvas'),
    })).toThrow('Failed to create 2D context for source patch canvas.');
  });
});
