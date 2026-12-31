/**
 * Normalized streaming contract shared by every provider adapter.
 *
 * Upstream protocols differ (OpenAI-compatible SSE, Gemini SSE, Workers AI SSE) but the
 * Durable Object waterfall only needs three things from a stream: non-empty content deltas,
 * non-empty reasoning deltas (progress only, never returned to the keyed-JSON parser), and the
 * final finish reason plus usage when the provider reports it.
 */

import type { OpenAIChatResponse, OpenAIChatUsage } from '../types';

/** Byte ceiling for one streamed upstream response body, matching the non-streaming 64 KB guard. */
export const MAX_UPSTREAM_STREAM_BYTES = 64 * 1024;

/** One normalized event emitted by an adapter's stream. */
export interface AdapterStreamChunk {
  /** Non-empty answer text delta; only this accumulates into the final translation. */
  content?: string;
  /** Non-empty private reasoning delta; counts as progress and is forwarded for client keep-alive. */
  reasoning?: string;
  /** Provider finish reason, when this chunk carries one. */
  finishReason?: string;
  /** Provider usage totals, when this chunk carries them. */
  usage?: OpenAIChatUsage;
  /** Explicit safety refusal reported by the provider (e.g. a refusal delta). */
  refusal?: boolean;
}

/** A 2xx upstream stream ready to be consumed chunk by chunk. */
export interface AdapterStreamSuccess {
  kind: 'stream';
  chunks: AsyncIterable<AdapterStreamChunk>;
}

/** A pre-stream failure; no content was forwarded to the client. */
export interface AdapterStreamFailure {
  kind: 'failure';
  statusCode: number;
  error: string;
  errorClass?: string;
  retryAfterSeconds?: number;
  isTerminalRefusal?: boolean;
  isCapacityReject?: boolean;
  /** The provider rejected the streaming request itself (400/404/422/501). */
  isStreamRejected?: boolean;
}

/** Result of starting one streamed provider call. */
export type AdapterStreamResult = AdapterStreamSuccess | AdapterStreamFailure;

/**
 * Normalizes a provider usage object into the canonical OpenAI usage shape.
 *
 * @param raw - Provider usage object, when present.
 * @returns Normalized usage, or undefined when no numeric field is present.
 */
export function normalizeUsage(raw: unknown): OpenAIChatUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const usage = raw as Record<string, unknown>;
  const prompt = typeof usage.prompt_tokens === 'number' && Number.isFinite(usage.prompt_tokens)
    ? usage.prompt_tokens
    : undefined;
  const completion = typeof usage.completion_tokens === 'number' && Number.isFinite(usage.completion_tokens)
    ? usage.completion_tokens
    : undefined;
  const total = typeof usage.total_tokens === 'number' && Number.isFinite(usage.total_tokens)
    ? usage.total_tokens
    : undefined;
  if (prompt === undefined && completion === undefined && total === undefined) return undefined;
  const promptTokens = prompt ?? 0;
  const completionTokens = completion ?? 0;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: total ?? promptTokens + completionTokens,
  };
}

/**
 * Returns the first non-empty string among candidate delta fields.
 *
 * @param values - Candidate reasoning fields in preference order.
 * @returns The first non-empty string, or undefined.
 */
function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/**
 * Normalizes one OpenAI-shaped streaming chunk (`choices[].delta`, `finish_reason`, `usage`).
 *
 * Reasoning fields (`reasoning_content`, `reasoning`, `thought`) are progress signals and are
 * forwarded as `reasoning`; only `delta.content` becomes `content`. A `delta.refusal` string is
 * reported as an explicit refusal.
 *
 * @param payload - Parsed SSE JSON payload.
 * @returns Normalized chunk, or null when the payload carries no output, finish or usage.
 */
export function normalizeOpenAIStreamPayload(payload: unknown): AdapterStreamChunk | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const chunk = payload as {
    choices?: Array<{
      delta?: {
        content?: unknown;
        reasoning_content?: unknown;
        reasoning?: unknown;
        thought?: unknown;
        refusal?: unknown;
      };
      message?: { refusal?: unknown };
      finish_reason?: unknown;
    }>;
    usage?: unknown;
    finish_reason?: unknown;
  };

  const result: AdapterStreamChunk = {};
  const choice = chunk.choices?.[0];
  if (choice && typeof choice === 'object') {
    if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
      result.finishReason = choice.finish_reason;
    }
    const delta = choice.delta;
    if (delta && typeof delta === 'object') {
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        result.content = delta.content;
      }
      const reasoning = firstNonEmptyString(delta.reasoning_content, delta.reasoning, delta.thought);
      if (reasoning) result.reasoning = reasoning;
      const refusal = firstNonEmptyString(delta.refusal);
      if (refusal) result.refusal = true;
    }
  }
  if (typeof chunk.finish_reason === 'string' && chunk.finish_reason.length > 0) {
    result.finishReason = result.finishReason ?? chunk.finish_reason;
  }
  const usage = normalizeUsage(chunk.usage);
  if (usage) result.usage = usage;

  return result.content !== undefined ||
    result.reasoning !== undefined ||
    result.finishReason !== undefined ||
    result.usage !== undefined ||
    result.refusal !== undefined
    ? result
    : null;
}

/**
 * Converts a parsed non-streaming completion into the single content chunk the streamed
 * waterfall expects when a provider answers JSON to a `stream: true` request.
 *
 * @param data - Parsed OpenAI-shaped completion.
 * @returns One normalized chunk carrying content, finish reason and usage.
 */
export function chunkFromOpenAICompletion(data: OpenAIChatResponse): AdapterStreamChunk {
  const choice = data.choices?.[0];
  const content = choice?.message?.content;
  return {
    ...(typeof content === 'string' && content.length > 0 ? { content } : {}),
    ...(typeof choice?.finish_reason === 'string' && choice.finish_reason.length > 0
      ? { finishReason: choice.finish_reason }
      : {}),
    ...(data.usage ? { usage: data.usage } : {}),
  };
}

/**
 * Wraps precomputed chunks as a one-shot async iterable, used for non-SSE JSON responses.
 *
 * @param chunks - Chunks to yield in order.
 * @returns Async iterable over the chunks.
 */
export async function* iterateChunks(
  chunks: readonly AdapterStreamChunk[]
): AsyncGenerator<AdapterStreamChunk> {
  for (const chunk of chunks) yield chunk;
}

/**
 * Builds a failure result from a non-streaming adapter result.
 *
 * @param result - Adapter result that did not produce a completion.
 * @returns Stream failure carrying the same status and classification.
 */
export function streamFailureFromAdapterResult(result: {
  statusCode: number;
  error?: string;
  errorClass?: string;
  retryAfterSeconds?: number;
  isTerminalRefusal?: boolean;
  isCapacityReject?: boolean;
}): AdapterStreamFailure {
  return {
    kind: 'failure',
    statusCode: result.statusCode,
    error: result.error ?? `Provider returned HTTP status ${result.statusCode}`,
    ...(result.errorClass ? { errorClass: result.errorClass } : {}),
    ...(result.retryAfterSeconds !== undefined ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
    ...(result.isTerminalRefusal ? { isTerminalRefusal: true } : {}),
    ...(result.isCapacityReject ? { isCapacityReject: true } : {}),
  };
}
