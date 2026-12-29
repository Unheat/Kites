/** Maximum attempts for transient model download failures. */
const MAX_DOWNLOAD_ATTEMPTS = 3;
/** Linear retry delay multiplier in milliseconds. */
const RETRY_DELAY_MS = 500;

/**
 * Downloads an ONNX asset into its family Cache API store, retrying transient failures.
 *
 * The primary URL is tried first; when it fails after its retries, each fallback URL is tried in
 * order. Downloaded bytes are always cached under the primary `url` key, so cache lookups and
 * deletions stay keyed by the registry URL regardless of which host served the bytes.
 *
 * @param cacheName - Versioned Cache API store name.
 * @param url - Exact model asset URL used as the cache key.
 * @param progressCallback - Receives monotonic download progress from 0 to 1.
 * @param fallbackUrls - Alternate URLs tried in order when the primary URL fails.
 * @returns Nothing; resolves only after the complete response is committed to cache.
 */
export async function downloadOnnxAsset(
  cacheName: string,
  url: string,
  progressCallback: (progress: number) => void,
  fallbackUrls: readonly string[] = [],
): Promise<void> {
  if (typeof caches === 'undefined') throw new Error('Cache API is unavailable');
  const cache = await caches.open(cacheName);
  if (await cache.match(url)) {
    progressCallback(1);
    return;
  }

  let reportedProgress = 0;
  const reportProgress = (value: number): void => {
    reportedProgress = Math.max(reportedProgress, value);
    progressCallback(reportedProgress);
  };

  let lastError: unknown;
  for (const candidateUrl of [url, ...fallbackUrls]) {
    for (let attempt = 1; attempt <= MAX_DOWNLOAD_ATTEMPTS; attempt += 1) {
      try {
        const response = await fetch(candidateUrl);
        if (!response.ok) {
          await response.body?.cancel();
          const error = new Error(`HTTP ${response.status} downloading ${candidateUrl}`);
          if (response.status >= 400 && response.status < 500) throw Object.assign(error, { nonRetryable: true });
          throw error;
        }

        const contentLengthHeader = response.headers.get('content-length');
        const declaredBytes = contentLengthHeader ? Number(contentLengthHeader) : null;
        // WORKAROUND: GitHub and other CDNs serve text assets gzip-compressed; Content-Length is
        // the compressed size while the stream reader yields decoded bytes, so equality can only
        // be enforced when the response carries no content-encoding. See devlog 123.
        const isCompressed = Boolean(response.headers.get('content-encoding'));
        const expectedBytes = !isCompressed && declaredBytes !== null && Number.isSafeInteger(declaredBytes) && declaredBytes > 0
          ? declaredBytes
          : null;
        if (contentLengthHeader && !isCompressed && expectedBytes === null) {
          throw new Error(`Invalid Content-Length for ${candidateUrl}`);
        }
        if (expectedBytes === null) {
          const bytes = new Uint8Array(await response.arrayBuffer());
          await cache.put(url, new Response(bytes, {
            headers: normalizedHeaders(response.headers, bytes.byteLength),
            status: response.status,
            statusText: response.statusText,
          }));
          reportProgress(1);
          return;
        }

        const reader = response.body?.getReader();
        if (!reader) {
          const bytes = new Uint8Array(await response.arrayBuffer());
          assertComplete(candidateUrl, expectedBytes, bytes.byteLength);
          await cache.put(url, new Response(bytes, {
            headers: normalizedHeaders(response.headers, bytes.byteLength),
            status: response.status,
            statusText: response.statusText,
          }));
          reportProgress(1);
          return;
        }

        const chunks: Uint8Array[] = [];
        let receivedBytes = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          receivedBytes += value.byteLength;
          reportProgress(Math.max(0, Math.min(receivedBytes / expectedBytes, 0.99)));
        }
        assertComplete(candidateUrl, expectedBytes, receivedBytes);

        const bytes = new Uint8Array(receivedBytes);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        await cache.put(url, new Response(bytes, {
          headers: normalizedHeaders(response.headers, bytes.byteLength),
          status: response.status,
          statusText: response.statusText,
        }));
        reportProgress(1);
        return;
      } catch (error) {
        lastError = error;
        if ((error as { nonRetryable?: boolean })?.nonRetryable) break;
        if (attempt < MAX_DOWNLOAD_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * attempt));
        }
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * Reads cached ONNX bytes and evicts truncated responses before failing closed.
 *
 * @param cacheName - Versioned Cache API store name.
 * @param url - Exact model asset URL used as the cache key.
 * @returns Cached model bytes, or null when the URL is not cached.
 */
export async function readCachedOnnxAsset(cacheName: string, url: string): Promise<ArrayBuffer | null> {
  if (typeof caches === 'undefined') return null;
  const cache = await caches.open(cacheName);
  const response = await cache.match(url);
  if (!response) return null;

  const bytes = await response.arrayBuffer();
  const expectedBytesHeader = response.headers.get('content-length');
  const expectedBytes = expectedBytesHeader ? Number(expectedBytesHeader) : null;
  if (expectedBytes !== null && (!Number.isSafeInteger(expectedBytes) || expectedBytes <= 0 || bytes.byteLength !== expectedBytes)) {
    await cache.delete(url);
    throw new Error(`Cached model is truncated: ${url}`);
  }
  return bytes;
}

/**
 * Removes one exact ONNX asset from a family cache.
 *
 * @param cacheName - Versioned Cache API store name.
 * @param url - Exact model asset URL used as the cache key.
 * @returns True when an entry was removed.
 */
export async function deleteCachedOnnxAsset(cacheName: string, url: string): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  return (await caches.open(cacheName)).delete(url);
}

function normalizedHeaders(source: Headers, contentLength: number | null): Headers {
  const headers = new Headers(source);
  // The stored body is the already-decoded bytes, so a compression header on the cached
  // entry would misdescribe it to any consumer that inspects the headers.
  headers.delete('content-encoding');
  if (contentLength !== null) headers.set('content-length', String(contentLength));
  else headers.delete('content-length');
  return headers;
}

function assertComplete(url: string, expectedBytes: number | null, receivedBytes: number): void {
  if (expectedBytes !== null && receivedBytes !== expectedBytes) {
    throw new Error(`Incomplete download for ${url}: expected ${expectedBytes} bytes, received ${receivedBytes}`);
  }
}
