import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPsd } from 'ag-psd';
import {
  blobToCanvas,
  buildPsdDocument,
  exportCanvasToPsdBlob,
  exportPageToPsdBlob,
  hexToRgb,
  PSD_MIME_TYPE,
} from './psdExport';
import type { TextBlock } from '../../db';
import type { ImageLayer, TextObject } from '../types';
import type { PageLayerTree } from '../layers/types';

const collectLayerNames = (nodes: ReturnType<typeof readPsd>['children'] | undefined): string[] => {
  const names: string[] = [];
  const walk = (list: typeof nodes): void => {
    for (const node of list ?? []) {
      names.push(node.name ?? '');
      if ('children' in node) walk(node.children);
    }
  };
  walk(nodes);
  return names;
};

const stubLoadingImage = (naturalWidth = 40, naturalHeight = 30): void => {
  vi.stubGlobal('Image', class {
    naturalWidth = naturalWidth;
    naturalHeight = naturalHeight;
    width = naturalWidth;
    height = naturalHeight;
    onload?: () => void;
    onerror?: () => void;
    set src(_value: string) { this.onload?.(); }
  });
};

const stubFailingImage = (): void => {
  vi.stubGlobal('Image', class {
    onerror?: () => void;
    set src(_value: string) { this.onerror?.(); }
  });
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('psdExport', () => {
  it('parses hex colors correctly', () => {
    expect(hexToRgb('#ff0000')).toEqual({ r: 255, g: 0, b: 0 });
    expect(hexToRgb('#00ff00')).toEqual({ r: 0, g: 255, b: 0 });
    expect(hexToRgb('#0000ff')).toEqual({ r: 0, g: 0, b: 255 });
    expect(hexToRgb('#fff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(hexToRgb('#000')).toEqual({ r: 0, g: 0, b: 0 });
    expect(hexToRgb('invalid')).toEqual({ r: 0, g: 0, b: 0 });
    expect(hexToRgb(undefined)).toEqual({ r: 0, g: 0, b: 0 });
  });

  it('parses uppercase hex and falls back for non-6/3-digit or non-string input', () => {
    expect(hexToRgb('#FF00AA')).toEqual({ r: 255, g: 0, b: 170 });
    expect(hexToRgb('#abcd')).toEqual({ r: 0, g: 0, b: 0 });
    expect(hexToRgb('#aabbccdd')).toEqual({ r: 0, g: 0, b: 0 });
    expect(hexToRgb('#')).toEqual({ r: 0, g: 0, b: 0 });
    expect(hexToRgb(123 as unknown as string)).toEqual({ r: 0, g: 0, b: 0 });
  });

  it('yields NaN channels for invalid six-character hex digits', () => {
    expect(hexToRgb('#zzzzzz')).toEqual({ r: NaN, g: NaN, b: NaN });
  });

  it.each([
    ['with text blocks', 100, 100, true],
    ['with empty text blocks', 50, 50, false],
  ])('builds a PSD ArrayBuffer with an 8BPS header %s', (_name, width, height, withBlocks) => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = width;
    origCanvas.height = height;
    const cleanCanvas = withBlocks ? document.createElement('canvas') : null;
    if (cleanCanvas) {
      cleanCanvas.width = width;
      cleanCanvas.height = height;
    }
    const textBlocks: TextBlock[] = withBlocks
      ? [{
        imageId: 1,
        originalText: 'Konnichiwa',
        translatedText: 'Hello world!',
        posX: 10,
        posY: 20,
        width: 80,
        height: 30,
        fontSize: 16,
        fontFamily: 'Arial',
        color: '#ff0000',
        align: 'center',
      }]
      : [];

    const buffer = buildPsdDocument(origCanvas, cleanCanvas, textBlocks);
    expect(buffer).toBeDefined();
    expect(buffer.byteLength).toBeGreaterThan(100);
    expect(String.fromCharCode(...new Uint8Array(buffer, 0, 4))).toBe('8BPS');
  });

  it('keeps hidden text layers hidden and omits skipped, artwork, and blank text layers', () => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = 100;
    origCanvas.height = 100;
    const blocks: TextBlock[] = [
      { imageId: 1, originalText: 'a', translatedText: 'Visible', posX: 10, posY: 20, width: 80, height: 30, fontSize: 16, fontFamily: 'Arial', color: '#ff0000', align: 'right' },
      { imageId: 1, originalText: 'a', translatedText: '   ', posX: 20, posY: 30, width: 80, height: 30, fontSize: 16, fontFamily: 'Arial', color: '#ff0000', align: 'center' },
    ];
    const objects: TextObject[] = [
      { id: 'h', text: 'HiddenObj', x: 0, y: 0, width: 50, height: 20, fontSize: 12, fontFamily: 'Arial', color: '#000', isVisible: false },
      { id: 's', text: 'SkippedObj', x: 0, y: 0, width: 50, height: 20, fontSize: 12, fontFamily: 'Arial', color: '#000', isSkipped: true },
      { id: 'a', text: 'ArtworkObj', x: 0, y: 0, width: 50, height: 20, fontSize: 12, fontFamily: 'Arial', color: '#000', isArtwork: true },
    ];
    const psd = readPsd(buildPsdDocument(origCanvas, null, [...blocks, ...objects]), { skipCompositeImageData: true, skipThumbnail: true });
    const names = collectLayerNames(psd.children);
    expect(names).toEqual(['Original Scan', 'Visible', 'HiddenObj']);
    const hiddenLayer = (psd.children ?? []).find((layer) => layer.name === 'HiddenObj');
    expect(hiddenLayer?.hidden).toBe(true);
  });

  it('writes text layer font, color, alignment, and defaults', () => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = 100;
    origCanvas.height = 100;
    const blocks: TextBlock[] = [
      { imageId: 1, originalText: 'a', translatedText: 'Styled', posX: 10, posY: 20, width: 80, height: 30, fontSize: 16, fontFamily: 'Arial', color: '#ff0000', align: 'right' },
      { imageId: 1, originalText: 'a', translatedText: 'Defaulted', posX: 0, posY: 0, width: 40, height: 20, fontSize: 0, fontFamily: '', color: '' },
    ];
    const psd = readPsd(buildPsdDocument(origCanvas, null, blocks), { skipCompositeImageData: true, skipThumbnail: true });
    const textLayers = (psd.children ?? []).filter((layer) => layer.text);
    expect(textLayers[0].text?.style?.font?.name).toBe('Arial');
    expect(textLayers[0].text?.style?.fontSize).toBe(16);
    expect(textLayers[0].text?.style?.fillColor).toEqual({ r: 255, g: 0, b: 0 });
    expect(textLayers[0].text?.paragraphStyle?.justification).toBe('right');
    expect(textLayers[1].text?.style?.font?.name).toBe('Arial');
    expect(textLayers[1].text?.style?.fontSize).toBe(18);
    expect(textLayers[1].text?.style?.fillColor).toEqual({ r: 0, g: 0, b: 0 });
    expect(textLayers[1].text?.paragraphStyle?.justification).toBe('left');
  });

  it('keeps hidden image layers hidden and skips bitmap-less layers while preserving opacity and position', () => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = 100;
    origCanvas.height = 100;
    const sticker = document.createElement('canvas');
    sticker.width = 2;
    sticker.height = 2;
    const layers: ImageLayer[] = [
      { id: 'l1', src: 'x', imageBitmap: sticker as unknown as ImageBitmap, x: 5.4, y: 6.6, width: 50, height: 40, rotation: 0, opacity: 0.5, flipH: false, flipV: false, isVisible: true },
      { id: 'l2', src: 'x', imageBitmap: sticker as unknown as ImageBitmap, x: 0, y: 0, width: 10, height: 10, rotation: 0, opacity: 1, flipH: false, flipV: false, isVisible: false },
      { id: 'l3', src: 'x', x: 0, y: 0, width: 10, height: 10, rotation: 0, opacity: 1, flipH: false, flipV: false, isVisible: true },
    ];
    const psd = readPsd(buildPsdDocument(origCanvas, null, [], layers), { skipCompositeImageData: true, skipThumbnail: true });
    const names = collectLayerNames(psd.children);
    expect(names).toEqual(['Original Scan', 'Sticker 1', 'Sticker 2']);
    const layer = psd.children?.[1];
    expect(layer?.left).toBe(5);
    expect(layer?.top).toBe(7);
    expect(layer?.opacity).toBeCloseTo(0.5, 2);
    expect(layer?.hidden).toBe(false);
    expect(psd.children?.[2]?.hidden).toBe(true);
  });

  it('applies image layer flip and rotation transforms', () => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = 10;
    origCanvas.height = 10;
    const source = document.createElement('canvas');
    source.width = 2;
    source.height = 2;
    const ctx = source.getContext('2d')!;
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = '#0000ff';
    ctx.fillRect(1, 0, 1, 1);
    ctx.fillStyle = '#00ff00';
    ctx.fillRect(0, 1, 1, 1);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(1, 1, 1, 1);
    const make = (id: string, rotation: number, flipH: boolean): ImageLayer => ({
      id, src: 'x', imageBitmap: source as unknown as ImageBitmap, x: 0, y: 0, width: 2, height: 2,
      rotation, opacity: 1, flipH, flipV: false, isVisible: true,
    });
    const psd = readPsd(
      buildPsdDocument(origCanvas, null, [], [make('plain', 0, false), make('flip', 0, true), make('rot180', 180, false), make('rot90', 90, false)]),
      { skipCompositeImageData: true, skipThumbnail: true, useImageData: true },
    );
    const pixels = (index: number): number[] => {
      const layer = psd.children?.[index] as { imageData?: ImageData } | undefined;
      return Array.from(layer?.imageData?.data ?? []);
    };
    expect(pixels(1)).toEqual([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 255, 255]);
    expect(pixels(2)).toEqual([0, 0, 255, 255, 255, 0, 0, 255, 255, 255, 255, 255, 0, 255, 0, 255]);
    expect(pixels(3)).toEqual([255, 255, 255, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255]);
    expect(pixels(4)).toEqual([0, 255, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255, 0, 0, 255, 255]);
  });

  it('exportCanvasToPsdBlob generates valid PSD Blob from canvas sources', async () => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = 120;
    origCanvas.height = 160;

    const cleanCanvas = document.createElement('canvas');
    cleanCanvas.width = 120;
    cleanCanvas.height = 160;

    const textObjects: TextObject[] = [
      {
        id: 't-1',
        text: 'Visible dialogue',
        x: 10,
        y: 15,
        width: 60,
        height: 25,
        fontSize: 14,
        fontFamily: 'Comic Sans MS',
        color: '#00ff00',
        align: 'center',
        isVisible: true,
      },
      {
        id: 't-2',
        text: 'Hidden dialogue',
        x: 20,
        y: 30,
        width: 50,
        height: 20,
        fontSize: 12,
        fontFamily: 'Arial',
        color: '#000000',
        align: 'left',
        isVisible: false,
      },
      {
        id: 't-3',
        text: 'Skipped dialogue',
        x: 30,
        y: 40,
        width: 50,
        height: 20,
        fontSize: 12,
        fontFamily: 'Arial',
        color: '#000000',
        align: 'left',
        isSkipped: true,
      },
      {
        id: 't-4',
        text: 'Preserved SFX',
        x: 40,
        y: 50,
        width: 50,
        height: 20,
        fontSize: 12,
        fontFamily: 'Arial',
        color: '#000000',
        align: 'left',
        isVisible: true,
        isArtwork: true,
      },
    ];

    const imageLayers: ImageLayer[] = [
      {
        id: 'layer-1',
        src: 'data:image/png;base64,mock',
        imageBitmap: document.createElement('canvas') as unknown as ImageBitmap,
        x: 5,
        y: 5,
        width: 50,
        height: 50,
        rotation: 0,
        opacity: 0.8,
        flipH: false,
        flipV: false,
        isVisible: true,
      },
    ];

    const blob = exportCanvasToPsdBlob(origCanvas, cleanCanvas, textObjects, imageLayers);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe(PSD_MIME_TYPE);

    const arrayBuffer = await blob.arrayBuffer();
    expect(arrayBuffer.byteLength).toBeGreaterThan(100);

    const magic = String.fromCharCode(...new Uint8Array(arrayBuffer, 0, 4));
    expect(magic).toBe('8BPS');

    // Preserve-pair invariant: artwork blocks keep their original ink (never
    // erased), so the PSD gains no editable text layer for them.
    const psd = readPsd(arrayBuffer, { skipCompositeImageData: true, skipThumbnail: true });
    const layerNames = collectLayerNames(psd.children);
    // Sanity: the visible text layer is present, so the absence check below is real.
    expect(layerNames.join('\n')).toContain('Visible dialogue');
    expect(layerNames.join('\n')).toContain('Hidden dialogue');
    expect(layerNames.join('\n')).not.toContain('Skipped dialogue');
    expect(layerNames.join('\n')).not.toContain('Preserved SFX');
    expect(layerNames).toContain('Sticker 1');
    const hiddenLayer = (psd.children ?? []).find((layer) => layer.name === 'Hidden dialogue');
    expect(hiddenLayer?.hidden).toBe(true);
  });

  it('writes hidden, locked, opacity and blend fields from the layer tree', () => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = 100;
    origCanvas.height = 100;
    const cleanCanvas = document.createElement('canvas');
    cleanCanvas.width = 100;
    cleanCanvas.height = 100;
    const stickerBitmap = document.createElement('canvas');
    stickerBitmap.width = 20;
    stickerBitmap.height = 20;

    const textObjects: TextObject[] = [
      {
        id: 't-hidden',
        text: 'Hidden dialogue',
        x: 10,
        y: 10,
        width: 60,
        height: 20,
        fontSize: 14,
        fontFamily: 'Arial',
        color: '#000000',
        align: 'left',
      },
      {
        id: 't-visible',
        text: 'Visible dialogue',
        x: 20,
        y: 20,
        width: 60,
        height: 20,
        fontSize: 14,
        fontFamily: 'Arial',
        color: '#000000',
        align: 'center',
      },
    ];
    const imageLayers: ImageLayer[] = [
      {
        id: 's-1',
        src: 'data:image/png;base64,mock',
        imageBitmap: stickerBitmap as unknown as ImageBitmap,
        x: 5,
        y: 5,
        width: 20,
        height: 20,
        rotation: 0,
        opacity: 0.5,
        flipH: false,
        flipV: false,
      },
    ];
    const tree: PageLayerTree = {
      version: 1,
      layers: [
        { id: 'layer:background', kind: 'background', name: 'Original Scan', visible: true, locked: true, opacity: 1, blendMode: 'normal' },
        { id: 'layer:raster', kind: 'raster', name: 'Cleaned Background', visible: true, locked: false, opacity: 0.8, blendMode: 'multiply' },
        { id: 'layer:image:s-1', kind: 'image', name: 'Sticker 1', refId: 's-1', visible: false, locked: true, opacity: 0.5, blendMode: 'screen' },
        { id: 'layer:text:t-hidden', kind: 'text', name: 'Hidden dialogue', refId: 't-hidden', visible: false, locked: true, opacity: 0.6, blendMode: 'overlay' },
        { id: 'layer:text:t-visible', kind: 'text', name: 'Visible dialogue', refId: 't-visible', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
      ],
    };

    const buffer = buildPsdDocument(origCanvas, cleanCanvas, textObjects, imageLayers, tree);
    const psd = readPsd(buffer, { skipCompositeImageData: true, skipThumbnail: true });
    const layers = psd.children ?? [];
    expect(layers.map((layer) => layer.name)).toEqual([
      'Original Scan',
      'Cleaned Background',
      'Sticker 1',
      'Hidden dialogue',
      'Visible dialogue',
    ]);
    const byName = new Map(layers.map((layer) => [layer.name, layer]));

    expect(byName.get('Original Scan')).toMatchObject({
      hidden: false,
      opacity: 1,
      blendMode: 'normal',
      protected: { all: true },
    });
    expect(byName.get('Cleaned Background')).toMatchObject({ hidden: false, blendMode: 'multiply' });
    expect(byName.get('Cleaned Background')?.opacity).toBeCloseTo(0.8, 2);
    expect(byName.get('Cleaned Background')?.protected).toBeUndefined();
    expect(byName.get('Sticker 1')).toMatchObject({
      hidden: true,
      blendMode: 'screen',
      protected: { all: true },
    });
    expect(byName.get('Sticker 1')?.opacity).toBeCloseTo(0.5, 2);
    expect(byName.get('Hidden dialogue')).toMatchObject({
      hidden: true,
      blendMode: 'overlay',
      protected: { all: true },
    });
    expect(byName.get('Hidden dialogue')?.opacity).toBeCloseTo(0.6, 2);
    expect(byName.get('Visible dialogue')).toMatchObject({ hidden: false, blendMode: 'normal' });
    expect(byName.get('Visible dialogue')?.protected).toBeUndefined();
  });

  it('exportCanvasToPsdBlob handles fallback dimensions when sources are null', async () => {
    const blob = exportCanvasToPsdBlob(null, null, [], [], 200, 300);
    expect(blob).toBeInstanceOf(Blob);
    const arrayBuffer = await blob.arrayBuffer();
    const magic = String.fromCharCode(...new Uint8Array(arrayBuffer, 0, 4));
    expect(magic).toBe('8BPS');
    const psd = readPsd(arrayBuffer, { skipCompositeImageData: true, skipThumbnail: true });
    expect(psd.width).toBe(200);
    expect(psd.height).toBe(300);
  });

  it('exportCanvasToPsdBlob draws an HTMLImageElement source at its natural dimensions', async () => {
    const drawImage = vi.fn();
    const originalGetContext = HTMLCanvasElement.prototype.getContext;
    let firstCall = true;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((function (this: HTMLCanvasElement, ...args: unknown[]) {
      if (firstCall) {
        firstCall = false;
        return { drawImage } as unknown as CanvasRenderingContext2D;
      }
      return (originalGetContext as (...a: unknown[]) => unknown).apply(this, args);
    }) as unknown as HTMLCanvasElement['getContext']);
    const imageSource = { naturalWidth: 321, naturalHeight: 123, width: 0, height: 0 };
    const blob = exportCanvasToPsdBlob(imageSource as unknown as HTMLImageElement, null, [], [], 999, 999);
    expect(drawImage).toHaveBeenCalledWith(imageSource, 0, 0, 321, 123);
    const psd = readPsd(await blob.arrayBuffer(), { skipCompositeImageData: true, skipThumbnail: true });
    expect(psd.width).toBe(321);
    expect(psd.height).toBe(123);
  });
});

describe('blobToCanvas', () => {
  it('decodes a blob into a canvas and revokes the object URL', async () => {
    stubLoadingImage(40, 30);
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({ drawImage })) as unknown as HTMLCanvasElement['getContext']);

    const canvas = await blobToCanvas(new Blob(['bytes']));
    expect(canvas.width).toBe(40);
    expect(canvas.height).toBe(30);
    expect(drawImage).toHaveBeenCalledWith(expect.any(Object), 0, 0);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock');
  });

  it('rejects on decode failure and still revokes the object URL', async () => {
    stubFailingImage();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    await expect(blobToCanvas(new Blob(['bytes']))).rejects.toThrow('Failed to decode image raster blob');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock');
  });

  it('rejects when Image or document is unavailable', async () => {
    const originalDocument = document;
    vi.stubGlobal('Image', undefined);
    await expect(blobToCanvas(new Blob(['bytes']))).rejects.toThrow('blobToCanvas requires browser DOM environment');
    vi.stubGlobal('Image', class {});
    vi.stubGlobal('document', undefined);
    await expect(blobToCanvas(new Blob(['bytes']))).rejects.toThrow('blobToCanvas requires browser DOM environment');
    vi.stubGlobal('document', originalDocument);
  });
});

describe('exportPageToPsdBlob', () => {
  const stubCanvasContext = (): void => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      drawImage: vi.fn(),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      createImageData: (w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      putImageData: vi.fn(),
    })) as unknown as HTMLCanvasElement['getContext']);
  };

  it('converts original and cleaned blobs into a PSD with both background layers', async () => {
    stubLoadingImage(40, 30);
    stubCanvasContext();
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const blocks: TextBlock[] = [
      { imageId: 1, originalText: 'a', translatedText: 'Hello', posX: 0, posY: 0, width: 20, height: 10, fontSize: 12, fontFamily: 'Arial', color: '#000', align: 'center' },
    ];
    const blob = await exportPageToPsdBlob(new Blob(['orig']), new Blob(['clean']), blocks);
    expect(blob.type).toBe(PSD_MIME_TYPE);
    const psd = readPsd(await blob.arrayBuffer(), { skipCompositeImageData: true, skipThumbnail: true });
    expect(psd.width).toBe(40);
    expect(psd.height).toBe(30);
    expect(collectLayerNames(psd.children)).toEqual(['Original Scan', 'Cleaned Background', 'Hello']);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('omits the cleaned background layer when cleanedBlob is null', async () => {
    stubLoadingImage(40, 30);
    stubCanvasContext();
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const blob = await exportPageToPsdBlob(new Blob(['orig']), null, []);
    const psd = readPsd(await blob.arrayBuffer(), { skipCompositeImageData: true, skipThumbnail: true });
    expect(collectLayerNames(psd.children)).toEqual(['Original Scan']);
  });

  it('rejects when the original blob fails to decode', async () => {
    stubFailingImage();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    await expect(exportPageToPsdBlob(new Blob(['orig']), null, [])).rejects.toThrow('Failed to decode image raster blob');
  });
});
