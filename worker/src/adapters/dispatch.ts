/**
 * Shared provider adapter dispatch.
 *
 * Owns the route-type switch so the live waterfall, the streamed waterfall and the credential
 * health probe cannot drift. Secret resolution stays here; verdict policy stays with the caller.
 */

import type { Env, OpenAIChatRequest } from '../types';
import type { ProviderRouteConfig } from '../config/providers';
import { executeGemini, streamGemini } from './gemini';
import { executeOpenAICompatible, streamOpenAICompatible, type AdapterExecutionResult } from './openai-compatible';
import { executeWorkersAI, streamWorkersAI } from './workers-ai';
import type { AdapterStreamResult } from './streaming';

/**
 * Resolves the API key named by a route, preserving the live waterfall's empty-string
 * behavior when the binding is absent (the adapter then reports the auth failure).
 *
 * @param route - Target provider route.
 * @param env - Worker environment bindings.
 * @returns The configured secret or an empty string.
 */
function resolveApiKey(route: ProviderRouteConfig, env: Env): string {
  return (route.apiKeyEnvVar ? env[route.apiKeyEnvVar] : '') || '';
}

/**
 * Dispatches a canonical request to the adapter for a route's protocol.
 *
 * @param route - Target provider route.
 * @param request - Canonical OpenAI-shaped chat request.
 * @param env - Worker environment bindings.
 * @param timeoutMs - Maximum allowed duration for the upstream call.
 * @param signal - Optional caller abort signal (client disconnect or attempt cancel).
 * @returns Adapter result with status, parsed response or safe error text.
 */
export async function dispatchAdapter(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  env: Env,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<AdapterExecutionResult> {
  switch (route.type) {
    case 'openai-compatible':
      return executeOpenAICompatible(route, request, resolveApiKey(route, env), timeoutMs, signal);
    case 'workers-ai':
      return executeWorkersAI(route, request, env.AI, timeoutMs, signal);
    case 'gemini':
      return executeGemini(route, request, resolveApiKey(route, env), timeoutMs, signal);
    default: {
      const unreachable: never = route.type;
      throw new Error(`Unhandled provider route type: ${String(unreachable)}`);
    }
  }
}

/**
 * Starts a streamed attempt through the adapter for a route's protocol.
 *
 * @param route - Target provider route.
 * @param request - Canonical OpenAI-shaped chat request (stream flag is forced true upstream).
 * @param env - Worker environment bindings.
 * @param signal - Attempt abort signal owned by the waterfall watchdog.
 * @param leaseTimeoutMs - Attempt ceiling used by Workers AI for its in-flight lease grace.
 * @returns Stream handle or classified failure.
 */
export async function dispatchStreamingAdapter(
  route: ProviderRouteConfig,
  request: OpenAIChatRequest,
  env: Env,
  signal: AbortSignal,
  leaseTimeoutMs?: number
): Promise<AdapterStreamResult> {
  switch (route.type) {
    case 'openai-compatible':
      return streamOpenAICompatible(route, request, resolveApiKey(route, env), signal);
    case 'workers-ai':
      return streamWorkersAI(route, request, env.AI, signal, leaseTimeoutMs);
    case 'gemini':
      return streamGemini(route, request, resolveApiKey(route, env), signal);
    default: {
      const unreachable: never = route.type;
      throw new Error(`Unhandled provider route type: ${String(unreachable)}`);
    }
  }
}
