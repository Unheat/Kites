import type { CustomApiConfig } from './types';
import { clampStoryContextTokenBudget } from './storyContext';
import {
  CHATML_FRAMING_TOKENS,
  DEFAULT_LLM_MAX_INPUT_TOKENS,
} from './translation/tokenEstimation';

const SUPPORTED_PROVIDERS = new Set<CustomApiConfig['provider']>(['openai', 'openai-compatible', 'gemini', 'claude']);

/**
 * Checks whether a persisted or user-supplied value is a supported Custom API provider.
 *
 * @param value - Unknown provider value read from storage or a UI control.
 * @returns True when the value is one of the supported provider ids.
 */
export function isCustomApiProvider(value: unknown): value is CustomApiConfig['provider'] {
  return typeof value === 'string' && SUPPORTED_PROVIDERS.has(value as CustomApiConfig['provider']);
}

/** Default Custom API context window in tokens when the user does not configure one. */
export const CUSTOM_API_DEFAULT_CONTEXT_WINDOW = 8192;
/** Minimum configurable Custom API context window in tokens. */
export const CUSTOM_API_MIN_CONTEXT_WINDOW = 2048;
/** Maximum configurable Custom API context window in tokens. */
export const CUSTOM_API_MAX_CONTEXT_WINDOW = 131072;

/** Default Custom API max input tokens when no explicit window or input budget is configured. */
export const CUSTOM_API_DEFAULT_MAX_INPUT_TOKENS = DEFAULT_LLM_MAX_INPUT_TOKENS;
/** Default Custom API max output tokens when no explicit window or output budget is configured. */
export const CUSTOM_API_DEFAULT_MAX_OUTPUT_TOKENS = 4096;
/** Minimum configurable Custom API max input tokens. */
export const CUSTOM_API_MIN_INPUT_TOKENS = 512;
/** Maximum configurable Custom API max input tokens. */
export const CUSTOM_API_MAX_INPUT_TOKENS = 131072;
/** Minimum configurable Custom API max output tokens. */
export const CUSTOM_API_MIN_OUTPUT_TOKENS = 64;
/** Maximum configurable Custom API max output tokens. */
export const CUSTOM_API_MAX_OUTPUT_TOKENS = 65536;
/** Output tokens reserved when an explicit context window is configured (capped at half the window). */
export const CUSTOM_API_OUTPUT_RESERVE_TOKENS = 4096;
/** Minimum completion floor for an explicit small context window. */
export const CUSTOM_API_MIN_COMPLETION_TOKENS = 512;

/**
 * Clamps a configured Custom API context window into the supported range.
 *
 * @param value - Unknown configured context window.
 * @returns Integer window clamped to 2048..131072, or undefined when the value is not a finite number.
 */
export function clampCustomApiContextWindow(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(CUSTOM_API_MAX_CONTEXT_WINDOW, Math.max(CUSTOM_API_MIN_CONTEXT_WINDOW, Math.round(value)));
}

/**
 * Clamps a configured Custom API max input token budget into the supported range.
 *
 * @param value - Unknown configured max input tokens.
 * @returns Integer budget clamped to 512..131072, or undefined when the value is not a finite number.
 */
export function clampCustomApiMaxInputTokens(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(CUSTOM_API_MAX_INPUT_TOKENS, Math.max(CUSTOM_API_MIN_INPUT_TOKENS, Math.round(value)));
}

/**
 * Clamps a configured Custom API max output token budget into the supported range.
 *
 * @param value - Unknown configured max output tokens.
 * @returns Integer budget clamped to 64..65536, or undefined when the value is not a finite number.
 */
export function clampCustomApiMaxOutputTokens(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.min(CUSTOM_API_MAX_OUTPUT_TOKENS, Math.max(CUSTOM_API_MIN_OUTPUT_TOKENS, Math.round(value)));
}

/** Effective token budgets for one Custom API configuration. */
export interface CustomApiTokenBudgets {
  /** Effective context window in tokens. */
  contextWindow: number;
  /** Effective maximum input prompt tokens per request. */
  maxInputTokens: number;
  /** Effective maximum output completion tokens per request. */
  maxOutputTokens: number;
}

/**
 * Resolves the effective context window and input/output token budgets for a Custom API config.
 *
 * Unset fields keep the historical defaults: an 8192-token window with a 4000-token input budget
 * and a 4096-token output budget. An explicit context window derives the input budget and output
 * budget from the window (`reserve = min(4096, floor(window / 2))`). Explicit `maxInputTokens` or
 * `maxOutputTokens` override those derived defaults, then both budgets are clamped so
 * `maxInputTokens + maxOutputTokens + CHATML_FRAMING_TOKENS` never exceeds the window.
 *
 * @param config - Saved or in-progress Custom API token settings.
 * @returns The effective window and token budgets.
 */
export function resolveCustomApiTokenBudgets(
  config: Pick<CustomApiConfig, 'contextWindow' | 'maxInputTokens' | 'maxOutputTokens'>
): CustomApiTokenBudgets {
  const explicitWindow = clampCustomApiContextWindow(config.contextWindow);
  const contextWindow = explicitWindow ?? CUSTOM_API_DEFAULT_CONTEXT_WINDOW;
  const reserve = Math.min(CUSTOM_API_OUTPUT_RESERVE_TOKENS, Math.floor(contextWindow / 2));
  const derivedOutput = explicitWindow !== undefined
    ? Math.max(CUSTOM_API_MIN_COMPLETION_TOKENS, reserve)
    : CUSTOM_API_DEFAULT_MAX_OUTPUT_TOKENS;
  const derivedInput = explicitWindow !== undefined
    ? Math.max(CUSTOM_API_MIN_INPUT_TOKENS, contextWindow - reserve - CHATML_FRAMING_TOKENS)
    : CUSTOM_API_DEFAULT_MAX_INPUT_TOKENS;
  const explicitInput = clampCustomApiMaxInputTokens(config.maxInputTokens);
  const explicitOutput = clampCustomApiMaxOutputTokens(config.maxOutputTokens);

  const maxOutputTokens = Math.min(
    explicitOutput ?? derivedOutput,
    Math.max(CUSTOM_API_MIN_OUTPUT_TOKENS, contextWindow - CHATML_FRAMING_TOKENS - CUSTOM_API_MIN_INPUT_TOKENS),
  );
  const maxInputTokens = Math.min(
    explicitInput ?? derivedInput,
    Math.max(CUSTOM_API_MIN_INPUT_TOKENS, contextWindow - maxOutputTokens - CHATML_FRAMING_TOKENS),
  );
  return { contextWindow, maxInputTokens, maxOutputTokens };
}

export {
  STRUCTURED_OUTPUT_MODES,
  isStructuredOutputModeId,
  type StructuredOutputModeId,
} from './translation/outputModes';

import {
  isStructuredOutputModeId,
  type StructuredOutputModeId,
} from './translation/outputModes';

/**
 * Host to structured-output tier table.
 *
 * Only OpenAI-shaped chat-completions endpoints can be given a `response_format`, so this
 * table exists to pick the strongest tier a host is known to accept. Hosts absent from the
 * table (local Ollama/vLLM servers, unknown proxies, search-only endpoints) fall back to
 * `prompt-only` because an unrecognized `response_format` is a hard 400 on those servers.
 */
export const STRUCTURED_OUTPUT_HOST_MODES: ReadonlyArray<{ host: string; mode: StructuredOutputModeId }> = [
  // Native strict json_schema (grammar-constrained decoding).
  { host: 'api.openai.com', mode: 'json-schema' },
  { host: 'openrouter.ai', mode: 'json-schema' },
  { host: 'api.groq.com', mode: 'json-schema' },
  { host: 'api.fireworks.ai', mode: 'json-schema' },
  { host: 'api.together.xyz', mode: 'json-schema' },
  { host: 'api.together.ai', mode: 'json-schema' },
  { host: 'api.mistral.ai', mode: 'json-schema' },
  { host: 'api.cerebras.ai', mode: 'json-schema' },
  { host: 'api.sambanova.ai', mode: 'json-schema' },
  { host: 'api.x.ai', mode: 'json-schema' },
  { host: 'api.studio.nebius.ai', mode: 'json-schema' },
  { host: 'api.deepinfra.com', mode: 'json-schema' },
  // Valid JSON only: these answer 400 to `type: "json_schema"`. DeepSeek documents it as
  // "This response_format type is unavailable now"; Novita rejects it on most models.
  { host: 'api.deepseek.com', mode: 'json-object' },
  { host: 'api.novita.ai', mode: 'json-object' },
  { host: 'api.hyperbolic.xyz', mode: 'json-object' },
  { host: 'api.lepton.ai', mode: 'json-object' },
  // `api.opentyphoon.ai` is intentionally absent: a live probe showed it accepts `response_format`
  // but ignores it entirely, so it must stay on the `prompt-only` fallback. Do not add it here
  // based on a 200 response alone.
];

/**
 * Checks whether a provider's HTTP shape can carry a `response_format` field at all.
 *
 * Anthropic Messages and Google generateContent take provider-specific schema options that this
 * engine does not send, so they are pinned to `prompt-only` rather than advertised as schema-capable.
 *
 * @param provider - Saved provider kind.
 * @returns True for the OpenAI-shaped chat-completions providers.
 */
export function supportsStructuredOutputSelection(provider: CustomApiConfig['provider']): boolean {
  return provider === 'openai' || provider === 'openai-compatible';
}

/**
 * Resolves the structured-output tier a provider would use without an explicit user choice.
 *
 * @param provider - Saved provider kind.
 * @param baseUrl - Optional OpenAI-compatible base URL used for host detection.
 * @returns The detected tier; `prompt-only` when nothing can be proven.
 */
export function detectStructuredOutputMode(
  provider: CustomApiConfig['provider'],
  baseUrl?: string
): StructuredOutputModeId {
  switch (provider) {
    case 'openai':
      return 'json-schema';
    case 'gemini':
    case 'claude':
      return 'prompt-only';
    case 'openai-compatible': {
      if (!baseUrl?.trim()) return 'prompt-only';
      let host: string;
      try {
        host = new URL(baseUrl.trim()).hostname.toLowerCase();
      } catch {
        // A malformed URL cannot be attributed to a known host; the engine rejects it later.
        return 'prompt-only';
      }
      const match = STRUCTURED_OUTPUT_HOST_MODES.find(
        (entry) => host === entry.host || host.endsWith(`.${entry.host}`)
      );
      return match ? match.mode : 'prompt-only';
    }
    default: {
      const unreachable: never = provider;
      throw new Error(`Unsupported Custom API provider: ${String(unreachable)}`);
    }
  }
}

/**
 * Resolves the effective structured-output tier for a saved configuration.
 *
 * An explicit user choice always wins over detection so a user can force `json-schema` on a host
 * the table does not know, or force `prompt-only` on a host whose schema support is broken.
 *
 * @param provider - Saved provider kind.
 * @param baseUrl - Optional OpenAI-compatible base URL.
 * @param explicitMode - Persisted tier choice, if any.
 * @returns The tier the engine must request.
 */
export function resolveStructuredOutputMode(
  provider: CustomApiConfig['provider'],
  baseUrl: string | undefined,
  explicitMode: unknown
): StructuredOutputModeId {
  if (supportsStructuredOutputSelection(provider) && isStructuredOutputModeId(explicitMode)) {
    return explicitMode;
  }
  return detectStructuredOutputMode(provider, baseUrl);
}

/** Machine-readable reason a compatible base URL was rejected. */
export type CompatibleBaseUrlErrorCode = 'invalid-url' | 'insecure-url';

/**
 * Validates and normalizes a user-configured OpenAI-compatible API root.
 *
 * @param baseUrl - The API root entered by the user.
 * @returns A normalized API root, or an explanatory validation error with its error code.
 */
export function validateCompatibleBaseUrl(baseUrl: string): {
  normalized?: string;
  error?: string;
  errorCode?: CompatibleBaseUrlErrorCode;
} {
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch {
    return { error: 'Base URL must be an absolute HTTP(S) URL.', errorCode: 'invalid-url' };
  }
  const localhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if ((url.protocol !== 'https:' && !(localhost && url.protocol === 'http:')) || url.username || url.password) {
    return {
      error: 'Base URL must use HTTPS (or HTTP localhost) and cannot contain credentials.',
      errorCode: 'insecure-url',
    };
  }
  const normalized = url.toString()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '');
  return { normalized };
}

/**
 * Validates a saved custom API configuration without exposing its credential.
 *
 * @param value - Unknown persisted configuration data.
 * @returns A normalized configuration or undefined when it is malformed.
 */
export function normalizeCustomApiConfig(value: unknown): CustomApiConfig | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const config = value as Partial<CustomApiConfig>;
  if (typeof config.id !== 'string' || !config.id.trim() || typeof config.modelName !== 'string' || !config.modelName.trim() || typeof config.apiKey !== 'string' || !config.apiKey.trim() || !isCustomApiProvider(config.provider)) {
    return undefined;
  }
  const customPrompt = typeof config.customPrompt === 'string' && config.customPrompt.trim()
    ? config.customPrompt.trim().slice(0, 4000)
    : undefined;
  const provider = config.provider as CustomApiConfig['provider'];

  // Storage boundary: an unreadable or retired outputMode must be dropped, never trusted,
  // and never allowed to fail the whole configuration read.
  const outputMode = supportsStructuredOutputSelection(provider) && isStructuredOutputModeId(config.outputMode)
    ? config.outputMode
    : undefined;
  // Story context is opt-in: only an explicit true survives; false and absent stay omitted so
  // configurations saved before the field existed keep their exact shape.
  const storyContextEnabled = config.storyContextEnabled === true;
  const contextWindow = clampCustomApiContextWindow(config.contextWindow);
  const maxInputTokens = clampCustomApiMaxInputTokens(config.maxInputTokens);
  const maxOutputTokens = clampCustomApiMaxOutputTokens(config.maxOutputTokens);
  const storyContextTokenBudget = typeof config.storyContextTokenBudget === 'number'
    && Number.isFinite(config.storyContextTokenBudget)
    ? clampStoryContextTokenBudget(config.storyContextTokenBudget)
    : undefined;
  const storyContextFields = {
    ...(storyContextEnabled ? { storyContextEnabled: true } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(storyContextTokenBudget !== undefined ? { storyContextTokenBudget } : {}),
  };
  const tokenBudgetFields = {
    ...(maxInputTokens !== undefined ? { maxInputTokens } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
  };

  if (provider === 'openai-compatible') {
    if (typeof config.baseUrl !== 'string') return undefined;
    const { normalized } = validateCompatibleBaseUrl(config.baseUrl);
    if (!normalized) return undefined;
    return {
      id: config.id.trim(),
      provider,
      modelName: config.modelName.trim(),
      apiKey: config.apiKey.trim(),
      baseUrl: normalized,
      ...(customPrompt ? { customPrompt } : {}),
      ...(outputMode ? { outputMode } : {}),
      ...storyContextFields,
      ...tokenBudgetFields,
    };
  }
  return {
    id: config.id.trim(),
    provider,
    modelName: config.modelName.trim(),
    apiKey: config.apiKey.trim(),
    ...(customPrompt ? { customPrompt } : {}),
    ...(outputMode ? { outputMode } : {}),
    ...storyContextFields,
    ...tokenBudgetFields,
  };
}
