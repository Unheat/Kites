/**
 * HTTP Route Handlers for Cloudflare Gateway
 *
 * Implements:
 * - GET /health : Unauthenticated health probe
 * - GET /v1/quota : Read-only user quota lookup
 * - POST /v1/chat/completions : Translation request routing through SharedPoolDO
 */

import type { SharedPoolDO } from '../durable/SharedPoolDO';
import { Env, OpenAIChatRequest } from '../types';
import { readBoundedJsonBody } from '../security/body-parser';
import { validateChatCompletionRequest } from '../security/request-validator';
import { sanitizeClientError } from '../security/errors';
import {
  resolveStreamWaterfallBudgetMs,
  resolveWaterfallBudgetMs,
} from '../../../src/shared/translation/poolContract';
import { authenticateProtectedRequest } from './auth-guard';
import { buildMetadataHeaders, errorResponse, jsonResponse } from './response';

/**
 * Handle GET /health probe.
 */
export async function handleHealth(
  _request: Request,
  _env: Env,
  cors: Record<string, string>,
  requestId: string
): Promise<Response> {
  return jsonResponse(
    { status: 'ok', time: new Date().toISOString() },
    200,
    { ...cors, 'X-Request-Id': requestId }
  );
}

/**
 * Handle GET /v1/quota check.
 */
export async function handleQuota(
  request: Request,
  env: Env,
  cors: Record<string, string>,
  requestId: string,
  clientIp: string
): Promise<Response> {
  const authResult = await authenticateProtectedRequest(request, env, clientIp, cors, requestId);
  if ('response' in authResult) {
    return authResult.response;
  }

  const poolId = env.SHARED_POOL.idFromName('global-kites-pool');
  const poolStub = env.SHARED_POOL.get(poolId) as unknown as SharedPoolDO;

  try {
    const quota = authResult.quotaPolicy
      ? await poolStub.getQuota(authResult.userHash, authResult.quotaPolicy)
      : await poolStub.getQuota(authResult.userHash);
    const headers: Record<string, string> = {
      ...cors,
      'Cache-Control': 'no-store',
      'X-Request-Id': requestId,
      'X-RateLimit-Limit': String(quota.limit),
      'X-RateLimit-Remaining': String(quota.remaining),
      'X-RateLimit-Reset': String(quota.resetsAt),
    };
    return jsonResponse(quota, 200, headers);
  } catch (err: unknown) {
    console.error(JSON.stringify({
      event: 'internal_error',
      requestId,
      code: 'quota_query_failed',
      error: err instanceof Error ? err.message : String(err),
    }));
    return errorResponse(
      'Failed querying quota from translation pool',
      500,
      'quota_query_failed',
      'api_error',
      { ...cors, 'X-Request-Id': requestId }
    );
  }
}

/**
 * Handle POST /v1/chat/completions translation request.
 */
export async function handleCompletions(
  request: Request,
  env: Env,
  cors: Record<string, string>,
  requestId: string,
  clientIp: string
): Promise<Response> {
  const authResult = await authenticateProtectedRequest(request, env, clientIp, cors, requestId);
  if ('response' in authResult) {
    return authResult.response;
  }

  // 1. Read bounded body stream
  let rawBody: unknown;
  try {
    rawBody = await readBoundedJsonBody(request);
  } catch (err: unknown) {
    const sanitized = sanitizeClientError(err);
    return jsonResponse(sanitized.body, sanitized.status, { ...cors, 'X-Request-Id': requestId });
  }

  // 2. Validate and sanitize OpenAI chat request
  let sanitizedRequest: OpenAIChatRequest;
  try {
    sanitizedRequest = validateChatCompletionRequest(rawBody);
  } catch (err: unknown) {
    const sanitized = sanitizeClientError(err);
    return jsonResponse(sanitized.body, sanitized.status, { ...cors, 'X-Request-Id': requestId });
  }

  // 3. Forward to Durable Object translation pool via typed RPC
  const poolId = env.SHARED_POOL.idFromName('global-kites-pool');
  const poolStub = env.SHARED_POOL.get(poolId) as unknown as SharedPoolDO;

  // 4. Size the provider waterfall from the client's announced timeout (legacy 12.5 s when absent)
  const streaming = sanitizedRequest.stream === true;
  const waterfallBudgetMs = streaming
    ? resolveStreamWaterfallBudgetMs(sanitizedRequest.client_timeout_ms)
    : resolveWaterfallBudgetMs(sanitizedRequest.client_timeout_ms);

  if (streaming) {
    if (request.signal.aborted) {
      return errorResponse(
        'Client closed request',
        499,
        'client_closed',
        'invalid_request_error',
        { ...cors, 'X-Request-Id': requestId }
      );
    }
    const onClientAbort = () => {
      void poolStub.cancelStreamingTranslation(requestId).catch(() => {});
    };
    request.signal.addEventListener('abort', onClientAbort, { once: true });
    let handedOff = false;
    try {
      const doResponse = authResult.quotaPolicy
        ? await poolStub.handleStreamingTranslation(
            authResult.userHash,
            sanitizedRequest,
            requestId,
            waterfallBudgetMs,
            authResult.quotaPolicy
          )
        : await poolStub.handleStreamingTranslation(
            authResult.userHash,
            sanitizedRequest,
            requestId,
            waterfallBudgetMs
          );
      const headers = new Headers(doResponse.headers);
      for (const [name, value] of Object.entries(cors)) headers.set(name, value);
      headers.set('X-Request-Id', requestId);
      if (!doResponse.body) {
        return new Response(null, { status: doResponse.status, headers });
      }
      handedOff = true;
      const reader = doResponse.body.getReader();
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        request.signal.removeEventListener('abort', onClientAbort);
      };
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              cleanup();
              controller.close();
              return;
            }
            controller.enqueue(value);
          } catch (err) {
            cleanup();
            await reader.cancel(err).catch(() => {});
            void poolStub.cancelStreamingTranslation(requestId).catch(() => {});
            controller.error(err);
          }
        },
        async cancel(reason) {
          cleanup();
          await reader.cancel(reason).catch(() => {});
          await poolStub.cancelStreamingTranslation(requestId).catch(() => {});
        },
      });
      return new Response(body, { status: doResponse.status, headers });
    } catch (err: unknown) {
      console.error(JSON.stringify({
        event: 'internal_error',
        requestId,
        code: 'internal_error',
        error: err instanceof Error ? err.message : String(err),
      }));
      return errorResponse(
        'Internal translation pool error occurred',
        500,
        'internal_error',
        'api_error',
        { ...cors, 'X-Request-Id': requestId }
      );
    } finally {
      if (!handedOff) request.signal.removeEventListener('abort', onClientAbort);
    }
  }

  try {
    const result = authResult.quotaPolicy
      ? await poolStub.handleTranslation(
          authResult.userHash,
          sanitizedRequest,
          requestId,
          waterfallBudgetMs,
          authResult.quotaPolicy
        )
      : await poolStub.handleTranslation(
          authResult.userHash,
          sanitizedRequest,
          requestId,
          waterfallBudgetMs
        );
    const headers = buildMetadataHeaders(result, requestId, cors);
    return jsonResponse(result.body, result.status, headers);
  } catch (err: unknown) {
    console.error(JSON.stringify({
      event: 'internal_error',
      requestId,
      code: 'internal_error',
      error: err instanceof Error ? err.message : String(err),
    }));
    return errorResponse(
      'Internal translation pool error occurred',
      500,
      'internal_error',
      'api_error',
      { ...cors, 'X-Request-Id': requestId }
    );
  }
}
