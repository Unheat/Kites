import { describe, expect, it, vi, afterEach } from 'vitest';
import { createStudioOcrCrops } from './studioOcrCrop';
import type { ImageLayer, TextObject } from '../types';

afterEach(() => vi.restoreAllMocks());

describe('Studio OCR crop sources', () => {
  it('reads source text from the original by default and preserves edited pixels in a separate cleaning crop', () => {
    const original = new Image();
    Object.defineProperties(original, {
      complete: { value: true },
      naturalWidth: { value: 100 },
      naturalHeight: { value: 200 },
    });
    const background = document.createElement('canvas');
    background.width = 100;
    background.height = 200;
    const overlay = document.createElement('canvas');
    overlay.width = 100;
    overlay.height = 200;

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({ drawImage } as any) : null;
    }) as any);

    const crops = createStudioOcrCrops(original, background, overlay, { x: 90.5, y: 190.5, width: 20, height: 20 }, 'original');
    expect(crops.bounds).toEqual({ x: 82, y: 182, width: 18, height: 18 });
    expect(drawImage).toHaveBeenCalledWith(original, 82, 182, 18, 18, 0, 0, 18, 18);
    expect(drawImage).toHaveBeenCalledWith(background, 82, 182, 18, 18, 0, 0, 18, 18);
    expect(crops.recognition).not.toBe(crops.background);
  });

  it.each([
    { name: 'cleaned background canvas', scanSource: 'background' as const, expectOverlay: false },
    { name: 'composite image (background + overlay)', scanSource: 'composition' as const, expectOverlay: true },
  ])('supports scanning $name when scanSource is $scanSource', ({ scanSource, expectOverlay }) => {
    const original = new Image();
    const background = document.createElement('canvas');
    background.width = 100;
    background.height = 200;
    const overlay = document.createElement('canvas');
    overlay.width = 100;
    overlay.height = 200;

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({ drawImage } as any) : null;
    }) as any);

    const crops = createStudioOcrCrops(
      original, background, overlay, { x: 10, y: 10, width: 30, height: 30 }, scanSource, { isOverlayRendered: true },
    );
    expect(crops.bounds).toEqual({ x: 2, y: 2, width: 46, height: 46 });
    expect(drawImage).toHaveBeenCalledWith(background, 2, 2, 46, 46, 0, 0, 46, 46);
    expect(drawImage.mock.calls.some((call) => call[0] === overlay)).toBe(expectOverlay);
    if (expectOverlay) {
      expect(drawImage).toHaveBeenCalledWith(overlay, 2, 2, 46, 46, 0, 0, 46, 46);
    }
  });

  it('rejects missing source pixels when original scan source is selected', () => {
    expect(() => createStudioOcrCrops(new Image(), document.createElement('canvas'), null, { x: 0, y: 0, width: 20, height: 20 }, 'original'))
      .toThrow('The original image is not ready for OCR.');
  });

  it('clamps a selection near the left and top edges to the image origin', () => {
    const background = document.createElement('canvas');
    background.width = 100;
    background.height = 200;
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({ drawImage } as any) : null;
    }) as any);

    const crops = createStudioOcrCrops(new Image(), background, null, { x: -5, y: -3, width: 20, height: 20 }, 'background');

    expect(crops.bounds).toEqual({ x: 0, y: 0, width: 23, height: 25 });
    expect(drawImage).toHaveBeenCalledWith(background, 0, 0, 23, 25, 0, 0, 23, 25);
  });

  it.each([
    { name: 'beyond the right and bottom edges', selection: { x: 200, y: 300, width: 20, height: 20 } },
    { name: 'entirely left of the image', selection: { x: -100, y: -100, width: 20, height: 20 } },
  ])('rejects a selection $name', ({ selection }) => {
    const background = document.createElement('canvas');
    background.width = 100;
    background.height = 200;
    expect(() => createStudioOcrCrops(new Image(), background, null, selection, 'background'))
      .toThrow('Select an area inside the image for OCR.');
  });

  it('clamps a selection larger than the image to the full image bounds', () => {
    const background = document.createElement('canvas');
    background.width = 100;
    background.height = 200;
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({ drawImage } as any) : null;
    }) as any);

    const crops = createStudioOcrCrops(new Image(), background, null, { x: -50, y: -50, width: 300, height: 400 }, 'background');

    expect(crops.bounds).toEqual({ x: 0, y: 0, width: 100, height: 200 });
    expect(drawImage).toHaveBeenCalledWith(background, 0, 0, 100, 200, 0, 0, 100, 200);
  });

  it('forwards text objects for composition when the overlay is hidden', () => {
    const background = document.createElement('canvas');
    background.width = 100;
    background.height = 200;
    const overlay = document.createElement('canvas');
    overlay.width = 100;
    overlay.height = 200;
    const drawImage = vi.fn();
    const fillText = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({
        drawImage, save: vi.fn(), restore: vi.fn(), translate: vi.fn(), fillText,
        measureText: () => ({ width: 40 }),
      } as any) : null;
    }) as any);
    const textObjects: TextObject[] = [{
      id: 'tb-1', x: 10, y: 10, width: 30, height: 20, text: 'Hello',
      fontSize: 14, fontFamily: 'sans-serif', color: '#000000',
    }];

    createStudioOcrCrops(
      new Image(), background, overlay, { x: 10, y: 10, width: 30, height: 30 }, 'composition',
      { textObjects, isOverlayRendered: false },
    );

    expect(fillText).toHaveBeenCalledWith('Hello', expect.any(Number), expect.any(Number));
    expect(drawImage.mock.calls.some((call) => call[0] === overlay)).toBe(false);
  });

  it('forwards sticker layers for composition when the overlay is hidden', () => {
    const background = document.createElement('canvas');
    background.width = 100;
    background.height = 200;
    const overlay = document.createElement('canvas');
    overlay.width = 100;
    overlay.height = 200;
    const stickerBitmap = document.createElement('canvas');
    stickerBitmap.width = 10;
    stickerBitmap.height = 10;
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({
        drawImage, save: vi.fn(), restore: vi.fn(), translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(),
      } as any) : null;
    }) as any);
    const imageLayers: ImageLayer[] = [{
      id: 'sticker', src: 'blob:sticker', imageBitmap: stickerBitmap as unknown as ImageBitmap,
      x: 10, y: 10, width: 20, height: 20, rotation: 0, opacity: 1, flipH: false, flipV: false,
    }];

    createStudioOcrCrops(
      new Image(), background, overlay, { x: 10, y: 10, width: 30, height: 30 }, 'composition',
      { textObjects: [], imageLayers, isOverlayRendered: false },
    );

    expect(drawImage).toHaveBeenCalledWith(stickerBitmap, -10, -10, 20, 20);
  });

  it('draws only the background for composition when the overlay canvas is null', () => {
    const background = document.createElement('canvas');
    background.width = 100;
    background.height = 200;
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) => {
      return contextId === '2d' ? ({ drawImage } as any) : null;
    }) as any);

    const crops = createStudioOcrCrops(
      new Image(), background, null, { x: 10, y: 10, width: 30, height: 30 }, 'composition', { isOverlayRendered: true },
    );

    expect(crops.bounds).toEqual({ x: 2, y: 2, width: 46, height: 46 });
    expect(drawImage.mock.calls.every((call) => call[0] === background)).toBe(true);
  });
});
