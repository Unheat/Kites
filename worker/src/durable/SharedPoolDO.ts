/**
 * SharedPoolDO - Cloudflare Durable Object Orchestrator
 *
 * Thin orchestrator coordinating:
 * 1. User rolling 24-hour quota & atomic reservations via QuotaAccountingService.
 * 2. Pre-dispatch rate checks and circuit breaker state via CircuitBreakerService.
 * 3. Workload-bucketed latency timeouts via LatencyHealthTracker.
 * 4. Keyed JSON output verification, canonicalization, and terminal safety refusals via ValidationService.
 */

import { DurableObject } from 'cloudflare:workers';
import { Env, OpenAIChatRequest, ProviderAttemptLog, ProviderMetadata, TranslationQuotaInfo, TranslationResult } from '../types';
import { PROVIDER_ROUTES } from '../config/providers';
import { dispatchAdapter } from '../adapters/dispatch';
import { TERMINAL_SAFETY_REFUSAL_MESSAGE, type AdapterExecutionResult } from '../adapters/openai-compatible';
import { DEFAULT_QUOTA_POLICY, QuotaAccountingService, type QuotaPolicy } from './quotaService';
import { DurableSqlStore } from './quotaStore';
import { CircuitBreakerService } from '../routing/circuitBreaker';
import { buildPoolSkipLog, resolvePoolFailure, type PoolSkipEvidence } from '../routing/poolFailure';
import { LatencyHealthTracker, MIN_TIMEOUT_MS } from '../routing/latencyHealth';
import { deriveExpectedKeys, ensureRequestResponseFormat, validateCompletion } from '../routing/validation';
import { estimateTokenCount } from '../../../src/shared/translation/tokenEstimation';
import { outputBudgetForRoute, POOL_WATERFALL_LEGACY_MS } from '../../../src/shared/translation/poolContract';
import { startStreamingTranslation, type StreamingTranslationHandle } from './streamingWaterfall';

/** One route rejected before dispatch, retained for the whole-pool failure cause. */
interface SkippedRoute extends PoolSkipEvidence {
  routeId: string;
  reason?: string;
}

export class SharedPoolDO extends DurableObject<Env> {
  private quotaService = new QuotaAccountingService();
  private circuitBreaker = new CircuitBreakerService();
  private latencyTracker = new LatencyHealthTracker();
  private activeStreams = new Map<string, StreamingTranslationHandle>();

  private get store(): DurableSqlStore {
    return {
      sql: this.ctx.storage.sql,
      transactionSync: <T>(cb: () => T): T => (this.ctx.storage as any).transactionSync(cb),
    };
  }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.quotaService.initSchema(this.store);
    this.quotaService.loadPersistedState(this.store);
  }

  /**
   * Read-only user quota query.
   *
   * @param userHash - Quota bucket key.
   * @param quotaPolicy - Optional policy for non-default buckets.
   * @returns Remaining allowance, limit, and reset timestamp.
   */
  async getQuota(userHash: string, quotaPolicy?: QuotaPolicy): Promise<TranslationQuotaInfo> {
    return this.quotaService.getQuota(userHash, this.store, Date.now(), quotaPolicy ?? DEFAULT_QUOTA_POLICY);
  }

  /**
   * Streamed Translation Entrypoint via DO RPC.
   *
   * Returns an SSE `Response` once the first content or reasoning chunk commits, or a JSON error
   * `Response` when every route fails before committing. The stream continues pumping after the
   * RPC returns; cancelling the response body aborts the upstream attempt and settles quota.
   *
   * @param userHash - HMAC user key used for quota accounting.
   * @param rawRequest - Validated chat request with `stream: true`.
   * @param requestId - Correlation id for logs and cancellation.
   * @param waterfallBudgetMs - Stream waterfall deadline; defaults from the announced client timeout.
   * @param quotaPolicy - Optional policy for non-default quota buckets.
   * @returns Streaming or JSON error Response.
   */
  async handleStreamingTranslation(
    userHash: string,
    rawRequest: OpenAIChatRequest,
    requestId?: string,
    waterfallBudgetMs?: number,
    quotaPolicy?: QuotaPolicy
  ): Promise<Response> {
    const correlationId = requestId || crypto.randomUUID();
    const handle = startStreamingTranslation(
      {
        env: this.env,
        quotaService: this.quotaService,
        circuitBreaker: this.circuitBreaker,
        latencyTracker: this.latencyTracker,
        store: this.store,
      },
      {
        userHash,
        rawRequest,
        requestId: correlationId,
        ...(waterfallBudgetMs !== undefined ? { waterfallBudgetMs } : {}),
        ...(quotaPolicy !== undefined ? { quotaPolicy } : {}),
      },
      () => {
        this.activeStreams.delete(correlationId);
      }
    );
    this.activeStreams.set(correlationId, handle);
    return await handle.response;
  }

  /**
   * Cancels an in-flight streamed translation when the client disconnects before the response
   * headers were returned (post-commit disconnects cancel the response body stream directly).
   *
   * @param requestId - Correlation id passed to {@link handleStreamingTranslation}.
   */
  async cancelStreamingTranslation(requestId: string): Promise<void> {
    this.activeStreams.get(requestId)?.cancel();
  }

  /**
   * Main Translation Entrypoint via DO RPC or HTTP fetch.
   *
   * @param userHash - HMAC user key used for quota accounting.
   * @param rawRequest - Validated chat request.
   * @param requestId - Correlation id for logs.
   * @param waterfallBudgetMs - Total budget across provider attempts; defaults to the legacy 12.5 s for older clients.
   * @param quotaPolicy - Optional policy for non-default quota buckets.
   */
  async handleTranslation(
    userHash: string,
    rawRequest: OpenAIChatRequest,
    requestId?: string,
    waterfallBudgetMs: number = POOL_WATERFALL_LEGACY_MS,
    quotaPolicy?: QuotaPolicy
  ): Promise<TranslationResult> {
    const now = Date.now();
    const correlationId = requestId || crypto.randomUUID();
    const policy = quotaPolicy ?? DEFAULT_QUOTA_POLICY;

    let expectedKeys: string[];
    try {
      expectedKeys = deriveExpectedKeys(rawRequest);
    } catch (err) {
      return {
        status: 400,
        body: { error: { message: err instanceof Error ? err.message : 'Invalid request', type: 'invalid_request_error', code: 'invalid_source' } },
      };
    }

    const structuredRequest = ensureRequestResponseFormat(rawRequest, expectedKeys);
    const reservation = this.quotaService.reserveQuota(userHash, this.store, now, policy);
    if (!reservation.allowed || !reservation.token) {
      return {
        status: reservation.statusCode || 429,
        body: { error: { message: reservation.errorMessage || 'Quota exceeded', type: 'insufficient_quota', code: reservation.errorCode || 'quota_exhausted' } },
        quota: reservation.quota,
      };
    }

    const token = reservation.token;
    let settled = false;

    try {
      const combinedPrompt = structuredRequest.messages.map((m) => m.content || '').join(' ');
      const promptTokens = estimateTokenCount(combinedPrompt);
      const estimatedTokens = Math.max(promptTokens * 2, 20);

      const orderedRoutes = this.latencyTracker.orderRoutes(PROVIDER_ROUTES);
      const waterfallDeadline = now + waterfallBudgetMs;
      const attempts: ProviderAttemptLog[] = [];
      const skipped: SkippedRoute[] = [];
      let capacityRetryAt = 0;

      for (let attemptIx = 0; attemptIx < orderedRoutes.length; attemptIx++) {
        const route = orderedRoutes[attemptIx];
        const remainingBudget = waterfallDeadline - Date.now();
        if (remainingBudget < MIN_TIMEOUT_MS) {
          console.log(JSON.stringify({
            event: 'waterfall_deadline',
            requestId: correlationId,
            attemptIndex: attemptIx,
            remainingBudget,
          }));
          break;
        }

        const predispatch = this.circuitBreaker.acquireRoute(route, this.env, Date.now(), estimatedTokens);
        if (!predispatch.acquired) {
          skipped.push({
            routeId: route.id,
            reason: predispatch.reason,
            category: predispatch.category,
          });
          console.log(JSON.stringify({
            ...buildPoolSkipLog(route.id, predispatch.category, predispatch.reason),
            requestId: correlationId,
            attemptIndex: attemptIx,
          }));
          continue;
        }

        const timeoutMs = Math.min(this.latencyTracker.calculateTimeout(route, estimatedTokens, Date.now()), remainingBudget);
        const startTime = Date.now();
        let result: AdapterExecutionResult;

        try {
          // Reasoning is charged to the same output budget as the answer, so the route decides the
          // budget: a thinking model gets headroom, a plain one gets the answer estimate. Resolved
          // here because this is the only place that knows which route is about to be called.
          const attemptRequest: OpenAIChatRequest = {
            ...structuredRequest,
            max_tokens: outputBudgetForRoute(structuredRequest.max_tokens, route.thinking),
          };
          result = await dispatchAdapter(route, attemptRequest, this.env, timeoutMs);
        } catch (err) {
          this.circuitBreaker.refundAttempt(route);
          throw err;
        } finally {
          this.circuitBreaker.releaseRoute(route.id);
        }

        // Token budget is provider spend, not provider health: charge it even when the answer is
        // truncated or schema-invalid, because the upstream billed those tokens anyway.
        this.circuitBreaker.recordTokenUsage(route, result.data?.usage?.total_tokens ?? 0);

        const elapsed = Date.now() - startTime;
        console.log(JSON.stringify({
          event: 'attempt',
          requestId: correlationId,
          attemptIndex: attemptIx,
          routeId: route.id,
          model: route.modelName,
          status: result.statusCode,
          latencyMs: elapsed,
        }));

        // Adapter-level capacity is not provider health: release the probe, refund the unused rate
        // slot, and keep the route closed.
        if (result.isCapacityReject) {
          this.circuitBreaker.refundAttempt(route);
          this.circuitBreaker.releaseHalfOpenProbe(route, predispatch.generation);
          const candidateRetryAt = Date.now() + Math.max(1, result.retryAfterSeconds ?? 2) * 1000;
          // Keep the earliest hint: the first capacity-rejecting route may free sooner than a later one.
          capacityRetryAt =
            capacityRetryAt === 0 ? candidateRetryAt : Math.min(capacityRetryAt, candidateRetryAt);
          attempts.push({
            routeId: route.id,
            model: route.modelName,
            statusCode: result.statusCode,
            latencyMs: elapsed,
            errorType: 'capacity_reject',
          });
          console.log(JSON.stringify({
            event: 'capacity_reject',
            requestId: correlationId,
            attemptIndex: attemptIx,
            routeId: route.id,
            retryAfterSeconds: result.retryAfterSeconds ?? 2,
          }));
          continue;
        }

        // Safety refusal: terminal, release probe without opening circuit cooldown
        if (result.isTerminalRefusal) {
          this.circuitBreaker.recordSafetyRefusal(route, predispatch.generation);
          this.quotaService.releaseReservation(token);
          settled = true;
          attempts.push({ routeId: route.id, model: route.modelName, statusCode: result.statusCode, latencyMs: elapsed, errorType: 'safety_refusal' });
          return {
            status: 400,
            body: { error: { message: TERMINAL_SAFETY_REFUSAL_MESSAGE, type: 'invalid_request_error', code: 'content_filter' } },
            quota: this.quotaService.getQuota(userHash, this.store, Date.now(), policy),
            providerMetadata: { routeId: route.id, model: route.modelName, attempts, totalAttempts: attempts.length },
          };
        }

        if (result.success && result.data) {
          const choice = result.data.choices?.[0];
          // Envelope finish_reason validation: only 'stop' is valid
          if (choice?.finish_reason !== 'stop') {
            this.circuitBreaker.recordOutcome(route, false, 502, predispatch.generation);
            attempts.push({ routeId: route.id, model: route.modelName, statusCode: 502, latencyMs: elapsed, errorType: 'truncated_output' });
            continue;
          }

          const content = choice?.message?.content || '';
          const validation = validateCompletion(content, expectedKeys);

          if (validation.valid && validation.parsed) {
            // Canonicalize content to strictly formatted Keyed JSON
            choice.message.content = JSON.stringify(validation.parsed);

            const tokensUsed = result.data.usage?.total_tokens || estimatedTokens;
            this.circuitBreaker.recordOutcome(route, true, 200, predispatch.generation);
            this.latencyTracker.recordSuccess(route.id, elapsed, estimatedTokens, tokensUsed);

            const finalQuota = this.quotaService.commitSuccess(token, this.store);
            settled = true;

            attempts.push({ routeId: route.id, model: route.modelName, statusCode: 200, latencyMs: elapsed });
            console.log(JSON.stringify({
              event: 'final',
              requestId: correlationId,
              success: true,
              routeId: route.id,
              actualModel: result.data.model,
              latencyMs: Date.now() - now,
            }));

            const metadata: ProviderMetadata = {
              routeId: route.id,
              model: route.modelName,
              actualModel: result.data.model,
              attempts,
              totalAttempts: attempts.length,
            };
            return { status: 200, body: result.data, quota: finalQuota, providerMetadata: metadata };
          }

          if (validation.isTerminalRefusal) {
            this.circuitBreaker.recordSafetyRefusal(route, predispatch.generation);
            this.quotaService.releaseReservation(token);
            settled = true;
            attempts.push({ routeId: route.id, model: route.modelName, statusCode: 400, latencyMs: elapsed, errorType: 'safety_refusal' });
            return {
              status: 400,
              body: { error: { message: TERMINAL_SAFETY_REFUSAL_MESSAGE, type: 'invalid_request_error', code: 'content_filter' } },
              quota: this.quotaService.getQuota(userHash, this.store, Date.now(), policy),
              providerMetadata: { routeId: route.id, model: route.modelName, attempts, totalAttempts: attempts.length },
            };
          }

          this.circuitBreaker.recordOutcome(route, false, 502, predispatch.generation);
          attempts.push({ routeId: route.id, model: route.modelName, statusCode: 502, latencyMs: elapsed, errorType: 'invalid_keyed_json' });
        } else {
          if (result.statusCode === 408) this.latencyTracker.recordTimeout(route.id, estimatedTokens, elapsed);
          this.circuitBreaker.recordOutcome(
            route,
            false,
            result.statusCode,
            predispatch.generation,
            result.errorClass,
            result.retryAfterSeconds
          );
          attempts.push({ routeId: route.id, model: route.modelName, statusCode: result.statusCode, latencyMs: elapsed, errorType: 'upstream_error' });
        }
      }

      const nowAtEnd = Date.now();
      const { cause, retryAfterSeconds } = resolvePoolFailure({
        skipped,
        routeRetries: orderedRoutes.map((route) =>
          this.circuitBreaker.getRouteRetry(route, nowAtEnd, estimatedTokens)
        ),
        capacityRetryAt,
        hasAttempts: attempts.length > 0,
        now: nowAtEnd,
      });

      console.log(JSON.stringify({
        event: 'final',
        requestId: correlationId,
        success: false,
        attempts: attempts.length,
        skipped: skipped.length,
        cause,
        retryAfterSeconds,
        latencyMs: Date.now() - now,
      }));

      // Release reservation before computing final quota headers
      this.quotaService.releaseReservation(token);
      settled = true;

      return {
        status: 502,
        body: {
          error: {
            message: 'All eligible translation providers failed or are cooling down',
            type: 'provider_error',
            code: 'all_providers_cooling_down',
            cause,
          },
        },
        quota: this.quotaService.getQuota(userHash, this.store, Date.now(), policy),
        providerMetadata: { attempts, totalAttempts: attempts.length },
        retryAfterSeconds,
      };
    } finally {
      if (!settled) {
        this.quotaService.releaseReservation(token);
      }
    }
  }
}
