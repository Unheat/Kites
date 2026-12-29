/**
 * Declarative Provider Route Configuration and Canonical Capability Catalog
 *
 * Single Source of Truth for provider routes, quality tiers, and output mode capabilities.
 * All quota limits (RPM, RPS, RPD) are historical unverified configured guards, not confirmed account quotas.
 */

export { STRUCTURED_OUTPUT_MODES as OUTPUT_MODES } from '../../../src/shared/translation/outputModes';
export type { StructuredOutputModeId as OutputModeCapability } from '../../../src/shared/translation/outputModes';
import type { StructuredOutputModeId as OutputModeCapability } from '../../../src/shared/translation/outputModes';

/** Canonical verification evidence states */
export const VERIFICATION_EVIDENCE_STATES = [
  { id: 'probed', description: 'Live request verified in current environment' },
  { id: 'documented', description: 'Documented in official provider specifications but unverified live' },
  { id: 'unknown', description: 'Verification state unconfirmed or absent from official documentation' },
] as const;

export type VerificationEvidenceState = (typeof VERIFICATION_EVIDENCE_STATES)[number]['id'];

/** Canonical quality tiers */
export const QUALITY_TIERS = [
  { id: 'high', rank: 1, description: 'Large multi-billion parameter flagships' },
  { id: 'medium', rank: 2, description: 'Efficient mid-sized models' },
  { id: 'emergency', rank: 3, description: 'Minimal parameter emergency fallback' },
] as const;

export type QualityTier = (typeof QUALITY_TIERS)[number]['id'];

/**
 * Protocol-specific request parameters a route needs beyond the canonical chat body.
 * Keep these in the catalog so adapters never branch on provider ids.
 */
export interface ProviderRequestOptions {
  /**
   * Send `include_reasoning`. This only controls whether the reasoning text is returned; the tokens
   * are still generated and billed, so it is not a way to turn thinking off.
   */
  includeReasoning?: boolean;
  /** Send `reasoning_effort` when the upstream accepts a reasoning budget. */
  reasoningEffort?: 'low' | 'medium' | 'high';
  /** Send `reasoning_format` (Groq Qwen routes request parsed reasoning markers). */
  reasoningFormat?: 'parsed';
  /** Send OpenRouter's `provider.require_parameters` feature-routing flag. */
  requireParameters?: boolean;
}

/**
 * Gemini structured-output field name. The two fields are alternatives; never send both.
 */
export type GeminiSchemaParam = 'responseSchema' | 'responseJsonSchema';

export interface ProviderRouteConfig {
  /** Unique ID for health tracking and internal metrics */
  id: string;
  /** Human-readable label */
  name: string;
  /** Toggle route eligibility */
  enabled: boolean;
  /** Waterfall precedence: 1 is top primary, 2 is secondary, etc. */
  priority: number;
  /** Model quality tier for routing selection */
  qualityTier: QualityTier;
  /** Adapter protocol */
  type: 'openai-compatible' | 'workers-ai' | 'gemini';
  /** Base URL (omitted for native workers-ai) */
  baseUrl?: string;
  /** Upstream model name */
  modelName: string;
  /** Environment variable name storing secret API key (omitted for workers-ai) */
  apiKeyEnvVar?: string;
  /** Custom headers required by specific providers (e.g. OpenRouter HTTP-Referer) */
  customHeaders?: Record<string, string>;
  /** Requests per second guard (unverified configured guard) */
  rpsLimit?: number;
  /** Requests per minute guard (unverified configured guard) */
  rpmLimit?: number;
  /** Tokens per minute guard, provider-documented where available; whichever limit trips first wins. */
  tpmLimit?: number;
  /** Tokens per day guard, provider-documented where available. */
  tpdLimit?: number;
  /** Requests per day guard (unverified configured guard) */
  rpdLimit?: number;
  /** Maximum concurrent in-flight requests permitted for this route */
  maxInflight?: number;
  /** Baseline timeout in milliseconds */
  defaultTimeoutMs?: number;
  /**
   * Whether this model can spend completion tokens on private reasoning.
   *
   * Reasoning is charged to the same `max_tokens` box as the answer, so a thinking model given only
   * the answer budget can spend it all thinking and return an empty or truncated object. Routes that
   * set this receive {@link REASONING_OUTPUT_HEADROOM} on top. Kept separate from
   * `requestOptions.reasoningEffort` on purpose: that field says what we send on the wire, this one
   * says what the model actually does, and a proxy route (`openrouter/free`) does the latter without
   * the former.
   */
  thinking?: boolean;
  /** Structured output mode capability supported by this provider */
  outputCapability: OutputModeCapability;
  /** Verification status of model capability and endpoint */
  verificationEvidence: VerificationEvidenceState;
  /** Optional upstream-specific request parameters. */
  requestOptions?: ProviderRequestOptions;
  /** Gemini only: which structured-output field this endpoint accepts. */
  schemaParam?: GeminiSchemaParam;
}

export const PROVIDER_ROUTES: ProviderRouteConfig[] = [
  // 1. Groq GPT OSS 120B (Primary baseline flagship, 30 RPM, 1,000 RPD guard)
  // Strict JSON schema is officially documented by Groq; live probe unverified.
  {
    id: 'groq-gpt-oss-120b',
    name: 'Groq GPT OSS 120B',
    enabled: true,
    priority: 1,
    qualityTier: 'high',
    type: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    modelName: 'openai/gpt-oss-120b',
    apiKeyEnvVar: 'GROQ_API_KEY',
    rpmLimit: 30,
    rpdLimit: 1000,
    tpmLimit: 8000,
    tpdLimit: 200000,
    maxInflight: 3,
    defaultTimeoutMs: 3500,
    outputCapability: 'json-schema',
    requestOptions: { includeReasoning: false, reasoningEffort: 'low' },
    thinking: true,
    verificationEvidence: 'documented',
  },

  // 2. Groq Qwen 3.8 27B (Secondary baseline, 30 RPM, 1,000 RPD guard)
  {
    id: 'groq-qwen-3.8',
    name: 'Groq Qwen 3.8 27B',
    enabled: true,
    priority: 2,
    qualityTier: 'medium',
    type: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    modelName: 'qwen/qwen3.8-27b',
    apiKeyEnvVar: 'GROQ_API_KEY',
    rpmLimit: 30,
    rpdLimit: 1000,
    tpmLimit: 8000,
    tpdLimit: 200000,
    maxInflight: 3,
    defaultTimeoutMs: 3000,
    outputCapability: 'json-schema',
    requestOptions: { reasoningFormat: 'parsed' },
    thinking: true,
    verificationEvidence: 'documented',
  },

  // 3. Groq GPT OSS 20B (Tertiary baseline, 30 RPM, 1,000 RPD guard)
  {
    id: 'groq-gpt-oss-20b',
    name: 'Groq GPT OSS 20B',
    enabled: true,
    priority: 3,
    qualityTier: 'medium',
    type: 'openai-compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    modelName: 'openai/gpt-oss-20b',
    apiKeyEnvVar: 'GROQ_API_KEY',
    rpmLimit: 30,
    rpdLimit: 1000,
    tpmLimit: 8000,
    tpdLimit: 200000,
    maxInflight: 3,
    defaultTimeoutMs: 3000,
    outputCapability: 'json-schema',
    requestOptions: { includeReasoning: false, reasoningEffort: 'low' },
    thinking: true,
    verificationEvidence: 'documented',
  },

  // 4. 100milionseek DeepSeek V4.1 Flash (Priority+ sponsorship through 2027-03-28: 300M tokens/day,
  // 15 RPM, 10 concurrent; docs list 198K context, 64K max output, streaming + tool calls, and no
  // response_format field).
  // Live probe 2026-12-28: HTTP 200 authenticated; 3/3 rounds returned shape-valid keyed JSON with
  // graded English translations (こんにちは。/ 谢谢你！ -> {"b0":"Hello.","b1":"Thank you!"}); latencies
  // 3.3–7.2 s (one 25.4 s cold prompt-mode). Enforcement probe: json-schema IS enforced (a
  // contradictory alpha/beta schema returned {"alpha":"ZZZ-ONLY","beta":"TEST"}) and json-object IS
  // enforced too ({"answer":"hello world"} for a prose prompt), so this route declares json-schema.
  // Latency caveat: the provider status page reports a median full answer of 16.9 s (free) / 19.5 s
  // (paid) against the 12 s per-route ceiling (MAX_TIMEOUT_MS); long batches may time out. Do not
  // silently raise MAX_TIMEOUT_MS to hide that.
  {
    id: 'hms-deepseek-v4.1-flash',
    name: '100milionseek DeepSeek V4.1 Flash',
    enabled: true,
    priority: 4,
    qualityTier: 'high',
    type: 'openai-compatible',
    baseUrl: 'https://100milionseek.top/v1',
    modelName: 'deepseek-v4.1-flash-free',
    apiKeyEnvVar: 'HMS_API_KEY',
    rpmLimit: 15,
    tpdLimit: 300_000_000,
    maxInflight: 10,
    defaultTimeoutMs: 12000,
    outputCapability: 'json-schema',
    verificationEvidence: 'probed',
  },

  // 5. OpenTyphoon Typhoon 2.5 30B A3B (Thai-first free tier; documented limit 5 req/s, 200 req/m)
  // Live probe 2026-11: the endpoint ACCEPTS `response_format` but does not enforce it. A
  // deliberately contradictory strict schema (keys alpha/beta, enum ["ZZZ-ONLY"]), a nested
  // array-of-object schema, and even a malformed schema all returned the prompt-driven
  // {"b0","b1"} with HTTP 200. HTTP 200 is therefore not evidence of schema enforcement here, so
  // this route stays `prompt-only`: keys are prompt-enforced and validated after the fact.
  // The same probe confirmed `max_tokens` > 16384 is rejected and 16384 is accepted, while the
  // docs claim an 8192 shared ceiling; the shared MAX_POOL_OUTPUT_TOKENS ceiling stays far below
  // either number, so the stale doc figure never binds.
  {
    id: 'typhoon-30b-a3b',
    name: 'Typhoon 2.5 30B A3B',
    enabled: true,
    priority: 5,
    qualityTier: 'medium',
    type: 'openai-compatible',
    baseUrl: 'https://api.opentyphoon.ai/v1',
    modelName: 'typhoon-v2.5-30b-a3b-instruct',
    apiKeyEnvVar: 'TYPHOON_API_KEY',
    rpsLimit: 5,
    rpmLimit: 200,
    // Concurrency guard: 4 slots ÷ 4 s timeout = 60 RPM, ÷ 2 s median = 120 RPM, both under the
    // documented 200 RPM / 5 RPS. The RPM guard remains the backstop and spills to Gemma.
    maxInflight: 4,
    defaultTimeoutMs: 4000,
    outputCapability: 'prompt-only',
    verificationEvidence: 'probed',
  },

  // 6. Google AI Studio Gemma 4 26B (14.4k RPD guard, 30 RPM guard, Structured JSON Schema)
  {
    id: 'gemma-4-26b',
    name: 'Google Gemma 4 26B',
    enabled: true,
    priority: 6,
    qualityTier: 'high',
    type: 'gemini',
    modelName: 'gemma-4-26b-a4b-it',
    apiKeyEnvVar: 'GEMINI_API_KEY',
    rpmLimit: 30,
    rpdLimit: 14400,
    tpmLimit: 15000,
    maxInflight: 4,
    defaultTimeoutMs: 4000,
    outputCapability: 'json-schema',
    schemaParam: 'responseJsonSchema',
    verificationEvidence: 'documented',
  },

  // 7. Google AI Studio Gemma 4 31B (14.4k RPD guard, 30 RPM guard, Structured JSON Schema)
  {
    id: 'gemma-4-31b',
    name: 'Google Gemma 4 31B',
    enabled: true,
    priority: 7,
    qualityTier: 'high',
    type: 'gemini',
    modelName: 'gemma-4-31b-it',
    apiKeyEnvVar: 'GEMINI_API_KEY',
    rpmLimit: 30,
    rpdLimit: 14400,
    tpmLimit: 15000,
    maxInflight: 4,
    defaultTimeoutMs: 4000,
    outputCapability: 'json-schema',
    schemaParam: 'responseJsonSchema',
    verificationEvidence: 'documented',
  },

  // 8. OpenRouter Free Tier (20 RPM, 1,000 RPD; strict schema + require_parameters verified live.
  // The router picks a backend per request, and a reasoning-heavy free backend can spend the whole
  // completion budget thinking and answer `content:"null"` with finish_reason=length — which the
  // probe correctly reports as invalid_output rather than a dead key.)
  {
    id: 'openrouter-free',
    name: 'OpenRouter Free Model',
    enabled: true,
    priority: 8,
    qualityTier: 'medium',
    type: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelName: 'openrouter/free',
    apiKeyEnvVar: 'OPENROUTER_API_KEY',
    customHeaders: {
      'HTTP-Referer': 'https://kites.ai',
      'X-Title': 'Kites Manga Translator',
    },
    rpmLimit: 20,
    rpdLimit: 1000,
    maxInflight: 2,
    defaultTimeoutMs: 4500,
    outputCapability: 'json-schema',
    requestOptions: { requireParameters: true },
    // A router, not a model: it can pick a reasoning backend at random, which is why the probe saw
    // `content: "null"` with finish_reason=length before the budget grew.
    thinking: true,
    verificationEvidence: 'probed',
  },

  // 9. Cloudflare Native Workers AI (Emergency last fallback, lowest token cost against 10k daily neurons guard)
  // The original emergency model `@cf/meta/llama-3.2-1b-instruct` was retired by Cloudflare on
  // 2026-11-20 (changelog "Planned model deprecations"; retired models answer 410/5028). Granite
  // 4.0 Micro is the cheapest surviving catalog model ($0.017/$0.11 per M tokens in/out vs the 1B
  // Llama's $0.027/$0.201; measured 0.29 neurons/request, ≈1300/day at the rpd guard), which
  // keeps the low-cost emergency intent.
  // Probe 2026-11-29 (direct via the AI binding): the first deploys answered 502 because current
  // Workers AI chat models return an OpenAI-compatible chat.completion envelope instead of the
  // legacy `{response}` field — not because of the output mode. granite accepts
  // `response_format: {type:'json_object'}` and answers clean keyed JSON with finish stop in
  // every mode tried, so this route declares json-object. Keep the historical note: on the
  // retired 1B, `response_format.type = 'json_schema'` answered HTTP 500 in both envelope shapes
  // tried — never declare json-schema on a Workers AI route until verified against the live
  // binding for the serving model.
  {
    id: 'cf-granite-4-micro',
    name: 'Cloudflare Granite 4.0 Micro',
    enabled: true,
    priority: 9,
    qualityTier: 'emergency',
    type: 'workers-ai',
    modelName: '@cf/ibm-granite/granite-4.0-h-micro',
    rpdLimit: 4500,
    maxInflight: 2,
    defaultTimeoutMs: 3000,
    outputCapability: 'json-object',
    verificationEvidence: 'probed',
  },
];
