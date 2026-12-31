/**
 * structuredOutputClient.ts
 *
 * Raw OpenAI-shaped chat-completions transport used when a custom API profile asks for
 * structured output.
 *
 * The Vercel AI SDK path cannot carry a caller-supplied strict schema through every
 * OpenAI-compatible host, while `response_format` is plain JSON on the wire. Sending the body
 * ourselves keeps the request identical to what `CloudflareTranslateEngine` already proves
 * works, and keeps the tier visible in one place instead of hidden inside a provider client.
 *
 * Requests stream by default so a caller can observe progress (first content chunk, then each
 * delta) instead of waiting on one opaque response. The non-streaming JSON parser stays as the
 * fallback path for endpoints that reject streaming.
 */

import { createJsonSchemaResponseFormat } from '../../../shared/translation/poolContract';
import type { StructuredOutputModeId } from '../../../shared/customApi';

/** Maximum characters of an upstream error message kept for logs and UI error copy. */
const ERROR_DETAIL_CLIP_CHARS = 300;

/** HTTP statuses an endpoint uses to reject a streaming request rather than the request itself. */
const STREAMING_REJECTION_STATUSES: ReadonlySet<number> = new Set([400, 404, 422, 501]);

/** Prefix of an SSE payload line. */
const SSE_DATA_PREFIX = 'data:';

/** SSE payload that terminates an OpenAI-shaped chat-completions stream. */
const SSE_DONE = '[DONE]';

/** One chat-completions request for the structured-output transport. */
export interface StructuredChatRequest {
  /** Normalized API root without a trailing slash, e.g. `https://api.openai.com/v1`. */
  root: string;
  /** Bearer credential for the configured endpoint. */
  apiKey: string;
  /** Provider model identifier. */
  model: string;
  /** Assembled chat turns (system + user). */
  messages: ReadonlyArray<{ role: string; content: string }>;
  /** Tier to request; already resolved from the profile. */
  mode: StructuredOutputModeId;
  /** Strict keyed schema for the batch slots (b0..bN). */
  schema: Record<string, unknown>;
  /** Completion token ceiling for this batch; omitted from the body when undefined. */
  maxTokens?: number;
  /** OpenRouter needs this flag or it may route to a backend that ignores the schema. */
  requireSchemaParameters: boolean;
  /** Optional caller cancellation signal. */
  signal?: AbortSignal;
  /** Request `stream: true` (the default); pass `false` for the non-streaming fallback. */
  stream?: boolean;
  /** Called for every streamed event with non-empty content or reasoning text, to re-arm a progress watchdog. */
  onProgress?: () => void;
}

/** Parsed pieces of a chat-completions reply that the engine reacts to. */
export interface StructuredChatReply {
  /** Assistant message content, guaranteed to be a non-empty string. */
  text: string;
  /** Upstream finish reason (`stop`, `length`, `content_filter`, ...). */
  finishReason: string;
}

/**
 * Raised when an endpoint rejects the structured-output request itself (HTTP 400).
 *
 * Distinguishing this from credential/rate/transport failures matters: only a rejection may be
 * answered by retrying without `response_format`, because the endpoint is telling us the
 * parameter is unsupported rather than that the request failed.
 */
export class StructuredOutputUnsupportedError extends Error {
  /** Upstream HTTP status code; always 400 for this error type. */
  readonly status = 400;

  /**
   * Creates the degradation-triggering error.
   *
   * @param detail - Upstream error message, already clipped.
   */
  constructor(detail: string) {
    super(detail);
    this.name = 'StructuredOutputUnsupportedError';
  }
}

/**
 * Raised for any non-400 upstream HTTP failure.
 *
 * The status is carried as a property so the engine's retry classifier can treat 408/429/5xx as
 * transient without parsing the message string.
 */
export class CustomApiHttpError extends Error {
  /** Upstream HTTP status code. */
  readonly status: number;

  /**
   * Creates the error from an upstream response.
   *
   * @param status - Upstream HTTP status code.
   * @param detail - Clipped upstream error message.
   */
  constructor(status: number, detail: string) {
    super(`Custom API request failed (${status}): ${detail}`);
    this.name = 'CustomApiHttpError';
    this.status = status;
  }
}

/**
 * Raised when the endpoint rejects a streaming request with HTTP 400, 404, 422 or 501.
 *
 * The engine answers this once per attempt by re-sending the same request without `stream`, so it
 * is kept separate from `StructuredOutputUnsupportedError` (which degrades the output tier) and
 * from retryable transport failures.
 */
export class StreamingUnsupportedError extends Error {
  /** Upstream HTTP status that signalled the rejection. */
  readonly httpStatus: number;

  /**
   * Creates the fallback-triggering error.
   *
   * @param httpStatus - Upstream HTTP status code.
   * @param detail - Clipped upstream message or rejection reason.
   */
  constructor(httpStatus: number, detail: string) {
    super(`Custom API endpoint rejected streaming (${httpStatus}): ${detail}`);
    this.name = 'StreamingUnsupportedError';
    this.httpStatus = httpStatus;
  }
}

/**
 * Reports whether an upstream HTTP status means "this endpoint rejected streaming".
 *
 * @param status - Upstream HTTP status code.
 * @returns True for 400, 404, 422 and 501, the statuses providers use for unsupported streaming.
 */
export function isStreamingRejectionStatus(status: number): boolean {
  return STREAMING_REJECTION_STATUSES.has(status);
}

/**
 * Builds the chat-completions body for a structured request.
 *
 * `temperature` is deliberately omitted: several reasoning models answer 400 to any explicit
 * sampling temperature, and manga translation wants deterministic output anyway.
 *
 * @param request - Request parts to serialize.
 * @returns Request body with the tier's `response_format` applied and `stream` set.
 */
export function buildStructuredChatBody(
  request: Omit<StructuredChatRequest, 'root' | 'apiKey' | 'signal' | 'onProgress'>
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: request.model,
    messages: request.messages,
    stream: request.stream !== false,
  };
  if (request.maxTokens !== undefined) {
    body.max_tokens = request.maxTokens;
  }

  switch (request.mode) {
    case 'json-schema':
      body.response_format = createJsonSchemaResponseFormat(request.schema);
      if (request.requireSchemaParameters) {
        // OpenRouter only guarantees the downstream backend honors response_format when this is set.
        body.provider = { require_parameters: true };
      }
      return body;
    case 'json-object':
      body.response_format = { type: 'json_object' };
      return body;
    case 'prompt-only':
      // Only the token ceiling and messages are sent; some endpoints hard-reject response_format.
      return body;
    default: {
      const unreachable: never = request.mode;
      throw new Error(`Unsupported structured output mode: ${String(unreachable)}`);
    }
  }
}

/**
 * Parses and validates a chat-completions reply body.
 *
 * Fails fast on malformed shapes instead of returning a silent empty string, because an empty
 * translation set would otherwise look like "the model translated nothing".
 *
 * @param payload - Parsed JSON response body.
 * @returns Assistant text and finish reason.
 * @throws Error when the body shape is not a chat completion or content is missing/empty.
 */
export function parseStructuredChatReply(payload: unknown): StructuredChatReply {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Custom API response was not a JSON object.');
  }
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error('Custom API response contained no completion choices.');
  }
  const choice = choices[0] as { message?: { content?: unknown }; finish_reason?: unknown };
  const content = choice?.message?.content;
  const finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : 'unknown';

  if (typeof content !== 'string' || !content.trim()) {
    throw new Error(
      `Custom API response did not contain message content (finish_reason: ${finishReason}).`
    );
  }
  return { text: content, finishReason };
}

/**
 * Reads an OpenAI-shaped SSE chat-completions stream to its end.
 *
 * Follows the SSE framing rules the stream actually uses: `data:` fields may or may not carry a
 * leading space, several `data:` lines before a blank line join into one event, `event:`/`id:`/
 * `retry:` fields and `:` comment keep-alives are ignored, and CRLF or LF line endings both work.
 * A network chunk may split a line or a multi-byte UTF-8 character; the line buffer and streaming
 * `TextDecoder` keep that transparent.
 *
 * Accumulates `choices[0].delta.content` strings, remembers the last `finish_reason`, and ignores
 * events that carry no output (role-only deltas, empty deltas, usage-only chunks). Progress is
 * reported for non-empty content or reasoning deltas (`reasoning_content`, `reasoning`, or
 * `<think>`-bearing content), since a reasoning model streaming private tokens is alive even before
 * its visible answer starts; only `content` is accumulated into the final text.
 *
 * @param stream - Raw response body bytes of an `text/event-stream` response.
 * @param onProgress - Called once per event that carries non-empty content or reasoning text.
 * @returns Accumulated assistant text and finish reason.
 * @throws Error when a data event is malformed or the stream carries no content.
 */
export async function parseStructuredChatStream(
  stream: ReadableStream<Uint8Array>,
  onProgress?: () => void
): Promise<StructuredChatReply> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let finishReason: string | undefined;
  let finished = false;
  let dataLines: string[] = [];

  const flushEvent = (): void => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n').trim();
    dataLines = [];
    if (!payload) return;
    if (payload === SSE_DONE) {
      finished = true;
      return;
    }

    let chunk: unknown;
    try {
      chunk = JSON.parse(payload);
    } catch {
      throw new Error('Custom API stream sent a malformed chunk.');
    }

    const choice = (chunk as {
      choices?: Array<{
        delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
        finish_reason?: unknown;
      }>;
    } | null)?.choices?.[0];
    if (!choice) return;
    if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (!delta) return;

    let progressed = false;
    if (typeof delta.content === 'string' && delta.content.length > 0) {
      text += delta.content;
      progressed = true;
    }
    const hasReasoning = [delta.reasoning_content, delta.reasoning].some(
      (value) => typeof value === 'string' && value.length > 0
    );
    if (hasReasoning) progressed = true;
    if (progressed) onProgress?.();
  };

  const handleLine = (rawLine: string): void => {
    const withoutCr = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const line = withoutCr.charCodeAt(0) === 0xfeff ? withoutCr.slice(1) : withoutCr;
    if (line === '') {
      flushEvent();
      return;
    }
    if (line.startsWith(':')) return;
    if (!line.startsWith(SSE_DATA_PREFIX)) return;
    const value = line.slice(SSE_DATA_PREFIX.length);
    dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
  };

  const nextLineBreak = (input: string, atEof: boolean): { index: number; length: number } | null => {
    const lf = input.indexOf('\n');
    const cr = input.indexOf('\r');
    let index: number;
    if (lf === -1 && cr === -1) return null;
    if (lf === -1) index = cr;
    else if (cr === -1) index = lf;
    else index = Math.min(lf, cr);
    if (input[index] === '\r') {
      // A trailing CR may be the first half of a CRLF split across chunks; wait for more bytes.
      if (index === input.length - 1 && !atEof) return null;
      return { index, length: input[index + 1] === '\n' ? 2 : 1 };
    }
    return { index, length: 1 };
  };

  const drainLines = (atEof: boolean): void => {
    let lineBreak = nextLineBreak(buffer, atEof);
    while (lineBreak !== null && !finished) {
      const line = buffer.slice(0, lineBreak.index);
      buffer = buffer.slice(lineBreak.index + lineBreak.length);
      handleLine(line);
      lineBreak = nextLineBreak(buffer, atEof);
    }
  };

  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      drainLines(false);
    }
    if (!finished) {
      buffer += decoder.decode();
      drainLines(true);
      if (!finished) {
        if (buffer.length > 0) handleLine(buffer);
        flushEvent();
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The stream is already closed or errored; releasing the lock is all that remains.
    }
    reader.releaseLock();
  }

  if (!text.trim()) {
    throw new Error(
      `Custom API response did not contain message content (finish_reason: ${finishReason ?? 'unknown'}).`
    );
  }
  return { text, finishReason: finishReason ?? 'unknown' };
}

/**
 * Clips an upstream error body down to a log-safe, single-line detail string.
 *
 * @param response - Failed HTTP response.
 * @returns Clipped upstream message, or the status text when the body is unusable.
 */
async function readErrorDetail(response: Response): Promise<string> {
  let raw = '';
  try {
    raw = await response.text();
  } catch {
    return response.statusText || `HTTP ${response.status}`;
  }
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: unknown } };
    const message = parsed?.error?.message;
    if (typeof message === 'string' && message.trim()) return message.trim().slice(0, ERROR_DETAIL_CLIP_CHARS);
  } catch {
    // Body was not JSON; fall through to the raw text.
  }
  const detail = raw.trim().replace(/\s+/g, ' ').slice(0, ERROR_DETAIL_CLIP_CHARS);
  return detail || response.statusText || `HTTP ${response.status}`;
}

/**
 * Sends one chat-completions request that carries the resolved `response_format`.
 *
 * Streams by default and parses the SSE reply. When the endpoint rejects streaming with HTTP
 * 400/404/422/501 it raises `StreamingUnsupportedError` so the caller can retry once without
 * streaming; a 200 whose content type is not `text/event-stream` is treated as a normal
 * non-streaming JSON completion (the endpoint ignored `stream: true`). With `stream: false` it
 * parses the plain JSON completion directly.
 *
 * @param request - Fully resolved request parts.
 * @returns Assistant completion text plus finish reason.
 * @throws StreamingUnsupportedError when the endpoint rejects streaming with a rejection status.
 * @throws StructuredOutputUnsupportedError on HTTP 400 of a non-streaming request so the caller can degrade the tier.
 * @throws Error on malformed payloads, network failures, and all other HTTP statuses.
 */
export async function requestStructuredChatCompletion(request: StructuredChatRequest): Promise<StructuredChatReply> {
  const streaming = request.stream !== false;
  const body = buildStructuredChatBody(request);
  const response = await fetch(`${request.root}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${request.apiKey}`,
      'HTTP-Referer': 'https://kites.ai',
      'X-Title': 'Kites Manga Translator',
    },
    body: JSON.stringify(body),
    signal: request.signal,
  });

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    if (streaming && isStreamingRejectionStatus(response.status)) {
      throw new StreamingUnsupportedError(response.status, detail);
    }
    if (response.status === 400) {
      throw new StructuredOutputUnsupportedError(detail);
    }
    throw new CustomApiHttpError(response.status, detail);
  }

  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!streaming || !contentType.includes('text/event-stream')) {
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error('Custom API response was not valid JSON.');
    }
    return parseStructuredChatReply(payload);
  }

  if (!response.body) {
    throw new Error('Custom API stream response had no body.');
  }
  return parseStructuredChatStream(response.body, request.onProgress);
}
