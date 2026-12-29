import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteCachedOnnxAsset, downloadOnnxAsset, readCachedOnnxAsset } from './OnnxModelCache';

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

  it('returns immediately when the asset is already cached', async () => {
    cache.match.mockResolvedValue(new Response('cached'));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const progress = vi.fn();

    await downloadOnnxAsset('test-model-cache', 'https://example.com/model.onnx', progress);

    expect(progress).toHaveBeenCalledWith(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('returns null when the asset is not cached', async () => {
    await expect(readCachedOnnxAsset('test-model-cache', 'https://example.com/model.onnx')).resolves.toBeNull();
  });

  it('deletes a cached asset and reports whether an entry was removed', async () => {
    cache.delete.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await expect(deleteCachedOnnxAsset('test-model-cache', 'https://example.com/a.onnx')).resolves.toBe(true);
    await expect(deleteCachedOnnxAsset('test-model-cache', 'https://example.com/b.onnx')).resolves.toBe(false);
    expect(cache.delete).toHaveBeenCalledWith('https://example.com/a.onnx');
  });

  it('degrades cleanly when the Cache API is unavailable', async () => {
    vi.stubGlobal('caches', undefined);

    await expect(downloadOnnxAsset('test-model-cache', 'https://example.com/model.onnx', () => {}))
      .rejects.toThrow('Cache API is unavailable');
    await expect(readCachedOnnxAsset('test-model-cache', 'https://example.com/model.onnx')).resolves.toBeNull();
    await expect(deleteCachedOnnxAsset('test-model-cache', 'https://example.com/model.onnx')).resolves.toBe(false);
  });

  it('rejects an invalid Content-Length header', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-length': 'abc' }),
      body: null,
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const pending = downloadOnnxAsset('test-model-cache', 'https://example.com/model.onnx', () => {});
      const expectation = expect(pending).rejects.toThrow('Invalid Content-Length');
      await vi.advanceTimersByTimeAsync(1500);
      await expectation;
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(cache.put).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a 5xx response and succeeds on a later attempt', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-length': '3' } }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const pending = downloadOnnxAsset('test-model-cache', 'https://example.com/model.onnx', () => {});
      await vi.advanceTimersByTimeAsync(1500);
      await pending;
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(cache.put).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws the last error after exhausting download attempts', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('first failure'))
      .mockRejectedValueOnce(new Error('second failure'))
      .mockRejectedValueOnce(new Error('third failure'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const pending = downloadOnnxAsset('test-model-cache', 'https://example.com/model.onnx', () => {});
      const expectation = expect(pending).rejects.toThrow('third failure');
      await vi.advanceTimersByTimeAsync(1500);
      await expectation;
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports monotonic progress while streaming a download', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4, 5, 6]));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream, {
      headers: { 'content-length': '6' },
    })));
    const progress: number[] = [];

    await downloadOnnxAsset('test-model-cache', 'https://example.com/model.onnx', (value) => progress.push(value));

    expect(progress).toEqual([0.5, 0.99, 1]);
  });

  it('falls back to a mirror URL when the primary fails and caches under the primary key', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-length': '3' } }));
    vi.stubGlobal('fetch', fetchMock);

    await downloadOnnxAsset(
      'test-model-cache',
      'https://example.com/primary.onnx',
      () => {},
      ['https://mirror.example.com/primary.onnx'],
    );

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://example.com/primary.onnx',
      'https://mirror.example.com/primary.onnx',
    ]);
    expect(cache.put).toHaveBeenCalledTimes(1);
    expect(cache.put.mock.calls[0][0]).toBe('https://example.com/primary.onnx');
  });

  it('retries the primary URL before falling back to the mirror', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-length': '3' } }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const pending = downloadOnnxAsset(
        'test-model-cache',
        'https://example.com/primary.onnx',
        () => {},
        ['https://mirror.example.com/primary.onnx'],
      ).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      await vi.advanceTimersByTimeAsync(1500);
      expect(await pending).toEqual({ ok: true });
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        'https://example.com/primary.onnx',
        'https://example.com/primary.onnx',
        'https://example.com/primary.onnx',
        'https://mirror.example.com/primary.onnx',
      ]);
      expect(cache.put).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws the last fallback error when every candidate URL fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(downloadOnnxAsset(
      'test-model-cache',
      'https://example.com/primary.onnx',
      () => {},
      ['https://mirror.example.com/primary.onnx'],
    )).rejects.toThrow('HTTP 429');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('does not request fallback URLs when the primary succeeds', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), {
      headers: { 'content-length': '3' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await downloadOnnxAsset(
      'test-model-cache',
      'https://example.com/primary.onnx',
      () => {},
      ['https://mirror.example.com/primary.onnx'],
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('https://example.com/primary.onnx');
  });

  it('keeps progress monotonic when a partial primary download falls back to the mirror', async () => {
    vi.useFakeTimers();
    const partialPrimary = () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]));
        controller.close();
      },
    }), { headers: { 'content-length': '10' } });
    const fullMirror = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4, 5, 6]));
        controller.close();
      },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(partialPrimary())
      .mockResolvedValueOnce(partialPrimary())
      .mockResolvedValueOnce(partialPrimary())
      .mockResolvedValueOnce(new Response(fullMirror, { headers: { 'content-length': '6' } }));
    vi.stubGlobal('fetch', fetchMock);
    const progress: number[] = [];
    try {
      const pending = downloadOnnxAsset(
        'test-model-cache',
        'https://example.com/primary.onnx',
        (value) => progress.push(value),
        ['https://mirror.example.com/primary.onnx'],
      ).then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      await vi.advanceTimersByTimeAsync(1500);
      expect(await pending).toEqual({ ok: true });
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(progress).toEqual([0.9, 0.9, 0.9, 0.9, 0.99, 1]);
      expect(progress.every((value, index) => index === 0 || value >= progress[index - 1])).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
