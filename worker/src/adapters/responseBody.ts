/** Bounded upstream response reading shared by HTTP inference adapters. */
export const MAX_UPSTREAM_RESPONSE_BYTES = 64 * 1024;

/**
 * Typed size-limit failure for an upstream response body.
 *
 * Distinct from transport aborts: adapters map this to the 502 body-guard result, while an
 * `AbortError` or an aborted fetch signal is the request timeout and must stay a 408.
 */
export class UpstreamBodyTooLargeError extends Error {
  constructor() {
    super('Upstream response body limit exceeded');
    this.name = 'UpstreamBodyTooLargeError';
  }
}

/**
 * Typed decode failure for an upstream response body that is not valid UTF-8.
 *
 * Adapters map this to the same 502 invalid-provider-body result as malformed JSON instead of
 * letting the fatal `TextDecoder` throw escape as a 500 connection error.
 */
export class UpstreamBodyInvalidUtf8Error extends Error {
  constructor() {
    super('Upstream response body is not valid UTF-8');
    this.name = 'UpstreamBodyInvalidUtf8Error';
  }
}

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
        throw new UpstreamBodyTooLargeError();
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
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new UpstreamBodyInvalidUtf8Error();
  }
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
