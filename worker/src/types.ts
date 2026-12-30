/**
 * Common Types for Cloudflare Translation Microservice
 */

export interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ResponseFormatJsonSchema {
  type: 'json_schema';
  json_schema: {
    name: string;
    strict?: boolean;
    schema: Record<string, unknown>;
  };
}

export interface ResponseFormatJsonObject {
  type: 'json_object';
}

export type ResponseFormat = ResponseFormatJsonSchema | ResponseFormatJsonObject;

export interface OpenAIChatRequest {
  model: string;
  messages: OpenAIMessage[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  response_format?: ResponseFormat;
  reasoning_effort?: 'low' | 'medium' | 'high';
  /** Optional client abort timeout in milliseconds; absent means a legacy 15 s client. */
  client_timeout_ms?: number;
}

export interface OpenAIChatChoice {
  index: number;
  message: OpenAIMessage;
  finish_reason: 'stop' | 'length' | string;
}

export interface OpenAIChatUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface OpenAIChatResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: OpenAIChatChoice[];
  usage: OpenAIChatUsage;
}

export interface OpenAIErrorResponse {
  error: {
    message: string;
    type: string;
    code: string;
    param?: string;
    /** Coarse whole-pool failure cause; never contains route ids or upstream text. */
    cause?: string;
  };
}

export interface UserQuotaRecord {
  windowStart: number;
  usedCount: number;
  attemptCount: number;
}

/**
 * Rolling quota window applied to one user bucket.
 *
 * The default policy is the 100-success / 250-attempt rolling day for Google users. A dedicated
 * policy lets a narrow operational identity (the production deploy smoke token) use its own
 * bucket and hourly cap without changing any Google user's allowance.
 */
export interface QuotaPolicy {
  /** Successful translations allowed per rolling window. */
  limit: number;
  /** Rolling window length in milliseconds. */
  windowMs: number;
  /** Total attempts allowed per rolling window. */
  attemptLimit: number;
  /** Persist the user attempt snapshot after this many attempts. */
  attemptFlushEvery: number;
  /** Human-readable window unit used in quota error messages. */
  period: 'day' | 'hour';
}

export interface ProviderCircuitState {
  state: 'CLOSED' | 'OPEN' | 'HALF-OPEN';
  cooldownUntil: number;
  consecutiveFailures: number;
  /** Timestamp of the last failure that counted toward the 5xx/timeout streak. */
  lastFailureAt: number;
  generation: number;
  /** Timestamp the current HALF-OPEN probe was acquired; 0 when none. */
  halfOpenProbeAt: number;
  inFlightCount: number;
  currentSecondWindow: number;
  secondCount: number;
  currentMinuteWindow: number;
  minuteCount: number;
  currentDayWindow: string;
  dayCount: number;
  /** Minute window and consumed tokens for TPM accounting. */
  tokenMinuteWindow: number;
  tokenMinuteCount: number;
  /** Day window and consumed tokens for TPD accounting. */
  tokenDayWindow: string;
  tokenDayCount: number;
}

export interface TranslationQuotaInfo {
  remaining: number;
  limit: number;
  resetsAt: number;
}

export interface ProviderAttemptLog {
  routeId: string;
  model: string;
  statusCode?: number;
  latencyMs?: number;
  errorType?: string;
}

export interface ProviderMetadata {
  routeId?: string;
  model?: string;
  actualModel?: string;
  attempts?: ProviderAttemptLog[];
  totalAttempts?: number;
}

export interface TranslationResult {
  status: number;
  body: OpenAIChatResponse | OpenAIErrorResponse | Record<string, unknown>;
  quota?: TranslationQuotaInfo;
  providerMetadata?: ProviderMetadata;
  /** Whole seconds the caller should wait before retrying a whole-pool failure. */
  retryAfterSeconds?: number;
}

export interface Env {
  SHARED_POOL: DurableObjectNamespace;
  AI?: any; // Cloudflare Workers AI binding
  GOOGLE_CLIENT_ID?: string;
  /**
   * Optional Chrome Extension OAuth client ID. Tokens minted by silent
   * `chrome.identity.getAuthToken` refreshes carry this client as their
   * audience, so accepting it here keeps long sessions authenticated.
   */
  GOOGLE_EXTENSION_CLIENT_ID?: string;
  JWT_SALT?: string;
  OPENROUTER_API_KEY?: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  TYPHOON_API_KEY?: string;
  HMS_API_KEY?: string;
  /** Enables GET /internal/provider-health. Unset means the route answers 404. */
  PROVIDER_HEALTH_TOKEN?: string;
  /**
   * Deployment environment name. Staging sets `staging`; undefined or `production` is treated as
   * production. The deploy smoke token is only accepted in production.
   */
  ENVIRONMENT?: string;
  /** Production-only bearer token accepted on protected routes for deploy smoke checks. */
  DEPLOY_SMOKE_TOKEN?: string;
  [key: string]: any;
}
