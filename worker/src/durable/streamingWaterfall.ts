/**
 * Streamed waterfall orchestration for the Cloud Shared Pool.
 *
 * Runs the same route ordering, circuit breaker, quota reservation and latency learning as the
 * legacy non-streaming path, but each provider attempt is a streamed call bounded by a first-chunk
 * window, an idle window and a stream ceiling. The response is committed on the first non-empty
 * content or reasoning chunk: before that, fast failures fall through to the next route; after it,
 * the route owns the response and a later failure closes the SSE stream with an error event.
 *
 * Quota is settled exactly once on success, abort or error: a completed stream commits with the
 * final chunk's usage (or the request estimate), while errors and client disconnects release the
 * reservation without consuming success quota.
 */

import {
  Env,
  OpenAIChatRequest,
  OpenAIChatUsage,
  ProviderAttemptLog,
  TranslationResult,
} from '../types';
import { PROVIDER_ROUTES, ProviderRouteConfig } from '../config/providers';
import { dispatchAdapter, dispatchStreamingAdapter } from '../adapters/dispatch';
import { TERMINAL_SAFETY_REFUSAL_MESSAGE } from '../adapters/openai-compatible';
import {
  chunkFromOpenAICompletion,
  iterateChunks,
  type AdapterStreamChunk,
  type AdapterStreamResult,
} from '../adapters/streaming';
import {
  DEFAULT_QUOTA_POLICY,
  QuotaAccountingService,
  type QuotaPolicy,
  type ReservationToken,
} from './quotaService';
import { DurableSqlStore } from './quotaStore';
import { CircuitBreakerService, type RouteAcquisition } from '../routing/circuitBreaker';
import { buildPoolSkipLog, resolvePoolFailure, type PoolSkipEvidence } from '../routing/poolFailure';
import { LatencyHealthTracker, MIN_TIMEOUT_MS } from '../routing/latencyHealth';
import { deriveExpectedKeys, ensureRequestResponseFormat } from '../routing/validation';
import type { UpstreamErrorClass } from '../routing/errorTaxonomy';
import { estimateTokenCount } from '../../../src/shared/translation/tokenEstimation';
import {
  POOL_CLIENT_RESPONSE_BUFFER_MS,
  POOL_CLIENT_TIMEOUT_MS,
  POOL_STREAM_CEILING_MS,
  POOL_STREAM_FALLBACK_TIMEOUT_MS,
  POOL_STREAM_FIRST_CHUNK_MS,
  POOL_STREAM_IDLE_MS,
  outputBudgetForRoute,
  resolveStreamWaterfallBudgetMs,
} from '../../../src/shared/translation/poolContract';
import { buildMetadataHeaders, jsonResponse } from '../http/response';
import { AttemptWatchdog, type AttemptTimeoutBound } from './attemptWatchdog';
import { encodeSseDelta, encodeSseError, encodeSseFinal } from './sseEncoding';

/** One route rejected before dispatch, retained for the whole-pool failure cause. */
interface SkippedRoute extends PoolSkipEvidence {
  routeId: string;
  reason?: string;
}

/** Dependencies the streamed waterfall shares with the Durable Object orchestrator. */
export interface StreamingPoolDeps {
  env: Env;
  quotaService: QuotaAccountingService;
  circuitBreaker: CircuitBreakerService;
  latencyTracker: LatencyHealthTracker;
  store: DurableSqlStore;
}

/** Inputs for one streamed pool translation. */
export interface StreamingTranslationInput {
  userHash: string;
  rawRequest: OpenAIChatRequest;
  requestId: string;
  /** Resolved stream waterfall deadline; defaults from the announced client timeout. */
  waterfallBudgetMs?: number;
  quotaPolicy?: QuotaPolicy;
}

/** Handle for one in-flight streamed translation. */
export interface StreamingTranslationHandle {
  /** Resolves at commit (SSE Response) or pre-commit failure (JSON Response). */
  response: Promise<Response>;
  /** Aborts upstream work and settles the reservation when the client disconnects early. */
  cancel: () => void;
}

/**
 * Starts one streamed translation and returns its response promise plus a cancellation hook.
 *
 * @param deps - Shared DO services and environment.
 * @param input - Validated request, user identity and budgets.
 * @param onDone - Called once when the stream ends, fails or is cancelled.
 * @returns Handle exposing the response promise and cancel hook.
 */
export function startStreamingTranslation(
  deps: StreamingPoolDeps,
  input: StreamingTranslationInput,
  onDone: () => void
): StreamingTranslationHandle {
  const { env, quotaService, circuitBreaker, latencyTracker, store } = deps;
  const { userHash, rawRequest, requestId: correlationId } = input;
  const policy = input.quotaPolicy ?? DEFAULT_QUOTA_POLICY;
  const encoder = new TextEncoder();
  const startedAt = Date.now();
  const clientBudgetMs = rawRequest.client_timeout_ms ?? POOL_CLIENT_TIMEOUT_MS;
  const clientCeilingDeadline =
    startedAt + clientBudgetMs - POOL_CLIENT_RESPONSE_BUFFER_MS;
  const waterfallBudgetMs =
    input.waterfallBudgetMs ?? resolveStreamWaterfallBudgetMs(rawRequest.client_timeout_ms);
  const waterfallDeadline = startedAt + waterfallBudgetMs;
  const completionId = `chatcmpl-${correlationId}`;
  const created = Math.floor(startedAt / 1000);

  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let streamClosed = false;
  let committed = false;
  let clientGone = false;
  let finished = false;
  let reservationSettled = false;
  let reservationToken: ReservationToken | null = null;
  let currentAbort: AbortController | null = null;
  let activeWatchdog: AttemptWatchdog | null = null;
  let resolveResponse!: (response: Response) => void;
  let responseResolved = false;

  const resolveOnce = (response: Response): void => {
    if (responseResolved) return;
    responseResolved = true;
    resolveResponse(response);
  };
  const responsePromise = new Promise<Response>((resolve) => {
    resolveResponse = resolve;
  });

  const writeRaw = (text: string): void => {
    if (streamClosed || clientGone || !streamController) return;
    try {
      streamController.enqueue(encoder.encode(text));
    } catch {
      streamClosed = true;
    }
  };
  const closeStream = (): void => {
    if (streamClosed) return;
    streamClosed = true;
    try {
      streamController?.close();
    } catch {
      // Stream already cancelled/errored by the remote reader.
    }
  };
  const settleRelease = (): void => {
    if (reservationSettled) return;
    reservationSettled = true;
    if (reservationToken) quotaService.releaseReservation(reservationToken);
  };
  const finish = (): void => {
    if (finished) return;
    finished = true;
    activeWatchdog?.stop();
    activeWatchdog = null;
    closeStream();
    // Deferred so a synchronous finish inside startStreamingTranslation runs after the caller
    // stores the handle in its active-stream map, leaving no stale entry behind.
    queueMicrotask(onDone);
  };
  const handleClientGone = (): void => {
    if (clientGone) return;
    clientGone = true;
    currentAbort?.abort();
    activeWatchdog?.stop();
    activeWatchdog = null;
    settleRelease();
    if (!committed) {
      resolveOnce(
        jsonResponse(
          {
            error: {
              message: 'Client closed request',
              type: 'invalid_request_error',
              code: 'client_closed',
            },
          },
          499,
          { 'Cache-Control': 'no-store' }
        )
      );
    }
    finish();
  };

  const sseStream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
    },
    cancel() {
      handleClientGone();
    },
  });

  const toJsonResponse = (result: TranslationResult): Response =>
    jsonResponse(result.body, result.status, buildMetadataHeaders(result, correlationId, {}));

  const run = async (): Promise<void> => {
    let expectedKeys: string[];
    try {
      expectedKeys = deriveExpectedKeys(rawRequest);
    } catch (err) {
      resolveOnce(
        toJsonResponse({
          status: 400,
          body: {
            error: {
              message: err instanceof Error ? err.message : 'Invalid request',
              type: 'invalid_request_error',
              code: 'invalid_source',
            },
          },
        })
      );
      finish();
      return;
    }

    const structuredRequest = ensureRequestResponseFormat(rawRequest, expectedKeys);
    const reservation = quotaService.reserveQuota(userHash, store, startedAt, policy);
    if (!reservation.allowed || !reservation.token) {
      resolveOnce(
        toJsonResponse({
          status: reservation.statusCode || 429,
          body: {
            error: {
              message: reservation.errorMessage || 'Quota exceeded',
              type: 'insufficient_quota',
              code: reservation.errorCode || 'quota_exhausted',
            },
          },
          quota: reservation.quota,
        })
      );
      finish();
      return;
    }
    reservationToken = reservation.token;

    const combinedPrompt = structuredRequest.messages.map((m) => m.content || '').join(' ');
    const promptTokens = estimateTokenCount(combinedPrompt);
    const estimatedTokens = Math.max(promptTokens * 2, 20);
    const orderedRoutes = latencyTracker.orderRoutes(PROVIDER_ROUTES);
    const attempts: ProviderAttemptLog[] = [];
    const skipped: SkippedRoute[] = [];
    let capacityRetryAt = 0;

    const logAttempt = (
      attemptIx: number,
      route: ProviderRouteConfig,
      statusCode: number,
      latencyMs: number,
      outcome?: string
    ): void => {
      console.log(
        JSON.stringify({
          event: 'attempt',
          requestId: correlationId,
          attemptIndex: attemptIx,
          routeId: route.id,
          model: route.modelName,
          status: statusCode,
          latencyMs,
          ...(outcome ? { outcome } : {}),
        })
      );
    };

    const logFinal = (
      success: boolean,
      route: ProviderRouteConfig | null,
      cause?: string
    ): void => {
      console.log(
        JSON.stringify({
          event: 'final',
          requestId: correlationId,
          success,
          ...(success && route
            ? { routeId: route.id, actualModel: route.modelName }
            : { attempts: attempts.length, skipped: skipped.length, cause }),
          latencyMs: Date.now() - startedAt,
        })
      );
    };

    type AttemptOutcome = 'continue' | 'stop';

    const runAttempt = async (
      route: ProviderRouteConfig,
      predispatch: RouteAcquisition,
      attemptIx: number,
      remainingBudget: number
    ): Promise<AttemptOutcome> => {
      const routeBudget = Math.min(
        latencyTracker.calculateTimeout(route, estimatedTokens, Date.now(), true),
        remainingBudget
      );
      const attemptStart = Date.now();
      const attemptRequest: OpenAIChatRequest = {
        ...structuredRequest,
        stream: true,
        max_tokens: outputBudgetForRoute(structuredRequest.max_tokens, route.thinking),
      };
      const firstChunkMs = Math.min(POOL_STREAM_FIRST_CHUNK_MS, routeBudget);
      const ceilingMs = Math.max(
        MIN_TIMEOUT_MS,
        Math.min(POOL_STREAM_CEILING_MS, clientCeilingDeadline - attemptStart)
      );
      const idleMs = Math.min(POOL_STREAM_IDLE_MS, ceilingMs);
      const identity = { id: completionId, created, model: route.modelName };

      let timeoutBound: AttemptTimeoutBound | null = null;
      let ttftMs = 0;
      let finishReason: string | undefined;
      let usage: OpenAIChatUsage | undefined;
      let accumulatedContent = '';
      let sawOutput = false;
      let attemptCommitted = false;
      let routeReleased = false;

      const releaseRoute = (): void => {
        if (routeReleased) return;
        routeReleased = true;
        circuitBreaker.releaseRoute(route.id);
      };

      const attemptAbort = new AbortController();
      currentAbort = attemptAbort;
      const watchdog = new AttemptWatchdog(firstChunkMs, idleMs, ceilingMs, (bound) => {
        timeoutBound = bound;
        attemptAbort.abort();
      });
      activeWatchdog = watchdog;
      watchdog.start();

      const recordFailure = (
        statusCode: number,
        errorClass?: UpstreamErrorClass,
        retryAfterSeconds?: number,
        errorType = 'upstream_error'
      ): void => {
        circuitBreaker.recordOutcome(
          route,
          false,
          statusCode,
          predispatch.generation,
          errorClass,
          retryAfterSeconds
        );
        attempts.push({
          routeId: route.id,
          model: route.modelName,
          statusCode,
          latencyMs: Date.now() - attemptStart,
          errorType,
        });
      };

      const recordCapacityReject = (retryAfterSeconds?: number): void => {
        circuitBreaker.refundAttempt(route);
        circuitBreaker.releaseHalfOpenProbe(route, predispatch.generation);
        const candidateRetryAt = Date.now() + Math.max(1, retryAfterSeconds ?? 2) * 1000;
        capacityRetryAt =
          capacityRetryAt === 0 ? candidateRetryAt : Math.min(capacityRetryAt, candidateRetryAt);
        attempts.push({
          routeId: route.id,
          model: route.modelName,
          statusCode: 429,
          latencyMs: Date.now() - attemptStart,
          errorType: 'capacity_reject',
        });
        console.log(
          JSON.stringify({
            event: 'capacity_reject',
            requestId: correlationId,
            attemptIndex: attemptIx,
            routeId: route.id,
            retryAfterSeconds: retryAfterSeconds ?? 2,
          })
        );
      };

      const finishTerminalRefusal = (committedAlready: boolean): AttemptOutcome => {
        const elapsed = Date.now() - attemptStart;
        circuitBreaker.recordSafetyRefusal(route, predispatch.generation);
        settleRelease();
        attempts.push({
          routeId: route.id,
          model: route.modelName,
          statusCode: 400,
          latencyMs: elapsed,
          errorType: 'safety_refusal',
        });
        if (committedAlready) {
          writeRaw(encodeSseError('content_filter', TERMINAL_SAFETY_REFUSAL_MESSAGE));
          logAttempt(attemptIx, route, 400, elapsed, 'safety_refusal');
          logFinal(false, route, 'safety_refusal');
          finish();
        } else {
          resolveOnce(
            toJsonResponse({
              status: 400,
              body: {
                error: {
                  message: TERMINAL_SAFETY_REFUSAL_MESSAGE,
                  type: 'invalid_request_error',
                  code: 'content_filter',
                },
              },
              quota: quotaService.getQuota(userHash, store, Date.now(), policy),
              providerMetadata: {
                routeId: route.id,
                model: route.modelName,
                attempts,
                totalAttempts: attempts.length,
              },
            })
          );
          logAttempt(attemptIx, route, 400, elapsed, 'safety_refusal');
          finish();
        }
        return 'stop';
      };

      const consumeChunks = async (
        chunks: AsyncIterable<AdapterStreamChunk>
      ): Promise<AttemptOutcome> => {
        let committedResponse: Response | null = null;
        const ensureCommitted = (): void => {
          if (attemptCommitted) return;
          attemptCommitted = true;
          committed = true;
          const streamHeaders = {
            ...buildMetadataHeaders(
              {
                status: 200,
                body: {},
                quota: reservation.quota,
                providerMetadata: {
                  routeId: route.id,
                  model: route.modelName,
                  actualModel: route.modelName,
                  attempts,
                  totalAttempts: attempts.length,
                },
              },
              correlationId,
              {}
            ),
            'Content-Type': 'text/event-stream; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
          };
          committedResponse = new Response(sseStream, { status: 200, headers: streamHeaders });
        };

        try {
          for await (const chunk of chunks) {
            if (clientGone) {
              settleRelease();
              finish();
              return 'stop';
            }
            if (chunk.refusal) {
              return finishTerminalRefusal(attemptCommitted);
            }
            if (chunk.reasoning || chunk.content) {
              if (!sawOutput) {
                sawOutput = true;
                ttftMs = Date.now() - attemptStart;
              }
              watchdog.progress();
              const firstCommit = !attemptCommitted;
              if (firstCommit) ensureCommitted();
              if (chunk.reasoning) {
                writeRaw(encodeSseDelta(identity, { reasoning_content: chunk.reasoning }));
              }
              if (chunk.content) {
                accumulatedContent += chunk.content;
                writeRaw(encodeSseDelta(identity, { content: chunk.content }));
              }
              if (firstCommit && committedResponse) resolveOnce(committedResponse);
            }
            if (typeof chunk.finishReason === 'string' && chunk.finishReason.length > 0) {
              finishReason = chunk.finishReason;
            }
            if (chunk.usage && (chunk.usage.total_tokens > 0 || usage === undefined)) {
              usage = chunk.usage;
            }
          }
        } catch {
          if (clientGone) {
            settleRelease();
            finish();
            return 'stop';
          }
          const elapsed = Date.now() - attemptStart;
          if (timeoutBound !== null) {
            if (attemptCommitted) {
              recordFailure(408, undefined, undefined, 'timeout');
              writeRaw(encodeSseError('timeout', 'Upstream model timed out'));
              settleRelease();
              logAttempt(attemptIx, route, 408, elapsed, `timeout:${timeoutBound}`);
              logFinal(false, route, 'timeout');
              finish();
              return 'stop';
            }
            latencyTracker.recordTimeout(route.id, estimatedTokens, elapsed);
            recordFailure(408, undefined, undefined, 'upstream_error');
            logAttempt(attemptIx, route, 408, elapsed, `timeout:${timeoutBound}`);
            return 'continue';
          }
          if (attemptCommitted) {
            recordFailure(502, undefined, undefined, 'upstream_error');
            writeRaw(encodeSseError('stream_error', 'Upstream model stream failed'));
            settleRelease();
            logAttempt(attemptIx, route, 502, elapsed, 'stream_error');
            logFinal(false, route, 'stream_error');
            finish();
            return 'stop';
          }
          recordFailure(502, undefined, undefined, 'upstream_error');
          logAttempt(attemptIx, route, 502, elapsed, 'stream_error');
          return 'continue';
        }

        if (clientGone) {
          settleRelease();
          finish();
          return 'stop';
        }
        const elapsed = Date.now() - attemptStart;

        if (!attemptCommitted) {
          if (finishReason === 'content_filter') return finishTerminalRefusal(false);
          const truncated = finishReason !== undefined && finishReason !== 'stop';
          recordFailure(
            502,
            undefined,
            undefined,
            truncated ? 'truncated_output' : 'invalid_keyed_json'
          );
          logAttempt(attemptIx, route, 502, elapsed, finishReason ?? 'empty_output');
          return 'continue';
        }

        if (finishReason === 'content_filter') return finishTerminalRefusal(true);
        if (finishReason !== undefined && finishReason !== 'stop') {
          recordFailure(502, undefined, undefined, 'truncated_output');
          writeRaw(encodeSseError('truncated_output', 'Upstream model truncated the translation'));
          settleRelease();
          logAttempt(attemptIx, route, 502, elapsed, finishReason);
          logFinal(false, route, 'truncated_output');
          finish();
          return 'stop';
        }
        if (accumulatedContent.trim() === '') {
          recordFailure(502, undefined, undefined, 'invalid_keyed_json');
          writeRaw(encodeSseError('empty_output', 'Upstream model returned no translation text'));
          settleRelease();
          logAttempt(attemptIx, route, 502, elapsed, finishReason ?? 'empty_output');
          logFinal(false, route, 'empty_output');
          finish();
          return 'stop';
        }

        const reportedTokens =
          usage?.total_tokens && usage.total_tokens > 0 ? usage.total_tokens : estimatedTokens;
        circuitBreaker.recordTokenUsage(route, reportedTokens);
        circuitBreaker.recordOutcome(route, true, 200, predispatch.generation);
        latencyTracker.recordSuccess(route.id, ttftMs, estimatedTokens, reportedTokens);
        quotaService.commitSuccess(reservationToken as ReservationToken, store);
        reservationSettled = true;
        attempts.push({
          routeId: route.id,
          model: route.modelName,
          statusCode: 200,
          latencyMs: elapsed,
        });
        writeRaw(encodeSseFinal(identity, finishReason ?? 'stop', usage));
        logAttempt(attemptIx, route, 200, elapsed, finishReason ?? 'stop');
        logFinal(true, route);
        finish();
        return 'stop';
      };

      try {
        let streamResult: AdapterStreamResult;
        try {
          streamResult = await dispatchStreamingAdapter(
            route,
            attemptRequest,
            env,
            attemptAbort.signal,
            ceilingMs
          );
        } catch {
          if (clientGone) {
            settleRelease();
            finish();
            return 'stop';
          }
          const elapsed = Date.now() - attemptStart;
          if (timeoutBound !== null) {
            latencyTracker.recordTimeout(route.id, estimatedTokens, elapsed);
            recordFailure(408, undefined, undefined, 'upstream_error');
            logAttempt(attemptIx, route, 408, elapsed, `timeout:${timeoutBound}`);
            return 'continue';
          }
          recordFailure(500, undefined, undefined, 'upstream_error');
          logAttempt(attemptIx, route, 500, elapsed, 'connect_error');
          return 'continue';
        }

        if (streamResult.kind === 'failure') {
          if (clientGone) {
            settleRelease();
            finish();
            return 'stop';
          }
          if (streamResult.isCapacityReject) {
            recordCapacityReject(streamResult.retryAfterSeconds);
            return 'continue';
          }
          if (streamResult.isTerminalRefusal) {
            return finishTerminalRefusal(false);
          }

          if (streamResult.isStreamRejected) {
            watchdog.stop();
            if (activeWatchdog === watchdog) activeWatchdog = null;
            const fallbackRemaining = waterfallDeadline - Date.now();
            if (fallbackRemaining < MIN_TIMEOUT_MS) {
              console.log(
                JSON.stringify({
                  event: 'waterfall_deadline',
                  requestId: correlationId,
                  attemptIndex: attemptIx,
                  remainingBudget: fallbackRemaining,
                })
              );
              recordFailure(
                streamResult.statusCode,
                streamResult.errorClass as UpstreamErrorClass | undefined,
                streamResult.retryAfterSeconds
              );
              logAttempt(
                attemptIx,
                route,
                streamResult.statusCode,
                Date.now() - attemptStart,
                'stream_rejected'
              );
              return 'continue';
            }
            const fallbackTimeout = Math.max(
              MIN_TIMEOUT_MS,
              Math.min(
                POOL_STREAM_FALLBACK_TIMEOUT_MS,
                fallbackRemaining,
                clientCeilingDeadline - Date.now()
              )
            );
            const fallbackAbort = new AbortController();
            currentAbort = fallbackAbort;
            let fallbackResult;
            try {
              fallbackResult = await dispatchAdapter(
                route,
                { ...attemptRequest, stream: false },
                env,
                fallbackTimeout,
                fallbackAbort.signal
              );
            } catch {
              currentAbort = null;
              if (clientGone) {
                settleRelease();
                finish();
                return 'stop';
              }
              recordFailure(500, undefined, undefined, 'upstream_error');
              logAttempt(attemptIx, route, 500, Date.now() - attemptStart, 'connect_error');
              return 'continue';
            }
            currentAbort = null;
            if (clientGone) {
              settleRelease();
              finish();
              return 'stop';
            }
            if (fallbackResult.isCapacityReject) {
              recordCapacityReject(fallbackResult.retryAfterSeconds);
              return 'continue';
            }
            if (fallbackResult.isTerminalRefusal) {
              return finishTerminalRefusal(false);
            }
            if (fallbackResult.success && fallbackResult.data) {
              return await consumeChunks(
                iterateChunks([chunkFromOpenAICompletion(fallbackResult.data)])
              );
            }
            const fallbackStatus = fallbackResult.statusCode ?? 502;
            const elapsed = Date.now() - attemptStart;
            if (fallbackStatus === 408) {
              latencyTracker.recordTimeout(route.id, estimatedTokens, elapsed);
            }
            recordFailure(
              fallbackStatus,
              fallbackResult.errorClass,
              fallbackResult.retryAfterSeconds
            );
            logAttempt(attemptIx, route, fallbackStatus, elapsed, 'fallback_failed');
            return 'continue';
          }

          const status = streamResult.statusCode;
          const elapsed = Date.now() - attemptStart;
          if (status === 408 || timeoutBound !== null) {
            latencyTracker.recordTimeout(route.id, estimatedTokens, elapsed);
            recordFailure(
              408,
              streamResult.errorClass as UpstreamErrorClass | undefined,
              streamResult.retryAfterSeconds
            );
            logAttempt(attemptIx, route, 408, elapsed, timeoutBound ?? 'timeout');
            return 'continue';
          }
          recordFailure(
            status,
            streamResult.errorClass as UpstreamErrorClass | undefined,
            streamResult.retryAfterSeconds
          );
          logAttempt(attemptIx, route, status, elapsed, 'upstream_error');
          return 'continue';
        }

        return await consumeChunks(streamResult.chunks);
      } finally {
        watchdog.stop();
        if (activeWatchdog === watchdog) activeWatchdog = null;
        if (currentAbort === attemptAbort) currentAbort = null;
        releaseRoute();
      }
    };

    for (let attemptIx = 0; attemptIx < orderedRoutes.length; attemptIx++) {
      if (committed || clientGone) break;
      const route = orderedRoutes[attemptIx];
      const remainingBudget = waterfallDeadline - Date.now();
      if (remainingBudget < MIN_TIMEOUT_MS) {
        console.log(
          JSON.stringify({
            event: 'waterfall_deadline',
            requestId: correlationId,
            attemptIndex: attemptIx,
            remainingBudget,
          })
        );
        break;
      }

      const predispatch = circuitBreaker.acquireRoute(route, env, Date.now(), estimatedTokens);
      if (!predispatch.acquired) {
        skipped.push({
          routeId: route.id,
          reason: predispatch.reason,
          category: predispatch.category,
        });
        console.log(
          JSON.stringify({
            ...buildPoolSkipLog(route.id, predispatch.category, predispatch.reason),
            requestId: correlationId,
            attemptIndex: attemptIx,
          })
        );
        continue;
      }

      const outcome = await runAttempt(route, predispatch, attemptIx, remainingBudget);
      if (outcome === 'stop') return;
    }

    if (clientGone) {
      settleRelease();
      finish();
      return;
    }

    const nowAtEnd = Date.now();
    const { cause, retryAfterSeconds } = resolvePoolFailure({
      skipped,
      routeRetries: orderedRoutes.map((route) =>
        circuitBreaker.getRouteRetry(route, nowAtEnd, estimatedTokens)
      ),
      capacityRetryAt,
      hasAttempts: attempts.length > 0,
      now: nowAtEnd,
    });

    console.log(
      JSON.stringify({
        event: 'final',
        requestId: correlationId,
        success: false,
        attempts: attempts.length,
        skipped: skipped.length,
        cause,
        retryAfterSeconds,
        latencyMs: nowAtEnd - startedAt,
      })
    );

    settleRelease();
    resolveOnce(
      toJsonResponse({
        status: 502,
        body: {
          error: {
            message: 'All eligible translation providers failed or are cooling down',
            type: 'provider_error',
            code: 'all_providers_cooling_down',
            cause,
          },
        },
        quota: quotaService.getQuota(userHash, store, Date.now(), policy),
        providerMetadata: { attempts, totalAttempts: attempts.length },
        retryAfterSeconds,
      })
    );
    finish();
  };

  void run().catch((err: unknown) => {
    console.error(
      JSON.stringify({
        event: 'stream_internal_error',
        requestId: correlationId,
        error: err instanceof Error ? err.message : String(err),
      })
    );
    settleRelease();
    if (!committed) {
      resolveOnce(
        jsonResponse(
          {
            error: {
              message: 'Internal translation pool error occurred',
              type: 'api_error',
              code: 'internal_error',
            },
          },
          500,
          { 'Cache-Control': 'no-store' }
        )
      );
    } else if (!clientGone) {
      writeRaw(encodeSseError('internal_error', 'Internal translation pool error occurred'));
    }
    finish();
  });

  return {
    response: responsePromise,
    cancel: handleClientGone,
  };
}
