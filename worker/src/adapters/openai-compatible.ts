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
import { resolveOutputPlan } from './outputMode';
import {
  readUpstreamBody,
  readUpstreamErrorBody,
  MAX_UPSTREAM_RESPONSE_BYTES,
  UpstreamBodyTooLargeError,
  UpstreamBodyInvalidUtf8Error,
} from './responseBody';
import { classifyUpstreamError, type UpstreamErrorClass } from '../routing/errorTaxonomy';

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
 * Parses HTTP Retry-After header supporting both delta-seconds (e.g. "120")
 * and RFC 2822 / RFC 7231 HTTP-date formats.
 *
 * @param header - Raw header string from HTTP response.
 * @returns Cooldown duration in integer seconds, or undefined if absent/unparseable.
 */
export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;

  const seconds = parseInt(trimmed, 10);
  if (!isNaN(seconds) && /^\d+$/.test(trimmed)) {
    return seconds > 0 ? seconds : undefined;
  }

  const dateParsed = Date.parse(trimmed);
  if (!isNaN(dateParsed)) {
    const diffSec = Math.ceil((dateParsed - Date.now()) / 1000);
    return diffSec > 0 ? diffSec : undefined;
  }

  return undefined;
}

/**
 * Builds the outbound payload for an OpenAI-compatible endpoint respecting provider capabilities
 * and route-specific reasoning controls.
 *
 * @param route - Target provider route configuration.
 * @param request - Inbound translation chat request.
 * @returns JSON-serializable request payload object.
 */
function buildRequestBody(route: ProviderRouteConfig, request: OpenAIChatRequest): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: route.modelName,
    messages: request.messages,
    temperature: request.temperature ?? 0.1,
    max_tokens: request.max_tokens ?? MAX_POOL_OUTPUT_TOKENS,
    stream: false,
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
 * Execute a chat completion request against any OpenAI-compatible HTTP endpoint.
 *
 * @param route - Provider route configuration containing baseUrl, modelName, and customHeaders.
 * @param request - OpenAI-compatible chat completion request payload.
 * @param apiKey - Upstream API authentication bearer token.
 * @param timeoutMs - Maximum allowed duration for the HTTP call in milliseconds before aborting.
 * @returns AdapterExecutionResult containing success status, HTTP status, and parsed response or error.
 */
export async function executeOpenAICompatible(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  apiKey: string,
  timeoutMs: number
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

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal,
    });

    if (!response.ok) {
      const retryAfterSeconds = parseRetryAfter(response.headers.get('Retry-After'));
      // Read a bounded body only to classify the failure; the provider text is discarded here.
      const classification = classifyUpstreamError(await readUpstreamErrorBody(response));
      return {
        success: false,
        statusCode: response.status,
        error: `Provider ${route.name} returned HTTP status ${response.status}`,
        errorClass: classification.errorClass,
        retryAfterSeconds: retryAfterSeconds ?? classification.retryAfterSeconds,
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
    const choice = data?.choices?.[0];

    // Detect explicit refusal property or content_filter finish reason
    const refusal = (choice?.message as any)?.refusal;
    if (refusal || choice?.finish_reason === 'content_filter') {
      return {
        success: false,
        statusCode: 400,
        isTerminalRefusal: true,
        error: TERMINAL_SAFETY_REFUSAL_MESSAGE,
      };
    }

    return {
      success: true,
      statusCode: 200,
      data,
    };
  } catch (err: any) {
    const isTimeout = err?.name === 'AbortError' || controller.signal.aborted;
    return {
      success: false,
      statusCode: isTimeout ? 408 : 500,
      error: isTimeout ? `Timeout after ${timeoutMs}ms` : 'Provider connection error',
    };
  } finally {
    clearTimeout(timer);
  }
}
