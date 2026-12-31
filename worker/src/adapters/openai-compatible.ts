/**
 * Generic OpenAI-Compatible Adapter
 *
 * Used for Groq, OpenRouter, Typhoon, and standard OpenAI-compatible endpoints.
 * Enforces route-specific structured output formatting, Groq reasoning controls,
 * OpenRouter strict feature-routing flags, 64KB response body bounds, and explicit refusal checks.
 */

import { ProviderRouteConfig } from '../config/providers';
import { OpenAIChatRequest, OpenAIChatResponse } from '../types';
import { createJsonSchemaResponseFormat, MAX_POOL_OUTPUT_TOKENS } from '../../../src/shared/translation/poolContract';
import { readSseEvents } from '../../../src/shared/translation/sse';
import { resolveOutputPlan } from './outputMode';
import {
  readUpstreamBody,
  MAX_UPSTREAM_RESPONSE_BYTES,
  UpstreamBodyTooLargeError,
  UpstreamBodyInvalidUtf8Error,
} from './responseBody';
import { classifyHttpFailure } from './httpStatus';
import {
  MAX_UPSTREAM_STREAM_BYTES,
  chunkFromOpenAICompletion,
  iterateChunks,
  normalizeOpenAIStreamPayload,
  streamFailureFromAdapterResult,
  type AdapterStreamChunk,
  type AdapterStreamResult,
} from './streaming';
import type { UpstreamErrorClass } from '../routing/errorTaxonomy';

export { parseRetryAfter } from './httpStatus';

const MAX_RESPONSE_BYTES = MAX_UPSTREAM_RESPONSE_BYTES; // 64 KB response body guard

/** Fixed message for every terminal safety refusal; provider text stays server-side. */
export const TERMINAL_SAFETY_REFUSAL_MESSAGE = 'Generation refused by safety policy';

export interface AdapterExecutionResult {
  success: boolean;
  statusCode: number;
  data?: OpenAIChatResponse;
  error?: string;
  /** Allowlisted scope of the upstream error; raw provider text never leaves the adapter. */
  errorClass?: UpstreamErrorClass;
  retryAfterSeconds?: number;
  isTerminalRefusal?: boolean;
  /** The route's own concurrency cap rejected this attempt; not a provider-health signal. */
  isCapacityReject?: boolean;
}

/**
 * Builds the outbound payload for an OpenAI-compatible endpoint respecting provider capabilities
 * and route-specific reasoning controls.
 *
 * @param route - Target provider route configuration.
 * @param request - Inbound translation chat request.
 * @param stream - True to request an SSE stream, false for a single JSON completion.
 * @returns JSON-serializable request payload object.
 */
function buildRequestBody(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  stream = false
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: route.modelName,
    messages: request.messages,
    temperature: request.temperature ?? 0.1,
    max_tokens: request.max_tokens ?? MAX_POOL_OUTPUT_TOKENS,
    stream,
  };

  // Structured output formatting derives from one shared capability plan.
  const outputPlan = resolveOutputPlan(route, request);
  if (outputPlan.kind === 'json-schema') {
    payload.response_format = createJsonSchemaResponseFormat(outputPlan.schema);
  } else if (outputPlan.kind === 'json-object') {
    payload.response_format = { type: 'json_object' };
  }

  // Provider-specific parameters come from the catalog, never from the route id.
  const options = route.requestOptions;
  if (options?.includeReasoning !== undefined) payload.include_reasoning = options.includeReasoning;
  if (options?.reasoningEffort) payload.reasoning_effort = options.reasoningEffort;
  if (options?.reasoningFormat) payload.reasoning_format = options.reasoningFormat;
  if (options?.requireParameters) payload.provider = { require_parameters: true };

  return payload;
}

/**
 * Checks a parsed OpenAI-shaped completion for an explicit refusal or content filter.
 *
 * Shared by the non-streaming path and the 200-JSON response of a streamed request.
 *
 * @param data - Parsed completion payload.
 * @returns Successful result, or a terminal refusal result.
 */
export function parseOpenAICompletionPayload(data: OpenAIChatResponse): AdapterExecutionResult {
  const choice = data?.choices?.[0];
  const refusal = (choice?.message as any)?.refusal;
  if (refusal || choice?.finish_reason === 'content_filter') {
    return {
      success: false,
      statusCode: 400,
      isTerminalRefusal: true,
      error: TERMINAL_SAFETY_REFUSAL_MESSAGE,
    };
  }
  return { success: true, statusCode: 200, data };
}

/**
 * Parses a bounded 200 JSON completion returned for a streamed request (the endpoint ignored
 * `stream: true`) and wraps it as one normalized content chunk.
 *
 * @param response - 2xx JSON response.
 * @param route - Target provider route.
 * @param signal - Attempt abort signal.
 * @returns One-chunk stream or a classified failure.
 */
async function parseJsonCompletionResponse(
  response: Response,
  route: ProviderRouteConfig,
  signal: AbortSignal
): Promise<AdapterStreamResult> {
  let responseText: string;
  try {
    responseText = await readUpstreamBody(response, MAX_RESPONSE_BYTES);
  } catch (err) {
    if (err instanceof UpstreamBodyTooLargeError) {
      return {
        kind: 'failure',
        statusCode: 502,
        error: `Response from ${route.name} exceeded maximum body guard (${MAX_RESPONSE_BYTES} bytes)`,
      };
    }
    if (err instanceof UpstreamBodyInvalidUtf8Error) {
      return {
        kind: 'failure',
        statusCode: 502,
        error: `Provider ${route.name} returned an invalid JSON body`,
        errorClass: 'unknown',
      };
    }
    if (signal.aborted || (err as { name?: string } | null)?.name === 'AbortError') {
      if (signal.aborted) throw err;
      return { kind: 'failure', statusCode: 408, error: 'Provider request aborted' };
    }
    return { kind: 'failure', statusCode: 500, error: 'Provider connection error' };
  }

  let data: OpenAIChatResponse;
  try {
    data = JSON.parse(responseText) as OpenAIChatResponse;
  } catch {
    return {
      kind: 'failure',
      statusCode: 502,
      error: `Provider ${route.name} returned an invalid JSON body`,
      errorClass: 'unknown',
    };
  }
  if (!data || !Array.isArray(data.choices) || data.choices.length === 0) {
    return {
      kind: 'failure',
      statusCode: 502,
      error: `Provider ${route.name} returned an invalid JSON body`,
      errorClass: 'unknown',
    };
  }
  const parsed = parseOpenAICompletionPayload(data);
  if (!parsed.success || !parsed.data) return streamFailureFromAdapterResult(parsed);
  return { kind: 'stream', chunks: iterateChunks([chunkFromOpenAICompletion(parsed.data)]) };
}

/**
 * Reads an OpenAI-compatible SSE body into normalized chunks.
 *
 * `[DONE]` ends the stream cleanly. EOF without `[DONE]` is accepted only when a finish_reason
 * arrived; a stream that closes after partial content throws so the waterfall treats it as a
 * mid-stream failure.
 *
 * @param body - Raw SSE response bytes.
 * @param route - Target provider route (for sanitized error text).
 * @param signal - Attempt abort signal.
 * @returns Normalized stream chunks.
 */
async function* parseOpenAICompatibleStream(
  body: ReadableStream<Uint8Array>,
  route: ProviderRouteConfig,
  signal: AbortSignal
): AsyncGenerator<AdapterStreamChunk> {
  let sawDone = false;
  let finishReason: string | undefined;
  let sawOutput = false;

  for await (const event of readSseEvents(body, {
    maxBytes: MAX_UPSTREAM_STREAM_BYTES,
    signal,
  })) {
    const payload = event.data.trim();
    if (!payload) continue;
    if (event.event === 'error') {
      throw new Error(`Provider ${route.name} stream sent an error event`);
    }
    if (payload === '[DONE]') {
      sawDone = true;
      break;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error(`Provider ${route.name} stream sent a malformed chunk`);
    }
    if (parsed && typeof parsed === 'object' && 'error' in parsed) {
      throw new Error(`Provider ${route.name} stream sent an error event`);
    }

    const chunk = normalizeOpenAIStreamPayload(parsed);
    if (!chunk) continue;
    if (chunk.finishReason) finishReason = chunk.finishReason;
    if (chunk.content || chunk.reasoning) sawOutput = true;
    yield chunk;
  }

  if (!sawDone && finishReason === undefined) {
    throw new Error(`Provider ${route.name} stream closed before completion`);
  }
  if (!sawOutput && finishReason === undefined) {
    throw new Error(`Provider ${route.name} stream ended without content`);
  }
}

/**
 * Execute a chat completion request against any OpenAI-compatible HTTP endpoint.
 *
 * @param route - Provider route configuration containing baseUrl, modelName, and customHeaders.
 * @param request - OpenAI-compatible chat completion request payload.
 * @param apiKey - Upstream API authentication bearer token.
 * @param timeoutMs - Maximum allowed duration for the HTTP call in milliseconds before aborting.
 * @param externalSignal - Optional caller abort signal (client disconnect or attempt cancel).
 * @returns AdapterExecutionResult containing success status, HTTP status, and parsed response or error.
 */
export async function executeOpenAICompatible(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  apiKey: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<AdapterExecutionResult> {
  const endpoint = `${route.baseUrl?.replace(/\/+$/, '')}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
    ...(route.customHeaders || {}),
  };

  const body = JSON.stringify(buildRequestBody(route, request));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal,
    });

    if (!response.ok) {
      const failure = await classifyHttpFailure(response, `Provider ${route.name}`);
      return {
        success: false,
        statusCode: failure.statusCode,
        error: failure.error,
        errorClass: failure.errorClass,
        retryAfterSeconds: failure.retryAfterSeconds,
      };
    }

    let responseText: string;
    try {
      responseText = await readUpstreamBody(response, MAX_RESPONSE_BYTES);
    } catch (err) {
      if (err instanceof UpstreamBodyTooLargeError) {
        return {
          success: false,
          statusCode: 502,
          error: `Response from ${route.name} exceeded maximum body guard (${MAX_RESPONSE_BYTES} bytes)`,
        };
      }
      if (err instanceof UpstreamBodyInvalidUtf8Error) {
        return {
          success: false,
          statusCode: 502,
          error: `Provider ${route.name} returned an invalid JSON body`,
          errorClass: 'unknown',
        };
      }
      if (controller.signal.aborted || (err as { name?: string } | null)?.name === 'AbortError') {
        return {
          success: false,
          statusCode: 408,
          error: `Timeout after ${timeoutMs}ms`,
        };
      }
      throw err;
    }

    let data: OpenAIChatResponse;
    try {
      data = JSON.parse(responseText) as OpenAIChatResponse;
    } catch {
      return {
        success: false,
        statusCode: 502,
        error: `Provider ${route.name} returned an invalid JSON body`,
        errorClass: 'unknown',
      };
    }

    return parseOpenAICompletionPayload(data);
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError' || controller.signal.aborted;
    return {
      success: false,
      statusCode: isTimeout ? 408 : 500,
      error: isTimeout ? `Timeout after ${timeoutMs}ms` : 'Provider connection error',
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Starts a streamed chat completion against any OpenAI-compatible HTTP endpoint.
 *
 * A provider that rejects streaming (400/404/422/501) returns `isStreamRejected` so the caller
 * can retry once non-streaming; a 200 JSON body is accepted as a one-chunk completion; a 2xx SSE
 * body is parsed lazily so the waterfall can commit on the first content or reasoning chunk.
 *
 * @param route - Provider route configuration.
 * @param request - Canonical chat request (stream flag is forced true upstream).
 * @param apiKey - Upstream API bearer token.
 * @param signal - Attempt abort signal owned by the waterfall watchdog.
 * @returns Stream handle or classified failure.
 */
export async function streamOpenAICompatible(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  apiKey: string,
  signal: AbortSignal
): Promise<AdapterStreamResult> {
  const endpoint = `${route.baseUrl?.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
    ...(route.customHeaders || {}),
  };
  const body = JSON.stringify(buildRequestBody(route, request, true));

  let response: Response;
  try {
    response = await fetch(endpoint, { method: 'POST', headers, body, signal });
  } catch (err: any) {
    if (signal.aborted) throw err;
    if (err?.name === 'AbortError') {
      return { kind: 'failure', statusCode: 408, error: 'Provider request aborted' };
    }
    return { kind: 'failure', statusCode: 500, error: 'Provider connection error' };
  }

  if (!response.ok) {
    const failure = await classifyHttpFailure(response, `Provider ${route.name}`);
    return { kind: 'failure', ...failure };
  }

  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.includes('text/event-stream')) {
    return parseJsonCompletionResponse(response, route, signal);
  }
  if (!response.body) {
    return {
      kind: 'failure',
      statusCode: 502,
      error: `Provider ${route.name} returned an empty stream body`,
      errorClass: 'unknown',
    };
  }
  return { kind: 'stream', chunks: parseOpenAICompatibleStream(response.body, route, signal) };
}
