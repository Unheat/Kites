import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OcrCacheManager } from './OcrCacheManager';
import { ocrRegistry } from '../engines/ocr/ocrRegistry';

describe('OcrCacheManager', () => {
  let mockCache: {
    match: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
    keys: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockCache = {
      match: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      keys: vi.fn().mockResolvedValue([])
    };

    (globalThis as any).caches = {
      open: vi.fn().mockResolvedValue(mockCache),
      has: vi.fn().mockResolvedValue(true)
    };
  });

  describe('isModelCached', () => {
    it.each([
      { label: 'all components cached', missing: null, expected: true },
      { label: 'detection missing', missing: 'detectionUrl', expected: false },
      { label: 'recognition missing', missing: 'recognitionUrl', expected: false },
      { label: 'dictionary missing', missing: 'charactersDictionaryUrl', expected: false },
    ])('returns $expected when $label', async ({ missing, expected }) => {
      const entry = ocrRegistry['v6-small'];
      const missingUrl = missing ? (entry as any)[missing] : null;
      mockCache.match.mockImplementation((url: string) =>
        Promise.resolve(url === missingUrl ? undefined : new Response('dummy data'))
      );

      await expect(OcrCacheManager.isModelCached('v6-small')).resolves.toBe(expected);
    });

    it('resolves the paddle-dbnet alias to the default OCR tier', async () => {
      const entry = ocrRegistry['v6-small'];
      mockCache.match.mockImplementation((url: string) =>
        Promise.resolve(
          [entry.detectionUrl, entry.recognitionUrl, entry.charactersDictionaryUrl].includes(url)
            ? new Response('dummy data')
            : undefined
        )
      );

      await expect(OcrCacheManager.isModelCached('paddle-dbnet')).resolves.toBe(true);
    });

    it('returns false for an unknown OCR model id even when the default tier is cached', async () => {
      mockCache.match.mockResolvedValue(new Response('dummy data'));

      await expect(OcrCacheManager.isModelCached('unknown-tier')).resolves.toBe(false);
    });
  });

  describe('isUrlCached', () => {
    it('reports a URL as uncached when the Cache API is unavailable', async () => {
      vi.stubGlobal('caches', undefined);

      await expect(OcrCacheManager.isUrlCached('https://example.com/model.onnx')).resolves.toBe(false);
    });

    it('reports a URL as uncached when reading the cache throws', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockCache.match.mockRejectedValue(new Error('cache read failed'));

      await expect(OcrCacheManager.isUrlCached('https://example.com/model.onnx')).resolves.toBe(false);
      warnSpy.mockRestore();
    });
  });

  describe('getModelBuffer', () => {
    it('returns ArrayBuffer from cached response if present', async () => {
      const testBuffer = new Uint8Array([1, 2, 3, 4]).buffer;
      const fakeResponse = new Response(testBuffer);
      mockCache.match.mockResolvedValue(fakeResponse);

      const buffer = await OcrCacheManager.getModelBuffer('https://example.com/model.onnx');
      expect(new Uint8Array(buffer)).toEqual(new Uint8Array([1, 2, 3, 4]));
      expect(mockCache.match).toHaveBeenCalledWith('https://example.com/model.onnx');
    });

    it('fetches and caches if missing from cache', async () => {
      mockCache.match.mockResolvedValue(undefined);
      const testBuffer = new Uint8Array([5, 6, 7, 8]).buffer;
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(testBuffer, {
        status: 200,
        headers: { 'content-length': '4' },
      }));
      mockCache.match.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce(new Response(testBuffer));

      const buffer = await OcrCacheManager.getModelBuffer('https://example.com/model.onnx');
      expect(new Uint8Array(buffer)).toEqual(new Uint8Array([5, 6, 7, 8]));
      expect(mockCache.put).toHaveBeenCalled();
    });

    it('fetches directly when the Cache API is unavailable', async () => {
      vi.stubGlobal('caches', undefined);
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array([9, 8, 7]).buffer));

      const buffer = await OcrCacheManager.getModelBuffer('https://example.com/model.onnx');

      expect(new Uint8Array(buffer)).toEqual(new Uint8Array([9, 8, 7]));
    });

    it('throws when the direct fetch fails', async () => {
      vi.stubGlobal('caches', undefined);
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404, statusText: 'Not Found' }));

      await expect(OcrCacheManager.getModelBuffer('https://example.com/model.onnx')).rejects.toThrow('Failed to fetch');
    });

    it('throws when the downloaded model is missing from cache afterwards', async () => {
      mockCache.match.mockResolvedValue(undefined);
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]).buffer, {
        headers: { 'content-length': '3' },
      }));

      await expect(OcrCacheManager.getModelBuffer('https://example.com/model.onnx'))
        .rejects.toThrow('Downloaded model missing from cache');
    });

    it('falls back to the pinned Hugging Face mirror when the primary URL fails', async () => {
      const entry = ocrRegistry['v6-small'];
      const primaryUrl = entry.detectionUrl;
      const mirrorUrl = 'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/b703cc4d45acb2fd6efa0f1de1abc2c6d2938730/detection/PP-OCRv6_small_det.onnx';
      const testBuffer = new Uint8Array([5, 6, 7, 8]).buffer;
      const stored = new Map<string, Response>();
      mockCache.match.mockImplementation((url: string) => Promise.resolve(stored.get(url)));
      mockCache.put.mockImplementation((url: string, response: Response) => {
        stored.set(url, response);
        return Promise.resolve();
      });
      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (url === primaryUrl) return Promise.resolve(new Response(null, { status: 403 }));
        if (url === mirrorUrl) {
          return Promise.resolve(new Response(testBuffer, {
            status: 200,
            headers: { 'content-length': '4' },
          }));
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      });
      globalThis.fetch = fetchMock;

      const buffer = await OcrCacheManager.getModelBuffer(primaryUrl);

      expect(new Uint8Array(buffer)).toEqual(new Uint8Array([5, 6, 7, 8]));
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([primaryUrl, mirrorUrl]);
      expect(mockCache.put.mock.calls[0][0]).toBe(primaryUrl);
    });

    it('falls back to the mirror when the Cache API is unavailable', async () => {
      vi.stubGlobal('caches', undefined);
      const entry = ocrRegistry['v6-small'];
      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (url === entry.detectionUrl) return Promise.resolve(new Response(null, { status: 403 }));
        return Promise.resolve(new Response(new Uint8Array([9, 8, 7]).buffer));
      });
      globalThis.fetch = fetchMock;

      const buffer = await OcrCacheManager.getModelBuffer(entry.detectionUrl);

      expect(new Uint8Array(buffer)).toEqual(new Uint8Array([9, 8, 7]));
      expect(fetchMock.mock.calls[0][0]).toBe(entry.detectionUrl);
      expect(fetchMock.mock.calls[1][0]).toBe(
        'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/b703cc4d45acb2fd6efa0f1de1abc2c6d2938730/detection/PP-OCRv6_small_det.onnx',
      );
    });
  });

  describe('deleteModel', () => {
    it('removes all three cached files for a tier', async () => {
      mockCache.delete.mockResolvedValue(true);
      const entry = ocrRegistry['v6-small'];

      await expect(OcrCacheManager.deleteModel('v6-small')).resolves.toBe(3);

      expect(mockCache.delete).toHaveBeenCalledWith(entry.detectionUrl);
      expect(mockCache.delete).toHaveBeenCalledWith(entry.recognitionUrl);
      expect(mockCache.delete).toHaveBeenCalledWith(entry.charactersDictionaryUrl);
    });

    it('throws for an unknown OCR model id', async () => {
      await expect(OcrCacheManager.deleteModel('unknown-tier')).rejects.toThrow('Unknown OCR model');
    });

    it('returns 0 when the Cache API is unavailable', async () => {
      vi.stubGlobal('caches', undefined);

      await expect(OcrCacheManager.deleteModel('v6-small')).resolves.toBe(0);
    });
  });

  describe('downloadModelWithProgress', () => {
    it('downloads all parts and reports progress to 1', async () => {
      mockCache.match.mockResolvedValue(undefined);
      globalThis.fetch = vi.fn().mockImplementation(() => {
        const testBuffer = new Uint8Array([1, 2, 3]).buffer;
        return Promise.resolve(
          new Response(testBuffer, {
            status: 200,
            headers: { 'content-length': '3' }
          })
        );
      });

      const progressValues: number[] = [];
      await OcrCacheManager.downloadModelWithProgress('v6-small', (p) => {
        progressValues.push(p);
      });

      expect(progressValues.length).toBeGreaterThan(0);
      expect(progressValues[progressValues.length - 1]).toBe(1);
      expect(progressValues.every((value, index) => index === 0 || value >= progressValues[index - 1])).toBe(true);
      expect(mockCache.put).toHaveBeenCalledTimes(3);
    });

    it('throws for an unknown OCR model id', async () => {
      await expect(OcrCacheManager.downloadModelWithProgress('unknown-tier', () => {}))
        .rejects.toThrow('Unknown OCR model');
    });

    it('falls back to the Hugging Face mirror for every file when GitHub fails', async () => {
      const entry = ocrRegistry['v6-small'];
      const stored = new Map<string, Response>();
      mockCache.match.mockImplementation((url: string) => Promise.resolve(stored.get(url)));
      mockCache.put.mockImplementation((url: string, response: Response) => {
        stored.set(url, response);
        return Promise.resolve();
      });
      const requested: string[] = [];
      globalThis.fetch = vi.fn().mockImplementation((url: string) => {
        requested.push(url);
        if (url.includes('githubusercontent.com')) {
          return Promise.resolve(new Response(null, { status: 403 }));
        }
        return Promise.resolve(new Response(new Uint8Array([1, 2, 3]).buffer, {
          status: 200,
          headers: { 'content-length': '3' },
        }));
      });

      const progressValues: number[] = [];
      await OcrCacheManager.downloadModelWithProgress('v6-small', (p) => progressValues.push(p));

      const primaryUrls = [entry.detectionUrl, entry.recognitionUrl, entry.charactersDictionaryUrl];
      expect(requested.filter((url) => url.includes('githubusercontent.com'))).toEqual(primaryUrls);
      expect(requested.filter((url) => url.startsWith('https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/'))).toHaveLength(3);
      expect(mockCache.put.mock.calls.map(([url]) => url)).toEqual(primaryUrls);
      expect(progressValues[progressValues.length - 1]).toBe(1);
      await expect(OcrCacheManager.isModelCached('v6-small')).resolves.toBe(true);
    });
  });
});
