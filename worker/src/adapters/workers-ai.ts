/**
 * Cloudflare Workers AI Native Binding Adapter
 *
 * Invokes the route's Workers AI model (currently @cf/ibm-granite/granite-4.0-h-micro) via env.AI.
 * Guarantees in-flight concurrency lease retention across timeout races to prevent unbounded background overlap.
 * Compliant with ES2022 (no findLast), validates string responses, and forwards temperature.
 *
 * Streaming calls `env.AI.run(model, { ...options, stream: true })`, which returns a ReadableStream
 * of raw SSE. Both the legacy `{"response": "..."}` shape and the OpenAI-compatible
 * `choices[].delta` shape are parsed; usage-only trailers are preserved.
 */

import { ProviderRouteConfig } from '../config/providers';
import { MAX_POOL_OUTPUT_TOKENS } from '../../../src/shared/translation/poolContract';
import { readSseEvents } from '../../../src/shared/translation/sse';
import { OpenAIChatRequest, OpenAIChatResponse } from '../types';
import {
  AdapterExecutionResult,
  TERMINAL_SAFETY_REFUSAL_MESSAGE,
} from './openai-compatible';
import { resolveOutputPlan } from './outputMode';
import { classifyUpstreamError, type UpstreamErrorClass } from '../routing/errorTaxonomy';
import {
  MAX_UPSTREAM_STREAM_BYTES,
  chunkFromOpenAICompletion,
  iterateChunks,
  normalizeOpenAIStreamPayload,
  normalizeUsage,
  streamFailureFromAdapterResult,
  type AdapterStreamChunk,
  type AdapterStreamResult,
} from './streaming';

/** Maximum concurrent background Workers AI executions permitted simultaneously */
const MAX_CONCURRENT_WORKERS_AI = 2;

/**
 * Hard ceiling on how long a timed-out Workers AI job may hold its concurrency lease after the
 * caller already received a 408. The binding can outlive the response, but it must not pin the
 * emergency route forever if it never settles.
 */
const WORKERS_AI_LEASE_GRACE_MS = 10_000;

/** Default lease ceiling when the streaming caller does not pass its attempt ceiling. */
const DEFAULT_STREAM_LEASE_TIMEOUT_MS = 120_000;

/** Module-level active in-flight execution counter */
let activeWorkersAiInFlight = 0;

/**
 * Returns current count of in-flight Workers AI requests (including background-settling promises).
 *
 * @returns Number of active executions.
 */
export function getActiveWorkersAiInFlight(): number {
  return activeWorkersAiInFlight;
}

/**
 * Resets in-flight count for isolated testing.
 */
export function resetWorkersAiInFlightForTesting(): void {
  activeWorkersAiInFlight = 0;
}

/**
 * Finds content of the last user message in backwards-compatible ES2022 manner.
 *
 * @param messages - Array of chat messages.
 * @returns Content string of last user turn or empty string.
 */
function getLastUserMessageContent(messages: readonly { role: string; content: string }[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      return messages[i].content || '';
    }
  }
  return '';
}

/**
 * Builds the Workers AI binding options shared by the non-streaming and streaming paths.
 *
 * @param route - Target provider route.
 * @param request - Canonical chat request.
 * @returns Binding options object.
 */
function buildRunOptions(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest
): Record<string, unknown> {
  // Note: Historical m2m100 dedicated translation model is retired; all modern Workers AI
  // models use standard conversational messages format.
  const runOptions: Record<string, unknown> = {
    messages: request.messages,
    max_tokens: request.max_tokens ?? MAX_POOL_OUTPUT_TOKENS,
    temperature: request.temperature ?? 0.1,
  };

  const outputPlan = resolveOutputPlan(route, request);
  if (outputPlan.kind === 'json-schema') {
    // WORKAROUND NOTE: Workers AI answered HTTP 500 to a probing request that carries
    // `response_format.type = 'json_schema'` in BOTH shapes tried on the retired
    // @cf/meta/llama-3.2-1b-instruct: this bare `json_schema: <schema>` form and OpenAI's
    // `{name, strict, schema}` envelope. `json_object` worked there. Schema behaviour on
    // @cf/ibm-granite/granite-4.0-h-micro is unverified. No route may declare the json-schema
    // capability for Cloudflare Workers AI until a shape is verified against the live binding.
    runOptions.response_format = {
      type: 'json_schema',
      json_schema: outputPlan.schema,
    };
  } else if (outputPlan.kind === 'json-object') {
    runOptions.response_format = { type: 'json_object' };
  }
  return runOptions;
}

/**
 * Normalizes a non-streaming Workers AI result envelope into the canonical chat response.
 *
 * @param route - Target provider route.
 * @param request - Canonical chat request (for fallback token estimates).
 * @param aiResult - Value resolved by `env.AI.run`.
 * @returns Adapter result with a synthetic OpenAI chat completion or sanitized failure.
 */
function normalizeWorkersAiCompletion(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  aiResult: any
): AdapterExecutionResult {
  const userMsg = getLastUserMessageContent(request.messages);

  // Two live envelopes: legacy models answered `{response: string | object, usage}`; the current
  // Workers AI chat models (verified 2026-11-29 on granite-4.0-h-micro) answer an
  // OpenAI-compatible chat.completion with `choices[0].message.content`. Accept both, because
  // Cloudflare swapped the shape without a version boundary.
  const legacyResponse = aiResult?.response;
  const chatChoice = aiResult?.choices?.[0];
  const finishReason = chatChoice?.finish_reason ?? aiResult?.finish_reason ?? 'stop';

  // Match the HTTP adapters: an explicit refusal is a terminal policy outcome, not a 502
  // truncation that should penalize the route's health. Checked before content because a
  // filtered completion legitimately carries null content.
  const refusal = (chatChoice?.message as { refusal?: unknown } | undefined)?.refusal;
  if ((typeof refusal === 'string' && refusal.trim() !== '') || finishReason === 'content_filter') {
    return {
      success: false,
      statusCode: 400,
      isTerminalRefusal: true,
      error: TERMINAL_SAFETY_REFUSAL_MESSAGE,
    };
  }

  let contentString: string;
  if (typeof legacyResponse === 'string') {
    contentString = legacyResponse;
  } else if (legacyResponse !== null && typeof legacyResponse === 'object') {
    contentString = JSON.stringify(legacyResponse);
  } else if (typeof chatChoice?.message?.content === 'string') {
    contentString = chatChoice.message.content;
  } else {
    return {
      success: false,
      statusCode: 502,
      error: 'Workers AI returned non-string and non-object response payload',
    };
  }

  const promptTokens = aiResult?.usage?.prompt_tokens ?? Math.max(1, Math.ceil(userMsg.length / 4));
  const completionTokens = aiResult?.usage?.completion_tokens ?? Math.max(1, Math.ceil(contentString.length / 4));

  const syntheticResponse: OpenAIChatResponse = {
    id: `cf-ai-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: route.modelName,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: contentString,
        },
        finish_reason: finishReason,
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };

  return { success: true, statusCode: 200, data: syntheticResponse };
}

/**
 * Maps a thrown Workers AI binding error to a sanitized status and allowlisted error class.
 *
 * @param err - Error rejected by the binding.
 * @param timeoutMs - Timeout that was in force, used for the timeout message.
 * @returns Failure fields shared by non-streaming and streaming paths.
 */
function classifyBindingError(
  err: any,
  timeoutMs: number
): { statusCode: number; errorClass: UpstreamErrorClass; error: string; isTimeout: boolean } {
  const isTimeout = err?.name === 'AbortError';
  const errorClass = isTimeout
    ? 'unknown'
    : classifyUpstreamError(String(err?.message ?? '')).errorClass;
  // The binding reports billing/rate-limit problems as rejected promises, not HTTP responses.
  // Give the class an HTTP status the shared cooldown policy understands instead of burying a
  // daily or burst limit in the 5xx ladder.
  const statusCode = isTimeout
    ? 408
    : errorClass === 'account'
      ? 402
      : errorClass === 'burst' || errorClass === 'minute' || errorClass === 'daily'
        ? 429
        : 500;
  return {
    statusCode,
    errorClass,
    error: isTimeout
      ? `Workers AI timeout after ${timeoutMs}ms`
      : `Workers AI execution failure${err?.message ? `: ${String(err.message).slice(0, 200)}` : ''}`,
    isTimeout,
  };
}

/**
 * Execute a translation or text generation request against Cloudflare Workers AI binding.
 *
 * @param route - Provider route configuration containing the Workers AI model name.
 * @param request - OpenAI-compatible chat request.
 * @param aiBinding - Cloudflare Workers AI binding instance (env.AI).
 * @param timeoutMs - Maximum allowed duration before returning a timeout error.
 * @param externalSignal - Optional caller abort signal (client disconnect or attempt cancel).
 * @returns AdapterExecutionResult containing success status, status code, and parsed response or error.
 */
export async function executeWorkersAI(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  aiBinding: any,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<AdapterExecutionResult> {
  if (!aiBinding) {
    return {
      success: false,
      statusCode: 500,
      error: 'Cloudflare Workers AI binding (env.AI) is not configured',
    };
  }

  // Concurrency cap: catalog value wins, module constant is the fallback.
  const maxInflight = route.maxInflight ?? MAX_CONCURRENT_WORKERS_AI;
  if (activeWorkersAiInFlight >= maxInflight) {
    return {
      success: false,
      statusCode: 429,
      error: `Workers AI concurrent execution capacity reached (${activeWorkersAiInFlight}/${maxInflight})`,
      isCapacityReject: true,
      retryAfterSeconds: 2,
    };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let externalAbortHandler: (() => void) | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    const rejectAbort = (message: string) => {
      const err = new Error(message);
      err.name = 'AbortError';
      reject(err);
    };
    timer = setTimeout(() => rejectAbort(`Workers AI timeout after ${timeoutMs}ms`), timeoutMs);
    if (externalSignal) {
      externalAbortHandler = () => {
        if (timer) clearTimeout(timer);
        rejectAbort('Workers AI request aborted');
      };
      if (externalSignal.aborted) externalAbortHandler();
      else externalSignal.addEventListener('abort', externalAbortHandler, { once: true });
    }
  });

  // Acquire in-flight lease
  activeWorkersAiInFlight++;

  // Release exactly once: the job settling or the timeout grace, whichever happens first.
  let leaseReleased = false;
  const releaseLease = () => {
    if (leaseReleased) return;
    leaseReleased = true;
    activeWorkersAiInFlight = Math.max(0, activeWorkersAiInFlight - 1);
  };
  const leaseTimer = setTimeout(releaseLease, timeoutMs + WORKERS_AI_LEASE_GRACE_MS);

  // Wrap underlying execution so lease is retained until it actually settles, even if race times out
  const underlyingRunPromise = (async () => {
    try {
      return await aiBinding.run(route.modelName, buildRunOptions(route, request));
    } finally {
      clearTimeout(leaseTimer);
      // Lease release happens when the actual worker task resolves or fails
      releaseLease();
    }
  })();

  try {
    const aiResult: any = await Promise.race([
      underlyingRunPromise,
      timeoutPromise,
    ]);
    return normalizeWorkersAiCompletion(route, request, aiResult);
  } catch (err: any) {
    const failure = classifyBindingError(err, timeoutMs);
    return {
      success: false,
      statusCode: failure.statusCode,
      errorClass: failure.errorClass,
      error: failure.error,
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal && externalAbortHandler) {
      externalSignal.removeEventListener('abort', externalAbortHandler);
    }
  }
}

/**
 * Reads a Workers AI SSE stream into normalized chunks.
 *
 * Supports both the legacy `{"response":"..."}` envelope and OpenAI-compatible
 * `choices[].delta` chunks; usage-only trailers are forwarded for quota accounting.
 *
 * @param stream - Raw SSE byte stream returned by env.AI.run.
 * @param signal - Attempt abort signal.
 * @param onDone - Called once when the stream ends, fails or is cancelled.
 * @returns Normalized stream chunks.
 */
async function* parseWorkersAIStream(
  stream: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onDone: () => void
): AsyncGenerator<AdapterStreamChunk> {
  let sawDone = false;
  let finishReason: string | undefined;
  let sawOutput = false;

  try {
    for await (const event of readSseEvents(stream, {
      maxBytes: MAX_UPSTREAM_STREAM_BYTES,
      signal,
    })) {
      const payload = event.data.trim();
      if (!payload) continue;
      if (event.event === 'error') {
        throw new Error('Workers AI stream sent an error event');
      }
      if (payload === '[DONE]') {
        sawDone = true;
        break;
      }

      let parsed: any;
      try {
        parsed = JSON.parse(payload);
      } catch {
        throw new Error('Workers AI stream sent a malformed chunk');
      }
      if (parsed && typeof parsed === 'object' && 'error' in parsed) {
        throw new Error('Workers AI stream sent an error event');
      }

      let chunk: AdapterStreamChunk | null = null;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.choices)) {
        chunk = normalizeOpenAIStreamPayload(parsed);
        if (typeof parsed.response === 'string' && parsed.response.length > 0) {
          chunk = { ...(chunk ?? {}), content: parsed.response };
        }
      } else if (parsed && typeof parsed === 'object' && typeof parsed.response === 'string') {
        const usage = normalizeUsage(parsed.usage);
        const finish = typeof parsed.finish_reason === 'string' && parsed.finish_reason.length > 0
          ? parsed.finish_reason
          : undefined;
        chunk = {
          ...(parsed.response.length > 0 ? { content: parsed.response } : {}),
          ...(finish ? { finishReason: finish } : {}),
          ...(usage ? { usage } : {}),
        };
      } else if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.response !== null &&
        typeof parsed.response === 'object'
      ) {
        chunk = { content: JSON.stringify(parsed.response) };
      } else {
        chunk = normalizeOpenAIStreamPayload(parsed);
      }

      if (!chunk) continue;
      if (chunk.finishReason) finishReason = chunk.finishReason;
      if (chunk.content || chunk.reasoning) sawOutput = true;
      yield chunk;
    }

    if (!sawDone && finishReason === undefined) {
      throw new Error('Workers AI stream closed before completion');
    }
    if (!sawOutput && finishReason === undefined) {
      throw new Error('Workers AI stream ended without content');
    }
  } finally {
    onDone();
  }
}

/**
 * Starts a streamed Workers AI call via `env.AI.run(model, { ...options, stream: true })`.
 *
 * Keeps the same concurrency cap and in-flight lease semantics as the non-streaming path; the
 * lease is held until the stream finishes, errors or is cancelled (with a grace ceiling so a
 * runaway job cannot pin the route forever). A binding that answers a plain object instead of a
 * stream is treated as a one-chunk completion.
 *
 * @param route - Target provider route.
 * @param request - Canonical chat request.
 * @param aiBinding - Cloudflare Workers AI binding (env.AI).
 * @param signal - Attempt abort signal owned by the waterfall watchdog.
 * @param leaseTimeoutMs - Attempt ceiling used to size the lease grace timer.
 * @returns Stream handle or classified failure.
 */
export async function streamWorkersAI(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  aiBinding: any,
  signal: AbortSignal,
  leaseTimeoutMs: number = DEFAULT_STREAM_LEASE_TIMEOUT_MS
): Promise<AdapterStreamResult> {
  if (!aiBinding) {
    return {
      kind: 'failure',
      statusCode: 500,
      error: 'Cloudflare Workers AI binding (env.AI) is not configured',
    };
  }

  const maxInflight = route.maxInflight ?? MAX_CONCURRENT_WORKERS_AI;
  if (activeWorkersAiInFlight >= maxInflight) {
    return {
      kind: 'failure',
      statusCode: 429,
      error: `Workers AI concurrent execution capacity reached (${activeWorkersAiInFlight}/${maxInflight})`,
      isCapacityReject: true,
      retryAfterSeconds: 2,
    };
  }

  activeWorkersAiInFlight++;
  let leaseReleased = false;
  let leaseTimer: ReturnType<typeof setTimeout> | undefined;
  const releaseLease = () => {
    if (leaseReleased) return;
    leaseReleased = true;
    if (leaseTimer) clearTimeout(leaseTimer);
    activeWorkersAiInFlight = Math.max(0, activeWorkersAiInFlight - 1);
  };
  leaseTimer = setTimeout(releaseLease, leaseTimeoutMs + WORKERS_AI_LEASE_GRACE_MS);

  let aiResult: any;
  let onAbort: (() => void) | undefined;
  try {
    if (signal.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    const abortPromise = new Promise<never>((_, reject) => {
      onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
    });
    aiResult = await Promise.race([
      aiBinding.run(route.modelName, {
        ...buildRunOptions(route, request),
        stream: true,
      }),
      abortPromise,
    ]);
  } catch (err: any) {
    releaseLease();
    if (signal.aborted) throw err;
    const failure = classifyBindingError(err, leaseTimeoutMs);
    const message = String(err?.message ?? '');
    const isStreamRejected =
      !failure.isTimeout &&
      /stream/i.test(message) &&
      /(not support|unsupported|invalid|unexpected|not available)/i.test(message);
    return {
      kind: 'failure',
      statusCode: failure.statusCode,
      errorClass: failure.errorClass,
      error: failure.error,
      ...(isStreamRejected ? { isStreamRejected: true } : {}),
    };
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }

  if (aiResult && typeof aiResult.getReader === 'function') {
    return {
      kind: 'stream',
      chunks: parseWorkersAIStream(aiResult as ReadableStream<Uint8Array>, signal, releaseLease),
    };
  }

  try {
    const normalized = normalizeWorkersAiCompletion(route, request, aiResult);
    if (!normalized.success || !normalized.data) {
      return streamFailureFromAdapterResult(normalized);
    }
    return {
      kind: 'stream',
      chunks: iterateChunks([chunkFromOpenAICompletion(normalized.data)]),
    };
  } finally {
    releaseLease();
  }
}
