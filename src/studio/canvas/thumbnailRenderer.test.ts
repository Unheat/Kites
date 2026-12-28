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
    await db.images.add({ jobId: 1, rawImageBlob: fakeBlob, translatedImageBlob: fakeBlob });

    const url = await getTranslatedPageThumbnailUrl(1);
    expect(url).toBeDefined();
    expect(typeof url).toBe('string');
  });

  it('invalidates cache correctly', async () => {
    const fakeBlob = new Blob(['data'], { type: 'image/png' });
    await db.images.add({ jobId: 2, rawImageBlob: fakeBlob });

    const url1 = await getTranslatedPageThumbnailUrl(2);
    expect(url1).toBeDefined();

    invalidateJobThumbnail(2);
    // After invalidation, calling again generates a fresh URL
    const url2 = await getTranslatedPageThumbnailUrl(2);
    expect(url2).toBeDefined();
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

  it.each([
    ['raster opacity below 1', { rasterOpacity: 0.5, rasterBlend: 'normal' as const, backgroundAbove: false }],
    ['non-normal raster blend mode', { rasterOpacity: 1, rasterBlend: 'multiply' as const, backgroundAbove: false }],
    ['visible background above the raster', { rasterOpacity: 1, rasterBlend: 'normal' as const, backgroundAbove: true }],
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
    await db.images.add({ jobId: 3, rawImageBlob: fakeBlob });
    const url = await getTranslatedPageThumbnailUrl(3);

    vi.useFakeTimers();
    invalidateJobThumbnail(3);
    expect(revokeSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    expect(revokeSpy).toHaveBeenCalledWith(url);
    revokeSpy.mockRestore();
  });
});
