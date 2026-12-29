/**
 * Cloudflare Workers AI Native Binding Adapter
 *
 * Invokes the route's Workers AI model (currently @cf/ibm-granite/granite-4.0-h-micro) via env.AI.
 * Guarantees in-flight concurrency lease retention across timeout races to prevent unbounded background overlap.
 * Compliant with ES2022 (no findLast), validates string responses, and forwards temperature.
 */

import { ProviderRouteConfig } from '../config/providers';
import { MAX_POOL_OUTPUT_TOKENS } from '../../../src/shared/translation/poolContract';
import { OpenAIChatRequest, OpenAIChatResponse } from '../types';
import { AdapterExecutionResult, TERMINAL_SAFETY_REFUSAL_MESSAGE } from './openai-compatible';
import { resolveOutputPlan } from './outputMode';
import { classifyUpstreamError } from '../routing/errorTaxonomy';

/** Maximum concurrent background Workers AI executions permitted simultaneously */
const MAX_CONCURRENT_WORKERS_AI = 2;

/**
 * Hard ceiling on how long a timed-out Workers AI job may hold its concurrency lease after the
 * caller already received a 408. The binding can outlive the response, but it must not pin the
 * emergency route forever if it never settles.
 */
const WORKERS_AI_LEASE_GRACE_MS = 10_000;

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
 * Execute a translation or text generation request against Cloudflare Workers AI binding.
 *
 * @param route - Provider route configuration containing the Workers AI model name.
 * @param request - OpenAI-compatible chat request.
 * @param aiBinding - Cloudflare Workers AI binding instance (env.AI).
 * @param timeoutMs - Maximum allowed duration before returning a timeout error.
 * @returns AdapterExecutionResult containing success status, status code, and parsed response or error.
 */
export async function executeWorkersAI(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  aiBinding: any,
  timeoutMs: number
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

  const userMsg = getLastUserMessageContent(request.messages);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Workers AI timeout after ${timeoutMs}ms`);
      err.name = 'AbortError';
      reject(err);
    }, timeoutMs);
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

      return await aiBinding.run(route.modelName, runOptions);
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

    return {
      success: true,
      statusCode: 200,
      data: syntheticResponse,
    };
  } catch (err: any) {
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
      success: false,
      statusCode,
      errorClass,
      // Keep the binding's own message: it separates a retired model (HTTP 410, error 5028) from
      // capacity, which a bare 500 cannot. Surfaces only in server-side logs and the health
      // handler's console.error, never in the HTTP report.
      error: isTimeout
        ? `Workers AI timeout after ${timeoutMs}ms`
        : `Workers AI execution failure${err?.message ? `: ${String(err.message).slice(0, 200)}` : ''}`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
