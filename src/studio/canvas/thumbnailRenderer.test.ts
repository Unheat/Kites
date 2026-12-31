import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../../db';
import { TextRenderer } from './TextRenderer';
import { BACKGROUND_LAYER_ID, RASTER_LAYER_ID, imageLayerId, textLayerId } from '../layers/tree';
import {
  getTranslatedPageThumbnailUrl,
  invalidateJobThumbnail,
  clearThumbnailCache,
} from './thumbnailRenderer';

async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

/** Stubs canvas 2D contexts, blob encoding, and object URL creation for thumbnail tests. */
function stubThumbnailEnvironment(options: { toBlob?: Blob | null; context?: Record<string, unknown> | null } = {}) {
  const ctx = options.context === undefined ? {
    drawImage: vi.fn(), save: vi.fn(), restore: vi.fn(), scale: vi.fn(), translate: vi.fn(),
    fillText: vi.fn(), strokeText: vi.fn(), measureText: vi.fn(() => ({ width: 40 })),
  } : options.context;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) =>
    contextId === '2d' ? ctx : null) as any);
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(((callback: BlobCallback) => {
    callback(options.toBlob === undefined ? new Blob(['thumb'], { type: 'image/jpeg' }) : options.toBlob);
  }) as any);
  let counter = 0;
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:mock-${++counter}`);
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  return { ctx, toBlob, createObjectURL, revokeObjectURL };
}

/** Replaces the global Image constructor with one that loads immediately on src assignment. */
function stubImageLoading(width = 1200, height = 600): void {
  class FakeImage {
    naturalWidth = width;
    naturalHeight = height;
    width = width;
    height = height;
    onload: (() => void) | null = null;
    onerror: ((err: unknown) => void) | null = null;
    set src(_value: string) {
      Promise.resolve().then(() => this.onload?.());
    }
  }
  vi.stubGlobal('Image', FakeImage);
}

/** Adds an image record and returns its auto-assigned primary key. */
async function addImage(jobId: number, blobs: { raw?: Blob; translated?: Blob } = {}): Promise<number> {
  const id = await db.images.add({
    jobId,
    rawImageBlob: blobs.raw ?? new Blob(['raw'], { type: 'image/png' }),
    translatedImageBlob: blobs.translated,
  });
  return id!;
}

/**
 * Stores a layer tree whose raster is the only visible layer so the base-blob fast path
 * applies (a visible background below the raster forces compositing).
 */
async function storeRasterOnlyTree(imageId: number): Promise<void> {
  await db.pageLayers.put({
    imageId,
    updatedAt: 1,
    tree: {
      version: 1,
      layers: [
        { id: BACKGROUND_LAYER_ID, kind: 'background', name: 'Original Scan', visible: false, locked: true, opacity: 1, blendMode: 'normal' },
        { id: RASTER_LAYER_ID, kind: 'raster', name: 'Cleaned Background', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
      ],
    },
  });
}

beforeEach(async () => {
  clearThumbnailCache();
  await clearDatabase();
});

afterEach(async () => {
  clearThumbnailCache();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await clearDatabase();
});

describe('thumbnailRenderer', () => {
  it('returns null if job image does not exist', async () => {
    const url = await getTranslatedPageThumbnailUrl(999);
    expect(url).toBeNull();
  });

  it('returns base blob URL directly when no text blocks are present', async () => {
    const fakeBlob = new Blob(['data'], { type: 'image/png' });
    const imageId = (await db.images.add({ jobId: 1, rawImageBlob: fakeBlob, translatedImageBlob: fakeBlob }))!;
    await storeRasterOnlyTree(imageId);

    const url = await getTranslatedPageThumbnailUrl(1);
    expect(url).toBeDefined();
    expect(typeof url).toBe('string');
  });

  it('invalidates cache correctly', async () => {
    const fakeBlob = new Blob(['data'], { type: 'image/png' });
    const imageId = (await db.images.add({ jobId: 2, rawImageBlob: fakeBlob }))!;
    await storeRasterOnlyTree(imageId);
    const { createObjectURL } = stubThumbnailEnvironment();

    const url1 = await getTranslatedPageThumbnailUrl(2);
    expect(url1).toBe('blob:mock-1');

    invalidateJobThumbnail(2);
    // After invalidation, calling again generates a fresh URL
    const url2 = await getTranslatedPageThumbnailUrl(2);
    expect(url2).toBe('blob:mock-2');
    expect(url2).not.toBe(url1);
    expect(createObjectURL).toHaveBeenCalledTimes(2);
  });

  it('ignores invalidation for an uncached job', async () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');
    vi.useFakeTimers();
    invalidateJobThumbnail(404);
    await vi.advanceTimersByTimeAsync(2000);
    expect(revokeSpy).not.toHaveBeenCalled();
  });

  it('composites persisted stickers and text through the shared layer renderer', async () => {
    const rawBlob = new NodeBlob(['raw'], { type: 'image/png' }) as unknown as Blob;
    const cleanBlob = new NodeBlob(['clean'], { type: 'image/png' }) as unknown as Blob;
    const stickerBlob = new NodeBlob(['sticker'], { type: 'image/png' }) as unknown as Blob;
    const imageId = (await db.images.add({
      jobId: 4,
      rawImageBlob: rawBlob,
      translatedImageBlob: cleanBlob,
    }))!;
    await db.textBlocks.add({
      id: 9,
      imageId,
      originalText: '元',
      translatedText: 'Hello',
      posX: 10,
      posY: 20,
      width: 60,
      height: 30,
      fontSize: 14,
      fontFamily: 'Arial',
      color: '#000000',
    });
    await db.pageLayers.put({
      imageId,
      updatedAt: 1,
      tree: {
        version: 1,
        layers: [
          { id: BACKGROUND_LAYER_ID, kind: 'background', name: 'Original Scan', visible: true, locked: true, opacity: 1, blendMode: 'normal' },
          { id: RASTER_LAYER_ID, kind: 'raster', name: 'Cleaned Background', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
          {
            id: imageLayerId('sticker-1'),
            kind: 'image',
            name: 'Sticker 1',
            refId: 'sticker-1',
            visible: true,
            locked: false,
            opacity: 0.8,
            blendMode: 'normal',
            image: { blob: stickerBlob, x: 5, y: 6, width: 20, height: 20, rotation: 0, flipH: false, flipV: false },
          },
          { id: textLayerId('9'), kind: 'text', name: 'Hello', refId: '9', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
        ],
      },
    });

    const blobLabels = new Map<number, string>([
      [rawBlob.size, 'background'],
      [cleanBlob.size, 'raster'],
      [stickerBlob.size, 'image:sticker'],
    ]);
    const urlToLabel = new Map<string, string>();
    let urlCounter = 0;
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      const url = `blob:test-${++urlCounter}`;
      const label = blobLabels.get((blob as Blob).size);
      if (label) urlToLabel.set(url, label);
      return url;
    });

    class FakeImage {
      onload: (() => void) | null = null;
      onerror: ((error: unknown) => void) | null = null;
      naturalWidth = 100;
      naturalHeight = 100;
      width = 100;
      height = 100;
      private _src = '';
      set src(value: string) {
        this._src = value;
        queueMicrotask(() => this.onload?.());
      }
      get src(): string {
        return this._src;
      }
    }
    vi.stubGlobal('Image', FakeImage);

    const drawCalls: string[] = [];
    const fakeCtx = {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      font: '',
      letterSpacing: '0px',
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      clearRect: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
      drawImage: vi.fn((source: { src?: string }) => {
        const label = urlToLabel.get(source?.src ?? '');
        if (label) drawCalls.push(label);
      }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => fakeCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback: BlobCallback) =>
      callback(new Blob(['thumb'], { type: 'image/jpeg' }))
    );
    const renderTextSpy = vi.spyOn(TextRenderer, 'renderText').mockImplementation(() => {});
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');

    const url = await getTranslatedPageThumbnailUrl(4);
    expect(url).toContain('blob:test-');
    expect(drawCalls).toEqual(['background', 'raster', 'image:sticker']);
    expect(renderTextSpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: '9' }));
    const stickerUrl = [...urlToLabel.entries()].find(([, label]) => label === 'image:sticker')?.[0];
    expect(stickerUrl).toBeDefined();
    expect(revokeSpy).toHaveBeenCalledWith(stickerUrl);

    createUrlSpy.mockRestore();
    renderTextSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it('restores persisted typography styles for composited thumbnails', async () => {
    const rawBlob = new NodeBlob(['raw'], { type: 'image/png' }) as unknown as Blob;
    const cleanBlob = new NodeBlob(['clean'], { type: 'image/png' }) as unknown as Blob;
    const imageId = (await db.images.add({
      jobId: 8,
      rawImageBlob: rawBlob,
      translatedImageBlob: cleanBlob,
    }))!;
    const charStyles = [{ bold: true }, null, { italic: true, color: '#123456' }];
    await db.textBlocks.add({
      id: 12,
      imageId,
      originalText: '元',
      translatedText: 'Styled',
      lines: ['Styled'],
      posX: 10,
      posY: 20,
      width: 60,
      height: 30,
      fontSize: 14,
      fontFamily: 'Arial',
      color: '#000000',
      isGradient: true,
      color2: '#ff0000',
      gradientAngle: 45,
      shadowDistance: 8,
      shadowAngle: 30,
      shadowBlur: 5,
      shadowColor: '#112233',
      backgroundFill: '#ffffff',
      backgroundPadding: 6,
      backgroundBorderRadius: 4,
      letterSpacing: 2,
      uppercase: true,
      charStyles,
      strokeWidth: 0,
      strokeColor2: '#00ff00',
      isStrokeGradient: true,
    });
    await db.pageLayers.put({
      imageId,
      updatedAt: 1,
      tree: {
        version: 1,
        layers: [
          { id: BACKGROUND_LAYER_ID, kind: 'background', name: 'Original Scan', visible: true, locked: true, opacity: 1, blendMode: 'normal' },
          { id: RASTER_LAYER_ID, kind: 'raster', name: 'Cleaned Background', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
          { id: textLayerId('12'), kind: 'text', name: 'Styled', refId: '12', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
        ],
      },
    });
    stubThumbnailEnvironment();
    stubImageLoading();
    const renderTextSpy = vi.spyOn(TextRenderer, 'renderText').mockImplementation(() => {});

    const url = await getTranslatedPageThumbnailUrl(8);

    expect(url).toContain('blob:mock-');
    expect(renderTextSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: '12',
        isGradient: true,
        color2: '#ff0000',
        gradientAngle: 45,
        shadowDistance: 8,
        shadowAngle: 30,
        shadowBlur: 5,
        shadowColor: '#112233',
        backgroundFill: '#ffffff',
        backgroundPadding: 6,
        backgroundBorderRadius: 4,
        letterSpacing: 2,
        uppercase: true,
        charStyles,
        strokeWidth: 0,
        strokeColor2: '#00ff00',
        isStrokeGradient: true,
      })
    );
  });

  it.each([
    ['raster opacity below 1', { rasterOpacity: 0.5, rasterBlend: 'normal' as const, backgroundAbove: false }],
    ['non-normal raster blend mode', { rasterOpacity: 1, rasterBlend: 'multiply' as const, backgroundAbove: false }],
    ['visible background above the raster', { rasterOpacity: 1, rasterBlend: 'normal' as const, backgroundAbove: true }],
    ['visible background below the raster', { rasterOpacity: 1, rasterBlend: 'normal' as const, backgroundAbove: false }],
  ])('renders through the shared renderer when %s', async (_label, options) => {
    const rawBlob = new NodeBlob(['raw'], { type: 'image/png' }) as unknown as Blob;
    const cleanBlob = new NodeBlob(['clean'], { type: 'image/png' }) as unknown as Blob;
    const imageId = (await db.images.add({
      jobId: 5,
      rawImageBlob: rawBlob,
      translatedImageBlob: cleanBlob,
    }))!;
    const background = {
      id: BACKGROUND_LAYER_ID,
      kind: 'background' as const,
      name: 'Original Scan',
      visible: true,
      locked: true,
      opacity: 1,
      blendMode: 'normal' as const,
    };
    const raster = {
      id: RASTER_LAYER_ID,
      kind: 'raster' as const,
      name: 'Cleaned Background',
      visible: true,
      locked: false,
      opacity: options.rasterOpacity,
      blendMode: options.rasterBlend,
    };
    await db.pageLayers.put({
      imageId,
      updatedAt: 1,
      tree: { version: 1, layers: options.backgroundAbove ? [raster, background] : [background, raster] },
    });

    const blobLabels = new Map<number, string>([
      [rawBlob.size, 'background'],
      [cleanBlob.size, 'raster'],
    ]);
    const urlToLabel = new Map<string, string>();
    let urlCounter = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
      const url = `blob:test-${++urlCounter}`;
      const label = blobLabels.get((blob as Blob).size);
      if (label) urlToLabel.set(url, label);
      return url;
    });

    class FakeImage {
      onload: (() => void) | null = null;
      onerror: ((error: unknown) => void) | null = null;
      naturalWidth = 100;
      naturalHeight = 100;
      width = 100;
      height = 100;
      private _src = '';
      set src(value: string) {
        this._src = value;
        queueMicrotask(() => this.onload?.());
      }
      get src(): string {
        return this._src;
      }
    }
    vi.stubGlobal('Image', FakeImage);

    const drawCalls: string[] = [];
    const fakeCtx = {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      clearRect: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn((source: { src?: string }) => {
        const label = urlToLabel.get(source?.src ?? '');
        if (label) drawCalls.push(label);
      }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() => fakeCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext
    );
    const toBlobSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback: BlobCallback) => callback(new Blob(['thumb'], { type: 'image/jpeg' })));

    const url = await getTranslatedPageThumbnailUrl(5);

    expect(url).toContain('blob:test-');
    expect(toBlobSpy).toHaveBeenCalledTimes(1);
    expect(drawCalls).toEqual(options.backgroundAbove ? ['raster', 'background'] : ['background', 'raster']);
  });

  it('defers revoking an invalidated URL so mounted consumers can swap first', async () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');
    const fakeBlob = new Blob(['data'], { type: 'image/png' });
    const imageId = (await db.images.add({ jobId: 3, rawImageBlob: fakeBlob }))!;
    await storeRasterOnlyTree(imageId);
    const url = await getTranslatedPageThumbnailUrl(3);

    vi.useFakeTimers();
    invalidateJobThumbnail(3);
    expect(revokeSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    expect(revokeSpy).toHaveBeenCalledWith(url);
    revokeSpy.mockRestore();
  });

  it.each([
    { name: 'default 600px bound', maxDimension: undefined, expectedScale: 0.5 },
    { name: 'custom 300px bound', maxDimension: 300, expectedScale: 0.25 },
  ])('composites translated text blocks onto a thumbnail with the $name', async ({ maxDimension, expectedScale }) => {
    const imageId = await addImage(10);
    await db.textBlocks.bulkAdd([
      {
        imageId, originalText: 'こんにちは', translatedText: 'Hello', posX: 10, posY: 20,
        width: 100, height: 50, fontSize: 16, fontFamily: 'sans-serif', color: '#000000', lines: ['Hello'],
      },
      {
        imageId, originalText: 'skip', translatedText: 'Skip', posX: 0, posY: 0,
        width: 50, height: 20, fontSize: 16, fontFamily: 'sans-serif', color: '#000000', isSkipped: true,
      },
      {
        imageId, originalText: 'sfx', translatedText: 'Art', posX: 0, posY: 0,
        width: 50, height: 20, fontSize: 16, fontFamily: 'sans-serif', color: '#000000', isArtwork: true,
      },
    ]);
    const { ctx, toBlob, createObjectURL, revokeObjectURL } = stubThumbnailEnvironment();
    stubImageLoading(1200, 600);

    const url = await getTranslatedPageThumbnailUrl(10, maxDimension);

    expect(url).toBe('blob:mock-2');
    expect(ctx!.drawImage).toHaveBeenCalledTimes(2);
    expect(ctx!.drawImage).toHaveBeenNthCalledWith(1, expect.anything(), 0, 0);
    expect(ctx!.drawImage).toHaveBeenNthCalledWith(2, expect.anything(), 0, 0);
    expect(ctx!.scale).toHaveBeenCalledWith(expectedScale, expectedScale);
    expect(ctx!.fillText).toHaveBeenCalledTimes(1);
    expect(ctx!.fillText).toHaveBeenCalledWith('Hello', expect.any(Number), expect.any(Number));
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.85);
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-1');

    // Cached on the second read: no re-render or new object URL.
    const cached = await getTranslatedPageThumbnailUrl(10, maxDimension);
    expect(cached).toBe(url);
    expect(toBlob).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(2);
  });

  it('prefers translatedImageBlob over rawImageBlob', async () => {
    const raw = new Blob(['raw'], { type: 'image/png' });
    const translated = new Blob(['translated'], { type: 'image/png' });
    const imageId = await addImage(11, { raw, translated });
    await storeRasterOnlyTree(imageId);
    const { createObjectURL } = stubThumbnailEnvironment();

    await getTranslatedPageThumbnailUrl(11);

    expect(createObjectURL).toHaveBeenCalledWith(translated);
  });

  it('returns null when the image record has neither blob', async () => {
    await db.images.add({ jobId: 12 } as any);
    expect(await getTranslatedPageThumbnailUrl(12)).toBeNull();
  });

  it('falls back to the base blob when the thumbnail canvas cannot encode', async () => {
    const imageId = await addImage(13);
    await db.textBlocks.add({
      imageId, originalText: 'こんにちは', translatedText: 'Hello', posX: 10, posY: 20,
      width: 100, height: 50, fontSize: 16, fontFamily: 'sans-serif', color: '#000000', lines: ['Hello'],
    });
    const { toBlob, createObjectURL } = stubThumbnailEnvironment({ toBlob: null });
    stubImageLoading();

    const url = await getTranslatedPageThumbnailUrl(13);

    expect(url).toBe('blob:mock-2');
    expect(toBlob).toHaveBeenCalledTimes(1);
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(await getTranslatedPageThumbnailUrl(13)).toBe(url);
  });

  it('falls back to the base blob when the thumbnail 2D context is unavailable', async () => {
    const imageId = await addImage(14);
    await db.textBlocks.add({
      imageId, originalText: 'こんにちは', translatedText: 'Hello', posX: 10, posY: 20,
      width: 100, height: 50, fontSize: 16, fontFamily: 'sans-serif', color: '#000000', lines: ['Hello'],
    });
    const { toBlob, createObjectURL } = stubThumbnailEnvironment({ context: null });
    stubImageLoading();

    const url = await getTranslatedPageThumbnailUrl(14);

    expect(url).toBe('blob:mock-2');
    expect(toBlob).not.toHaveBeenCalled();
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(await getTranslatedPageThumbnailUrl(14)).toBe(url);
    expect(createObjectURL).toHaveBeenCalledTimes(2);
  });

  it('falls back to the base blob and warns when compositing throws', async () => {
    const imageId = await addImage(15);
    await db.textBlocks.add({
      imageId, originalText: 'こんにちは', translatedText: 'Hello', posX: 10, posY: 20,
      width: 100, height: 50, fontSize: 16, fontFamily: 'sans-serif', color: '#000000', lines: ['Hello'],
    });
    const error = new Error('encode failed');
    const { createObjectURL } = stubThumbnailEnvironment();
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(() => { throw error; });
    stubImageLoading();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const url = await getTranslatedPageThumbnailUrl(15);

    expect(url).toBe('blob:mock-2');
    expect(warnSpy).toHaveBeenCalledWith(
      '[thumbnailRenderer] Failed compositing translated preview, falling back to base image:', error,
    );
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(await getTranslatedPageThumbnailUrl(15)).toBe(url);
  });

  it('revokes all cached URLs and clears the cache', async () => {
    const image20 = await addImage(20);
    const image21 = await addImage(21);
    await storeRasterOnlyTree(image20);
    await storeRasterOnlyTree(image21);
    const { createObjectURL, revokeObjectURL } = stubThumbnailEnvironment();

    const url20 = await getTranslatedPageThumbnailUrl(20);
    const url21 = await getTranslatedPageThumbnailUrl(21);
    clearThumbnailCache();

    expect(revokeObjectURL).toHaveBeenCalledWith(url20);
    expect(revokeObjectURL).toHaveBeenCalledWith(url21);
    const fresh = await getTranslatedPageThumbnailUrl(20);
    expect(fresh).not.toBe(url20);
    expect(createObjectURL).toHaveBeenCalledTimes(3);
  });
});
