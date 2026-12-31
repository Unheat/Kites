/**
 * poolContract.ts
 *
 * Shared protocol contract constants and response format types for community translation pool.
 * Platform-independent: no Chrome or DOM dependencies.
 */

/**
 * Maximum allowed cumulative characters summed across all messages (system, user, SOURCE, and glossary)
 * in a single community translation pool request.
 * Client batch splitters ensure that the total sum of `message.content.length` across all request messages <= 2048.
 */
export const MAX_POOL_MESSAGE_CHARS = 2048;

/**
 * Maximum allowed serialized request body size in bytes (32 KB) as defined by the community
 * translation pool local contract budget.
 */
export const MAX_POOL_REQUEST_BYTES = 32768;

/**
 * Maximum completion tokens the translation answer itself may need.
 *
 * A batch carries at most {@link MAX_POOL_MESSAGE_CHARS} characters of source text, so a faithful
 * keyed-JSON translation of it never needs more than this. `maxTokensForBatch` clamps its estimate
 * here. This is the *answer* budget: it deliberately excludes private reasoning, which is granted
 * separately by {@link REASONING_OUTPUT_HEADROOM} so that thinking cannot eat the translation.
 */
export const MAX_POOL_ANSWER_TOKENS = 1024;

/**
 * Private-reasoning allowance added on top of the answer budget for models that think.
 *
 * Reasoning tokens are charged to the same `max_tokens` box as the answer on every
 * OpenAI-compatible endpoint, so a thinking model given only {@link MAX_POOL_ANSWER_TOKENS} can
 * spend it all before emitting anything and return an empty or truncated object. Routes that
 * declare `thinking: true` in the catalog therefore get this much room on top. Unused room is
 * free: providers bill generated tokens, not the ceiling.
 */
export const REASONING_OUTPUT_HEADROOM = 2048;

/**
 * Hard ceiling on completion tokens for any pool request, reasoning included.
 *
 * This is the security bound, not an estimate: the worker request validator rejects anything above
 * it, and every adapter falls back to it when a request omits `max_tokens`. A caller that bypasses
 * the extension and hits the Worker directly can therefore buy at most this much, instead of the
 * upstream model's full 16K (or 128K context) allowance.
 */
export const MAX_POOL_OUTPUT_TOKENS = MAX_POOL_ANSWER_TOKENS + REASONING_OUTPUT_HEADROOM;

/**
 * Resolves the completion-token budget to request for one route.
 *
 * @param answerTokens - Answer budget the caller asked for; `undefined` or non-finite uses the default.
 * @param thinking - Whether the target route can spend completion tokens on private reasoning.
 * @returns Budget clamped to the answer ceiling, plus reasoning headroom, never above the hard cap.
 */
export function outputBudgetForRoute(answerTokens: number | undefined, thinking: boolean | undefined): number {
  const requested = answerTokens !== undefined && Number.isFinite(answerTokens) ? answerTokens : MAX_POOL_ANSWER_TOKENS;
  const answer = Math.max(0, Math.min(requested, MAX_POOL_ANSWER_TOKENS));
  const withReasoning = thinking ? answer + REASONING_OUTPUT_HEADROOM : answer;
  return Math.min(withReasoning, MAX_POOL_OUTPUT_TOKENS);
}

/**
 * Client-side ceiling for one streamed community pool request, in milliseconds.
 *
 * The client timer starts when the request is sent, so it also covers network travel and the
 * Worker's sign-in check. The Worker's waterfall and stream ceiling are smaller on purpose: the
 * server must answer before the client aborts, or the caller gets a network error instead of a
 * clean JSON error payload or an SSE error event.
 */
export const POOL_CLIENT_TIMEOUT_MS = 120_000;

/**
 * Client-side first-chunk window, in milliseconds.
 *
 * Equals the Worker's 95 s stream waterfall plus the 5 s response buffer, so the Worker's clean
 * error arrives before the client aborts.
 */
export const POOL_CLIENT_FIRST_CHUNK_MS = 100_000;

/**
 * Client-side idle window between two progress chunks, in milliseconds.
 *
 * Sits above the Worker's 30 s stream idle window plus the same 5 s buffer.
 */
export const POOL_CLIENT_IDLE_MS = 35_000;

/**
 * Legacy client abort timeout used when retrying once against an older Worker that rejects
 * `stream: true` (HTTP 400 `stream_not_supported` / `invalid_stream`).
 */
export const POOL_LEGACY_CLIENT_TIMEOUT_MS = 30_000;

/**
 * Part of the client timeout that is reserved for the Worker's response, in milliseconds.
 *
 * Covers the Google sign-in check (its own limit is 5 s) plus request and response travel.
 */
export const POOL_CLIENT_RESPONSE_BUFFER_MS = 5_000;

/**
 * Waterfall deadline granted to clients that announce no timeout, in milliseconds.
 *
 * Released clients up to v1.5.7 abort at 15 s, so 12.5 s keeps the clean error answer ahead of
 * that abort. Legacy non-streaming requests also use this deadline.
 */
export const POOL_WATERFALL_LEGACY_MS = 12_500;

/**
 * Largest waterfall deadline the Worker grants any client, in milliseconds.
 *
 * Equals the current client timeout minus the response buffer. Streamed requests cap their
 * first-chunk waterfall lower, at {@link POOL_STREAM_WATERFALL_MS}.
 */
export const POOL_WATERFALL_MAX_MS = POOL_CLIENT_TIMEOUT_MS - POOL_CLIENT_RESPONSE_BUFFER_MS;

/** Smallest client timeout a request may announce, in milliseconds. */
export const POOL_CLIENT_TIMEOUT_MIN_MS = 10_000;

/** Largest client timeout a request may announce, in milliseconds. */
export const POOL_CLIENT_TIMEOUT_MAX_MS = 120_000;

/**
 * Streamed Worker waterfall deadline across all routes for a first chunk, in milliseconds.
 *
 * The worst first-chunk path is the 90 s non-streaming fallback plus the 5 s response buffer.
 */
export const POOL_STREAM_WATERFALL_MS = 95_000;

/** Per-attempt first-chunk window for one streamed provider call, in milliseconds. */
export const POOL_STREAM_FIRST_CHUNK_MS = 60_000;

/** Per-attempt idle window between streamed progress chunks, in milliseconds. */
export const POOL_STREAM_IDLE_MS = 30_000;

/**
 * Per-attempt stream ceiling, in milliseconds.
 *
 * Equals the client ceiling minus the 5 s response buffer, so a committed stream still finishes
 * before the client aborts.
 */
export const POOL_STREAM_CEILING_MS = POOL_CLIENT_TIMEOUT_MS - POOL_CLIENT_RESPONSE_BUFFER_MS;

/** Fixed timeout for the one non-streaming retry after a provider rejects streaming. */
export const POOL_STREAM_FALLBACK_TIMEOUT_MS = 90_000;

/**
 * Resolves the legacy non-streaming Worker waterfall deadline from the client's announced abort
 * timeout.
 *
 * A missing value means a released client that aborts at 15 s, so the legacy 12.5 s deadline
 * applies. An announced value keeps the response buffer free, clamped to the Worker's bounds.
 *
 * @param clientTimeoutMs - Client abort timeout in milliseconds, or undefined when not announced.
 * @returns Waterfall deadline in milliseconds, clamped to [POOL_WATERFALL_LEGACY_MS, POOL_WATERFALL_MAX_MS].
 */
export function resolveWaterfallBudgetMs(clientTimeoutMs: number | undefined): number {
  if (clientTimeoutMs === undefined || Number.isNaN(clientTimeoutMs)) return POOL_WATERFALL_LEGACY_MS;
  const usable = clientTimeoutMs - POOL_CLIENT_RESPONSE_BUFFER_MS;
  return Math.min(Math.max(usable, POOL_WATERFALL_LEGACY_MS), POOL_WATERFALL_MAX_MS);
}

/**
 * Resolves the streamed Worker waterfall deadline from the client's announced abort timeout.
 *
 * Capped at the 95 s first-chunk waterfall and at the client budget minus the 5 s response
 * buffer. A missing timeout keeps the legacy 12.5 s deadline; an announced shorter budget is not
 * raised back to 12.5 s, so the Worker still answers before the client aborts.
 *
 * @param clientTimeoutMs - Client abort timeout in milliseconds, or undefined when not announced.
 * @returns Stream waterfall deadline in milliseconds.
 */
export function resolveStreamWaterfallBudgetMs(clientTimeoutMs: number | undefined): number {
  if (clientTimeoutMs === undefined || Number.isNaN(clientTimeoutMs)) {
    return POOL_WATERFALL_LEGACY_MS;
  }
  const usable = clientTimeoutMs - POOL_CLIENT_RESPONSE_BUFFER_MS;
  return Math.min(Math.max(usable, 0), POOL_STREAM_WATERFALL_MS);
}

/**
 * Standard JSON schema response format matching OpenAI and Cloudflare Worker structured outputs.
 */
export interface JsonSchemaResponseFormat {
  type: 'json_schema';
  json_schema: {
    name: string;
    strict?: boolean;
    schema: Record<string, unknown>;
  };
}

/**
 * Creates a standard response_format payload with json_schema for structured output endpoints.
 *
 * @param schema - Strict JSON schema object defining the expected keyed structure.
 * @param name - Identifier for the schema (defaults to 'translation_response').
 * @returns Structured response_format object ready for OpenAI/Cloudflare request bodies.
 */
export function createJsonSchemaResponseFormat(
  schema: Record<string, unknown>,
  name = 'translation_response'
): JsonSchemaResponseFormat {
  return {
    type: 'json_schema',
    json_schema: {
      name,
      strict: true,
      schema,
    },
  };
}
