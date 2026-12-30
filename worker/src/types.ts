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
  /**
   * Deployment environment marker set by wrangler `vars`: `production` at the top level and
   * `staging` under `env.staging`. Unset is treated as production (fail closed).
   */
  ENVIRONMENT?: 'production' | 'staging';
  /**
   * Staging-only machine bearer token for the headless worker smoke. Registered as an auth
   * provider only when `ENVIRONMENT === 'staging'` and this secret is non-empty; production
   * never accepts it.
   */
  E2E_BEARER_TOKEN?: string;
  /** Enables GET /internal/provider-health. Unset means the route answers 404. */
  PROVIDER_HEALTH_TOKEN?: string;
  [key: string]: any;
}
