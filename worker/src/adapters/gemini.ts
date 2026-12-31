/**
 * Google Gemini REST Adapter
 *
 * Invokes generativelanguage.googleapis.com using x-goog-api-key header and formats into OpenAI Chat Response.
 * Filters out thought/reasoning segments, detects promptFeedback and candidate finishReason safety refusals first,
 * fails closed on unknown or missing finishReason, bounds response body to 64KB, and sanitizes errors.
 *
 * Streaming uses `:streamGenerateContent?alt=sse`: thought parts count as progress only and never
 * as answer content; the final chunk carries the normalized finish reason and usage metadata.
 */

import { ProviderRouteConfig } from '../config/providers';
import { OpenAIChatRequest, OpenAIChatResponse } from '../types';
import { MAX_POOL_OUTPUT_TOKENS } from '../../../src/shared/translation/poolContract';
import { readSseEvents } from '../../../src/shared/translation/sse';
import { AdapterExecutionResult, TERMINAL_SAFETY_REFUSAL_MESSAGE } from './openai-compatible';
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
  iterateChunks,
  normalizeUsage,
  type AdapterStreamChunk,
  type AdapterStreamResult,
} from './streaming';

const MAX_RESPONSE_BYTES = MAX_UPSTREAM_RESPONSE_BYTES; // 64 KB maximum response body guard

/** Public Gemini API root used when a catalog route does not override `baseUrl`. */
const GEMINI_DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Normalizes Google Gemini candidate finishReason to standard OpenAI finish_reason.
 * Fails closed by returning null for missing or unknown finish reasons.
 *
 * @param geminiReason - Finish reason string from Gemini API.
 * @returns Standard finish reason or null if unrecognized.
 */
function normalizeFinishReason(geminiReason?: string): string | null {
  switch (geminiReason) {
    case 'STOP':
      return 'stop';
    case 'MAX_TOKENS':
      return 'length';
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
    case 'IMAGE_SAFETY':
      return 'content_filter';
    default:
      return null;
  }
}

/**
 * Builds the Gemini generateContent body shared by the non-streaming and streaming paths.
 *
 * @param route - Provider route configuration.
 * @param request - Canonical chat request.
 * @returns JSON-serializable Gemini request body.
 */
function buildGeminiRequestBody(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest
): Record<string, unknown> {
  const systemMsg = request.messages.find((m) => m.role === 'system');
  const nonSystemMsgs = request.messages.filter((m) => m.role !== 'system');

  const contents = nonSystemMsgs.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const generationConfig: Record<string, unknown> = {
    temperature: request.temperature ?? 0.1,
    maxOutputTokens: request.max_tokens ?? MAX_POOL_OUTPUT_TOKENS,
  };

  // One capability plan decides the JSON mode; exactly one schema field is sent.
  const outputPlan = resolveOutputPlan(route, request);
  if (outputPlan.kind !== 'none') {
    generationConfig.responseMimeType = 'application/json';
  }
  if (outputPlan.kind === 'json-schema') {
    generationConfig[route.schemaParam ?? 'responseJsonSchema'] = outputPlan.schema;
  }

  const bodyObj: Record<string, unknown> = {
    contents,
    generationConfig,
  };

  if (systemMsg) {
    bodyObj.systemInstruction = {
      parts: [{ text: systemMsg.content }],
    };
  }
  return bodyObj;
}

/**
 * Normalizes one Gemini response fragment (streamed or complete) into adapter stream chunks.
 *
 * Thought parts (`part.thought === true`) are progress only and never answer content. A
 * promptFeedback block reason becomes an explicit refusal chunk; an unrecognized finishReason
 * throws so the caller reports a sanitized provider failure.
 *
 * @param payload - Parsed Gemini GenerateContentResponse fragment.
 * @returns Normalized chunks for this fragment (may be empty).
 */
function normalizeGeminiStreamPayload(payload: any): AdapterStreamChunk[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];

  if (payload.promptFeedback?.blockReason) {
    return [{ refusal: true }];
  }

  const candidate = payload.candidates?.[0];
  const chunk: AdapterStreamChunk = {};
  let hasContent = false;

  if (candidate && typeof candidate === 'object') {
    const parts = candidate.content?.parts;
    if (Array.isArray(parts)) {
      let content = '';
      let reasoning = '';
      for (const part of parts) {
        if (!part || typeof part !== 'object') continue;
        if (typeof part.text !== 'string' || part.text.length === 0) continue;
        if (part.thought === true) reasoning += part.text;
        else content += part.text;
      }
      if (content.length > 0) {
        chunk.content = content;
        hasContent = true;
      }
      if (reasoning.length > 0) {
        chunk.reasoning = reasoning;
        hasContent = true;
      }
    }

    const rawFinish = candidate.finishReason;
    if (typeof rawFinish === 'string' && rawFinish.length > 0) {
      const normalized = normalizeFinishReason(rawFinish);
      if (!normalized) {
        throw new Error(`Gemini candidate returned unrecognized finishReason: ${rawFinish}`);
      }
      chunk.finishReason = normalized;
    }
  }

  const usage = normalizeUsage(
    payload.usageMetadata
      ? {
          prompt_tokens: payload.usageMetadata.promptTokenCount,
          completion_tokens: payload.usageMetadata.candidatesTokenCount,
          total_tokens: payload.usageMetadata.totalTokenCount,
        }
      : undefined
  );
  if (usage) chunk.usage = usage;

  if (
    hasContent ||
    chunk.finishReason !== undefined ||
    chunk.usage !== undefined ||
    chunk.refusal !== undefined
  ) {
    return [chunk];
  }
  return [];
}

/**
 * Reads a Gemini SSE stream into normalized chunks.
 *
 * @param body - Raw SSE response bytes.
 * @param signal - Attempt abort signal.
 * @returns Normalized stream chunks.
 */
async function* parseGeminiStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal
): AsyncGenerator<AdapterStreamChunk> {
  let sawDone = false;
  let sawFinish = false;

  for await (const event of readSseEvents(body, {
    maxBytes: MAX_UPSTREAM_STREAM_BYTES,
    signal,
  })) {
    const payload = event.data.trim();
    if (!payload) continue;
    if (event.event === 'error') {
      throw new Error('Gemini stream sent an error event');
    }
    if (payload === '[DONE]') {
      sawDone = true;
      break;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error('Gemini stream sent a malformed chunk');
    }
    if (parsed && typeof parsed === 'object' && 'error' in parsed) {
      throw new Error('Gemini stream sent an error event');
    }

    for (const chunk of normalizeGeminiStreamPayload(parsed)) {
      if (chunk.finishReason) sawFinish = true;
      yield chunk;
      if (chunk.refusal) return;
    }
  }

  if (!sawDone && !sawFinish) {
    throw new Error('Gemini stream closed before completion');
  }
}

/**
 * Parses a 200 JSON Gemini response returned for a streamed request (the endpoint ignored
 * `?alt=sse`) and wraps its fragments as normalized chunks.
 *
 * @param response - 2xx JSON response.
 * @param signal - Attempt abort signal.
 * @returns One-shot chunk stream or classified failure.
 */
async function parseGeminiJsonResponse(
  response: Response,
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
        error: `Gemini response exceeded maximum body guard (${MAX_RESPONSE_BYTES} bytes)`,
      };
    }
    if (err instanceof UpstreamBodyInvalidUtf8Error) {
      return {
        kind: 'failure',
        statusCode: 502,
        error: 'Gemini API returned an invalid JSON body',
        errorClass: 'unknown',
      };
    }
    if (signal.aborted || (err as { name?: string } | null)?.name === 'AbortError') {
      if (signal.aborted) throw err;
      return { kind: 'failure', statusCode: 408, error: 'Gemini request aborted' };
    }
    return { kind: 'failure', statusCode: 500, error: 'Gemini connection error' };
  }

  let data: unknown;
  try {
    data = JSON.parse(responseText);
  } catch {
    return {
      kind: 'failure',
      statusCode: 502,
      error: 'Gemini API returned an invalid JSON body',
      errorClass: 'unknown',
    };
  }

  const fragments = Array.isArray(data) ? data : [data];
  const chunks: AdapterStreamChunk[] = [];
  try {
    for (const fragment of fragments) {
      chunks.push(...normalizeGeminiStreamPayload(fragment));
    }
  } catch (err) {
    return {
      kind: 'failure',
      statusCode: 502,
      error: err instanceof Error ? err.message : 'Gemini API returned an invalid response',
      errorClass: 'unknown',
    };
  }
  if (chunks.length === 0) {
    return {
      kind: 'failure',
      statusCode: 502,
      error: 'Gemini returned empty candidate content parts',
      errorClass: 'unknown',
    };
  }
  return { kind: 'stream', chunks: iterateChunks(chunks) };
}

/**
 * Execute a chat completion request against Google Gemini's generateContent REST API.
 *
 * @param route - Provider route configuration containing the Gemini model name.
 * @param request - OpenAI-compatible chat completion request.
 * @param apiKey - Google Gemini API key passed via x-goog-api-key header.
 * @param timeoutMs - Maximum allowed duration for the HTTP call in milliseconds.
 * @param externalSignal - Optional caller abort signal (client disconnect or attempt cancel).
 * @returns AdapterExecutionResult containing success status, status code, and parsed response or error.
 */
export async function executeGemini(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  apiKey: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<AdapterExecutionResult> {
  const baseUrl = (route.baseUrl ?? GEMINI_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const endpoint = `${baseUrl}/models/${route.modelName}:generateContent`;

  const body = JSON.stringify(buildGeminiRequestBody(route, request));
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
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body,
      signal: controller.signal,
    });

    if (!response.ok) {
      const failure = await classifyHttpFailure(response, 'Gemini API');
      return {
        success: false,
        statusCode: failure.statusCode,
        error: failure.error,
        errorClass: failure.errorClass,
        retryAfterSeconds: failure.retryAfterSeconds,
      };
    }

    // Guard response body size before parsing
    let responseText: string;
    try {
      responseText = await readUpstreamBody(response, MAX_RESPONSE_BYTES);
    } catch (err) {
      if (err instanceof UpstreamBodyTooLargeError) {
        return {
          success: false,
          statusCode: 502,
          error: `Gemini response exceeded maximum body guard (${MAX_RESPONSE_BYTES} bytes)`,
        };
      }
      if (err instanceof UpstreamBodyInvalidUtf8Error) {
        return {
          success: false,
          statusCode: 502,
          error: 'Gemini API returned an invalid JSON body',
          errorClass: 'unknown',
        };
      }
      if (controller.signal.aborted || (err as { name?: string } | null)?.name === 'AbortError') {
        return {
          success: false,
          statusCode: 408,
          error: `Gemini timeout after ${timeoutMs}ms`,
        };
      }
      throw err;
    }

    let data: any;
    try {
      data = JSON.parse(responseText);
    } catch {
      return {
        success: false,
        statusCode: 502,
        error: 'Gemini API returned an invalid JSON body',
        errorClass: 'unknown',
      };
    }

    // 1. Detect promptFeedback safety block reason FIRST (terminal refusal)
    if (data?.promptFeedback?.blockReason) {
      return {
        success: false,
        statusCode: 400,
        isTerminalRefusal: true,
        error: TERMINAL_SAFETY_REFUSAL_MESSAGE,
      };
    }

    const candidate = data?.candidates?.[0];

    // 2. Detect candidate-level finishReason safety refusal FIRST
    const rawFinishReason = candidate?.finishReason;
    const normalizedFinish = normalizeFinishReason(rawFinishReason);

    if (normalizedFinish === 'content_filter') {
      return {
        success: false,
        statusCode: 400,
        isTerminalRefusal: true,
        error: TERMINAL_SAFETY_REFUSAL_MESSAGE,
      };
    }

    // Fail closed if finishReason is missing or unknown
    if (!normalizedFinish) {
      return {
        success: false,
        statusCode: 502,
        error: `Gemini candidate returned unrecognized finishReason: ${rawFinishReason || 'missing'}`,
      };
    }

    // 3. Extract and filter parts
    const candidateParts = candidate?.content?.parts || [];
    const nonThoughtParts = candidateParts.filter(
      (part: any) => !part.thought && typeof part.text === 'string'
    );
    const nonThoughtText = nonThoughtParts.map((part: any) => part.text).join('').trim();

    if (!nonThoughtText) {
      const hasThoughtOnly = candidateParts.some((part: any) => part.thought);
      return {
        success: false,
        statusCode: 502,
        error: hasThoughtOnly
          ? 'Gemini returned only thought reasoning parts with no final translation text'
          : 'Gemini returned empty candidate content parts',
      };
    }

    const promptTokens = data?.usageMetadata?.promptTokenCount ?? 0;
    const completionTokens = data?.usageMetadata?.candidatesTokenCount ?? 0;
    const totalTokens = data?.usageMetadata?.totalTokenCount ?? (promptTokens + completionTokens);

    const syntheticResponse: OpenAIChatResponse = {
      id: `gemini-${Date.now()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: route.modelName,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: nonThoughtText,
          },
          finish_reason: normalizedFinish,
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: totalTokens,
      },
    };

    return {
      success: true,
      statusCode: 200,
      data: syntheticResponse,
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError' || controller.signal.aborted;
    return {
      success: false,
      statusCode: isTimeout ? 408 : 500,
      error: isTimeout ? `Gemini timeout after ${timeoutMs}ms` : 'Gemini connection error',
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Starts a streamed Gemini generateContent call (`:streamGenerateContent?alt=sse`).
 *
 * Thought parts are progress only; only non-thought parts become content. A 200 JSON response
 * (endpoint ignored SSE) is accepted as a one-shot completion, and a rejection status is flagged
 * so the waterfall can retry once non-streaming.
 *
 * @param route - Provider route configuration.
 * @param request - Canonical chat request.
 * @param apiKey - Google Gemini API key.
 * @param signal - Attempt abort signal owned by the waterfall watchdog.
 * @returns Stream handle or classified failure.
 */
export async function streamGemini(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  apiKey: string,
  signal: AbortSignal
): Promise<AdapterStreamResult> {
  const baseUrl = (route.baseUrl ?? GEMINI_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const endpoint = `${baseUrl}/models/${route.modelName}:streamGenerateContent?alt=sse`;
  const body = JSON.stringify(buildGeminiRequestBody(route, request));

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body,
      signal,
    });
  } catch (err: any) {
    if (signal.aborted) throw err;
    if (err?.name === 'AbortError') {
      return { kind: 'failure', statusCode: 408, error: 'Gemini request aborted' };
    }
    return { kind: 'failure', statusCode: 500, error: 'Gemini connection error' };
  }

  if (!response.ok) {
    const failure = await classifyHttpFailure(response, 'Gemini API');
    return { kind: 'failure', ...failure };
  }

  const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
  if (!contentType.includes('text/event-stream')) {
    return parseGeminiJsonResponse(response, signal);
  }
  if (!response.body) {
    return {
      kind: 'failure',
      statusCode: 502,
      error: 'Gemini API returned an empty stream body',
      errorClass: 'unknown',
    };
  }
  return { kind: 'stream', chunks: parseGeminiStream(response.body, signal) };
}
