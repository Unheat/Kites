#!/usr/bin/env node
/**
 * Staging Worker smoke e2e.
 *
 * Sends the same public HTTP requests the extension sends — same headers, keyed-JSON chat
 * completions body and public response contract — to a deployed Worker and prints one
 * PASS/FAIL line per check with its HTTP status. Exits non-zero on any failure.
 *
 * Usage:
 *   E2E_BEARER_TOKEN=<token> node scripts/ops/worker-smoke.mjs
 *   WORKER_URL=https://... E2E_BEARER_TOKEN=<token> node scripts/ops/worker-smoke.mjs
 *
 * Environment:
 *   WORKER_URL               Worker base URL (default: staging Worker)
 *   E2E_BEARER_TOKEN         Required staging machine bearer token (never printed)
 *   CF_ACCESS_CLIENT_ID      Optional Cloudflare Access service token id
 *   CF_ACCESS_CLIENT_SECRET  Optional Cloudflare Access service token secret
 *   ALLOW_PROD=1             Required to target production host api.12094852.xyz
 */

const DEFAULT_STAGING_URL = 'https://kites-translate-pool-staging.andangtruong085.workers.dev';
const PRODUCTION_HOSTNAME = 'api.12094852.xyz';
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_BURST_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 5_000;
const BODY_PREVIEW_CHARS = 240;

/** Public extension chat-completions headers (src/offscreen/engines/translation/CloudflareTranslateEngine.ts). */
const EXTENSION_HEADERS = {
  'HTTP-Referer': 'https://kites.ai',
  'X-Title': 'Kites Manga Translator',
};
const MODEL = 'kites-translation';
const TEMPERATURE = 0;
const CLIENT_TIMEOUT_MS = 30_000;

/** One short keyed-JSON slot, matching the extension's keyed protocol fixture. */
const SOURCE_SLOTS = { b0: 'こんにちは。' };
const EXPECTED_KEYS = Object.keys(SOURCE_SLOTS);

/** Mirrors src/shared/translation/tokenEstimation.ts#maxTokensForBatch. */
const MAX_POOL_ANSWER_TOKENS = 1024;
const MIN_BATCH_TOKENS = 64;
const BASE_BATCH_TOKENS = 32;
const PER_SLOT_TOKENS = 16;
const TOKENS_PER_CHAR = 2.5;

/** Mirrors BaseLlmTranslationEngine auto source label and default English target. */
const AUTO_SOURCE_NAME = 'the detected source language';
const TARGET_LANGUAGE = 'English';

/**
 * Builds the canonical keyed-JSON schema for a slot count (mirrors buildSchema).
 *
 * @param {number} slotCount - Number of contiguous b0..bN slots.
 * @returns {Record<string, unknown>} JSON schema object.
 */
function buildSchema(slotCount) {
  const properties = {};
  const required = [];
  for (let index = 0; index < slotCount; index += 1) {
    const key = `b${index}`;
    properties[key] = { type: 'string' };
    required.push(key);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

/**
 * Builds the extension's response_format envelope (mirrors createJsonSchemaResponseFormat).
 *
 * @param {Record<string, unknown>} schema - JSON schema for the expected slots.
 * @returns {Record<string, unknown>} response_format object.
 */
function createJsonSchemaResponseFormat(schema) {
  return {
    type: 'json_schema',
    json_schema: { name: 'translation_response', strict: true, schema },
  };
}

/**
 * Computes the completion budget the extension would send for these slots.
 *
 * @param {string[]} sources - Source slot texts.
 * @returns {number} max_tokens value.
 */
function maxTokensForBatch(sources) {
  const count = sources.length;
  const chars = sources.reduce((sum, text) => sum + [...text.trim()].length, 0);
  return Math.min(
    MAX_POOL_ANSWER_TOKENS,
    Math.max(MIN_BATCH_TOKENS, BASE_BATCH_TOKENS + PER_SLOT_TOKENS * count + Math.ceil(TOKENS_PER_CHAR * chars))
  );
}

/**
 * Builds the real extension request body for the tiny keyed-JSON translation fixture.
 *
 * @returns {Record<string, unknown>} Chat completions request body.
 */
function buildTranslationBody() {
  const systemPrompt =
    `You translate manga/comic OCR text from ${AUTO_SOURCE_NAME} into natural ${TARGET_LANGUAGE}.\n\n` +
    `Return only one JSON object with the exact same keys as SOURCE, mapping each key to its translated text.\n\n` +
    `Rules:\n` +
    `- Write translations using natural sentence capitalization (capitalize only sentence starts and proper nouns).\n` +
    `- Keep every key from SOURCE unchanged; do not add, omit, merge, or rename keys.\n` +
    `- Use surrounding values for dialogue context, natural tone, and pronouns.\n` +
    `- Translate every value. Only return a value unchanged when it has no words at all or is already in ${TARGET_LANGUAGE}; translate damaged or garbled text as best you can.\n` +
    `- Output raw JSON only. Do not add markdown code fences, explanations, or commentary.`;
  const userPrompt =
    `Translate SOURCE from ${AUTO_SOURCE_NAME} to ${TARGET_LANGUAGE}.\n\n` +
    `SOURCE:\n${JSON.stringify(SOURCE_SLOTS)}`;

  return {
    model: MODEL,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: TEMPERATURE,
    max_tokens: maxTokensForBatch(Object.values(SOURCE_SLOTS)),
    stream: false,
    client_timeout_ms: CLIENT_TIMEOUT_MS,
    response_format: createJsonSchemaResponseFormat(buildSchema(EXPECTED_KEYS.length)),
  };
}

const token = (process.env.E2E_BEARER_TOKEN ?? '').trim();
if (!token) {
  console.error('FAIL  configuration — E2E_BEARER_TOKEN is required (staging machine bearer token)');
  process.exit(1);
}

const rawWorkerUrl = (process.env.WORKER_URL ?? '').trim() || DEFAULT_STAGING_URL;
let parsedWorkerUrl;
try {
  parsedWorkerUrl = new URL(rawWorkerUrl);
} catch {
  console.error(`FAIL  configuration — WORKER_URL is not a valid URL: ${rawWorkerUrl}`);
  process.exit(1);
}
if (parsedWorkerUrl.protocol !== 'https:') {
  console.error(`FAIL  configuration — WORKER_URL must use https: ${rawWorkerUrl}`);
  process.exit(1);
}
if (parsedWorkerUrl.hostname === PRODUCTION_HOSTNAME && process.env.ALLOW_PROD !== '1') {
  console.error(
    `FAIL  configuration — refusing production host ${PRODUCTION_HOSTNAME}; set ALLOW_PROD=1 to override`
  );
  process.exit(1);
}
const baseUrl = parsedWorkerUrl.toString().replace(/\/$/, '');

const cfAccessHeaders = {};
if (process.env.CF_ACCESS_CLIENT_ID) {
  cfAccessHeaders['CF-Access-Client-Id'] = process.env.CF_ACCESS_CLIENT_ID;
}
if (process.env.CF_ACCESS_CLIENT_SECRET) {
  cfAccessHeaders['CF-Access-Client-Secret'] = process.env.CF_ACCESS_CLIENT_SECRET;
}

/**
 * Truncates a response body for one-line diagnostics.
 *
 * @param {string} text - Raw response body.
 * @returns {string} Single-line preview.
 */
function preview(text) {
  const compact = String(text ?? '').replace(/\s+/g, ' ').trim();
  return compact.length > BODY_PREVIEW_CHARS
    ? `${compact.slice(0, BODY_PREVIEW_CHARS)}…`
    : compact;
}

/**
 * Parses a JSON response body without throwing.
 *
 * @param {string} text - Raw response text.
 * @returns {unknown} Parsed value or null when not JSON.
 */
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Sends one request to the Worker, retrying a short burst-limit 429 when Retry-After is small.
 *
 * @param {string} method - HTTP method.
 * @param {string} path - Request path.
 * @param {{ authToken?: string, body?: string, headers?: Record<string, string> }} [options] - Request options.
 * @returns {Promise<{ status: number, headers: Headers, text: string }>} Response snapshot.
 */
async function send(method, path, options = {}) {
  const headers = { ...cfAccessHeaders, ...(options.headers ?? {}) };
  const authToken = options.authToken ?? token;
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        ...(options.body !== undefined ? { body: options.body } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      return {
        status: 0,
        headers: new Headers(),
        text: err instanceof Error ? err.message : String(err),
      };
    }

    if (response.status !== 429 || attempt >= MAX_BURST_RETRIES) {
      const text = await response.text();
      return { status: response.status, headers: response.headers, text };
    }

    const retryAfterSeconds = Number(response.headers.get('retry-after'));
    if (
      !Number.isFinite(retryAfterSeconds) ||
      retryAfterSeconds <= 0 ||
      retryAfterSeconds * 1000 > MAX_RETRY_AFTER_MS
    ) {
      const text = await response.text();
      return { status: response.status, headers: response.headers, text };
    }

    await response.text().catch(() => '');
    await new Promise((resolve) => setTimeout(resolve, retryAfterSeconds * 1000 + 100));
  }
}

const results = [];

/**
 * Records and prints one PASS/FAIL check.
 *
 * @param {string} name - Human-readable check name.
 * @param {boolean} pass - Whether the check passed.
 * @param {string} detail - Status and diagnostic detail.
 */
function record(name, pass, detail) {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

/**
 * Reads the numeric rate-limit remaining header.
 *
 * @param {Headers} headers - Response headers.
 * @returns {number | null} Parsed integer or null when absent/invalid.
 */
function remainingHeader(headers) {
  const raw = headers.get('x-ratelimit-remaining');
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) ? parsed : null;
}

const health = await send('GET', '/health');
const healthJson = parseJson(health.text);
const healthOk =
  health.status === 200 &&
  healthJson !== null &&
  typeof healthJson === 'object' &&
  healthJson.status === 'ok';
record(
  'GET /health',
  healthOk,
  `HTTP ${health.status}${healthOk ? '' : ` ${preview(health.text)}`}`
);

const quotaBeforeRes = await send('GET', '/v1/quota');
const quotaBeforeJson = parseJson(quotaBeforeRes.text);
const quotaShapeOk =
  quotaBeforeJson !== null &&
  typeof quotaBeforeJson === 'object' &&
  typeof quotaBeforeJson.remaining === 'number' &&
  typeof quotaBeforeJson.limit === 'number' &&
  typeof quotaBeforeJson.resetsAt === 'number';
const quotaBeforeOk = quotaBeforeRes.status === 200 && quotaShapeOk;
const quotaBeforeRemaining = quotaShapeOk ? quotaBeforeJson.remaining : null;
record(
  'GET /v1/quota',
  quotaBeforeOk,
  `HTTP ${quotaBeforeRes.status}${
    quotaBeforeOk
      ? ` remaining=${quotaBeforeJson.remaining} limit=${quotaBeforeJson.limit} resetsAt=${quotaBeforeJson.resetsAt}`
      : ` ${preview(quotaBeforeRes.text)}`
  }`
);

const completionRes = await send('POST', '/v1/chat/completions', {
  headers: EXTENSION_HEADERS,
  body: JSON.stringify(buildTranslationBody()),
});
const completionJson = parseJson(completionRes.text);
const completionRemaining = remainingHeader(completionRes.headers);
const choice = completionJson?.choices?.[0];
const content = choice?.message?.content;
const parsedContent = typeof content === 'string' ? parseJson(content) : null;
const keyedJsonOk =
  parsedContent !== null &&
  typeof parsedContent === 'object' &&
  !Array.isArray(parsedContent) &&
  Object.keys(parsedContent).length === EXPECTED_KEYS.length &&
  EXPECTED_KEYS.every(
    (key) => typeof parsedContent[key] === 'string' && parsedContent[key].trim() !== ''
  );
const openAiShapeOk =
  completionJson !== null &&
  typeof completionJson === 'object' &&
  typeof completionJson.id === 'string' &&
  completionJson.object === 'chat.completion' &&
  typeof completionJson.created === 'number' &&
  typeof completionJson.model === 'string' &&
  Array.isArray(completionJson.choices) &&
  completionJson.choices.length >= 1 &&
  choice?.message?.role === 'assistant' &&
  typeof content === 'string' &&
  typeof choice?.finish_reason === 'string' &&
  typeof completionJson.usage?.prompt_tokens === 'number' &&
  typeof completionJson.usage?.completion_tokens === 'number' &&
  typeof completionJson.usage?.total_tokens === 'number';
const remainingDecremented =
  completionRemaining !== null &&
  quotaBeforeRemaining !== null &&
  completionRemaining < quotaBeforeRemaining;
const completionOk =
  completionRes.status === 200 && openAiShapeOk && keyedJsonOk && remainingDecremented;
record(
  'POST /v1/chat/completions',
  completionOk,
  `HTTP ${completionRes.status}${
    completionOk
      ? ` remaining=${completionRemaining} (was ${quotaBeforeRemaining}) content=${content}`
      : ` remaining=${completionRemaining ?? 'missing'} (was ${quotaBeforeRemaining ?? 'unknown'})` +
        `${openAiShapeOk ? '' : ' invalid-openai-shape'}${keyedJsonOk ? '' : ' invalid-keyed-json'}` +
        `${remainingDecremented ? '' : ' remaining-not-decremented'} ${preview(completionRes.text)}`
  }`
);

const quotaAfterRes = await send('GET', '/v1/quota');
const quotaAfterJson = parseJson(quotaAfterRes.text);
const quotaAfterShapeOk =
  quotaAfterJson !== null &&
  typeof quotaAfterJson === 'object' &&
  typeof quotaAfterJson.remaining === 'number' &&
  typeof quotaAfterJson.limit === 'number' &&
  typeof quotaAfterJson.resetsAt === 'number';
const quotaAfterOk =
  quotaAfterRes.status === 200 &&
  quotaAfterShapeOk &&
  completionRemaining !== null &&
  quotaBeforeRemaining !== null &&
  quotaAfterJson.remaining === completionRemaining &&
  quotaAfterJson.remaining < quotaBeforeRemaining;
record(
  'GET /v1/quota (after completion)',
  quotaAfterOk,
  `HTTP ${quotaAfterRes.status}${
    quotaAfterOk
      ? ` remaining=${quotaAfterJson.remaining} matches completion header ${completionRemaining}`
      : ` ${preview(quotaAfterRes.text)}`
  }`
);

const badBearerRes = await send('GET', '/v1/quota', { authToken: 'invalid-smoke-token' });
const badBearerOk = badBearerRes.status === 401;
record(
  'GET /v1/quota (bad bearer)',
  badBearerOk,
  `HTTP ${badBearerRes.status}${badBearerOk ? '' : ` ${preview(badBearerRes.text)}`}`
);

const malformedRes = await send('POST', '/v1/chat/completions', {
  headers: EXTENSION_HEADERS,
  body: '{"model":"kites-translation","messages":[',
});
const malformedOk = malformedRes.status === 400;
record(
  'POST /v1/chat/completions (malformed body)',
  malformedOk,
  `HTTP ${malformedRes.status}${malformedOk ? '' : ` ${preview(malformedRes.text)}`}`
);

const passed = results.filter((result) => result.pass).length;
const failed = results.length - passed;
console.log(`Summary: ${passed}/${results.length} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
