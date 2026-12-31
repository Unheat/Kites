/**
 * CloudflareTranslateEngine
 *
 * ITranslationEngine implementation connecting Kites to the fixed
 * Cloudflare Worker translation microservice.
 *
 * Uses Google OAuth token via chrome.identity for per-user quota attribution.
 * Extends BaseLlmTranslationEngine for unified prompting, batching, parsing, and markdown stripping.
 *
 * Requests the Worker's SSE stream by default under a 100 s first-chunk / 35 s idle / 120 s
 * ceiling watchdog. Progress is any non-empty content or reasoning/thought delta (the OR rule);
 * only content accumulates. An older Worker that rejects `stream: true` is answered once with
 * the legacy non-streaming request shape and 30 s bound.
 */

import {
  BaseLlmTranslationEngine,
  type LlmChatMessage,
  type LlmTranslationSegment,
} from './BaseLlmTranslationEngine';
import { ProgressWatchdog } from './ProgressWatchdog';
import {
  CLOUDFLARE_TRANSLATE_DEFAULT_ENDPOINT,
  CLOUDFLARE_TRANSLATE_MODEL,
} from '../../../shared/constants';
import {
  POOL_CLIENT_FIRST_CHUNK_MS,
  POOL_CLIENT_IDLE_MS,
  POOL_CLIENT_TIMEOUT_MS,
  POOL_LEGACY_CLIENT_TIMEOUT_MS,
  createJsonSchemaResponseFormat,
} from '../../../shared/translation/poolContract';
import { readSseEvents } from '../../../shared/translation/sse';
import { buildSchema } from '../../../shared/translation/keyedJson';
import type { GlossaryEntry } from '../../../shared/glossary';
import type { StoryContextPayload } from '../../../shared/storyContext';
import {
  CloudflarePayloadLimitError,
  splitCloudflareBatch,
} from './CloudflareBatchSplitter';

export {
  CLOUDFLARE_TRANSLATE_DEFAULT_ENDPOINT,
  CloudflarePoolExhaustedError,
  CloudflarePayloadLimitError,
};

/** Cache OAuth tokens below Google's one-hour token lifetime. */
const TOKEN_CACHE_TTL_MS = 45 * 60 * 1000;

/** Stop reusing a cached token this long before its real expiry, matching Google OAuth's refresh buffer. */
const TOKEN_EXPIRY_BUFFER_MS = 60 * 1000;

/** Default batch size for Cloudflare worker translation (15 bubbles fits standard manga page in 1 pass) */
const DEFAULT_CLOUDFLARE_BATCH_SIZE = 15;

/** LLM generation sampling temperature (greedy decoding) */
const DEFAULT_TEMPERATURE = 0;

/** Which timeout bound aborted a pool client request. */
export type CloudflarePoolTimeoutBound = 'first-token' | 'idle' | 'ceiling' | 'legacy';

/**
 * Raised when the pool client watchdog or legacy 30 s abort fires.
 *
 * The message names the bound that fired so a slow prefill, a stalled stream and a runaway
 * generation are distinguishable in logs and UI.
 */
export class CloudflarePoolTimeoutError extends Error {
  /** Bound that fired and aborted the request. */
  readonly bound: CloudflarePoolTimeoutBound;
  /** Timeout duration of the bound that fired, in milliseconds. */
  readonly timeoutMs: number;

  /**
   * @param bound - Which bound fired.
   * @param timeoutMs - Duration of that bound in milliseconds.
   */
  constructor(bound: CloudflarePoolTimeoutBound, timeoutMs: number) {
    super(`Cloudflare translate request timed out after ${timeoutMs}ms (${bound} bound).`);
    this.name = 'CloudflarePoolTimeoutError';
    this.bound = bound;
    this.timeoutMs = timeoutMs;
  }
}

/** Internal signal that an older Worker rejected `stream: true`; answered with one legacy retry. */
class CloudflareStreamingUnsupportedError extends Error {
  constructor(code: string) {
    super(`Cloudflare Worker rejected streaming (${code})`);
    this.name = 'CloudflareStreamingUnsupportedError';
  }
}

class CloudflarePoolExhaustedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CloudflarePoolExhaustedError';
  }
}

/** Parsed result of a non-streaming completion response. */
interface PoolCompletion {
  content: string;
  finishReason?: string;
  requestId: string;
  model: string;
}

export class CloudflareTranslateEngine extends BaseLlmTranslationEngine {
  private endpoint: string;
  private cachedToken = '';
  private tokenExpiresAt = 0;

  constructor(endpoint = CLOUDFLARE_TRANSLATE_DEFAULT_ENDPOINT) {
    super();
    this.endpoint = endpoint;
    this.batchSize = DEFAULT_CLOUDFLARE_BATCH_SIZE;
    // Shared community pool with a 2048-char message budget; story context is never sent here.
    this.supportsStoryContext = false;
    this.throwOnCountMismatch = false; // Graceful fallback to original text if upstream LLM drops tags
    this.strictKeyedParsing = true;
  }

  /**
   * Partitions segments into bounded batches that strictly conform
   * to Cloudflare community pool contract limits without dialogue loss.
   */
  override partitionIntoChunks(
    segments: LlmTranslationSegment[],
    _overheadTokens = 75,
    context?: {
      sourceLang?: string;
      targetLang?: string;
      glossary?: readonly GlossaryEntry[];
      customPrompt?: string;
      storyContext?: StoryContextPayload;
    }
  ): LlmTranslationSegment[][] {
    return splitCloudflareBatch(
      segments,
      this.batchSize,
      this.buildJsonMessages.bind(this),
      buildSchema,
      context
    );
  }

  /**
   * Acquire Google auth token from the background service worker.
   *
   * The offscreen document has no `chrome.storage`, so the background is the only token
   * source. It returns the stored expiry with the token; the cache TTL is capped to that
   * expiry (minus a refresh buffer) so a token close to expiring is not reused past it.
   */
  private async getAuthToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.tokenExpiresAt) {
      return this.cachedToken;
    }

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      try {
        const response = await new Promise<{ success?: boolean; token?: string; expiresAt?: number }>((resolve) => {
          chrome.runtime.sendMessage(
            { type: 'GET_AUTH_TOKEN', target: 'background', source: 'offscreen', request: true },
            (res) => {
              if (chrome.runtime.lastError) {
                console.warn('[CloudflareTranslateEngine] GET_AUTH_TOKEN warning:', chrome.runtime.lastError.message);
                resolve({});
              } else {
                resolve(res || {});
              }
            }
          );
        });
        if (response.token) {
          const now = Date.now();
          const expiryBound = typeof response.expiresAt === 'number' && Number.isFinite(response.expiresAt)
            ? response.expiresAt - TOKEN_EXPIRY_BUFFER_MS
            : now + TOKEN_CACHE_TTL_MS;
          this.cachedToken = response.token;
          this.tokenExpiresAt = Math.min(expiryBound, now + TOKEN_CACHE_TTL_MS);
          return response.token;
        }
      } catch {
        // Continue to fallback
      }
    }
    // Return placeholder or test token if mock available in globalThis
    return (globalThis as any).__KITES_TEST_ID_TOKEN__ || (process.env.NODE_ENV === 'test' ? 'test-id-token' : '');
  }

  /**
   * Builds the chat request body for the pool endpoint.
   *
   * @param messages - Structured chat messages.
   * @param schema - Optional strict keyed-JSON schema.
   * @param maxTokens - Completion token ceiling.
   * @param streaming - True for the SSE request, false for the legacy non-streaming retry.
   * @returns JSON-serializable request body.
   */
  private buildRequestPayload(
    messages: LlmChatMessage[],
    schema: Record<string, unknown> | undefined,
    maxTokens: number | undefined,
    streaming: boolean
  ): Record<string, unknown> {
    const requestPayload: Record<string, unknown> = {
      model: CLOUDFLARE_TRANSLATE_MODEL,
      messages,
      temperature: DEFAULT_TEMPERATURE,
      max_tokens: maxTokens,
      stream: streaming,
      // Announces the client abort timeout so the Worker keeps its waterfall inside it.
      // Older Workers ignore this optional field.
      client_timeout_ms: streaming ? POOL_CLIENT_TIMEOUT_MS : POOL_LEGACY_CLIENT_TIMEOUT_MS,
    };
    if (schema) {
      requestPayload.response_format = createJsonSchemaResponseFormat(schema);
    }
    return requestPayload;
  }

  /**
   * Builds the headers sent to the pool endpoint.
   *
   * @param token - Google OAuth bearer token.
   * @returns Header map.
   */
  private buildHeaders(token: string): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
      'HTTP-Referer': 'https://kites.ai',
      'X-Title': 'Kites Manga Translator',
    };
  }

  /**
   * Maps a non-2xx pool response to the engine's error types.
   *
   * @param response - Failed HTTP response.
   * @param streamingAttempt - Whether this was the streaming request (enables the legacy retry).
   * @throws CloudflareStreamingUnsupportedError when an older Worker rejects `stream: true`.
   * @throws CloudflarePoolExhaustedError for whole-pool quota/cooldown failures.
   * @throws Error for every other failure.
   */
  private async throwForErrorResponse(response: Response, streamingAttempt: boolean): Promise<never> {
    if (response.status === 401) {
      // Drop the cached token so the next request asks the background for a fresh one.
      this.cachedToken = '';
      this.tokenExpiresAt = 0;
    }

    const errorJson = (await response.json().catch(() => ({}))) as any;
    const errCode = errorJson?.error?.code || 'unknown_error';
    const errMessage = errorJson?.error?.message || `HTTP ${response.status}`;

    if (
      errCode === 'all_providers_cooling_down' ||
      errCode === 'quota_exhausted' ||
      errCode === 'global_daily_exhausted'
    ) {
      throw new CloudflarePoolExhaustedError(errMessage);
    }

    if (
      streamingAttempt &&
      response.status === 400 &&
      (errCode === 'stream_not_supported' || errCode === 'invalid_stream')
    ) {
      throw new CloudflareStreamingUnsupportedError(errCode);
    }

    throw new Error(`Cloudflare translate request failed (${response.status}): ${errMessage}`);
  }

  /**
   * Forwards live quota response headers to the background, which owns chrome.storage in this
   * architecture (offscreen has no storage access).
   *
   * @param response - Pool response whose headers carry the quota snapshot.
   */
  private syncQuotaHeaders(response: Response): void {
    const remainingHeader = response.headers.get('x-ratelimit-remaining');
    const resetHeader = response.headers.get('x-ratelimit-reset');
    if (remainingHeader !== null && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      const remaining = parseInt(remainingHeader, 10);
      const parsedResetsAt = resetHeader ? parseInt(resetHeader, 10) : undefined;
      if (!isNaN(remaining)) {
        chrome.runtime.sendMessage(
          {
            type: 'SYNC_CLOUD_QUOTA',
            target: 'background',
            source: 'offscreen',
            remaining,
            ...(parsedResetsAt !== undefined && !isNaN(parsedResetsAt) ? { resetsAt: parsedResetsAt } : {}),
          },
          () => {
            void chrome.runtime.lastError;
          }
        );
      }
    }
  }

  /**
   * Logs truncation / content-filter warnings for a completed generation.
   *
   * @param finishReason - Provider finish reason.
   * @param maxTokens - Requested completion token ceiling, when known.
   */
  private warnFinishReason(finishReason: string | undefined, maxTokens: number | undefined): void {
    if (finishReason === 'length') {
      console.warn(
        `[CloudflareTranslateEngine] Generation reached max_tokens limit (${maxTokens}). Output may be truncated.`
      );
    } else if (finishReason === 'content_filter') {
      console.warn('[CloudflareTranslateEngine] Generation flagged by upstream content filter.');
    }
  }

  /**
   * Extracts content and metadata from a non-streaming JSON completion.
   *
   * @param data - Parsed OpenAI chat completion body.
   * @param response - HTTP response for header metadata.
   * @returns Parsed completion.
   * @throws Error when message content is missing.
   */
  private parseJsonCompletion(data: any, response: Response): PoolCompletion {
    const choice = data?.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('Cloudflare translate response did not contain message content.');
    }
    const requestId =
      response.headers.get('cf-ray') ||
      response.headers.get('x-request-id') ||
      data?.id ||
      'unknown';
    return {
      content,
      finishReason: choice?.finish_reason,
      requestId,
      model: data?.model || CLOUDFLARE_TRANSLATE_MODEL,
    };
  }

  /**
   * Runs one streamed pool request under the 100 s first-chunk / 35 s idle / 120 s ceiling
   * watchdog. A 200 JSON body is accepted as a normal completion; an error event, early close
   * or malformed chunk fails without retry.
   *
   * @param token - Google OAuth bearer token.
   * @param messages - Structured chat messages.
   * @param schema - Optional strict keyed-JSON schema.
   * @param maxTokens - Completion token ceiling.
   * @param signal - Optional caller abort signal.
   * @returns Completion content.
   */
  private async requestStreaming(
    token: string,
    messages: LlmChatMessage[],
    schema: Record<string, unknown> | undefined,
    maxTokens: number | undefined,
    signal: AbortSignal | undefined
  ): Promise<PoolCompletion> {
    const controller = new AbortController();
    const abortHandler = () => controller.abort();
    if (signal) signal.addEventListener('abort', abortHandler, { once: true });

    const attemptState = { timeout: null as { bound: CloudflarePoolTimeoutBound; ms: number } | null };
    let sawProgress = false;
    const watchdog = new ProgressWatchdog(
      POOL_CLIENT_IDLE_MS,
      POOL_CLIENT_TIMEOUT_MS,
      (reason) => {
        attemptState.timeout = reason === 'ceiling'
          ? { bound: 'ceiling', ms: POOL_CLIENT_TIMEOUT_MS }
          : sawProgress
            ? { bound: 'idle', ms: POOL_CLIENT_IDLE_MS }
            : { bound: 'first-token', ms: POOL_CLIENT_FIRST_CHUNK_MS };
        controller.abort();
      },
      POOL_CLIENT_FIRST_CHUNK_MS
    ).start();

    try {
      const payload = this.buildRequestPayload(messages, schema, maxTokens, true);
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: this.buildHeaders(token),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok) {
        await this.throwForErrorResponse(response, true);
      }
      this.syncQuotaHeaders(response);

      const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
      if (!contentType.includes('text/event-stream')) {
        const data = (await response.json()) as any;
        return this.parseJsonCompletion(data, response);
      }
      if (!response.body) {
        throw new Error('Cloudflare translate stream response had no body.');
      }

      let content = '';
      let finishReason: string | undefined;
      let sawDone = false;
      let streamId: string | undefined;
      let streamModel: string | undefined;

      for await (const event of readSseEvents(response.body, { signal: controller.signal })) {
        if (event.event === 'error') {
          let detail = '';
          try {
            const parsed = JSON.parse(event.data) as any;
            detail = parsed?.error?.message || parsed?.error?.code || '';
          } catch {
            detail = event.data.trim().slice(0, 200);
          }
          throw new Error(detail ? `Cloudflare translate stream error: ${detail}` : 'Cloudflare translate stream error.');
        }
        const rawPayload = event.data.trim();
        if (!rawPayload) continue;
        if (rawPayload === '[DONE]') {
          sawDone = true;
          break;
        }

        let parsed: any;
        try {
          parsed = JSON.parse(rawPayload);
        } catch {
          throw new Error('Cloudflare translate stream sent a malformed chunk.');
        }
        if (parsed?.error) {
          const detail = typeof parsed.error === 'string'
            ? parsed.error
            : parsed.error.message || parsed.error.code || 'stream error';
          throw new Error(`Cloudflare translate stream error: ${detail}`);
        }
        if (typeof parsed?.id === 'string') streamId = parsed.id;
        if (typeof parsed?.model === 'string') streamModel = parsed.model;

        const choice = parsed?.choices?.[0];
        if (!choice) continue;
        if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
          finishReason = choice.finish_reason;
        }
        const delta = choice.delta;
        if (!delta) continue;

        let progressed = false;
        if (typeof delta.content === 'string' && delta.content.length > 0) {
          content += delta.content;
          progressed = true;
        }
        const hasReasoning = [delta.reasoning_content, delta.reasoning, delta.thought].some(
          (value) => typeof value === 'string' && value.length > 0
        );
        if (hasReasoning) progressed = true;
        if (progressed) {
          sawProgress = true;
          watchdog.touch();
        }
      }

      if (!sawDone && finishReason === undefined) {
        throw new Error('Cloudflare translate stream closed before completion.');
      }
      if (content.length === 0) {
        throw new Error(
          `Cloudflare translate response did not contain message content${finishReason ? ` (finish_reason: ${finishReason})` : ''}.`
        );
      }
      const requestId =
        response.headers.get('cf-ray') ||
        response.headers.get('x-request-id') ||
        streamId ||
        'unknown';
      return {
        content,
        finishReason,
        requestId,
        model: streamModel || CLOUDFLARE_TRANSLATE_MODEL,
      };
    } catch (error) {
      if (attemptState.timeout !== null) {
        throw new CloudflarePoolTimeoutError(attemptState.timeout.bound, attemptState.timeout.ms);
      }
      if (signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      throw error;
    } finally {
      watchdog.stop();
      if (signal) signal.removeEventListener('abort', abortHandler);
    }
  }

  /**
   * Runs the legacy non-streaming request used only when an older Worker rejects `stream: true`.
   *
   * @param token - Google OAuth bearer token.
   * @param messages - Structured chat messages.
   * @param schema - Optional strict keyed-JSON schema.
   * @param maxTokens - Completion token ceiling.
   * @param signal - Optional caller abort signal.
   * @returns Completion content.
   */
  private async requestLegacy(
    token: string,
    messages: LlmChatMessage[],
    schema: Record<string, unknown> | undefined,
    maxTokens: number | undefined,
    signal: AbortSignal | undefined
  ): Promise<PoolCompletion> {
    const controller = new AbortController();
    const abortHandler = () => controller.abort();
    if (signal) signal.addEventListener('abort', abortHandler, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, POOL_LEGACY_CLIENT_TIMEOUT_MS);

    try {
      const payload = this.buildRequestPayload(messages, schema, maxTokens, false);
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: this.buildHeaders(token),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        await this.throwForErrorResponse(response, false);
      }
      this.syncQuotaHeaders(response);
      const data = (await response.json()) as any;
      return this.parseJsonCompletion(data, response);
    } catch (error) {
      if (timedOut) {
        throw new CloudflarePoolTimeoutError('legacy', POOL_LEGACY_CLIENT_TIMEOUT_MS);
      }
      if (signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abortHandler);
    }
  }

  /**
   * Dispatches the assembled prompt or structured messages to the Cloudflare Worker chat completions endpoint.
   *
   * @param prompt - The assembled batch prompt fallback string.
   * @param messages - Optional structured ChatMessage array.
   * @param schema - Optional JSON schema for structured output.
   * @param signal - Optional AbortSignal.
   * @param maxTokens - Optional max tokens allowed.
   * @returns Raw completion content from the LLM.
   */
  protected override async requestLlm(
    prompt: string,
    messages?: LlmChatMessage[],
    schema?: Record<string, unknown>,
    signal?: AbortSignal,
    maxTokens?: number
  ): Promise<string> {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }

    const token = await this.getAuthToken();
    if (!token) {
      throw new Error('Please sign in with Google in Settings to use Cloudflare Translate.');
    }

    const payloadMessages =
      messages && messages.length > 0
        ? messages
        : [{ role: 'user' as const, content: prompt }];

    let completion: PoolCompletion;
    try {
      completion = await this.requestStreaming(token, payloadMessages, schema, maxTokens, signal);
    } catch (error) {
      if (!(error instanceof CloudflareStreamingUnsupportedError)) throw error;
      console.warn(
        `[CloudflareTranslateEngine] ${error.message}; retrying once non-streaming with the legacy 30 s bound.`
      );
      completion = await this.requestLegacy(token, payloadMessages, schema, maxTokens, signal);
    }

    this.warnFinishReason(completion.finishReason, maxTokens);
    // Log only model and request ID (never log raw OCR text)
    console.log(
      `[CloudflareTranslateEngine] Completed request id=${completion.requestId} model=${completion.model}`
    );
    return completion.content;
  }
}
