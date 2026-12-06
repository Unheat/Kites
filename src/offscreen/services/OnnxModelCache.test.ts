import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadOnnxAsset, readCachedOnnxAsset } from './OnnxModelCache';

describe('OnnxModelCache', () => {
  const cache = { match: vi.fn(), put: vi.fn(), delete: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    cache.match.mockResolvedValue(undefined);
    (globalThis as any).caches = { open: vi.fn().mockResolvedValue(cache) };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('retries a transient network failure and caches only complete bytes', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), {
        headers: { 'content-length': '3' },
      }));
    vi.stubGlobal('fetch', fetchMock);

    await downloadOnnxAsset('test-model-cache', 'https://example.com/model.onnx', () => {});

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(cache.put).toHaveBeenCalledTimes(1);
  });

  it('does not retry non-success HTTP responses and commits nothing', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(downloadOnnxAsset('test-model-cache', 'https://example.com/model.onnx', () => {}))
      .rejects.toThrow('HTTP 404');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('rejects truncated bodies without committing them', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(new Response(new Uint8Array([1, 2]), {
      headers: { 'content-length': '3' },
    }))));

    await expect(downloadOnnxAsset('test-model-cache', 'https://example.com/model.onnx', () => {}))
      .rejects.toThrow('Incomplete download');
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('commits compressed responses with the decoded byte length', async () => {
    // GitHub serves text assets gzip-compressed: Content-Length is the compressed size,
    // while the reader yields decoded bytes. Equality must not be enforced then.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), {
      headers: { 'content-length': '2', 'content-encoding': 'gzip' },
    })));

    await downloadOnnxAsset('test-model-cache', 'https://example.com/dict.txt', () => {});

    expect(cache.put).toHaveBeenCalledTimes(1);
    const committed = cache.put.mock.calls[0][1] as Response;
    expect(committed.headers.get('content-length')).toBe('3');
    expect(committed.headers.get('content-encoding')).toBeNull();
  });

  it('evicts a truncated cached response before returning an error', async () => {
    cache.match.mockResolvedValue({
      headers: new Headers({ 'content-length': '3' }),
      arrayBuffer: vi.fn().mockResolvedValue(new Uint8Array([1, 2]).buffer),
    });

    await expect(readCachedOnnxAsset('test-model-cache', 'https://example.com/model.onnx'))
      .rejects.toThrow('Cached model is truncated');
    expect(cache.delete).toHaveBeenCalledWith('https://example.com/model.onnx');
  });
});
