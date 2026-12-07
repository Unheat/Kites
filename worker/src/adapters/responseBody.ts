/** Bounded upstream response reading shared by HTTP inference adapters. */
export const MAX_UPSTREAM_RESPONSE_BYTES = 64 * 1024;

/**
 * Error bodies only need enough text to match an allowlisted signal; never buffer a whole HTML
 * error page just to discard it.
 */
export const MAX_UPSTREAM_ERROR_BYTES = 4 * 1024;

/**
 * Read an upstream body within a byte ceiling, cancelling immediately on overflow.
 * @param response - Upstream response whose body remains covered by the fetch abort signal.
 * @param maxBytes - Maximum accepted encoded body size.
 * @returns UTF-8 text without logging provider content.
 */
export async function readUpstreamBody(response: Response, maxBytes = MAX_UPSTREAM_RESPONSE_BYTES): Promise<string> {
  if (!response.body) throw new Error('Missing upstream response body');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error('Upstream response body limit exceeded');
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
}

/**
 * Reads a bounded error body for allowlisted classification.
 *
 * Every failure mode (missing body, oversized body, invalid UTF-8, stream abort) degrades to an
 * empty string so the adapter can still return a generic error; classification then falls back to
 * `unknown`. Provider text never escapes this function.
 *
 * @param response - Non-OK upstream response.
 * @returns Bounded body text, or an empty string when it cannot be read safely.
 */
export async function readUpstreamErrorBody(response: Response): Promise<string> {
  try {
    return await readUpstreamBody(response, MAX_UPSTREAM_ERROR_BYTES);
  } catch {
    return '';
  }
}
