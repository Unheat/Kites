import { generateText, streamText, type ModelMessage } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import type { CustomApiConfig } from '../../../shared/types';
import {
  clampCustomApiMaxOutputTokens,
  resolveCustomApiTokenBudgets,
  resolveStructuredOutputMode,
  type StructuredOutputModeId,
} from '../../../shared/customApi';
import {
  STORY_CONTEXT_DEFAULT_TOKEN_BUDGET,
  clampStoryContextTokenBudget,
  type StoryContextPayload,
} from '../../../shared/storyContext';
import type { TranslationOptions } from './BaseEngine';
import {
  BaseLlmTranslationEngine,
  type LlmChatMessage,
  type LlmRequestHints,
} from './BaseLlmTranslationEngine';
import { ProgressWatchdog } from './ProgressWatchdog';
import {
  isStreamingRejectionStatus,
  requestStructuredChatCompletion,
  StreamingUnsupportedError,
  StructuredOutputUnsupportedError,
} from './structuredOutputClient';

/** Window for the first streamed output delta (content or reasoning) before an attempt is aborted. */
export const CUSTOM_API_FIRST_TOKEN_MS = 60_000;

/** Longest silence tolerated between two streamed output deltas. */
export const CUSTOM_API_IDLE_MS = 30_000;

/** Absolute ceiling for one streamed Custom API attempt, progress or not. */
export const CUSTOM_API_CEILING_MS = 120_000;

/** Fixed timeout for the one non-streaming retry after an endpoint rejects streaming. */
export const CUSTOM_API_FALLBACK_TIMEOUT_MS = 90_000;

/** Maximum attempts for transient network failures */
const MAX_ATTEMPTS = 2;

/** Which timeout bound aborted a Custom API attempt. */
export type CustomApiTimeoutBound = 'first-token' | 'idle' | 'ceiling' | 'fallback';

/**
 * Raised when a Custom API attempt hits its first-token, idle, ceiling or fallback timeout.
 *
 * Deliberately non-transient: immediately retrying a timed-out attempt would repeat the same wait
 * without the provider getting faster.
 */
export class CustomApiTimeoutError extends Error {
  /** Bound that fired and aborted the attempt. */
  readonly bound: CustomApiTimeoutBound;
  /** Timeout duration of the bound that fired, in milliseconds. */
  readonly timeoutMs: number;

  /**
   * Creates the timeout error.
   *
   * @param bound - Which bound fired.
   * @param timeoutMs - Duration of that bound in milliseconds.
   */
  constructor(bound: CustomApiTimeoutBound, timeoutMs: number) {
    super(`Custom API request timed out after ${timeoutMs}ms (${bound} bound).`);
    this.name = 'CustomApiTimeoutError';
    this.bound = bound;
    this.timeoutMs = timeoutMs;
  }
}

/** Per-attempt transport selection and progress hook passed down to one provider call. */
interface ProviderTransport {
  /** Request streaming (SSE / AI SDK `streamText`) or the non-streaming fallback. */
  streaming: boolean;
  /** Called whenever output progress arrives, so the attempt watchdog can re-arm. */
  onProgress: () => void;
}

/** Default batch size for custom API requests (dense pages fit in 1 pass) */
export const DEFAULT_CUSTOM_API_BATCH_SIZE = 25;

/** Fixed OpenAI chat-completions root used when the profile provider is first-party OpenAI. */
export const OPENAI_API_ROOT = 'https://api.openai.com/v1';

/** OpenRouter host suffix used to attach `provider.require_parameters` for schema requests. */
const OPENROUTER_HOST_SUFFIX = 'openrouter.ai';

export {
  CUSTOM_API_DEFAULT_MAX_OUTPUT_TOKENS as CUSTOM_API_DEFAULT_MAX_TOKENS,
  CUSTOM_API_MIN_COMPLETION_TOKENS,
  CUSTOM_API_MIN_INPUT_TOKENS,
  CUSTOM_API_OUTPUT_RESERVE_TOKENS,
} from '../../../shared/customApi';

/**
 * Translates OCR text through one configured remote API provider using Vercel AI SDK.
 * Extends BaseLlmTranslationEngine for shared prompt assembly, batching, and parsing.
 *
 * @param config - The saved provider, model, credential, and optional compatible API root.
 * @returns An engine that preserves the positional ITranslationEngine translation contract.
 */
export class CustomApiEngine extends BaseLlmTranslationEngine {
  private initialized = false;
  private readonly config: CustomApiConfig;
  /** Completion token floor; 4096 for the default window, derived from explicit small windows, or an explicit maxOutputTokens override. */
  private readonly completionTokenFloor: number;
  /** Explicit max output ceiling; undefined keeps the historical floor behavior. */
  private readonly maxOutputTokensCap: number | undefined;
  /**
   * Set once an endpoint answers 400 to a structured request. Retrying the structured tier on
   * every later batch of the same engine instance would spend a doomed round-trip per page.
   */
  private structuredOutputDegraded = false;

  /**
   * Creates a remote translation engine from a saved custom API configuration.
   *
   * @param config - The provider configuration used for all engine requests.
   */
  constructor(config: CustomApiConfig) {
    super();
    this.config = config;
    this.batchSize = DEFAULT_CUSTOM_API_BATCH_SIZE;
    const explicitOutput = clampCustomApiMaxOutputTokens(config.maxOutputTokens);
    const budgets = resolveCustomApiTokenBudgets(config);
    this.maxContextWindow = budgets.contextWindow;
    this.maxInputTokens = budgets.maxInputTokens;
    this.completionTokenFloor = budgets.maxOutputTokens;
    this.maxOutputTokensCap = explicitOutput !== undefined ? budgets.maxOutputTokens : undefined;
    this.supportsStoryContext = true;
    this.storyContextTokenBudget = clampStoryContextTokenBudget(
      config.storyContextTokenBudget ?? STORY_CONTEXT_DEFAULT_TOKEN_BUDGET,
    );
    this.throwOnCountMismatch = true; // Preserve strict delimiter verification for custom API tests
    this.strictKeyedParsing = true;
  }

  /**
   * Resolves custom prompt with per-API profile precedence over global popup prompt.
   *
   * @param options - Request translation options.
   * @returns Per-API custom prompt, global custom prompt fallback, or undefined.
   */
  override resolveCustomPrompt(options?: TranslationOptions): string | undefined {
    return this.config.customPrompt?.trim() || options?.customPrompt?.trim() || undefined;
  }

  /**
   * Resolves story context only when this saved API opted in.
   *
   * @param options - Request translation options.
   * @returns Frozen story-context snapshot, or undefined when disabled for this API.
   */
  protected override resolveStoryContext(options?: TranslationOptions): StoryContextPayload | undefined {
    if (this.config.storyContextEnabled !== true) return undefined;
    return super.resolveStoryContext(options);
  }

  /**
   * Validates the saved provider configuration before it can issue network requests.
   *
   * @returns A promise that resolves after configuration validation succeeds.
   */
  async init(): Promise<void> {
    this.validateConfig();
    this.initialized = true;
    console.log(`[CustomApiEngine] Initialized ${this.config.provider} model: ${this.config.modelName}`);
  }

  /**
   * Translates nonblank texts in bounded batches using the keyed JSON protocol.
   * Ensures the engine has been initialized before proceeding.
   *
   * @param texts - Array of source text strings.
   * @param sourceLangId - BCP-47 language code or natural name (default 'auto').
   * @param targetLangId - BCP-47 language code or natural name (default 'en').
   * @param options - Request-local glossary forwarded to the shared LLM prompt builder.
   * @returns Array of translated strings aligned with the input array.
   */
  override async translate(texts: string[], sourceLangId = 'auto', targetLangId = 'en', options?: TranslationOptions): Promise<string[]> {
    if (!this.initialized) throw new Error('CustomApiEngine is not initialized. Call init() first.');
    return super.translate(texts, sourceLangId, targetLangId, options);
  }

  /**
   * Releases remote-engine state.
   *
   * @returns A promise that resolves after state is cleared.
   */
  async destroy(): Promise<void> {
    this.initialized = false;
  }

  /**
   * Validates fields required to safely send credentials to a provider.
   *
   * @returns Nothing; throws when the configuration is unusable.
   */
  private validateConfig(): void {
    if (!this.config.modelName.trim() || !this.config.apiKey.trim()) {
      throw new Error('Custom API requires both a model name and API key.');
    }
    if (this.config.provider === 'openai-compatible') this.getCompatibleApiRoot();
  }

  /**
   * Resolves and validates a user-controlled compatible API root.
   *
   * @returns The normalized API root without trailing slashes.
   */
  private getCompatibleApiRoot(): string {
    if (!this.config.baseUrl?.trim()) throw new Error('OpenAI-compatible APIs require a base URL.');
    let url: URL;
    try {
      url = new URL(this.config.baseUrl.trim());
    } catch {
      throw new Error('Custom API base URL must be an absolute HTTP(S) URL.');
    }
    const localhost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(localhost && url.protocol === 'http:')) || url.username || url.password) {
      throw new Error('Custom API base URL must be HTTPS (or HTTP localhost) without embedded credentials.');
    }
    return url.toString().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  }

  /**
   * Resolves the Vercel AI SDK model for the providers this engine does not call over raw HTTP.
   *
   * Anthropic Messages and Google generateContent cannot carry `response_format`, so they are
   * pinned to `prompt-only` and keep using the SDK transport.
   *
   * @returns AI SDK model instance ready for generation.
   */
  private getLanguageModel() {
    switch (this.config.provider) {
      case 'claude': {
        const anthropic = createAnthropic({ apiKey: this.config.apiKey });
        return anthropic(this.config.modelName);
      }
      case 'gemini': {
        const google = createGoogle({ apiKey: this.config.apiKey });
        return google(this.config.modelName);
      }
      default:
        throw new Error(`Unsupported Custom API SDK provider: ${this.config.provider}`);
    }
  }

  /**
   * Resolves the structured-output tier this engine must request right now.
   *
   * @returns The configured tier, or `prompt-only` once the endpoint has rejected structured output.
   */
  private resolveOutputMode(): StructuredOutputModeId {
    if (this.structuredOutputDegraded) return 'prompt-only';
    return resolveStructuredOutputMode(this.config.provider, this.config.baseUrl, this.config.outputMode);
  }

  /**
   * Implements the abstract requestLlm method with progress-aware timeout bounds and retry logic.
   *
   * Each attempt streams under the two-bound watchdog plus AI SDK timeouts (Claude/Gemini) and
   * falls back once to a fixed-timeout non-streaming request when the endpoint rejects streaming.
   * Transient 408/429/5xx failures are retried once, but only before any content arrived so a
   * stream that died mid-answer never duplicates work.
   *
   * @param prompt - The assembled batch prompt string fallback.
   * @param messages - Optional structured ChatMessage array.
   * @param schema - Strict keyed JSON schema for this batch's b0..bN slots.
   * @param signal - Optional AbortSignal.
   * @param maxTokens - Optional maximum tokens allowed.
   * @param hints - Request hints carrying the output space left in the model window.
   * @returns Raw response content from the remote provider.
   */
  protected async requestLlm(
    prompt: string,
    messages?: LlmChatMessage[],
    schema?: Record<string, unknown>,
    signal?: AbortSignal,
    maxTokens?: number,
    hints?: LlmRequestHints
  ): Promise<string> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let sawProgress = false;
      try {
        return await this.runAttempt(prompt, messages, schema, signal, maxTokens, hints, () => {
          sawProgress = true;
        });
      } catch (error) {
        lastError = error;
        if (attempt === MAX_ATTEMPTS || sawProgress || !this.isTransientFailure(error)) throw error;
        console.warn(`[CustomApiEngine] Transient failure on attempt ${attempt}; retrying...`);
      }
    }
    throw lastError;
  }

  /**
   * Runs one provider attempt: streams under the attempt's timeout bounds, then retries once
   * without streaming when the endpoint rejects streaming.
   *
   * Every provider arms a `ProgressWatchdog` (first-token, idle, ceiling); Claude and Gemini also
   * receive the same bounds through AI SDK timeouts. Progress is any non-empty streamed delta,
   * content or reasoning. Any timeout aborts the request and surfaces as a `CustomApiTimeoutError`
   * naming the bound that fired. A caller abort propagates unchanged.
   *
   * @param prompt - The assembled batch prompt string fallback.
   * @param messages - Optional structured ChatMessage array.
   * @param schema - Strict keyed JSON schema for this batch.
   * @param signal - Optional caller abort signal.
   * @param maxTokens - Optional maximum tokens allowed.
   * @param hints - Request hints carrying the output space left in the model window.
   * @param onProgress - Called whenever output progress arrives during the attempt.
   * @returns Provider response text.
   */
  private async runAttempt(
    prompt: string,
    messages: LlmChatMessage[] | undefined,
    schema: Record<string, unknown> | undefined,
    signal: AbortSignal | undefined,
    maxTokens: number | undefined,
    hints: LlmRequestHints | undefined,
    onProgress: () => void
  ): Promise<string> {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    const controller = new AbortController();
    const abortHandler = () => controller.abort();
    if (signal) {
      signal.addEventListener('abort', abortHandler);
    }

    const attemptState = { timeout: null as { bound: CustomApiTimeoutBound; ms: number } | null };
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let sawProgress = false;
    const handleProgress = () => {
      sawProgress = true;
      onProgress();
    };

    const watchdog = new ProgressWatchdog(
      CUSTOM_API_IDLE_MS,
      CUSTOM_API_CEILING_MS,
      (reason) => {
        attemptState.timeout = reason === 'ceiling'
          ? { bound: 'ceiling', ms: CUSTOM_API_CEILING_MS }
          : sawProgress
            ? { bound: 'idle', ms: CUSTOM_API_IDLE_MS }
            : { bound: 'first-token', ms: CUSTOM_API_FIRST_TOKEN_MS };
        controller.abort();
      },
      CUSTOM_API_FIRST_TOKEN_MS
    ).start();

    try {
      try {
        return await this.requestProvider(prompt, messages, schema, controller.signal, maxTokens, hints, {
          streaming: true,
          onProgress: () => {
            handleProgress();
            watchdog.touch();
          },
        });
      } catch (error) {
        if (!(error instanceof StreamingUnsupportedError)) throw error;
        watchdog.stop();
        console.warn(
          `[CustomApiEngine] ${this.config.provider} rejected streaming (${error.message}); retrying once without streaming.`
        );
        fallbackTimer = setTimeout(() => {
          attemptState.timeout = { bound: 'fallback', ms: CUSTOM_API_FALLBACK_TIMEOUT_MS };
          controller.abort();
        }, CUSTOM_API_FALLBACK_TIMEOUT_MS);
        return await this.requestProvider(prompt, messages, schema, controller.signal, maxTokens, hints, {
          streaming: false,
          onProgress: handleProgress,
        });
      }
    } catch (error) {
      if (attemptState.timeout !== null) {
        throw new CustomApiTimeoutError(attemptState.timeout.bound, attemptState.timeout.ms);
      }
      throw error;
    } finally {
      watchdog.stop();
      if (fallbackTimer !== null) clearTimeout(fallbackTimer);
      // Each attempt registers its own listener; leaving it attached leaks one closure per retry
      // and keeps aborting an already-settled request.
      if (signal) {
        signal.removeEventListener('abort', abortHandler);
      }
    }
  }

  /**
   * Routes a batch to the transport its provider needs, enforcing the completions token floor.
   *
   * @param prompt - Prompt string.
   * @param messages - Optional structured ChatMessage array.
   * @param schema - Strict keyed JSON schema for this batch.
   * @param signal - AbortSignal.
   * @param maxTokens - Optional maximum tokens allowed.
   * @param hints - Request hints carrying the output space left in the model window.
   * @param transport - Streaming mode and progress hook for this attempt.
   * @returns Provider response text.
   */
  private async requestProvider(
    prompt: string,
    messages: LlmChatMessage[] | undefined,
    schema: Record<string, unknown> | undefined,
    signal: AbortSignal,
    maxTokens: number | undefined,
    hints: LlmRequestHints | undefined,
    transport: ProviderTransport
  ): Promise<string> {
    // The completion floor must never push input + output past the model window; when a single
    // oversized segment leaves less output space than the floor, the remaining space wins.
    const floor = hints?.maxAvailableOutput !== undefined
      ? Math.min(this.completionTokenFloor, Math.max(64, hints.maxAvailableOutput))
      : this.completionTokenFloor;
    const effectiveMaxTokens = Math.min(
      Math.max(maxTokens ?? floor, floor),
      this.maxOutputTokensCap ?? Number.POSITIVE_INFINITY,
    );

    switch (this.config.provider) {
      case 'openai':
      case 'openai-compatible':
        return this.requestOpenAiChat(prompt, messages, schema, signal, effectiveMaxTokens, transport);
      case 'claude':
      case 'gemini':
        return this.requestViaAiSdk(prompt, messages, signal, effectiveMaxTokens, transport);
      default: {
        const unreachable: never = this.config.provider;
        throw new Error(`Unsupported Custom API provider: ${String(unreachable)}`);
      }
    }
  }

  /**
   * Sends a batch to an OpenAI-shaped chat-completions endpoint with the resolved `response_format`.
   *
   * If the endpoint answers 400 to the structured request, the tier is downgraded once for this
   * engine instance and the batch is re-sent as a bare prompt-only request (no `response_format`,
   * no token ceiling) so unsupported-parameter endpoints still translate the page.
   *
   * @param prompt - Prompt string used when no structured messages exist.
   * @param messages - Structured system and user turns.
   * @param schema - Strict keyed JSON schema for this batch.
   * @param signal - AbortSignal.
   * @param maxTokens - Token ceiling for the structured attempt.
   * @param transport - Streaming mode and progress hook for this attempt.
   * @returns Raw completion text.
   */
  private async requestOpenAiChat(
    prompt: string,
    messages: LlmChatMessage[] | undefined,
    schema: Record<string, unknown> | undefined,
    signal: AbortSignal,
    maxTokens: number,
    transport: ProviderTransport
  ): Promise<string> {
    const root = this.config.provider === 'openai' ? OPENAI_API_ROOT : this.getCompatibleApiRoot();
    const chatMessages = messages && messages.length > 0
      ? messages
      : [{ role: 'user' as const, content: prompt }];
    const outputMode = this.resolveOutputMode();

    if (outputMode !== 'prompt-only') {
      try {
        const reply = await requestStructuredChatCompletion({
          root,
          apiKey: this.config.apiKey,
          model: this.config.modelName,
          messages: chatMessages,
          mode: outputMode,
          schema: schema ?? this.buildEmptySchema(),
          maxTokens,
          requireSchemaParameters: this.isOpenRouter(root),
          signal,
          stream: transport.streaming,
          onProgress: transport.onProgress,
        });
        this.logFinishReason(reply.finishReason, maxTokens);
        return reply.text;
      } catch (error) {
        if (!(error instanceof StructuredOutputUnsupportedError)) throw error;
        this.structuredOutputDegraded = true;
        console.warn(
          `[CustomApiEngine] ${this.config.modelName} rejected ${outputMode} output (${error.message}); ` +
          `degrading to prompt-only for this engine instance.`
        );
      }
    }

    const reply = await requestStructuredChatCompletion({
      root,
      apiKey: this.config.apiKey,
      model: this.config.modelName,
      messages: chatMessages,
      mode: 'prompt-only',
      schema: schema ?? this.buildEmptySchema(),
      // The rejection may have been caused by the token ceiling parameter itself (reasoning
      // models reject `max_tokens`), so the degraded request omits it entirely.
      maxTokens: undefined,
      requireSchemaParameters: false,
      signal,
      stream: transport.streaming,
      onProgress: transport.onProgress,
    });
    this.logFinishReason(reply.finishReason, undefined);
    return reply.text;
  }

  /**
   * Sends a batch through the Vercel AI SDK for providers without a `response_format` field.
   *
   * Streams with the AI SDK's first-chunk, inter-chunk and total timeouts; if the provider rejects
   * streaming before any text arrived, raises `StreamingUnsupportedError` so the attempt retries
   * once with `generateText` under the fixed fallback timeout.
   *
   * @param prompt - Prompt string used when no structured messages exist.
   * @param messages - Structured system and user turns.
   * @param signal - AbortSignal.
   * @param maxTokens - Token ceiling for this batch.
   * @param transport - Streaming mode and progress hook for this attempt.
   * @returns Raw completion text.
   */
  private async requestViaAiSdk(
    prompt: string,
    messages: LlmChatMessage[] | undefined,
    signal: AbortSignal,
    maxTokens: number,
    transport: ProviderTransport
  ): Promise<string> {
    const model = this.getLanguageModel();

    const systemMsg = messages?.find((m) => m.role === 'system');
    const nonSystemMsgs = messages
      ? messages.filter((m) => m.role !== 'system')
      : [{ role: 'user' as const, content: prompt }];

    const formattedMessages: ModelMessage[] =
      nonSystemMsgs.length > 0
        ? (nonSystemMsgs as ModelMessage[])
        : [{ role: 'user', content: prompt }];

    const request = {
      model,
      instructions: systemMsg?.content,
      messages: formattedMessages,
      maxOutputTokens: maxTokens,
      abortSignal: signal,
    };

    if (transport.streaming) {
      // streamText reports the provider failure through `onError` and rejects `textStream` with a
      // generic NoOutputGeneratedError, so keep the real error for classification and diagnostics.
      const streamState = { error: null as unknown };
      const result = streamText({
        ...request,
        timeout: {
          firstChunkMs: CUSTOM_API_FIRST_TOKEN_MS,
          chunkMs: CUSTOM_API_IDLE_MS,
          totalMs: CUSTOM_API_CEILING_MS,
        },
        onChunk: ({ chunk }) => {
          if (
            (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') &&
            typeof chunk.text === 'string' &&
            chunk.text.length > 0
          ) {
            streamState.error = null;
            transport.onProgress();
          }
        },
        onError: ({ error }) => {
          streamState.error = error;
        },
      });

      let text = '';
      try {
        for await (const delta of result.textStream) {
          if (typeof delta !== 'string') {
            throw new Error('Provider response did not contain text content.');
          }
          text += delta;
        }
        const finishReason = await result.finishReason;
        if (streamState.error !== null) {
          throw streamState.error;
        }
        this.logFinishReason(finishReason, maxTokens);
        return text;
      } catch (error) {
        const providerError = streamState.error ?? error;
        const rejection = text.length === 0 ? this.toStreamingRejection(providerError) : null;
        if (rejection !== null) {
          throw new StreamingUnsupportedError(rejection.status, rejection.detail);
        }
        throw providerError;
      }
    }

    return this.generateViaAiSdk(request, maxTokens);
  }

  /**
   * Sends a batch through the non-streaming AI SDK call under the fixed fallback timeout.
   *
   * @param request - Model, prompt, token ceiling and abort signal shared with the streaming call.
   * @param maxTokens - Token ceiling that was requested, for finish-reason logging.
   * @returns Raw completion text.
   */
  private async generateViaAiSdk(
    request: Parameters<typeof generateText>[0],
    maxTokens: number
  ): Promise<string> {
    const result = await generateText({
      ...request,
      timeout: { totalMs: CUSTOM_API_FALLBACK_TIMEOUT_MS },
    });

    this.logFinishReason(result.finishReason, maxTokens);

    const text = result.text;
    if (typeof text !== 'string') {
      throw new Error(`Provider response did not contain text content.`);
    }
    return text;
  }

  /**
   * Classifies an AI SDK error as a streaming rejection when the provider refused the stream.
   *
   * Unwraps AI SDK `RetryError.lastError` so a retried 501 streaming rejection is still recognised.
   *
   * @param error - Caught error from `streamText`.
   * @returns HTTP status and detail for the rejection, or null when the failure is not a rejection.
   */
  private toStreamingRejection(error: unknown): { status: number; detail: string } | null {
    if (!error || typeof error !== 'object') return null;
    const err = error as {
      status?: unknown;
      statusCode?: unknown;
      message?: unknown;
      lastError?: unknown;
    };
    const status = typeof err.statusCode === 'number' ? err.statusCode : err.status;
    const message = typeof err.message === 'string' ? err.message : '';
    if (typeof status === 'number' && isStreamingRejectionStatus(status)) {
      return { status, detail: message || `HTTP ${status}` };
    }
    const lower = message.toLowerCase();
    if (lower.includes('stream') && (lower.includes('not support') || lower.includes('unsupported'))) {
      return { status: typeof status === 'number' ? status : 0, detail: message };
    }
    if (err.lastError !== undefined && err.lastError !== error) {
      return this.toStreamingRejection(err.lastError);
    }
    return null;
  }

  /**
   * Logs the completion stop reason so truncated batches and filtered replies are visible.
   *
   * @param finishReason - Provider stop reason.
   * @param maxTokens - Token ceiling that was requested, when one was sent.
   */
  private logFinishReason(finishReason: string, maxTokens: number | undefined): void {
    this.lastCompletionTruncated = finishReason === 'length';
    if (this.lastCompletionTruncated) {
      console.warn(
        `[CustomApiEngine] Generation hit the completion token limit (${maxTokens ?? 'provider default'}). Output may be truncated.`
      );
    } else if (finishReason === 'content_filter' || finishReason === 'content-filter') {
      console.warn('[CustomApiEngine] Generation stopped by upstream content filter.');
    } else if (finishReason === 'error') {
      console.error('[CustomApiEngine] Generation encountered an upstream error.');
    }
  }

  /**
   * Checks whether a resolved API root belongs to OpenRouter.
   *
   * @param root - Normalized API root without a trailing slash.
   * @returns True when the host is OpenRouter or one of its subdomains.
   */
  private isOpenRouter(root: string): boolean {
    try {
      const host = new URL(root).hostname.toLowerCase();
      return host === OPENROUTER_HOST_SUFFIX || host.endsWith(`.${OPENROUTER_HOST_SUFFIX}`);
    } catch {
      return false;
    }
  }

  /**
   * Provides a valid schema placeholder when the base engine has no batch slots to describe.
   *
   * @returns Schema accepting an empty keyed object.
   */
  private buildEmptySchema(): Record<string, unknown> {
    return { type: 'object', properties: {}, required: [], additionalProperties: false };
  }

  /**
   * Checks if an error is transient for retry.
   *
   * @param error - Caught error.
   * @returns Whether error is transient.
   */
  private isTransientFailure(error: unknown): boolean {
    if (!error) return false;
    if (error instanceof CustomApiTimeoutError || error instanceof StreamingUnsupportedError) return false;
    const err = error as { status?: number; statusCode?: number; name?: string; message?: string };
    if (err.name === 'AbortError') return false;
    const status = err.status ?? err.statusCode;
    if (typeof status === 'number') {
      return status === 408 || status === 429 || status >= 500;
    }
    const msg = String(err.message || '');
    if (msg.includes('429') || msg.includes('500') || msg.includes('502') || msg.includes('503') || msg.includes('504')) {
      return true;
    }
    return false;
  }
}
