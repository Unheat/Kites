/**
 * Production deploy smoke for the Kites translation Worker.
 *
 * Sends the same HTTP contract the extension uses:
 *   1. GET  /health                         (unauthenticated liveness)
 *   2. GET  /v1/quota                       (Bearer DEPLOY_SMOKE_TOKEN)
 *   3. POST /v1/chat/completions            (one keyed-JSON streaming request with the extension headers/body)
 *   4. GET  /internal/provider-health       (optional, when PROVIDER_HEALTH_TOKEN is set; broken === 0)
 *
 * Usage:
 *   DEPLOY_SMOKE_TOKEN=... [PROVIDER_HEALTH_TOKEN=...] npm run worker:smoke:prod
 *
 * Environment:
 *   DEPLOY_SMOKE_TOKEN     required; production-only Worker secret accepted on protected routes
 *   PROVIDER_HEALTH_TOKEN  optional; enables the /internal/provider-health check
 *   WORKER_URL             optional; defaults to https://api.12094852.xyz
 *   ALLOW_NON_PROD=1       required to target any host other than api.12094852.xyz
 *
 * Exits non-zero when any check fails. Never prints token values.
 */

import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Production Worker origin. */
export const DEFAULT_WORKER_BASE_URL = 'https://api.12094852.xyz';

/** Hostname of the production Worker custom domain. */
export const PRODUCTION_WORKER_HOST = 'api.12094852.xyz';

/** Virtual model accepted by the Worker. */
export const CLOUDFLARE_TRANSLATE_MODEL = 'kites-translation';

/** Matches POOL_CLIENT_TIMEOUT_MS in src/shared/translation/poolContract.ts. */
export const POOL_CLIENT_TIMEOUT_MS = 120_000;

/** Matches DEPLOY_SMOKE_MAX_REQUESTS_PER_HOUR in worker/src/security/deploy-smoke.ts. */
export const DEPLOY_SMOKE_HOURLY_LIMIT = 5;

/** Request headers matching CloudflareTranslateEngine.requestLlm. */
export const EXTENSION_REQUEST_HEADERS = Object.freeze({
  'Content-Type': 'application/json',
  'HTTP-Referer': 'https://kites.ai',
  'X-Title': 'Kites Manga Translator',
});

const SMOKE_SOURCE_LANG = 'Japanese';
const SMOKE_TARGET_LANG = 'English';
const SMOKE_SOURCE = Object.freeze({
  b0: 'こんにちは。',
  b1: 'ありがとう！',
});

const MAX_POOL_ANSWER_TOKENS = 1024;
const HEALTH_TIMEOUT_MS = 15_000;
const QUOTA_TIMEOUT_MS = 15_000;
const CHAT_TIMEOUT_MS = POOL_CLIENT_TIMEOUT_MS + 5_000;
const PROVIDER_HEALTH_TIMEOUT_MS = 180_000;

/**
 * Builds the strict keyed-JSON schema for a fixed slot count, matching buildSchema.
 *
 * @param {number} slotCount - Number of source slots.
 * @returns {Record<string, unknown>} JSON schema object.
 */
export function buildSchema(slotCount) {
  const properties = {};
  const required = [];
  for (let index = 0; index < slotCount; index += 1) {
    const key = `b${index}`;
    properties[key] = { type: 'string' };
    required.push(key);
  }
  return {
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  };
}

/**
 * Builds the strict response_format wrapper, matching createJsonSchemaResponseFormat.
 *
 * @param {Record<string, unknown>} schema - Strict keyed-JSON schema.
 * @returns {{ type: 'json_schema', json_schema: { name: string, strict: boolean, schema: Record<string, unknown> } }}
 */
export function createJsonSchemaResponseFormat(schema) {
  return {
    type: 'json_schema',
    json_schema: {
      name: 'translation_response',
      strict: true,
      schema,
    },
  };
}

/**
 * Builds the completion-token budget, matching maxTokensForBatch in tokenEstimation.ts.
 *
 * @param {string[]} sources - Source texts in the batch.
 * @returns {number} Completion token ceiling.
 */
export function maxTokensForBatch(sources) {
  const count = sources.length;
  const codePoints = sources.reduce((sum, source) => sum + [...source.trim()].length, 0);
  return Math.min(MAX_POOL_ANSWER_TOKENS, Math.max(64, 32 + 16 * count + Math.ceil(2.5 * codePoints)));
}

/**
 * Builds the system prompt matching BaseLlmTranslationEngine.buildSystemPrompt for ja -> en.
 *
 * @returns {string} System message content.
 */
export function buildSystemPrompt() {
  return (
    `You translate manga/comic OCR text from ${SMOKE_SOURCE_LANG} into natural ${SMOKE_TARGET_LANG}.\n\n` +
    'Return only one JSON object with the exact same keys as SOURCE, mapping each key to its translated text.\n\n' +
    'Rules:\n' +
    '- Write translations using natural sentence capitalization (capitalize only sentence starts and proper nouns).\n' +
    '- Keep every key from SOURCE unchanged; do not add, omit, merge, or rename keys.\n' +
    '- Use surrounding values for dialogue context, natural tone, and pronouns.\n' +
    `- Translate every value. Only return a value unchanged when it has no words at all or is already in ${SMOKE_TARGET_LANG}; translate damaged or garbled text as best you can.\n` +
    '- Output raw JSON only. Do not add markdown code fences, explanations, or commentary.'
  );
}

/**
 * Builds the structured chat messages matching BaseLlmTranslationEngine.buildJsonMessages.
 *
 * @returns {Array<{ role: 'system' | 'user', content: string }>} Chat messages.
 */
export function buildSmokeMessages() {
  return [
    { role: 'system', content: buildSystemPrompt() },
    {
      role: 'user',
      content:
        `Translate SOURCE from ${SMOKE_SOURCE_LANG} to ${SMOKE_TARGET_LANG}.\n\n` +
        `SOURCE:\n${JSON.stringify(SMOKE_SOURCE)}`,
    },
  ];
}

/**
 * Builds the chat completions request body matching CloudflareTranslateEngine.requestLlm.
 *
 * @returns {Record<string, unknown>} Request body.
 */
export function buildChatRequestBody() {
  const sources = Object.values(SMOKE_SOURCE);
  const schema = buildSchema(sources.length);
  return {
    model: CLOUDFLARE_TRANSLATE_MODEL,
    messages: buildSmokeMessages(),
    temperature: 0,
    max_tokens: maxTokensForBatch(sources),
    stream: true,
    client_timeout_ms: POOL_CLIENT_TIMEOUT_MS,
    response_format: createJsonSchemaResponseFormat(schema),
  };
}

/**
 * Builds the headers CloudflareTranslateEngine sends to /v1/chat/completions.
 *
 * @param {string} token - Bearer token (deploy smoke token in production).
 * @returns {Record<string, string>} Request headers.
 */
export function buildChatHeaders(token) {
  return {
    ...EXTENSION_REQUEST_HEADERS,
    Authorization: `Bearer ${token}`,
  };
}

/**
 * Removes secret values from diagnostic text before logging.
 *
 * @param {string} text - Text that may contain a token.
 * @param {string[]} secrets - Token values to redact.
 * @returns {string} Redacted text.
 */
function redact(text, secrets) {
  let result = text;
  for (const secret of secrets) {
    if (secret) result = result.split(secret).join('[REDACTED]');
  }
  return result;
}

/**
 * Formats a non-2xx response body for diagnostics without dumping unbounded output.
 *
 * @param {Response} response - Failed response.
 * @param {string[]} secrets - Token values to redact.
 * @returns {Promise<string>} Short diagnostic suffix.
 */
async function describeFailure(response, secrets) {
  const raw = await response.text().catch(() => '');
  if (!raw) return `HTTP ${response.status}`;
  try {
    const parsed = JSON.parse(raw);
    const error = parsed?.error;
    if (error && typeof error === 'object') {
      const code = typeof error.code === 'string' ? ` code=${error.code}` : '';
      const message = typeof error.message === 'string' ? ` message=${error.message}` : '';
      return redact(`HTTP ${response.status}${code}${message}`, secrets).slice(0, 400);
    }
  } catch {
    // Fall through to the bounded raw body.
  }
  return redact(`HTTP ${response.status} body=${raw.slice(0, 300)}`, secrets);
}

/**
 * Asserts an HTTP response status.
 *
 * @param {Response} response - Response to inspect.
 * @param {number} expectedStatus - Required status code.
 * @param {string} label - Check label for error messages.
 * @param {string[]} secrets - Token values to redact.
 */
async function assertStatus(response, expectedStatus, label, secrets) {
  if (response.status !== expectedStatus) {
    throw new Error(`${label} returned ${await describeFailure(response, secrets)}`);
  }
}

/**
 * Reads and parses a JSON response body.
 *
 * @param {Response} response - Successful response.
 * @param {string} label - Check label for error messages.
 * @returns {Promise<any>} Parsed JSON body.
 */
async function readJson(response, label) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} returned a non-JSON body`);
  }
}

/**
 * Reports whether a base URL points at the production Worker custom domain.
 *
 * @param {string} baseUrl - Worker origin to inspect.
 * @returns {boolean} True when the URL is valid and uses the production host.
 */
export function isProductionHost(baseUrl) {
  try {
    return new URL(baseUrl).hostname === PRODUCTION_WORKER_HOST;
  } catch {
    return false;
  }
}

/**
 * Validates keyed-JSON assistant content and returns its sorted keys.
 *
 * @param {unknown} content - Raw assistant message content.
 * @param {string[]} expectedKeys - Keys required by the request schema.
 * @returns {string[]} Parsed keys for the success line.
 */
export function assertKeyedJsonContent(content, expectedKeys = Object.keys(SMOKE_SOURCE)) {
  if (typeof content !== 'string' || content.trim() === '') {
    throw new Error('chat completion response has no message content');
  }
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error('chat completion message content is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('chat completion message content is not a JSON object');
  }
  const keys = Object.keys(parsed).sort();
  const expected = [...expectedKeys].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    throw new Error(`chat completion keys mismatch: expected ${expected.join(',')}, got ${keys.join(',')}`);
  }
  for (const key of expected) {
    if (typeof parsed[key] !== 'string' || parsed[key].trim() === '') {
      throw new Error(`chat completion key ${key} is not a non-empty string`);
    }
  }
  return keys;
}

/**
 * Checks the public keyed-JSON chat completion response contract.
 *
 * @param {any} body - Parsed response body.
 * @param {string[]} expectedKeys - Keys required by the request schema.
 * @returns {string[]} Parsed keys for the success line.
 */
export function assertChatResponse(body, expectedKeys = Object.keys(SMOKE_SOURCE)) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('chat completion response body is not a JSON object');
  }
  if (body.object !== 'chat.completion') {
    throw new Error('chat completion response is not an OpenAI chat.completion object');
  }
  if (!Array.isArray(body.choices) || body.choices.length === 0) {
    throw new Error('chat completion response has no choices');
  }
  return assertKeyedJsonContent(body.choices[0]?.message?.content, expectedKeys);
}

/**
 * Reads an OpenAI-compatible SSE chat-completions stream and returns its accumulated content.
 *
 * @param {Response} response - Streaming HTTP response.
 * @returns {Promise<string>} Accumulated assistant content.
 */
export async function readChatStreamContent(response) {
  if (!response.body) throw new Error('/v1/chat/completions stream had no body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let dataLines = [];
  let eventName = '';
  let content = '';
  let sawDone = false;

  const dispatch = () => {
    if (dataLines.length === 0) {
      eventName = '';
      return;
    }
    const payload = dataLines.join('\n').trim();
    const name = eventName || 'message';
    dataLines = [];
    eventName = '';
    if (!payload) return;
    if (name === 'error') {
      let detail = '';
      try {
        const parsed = JSON.parse(payload);
        detail = parsed?.error?.message || parsed?.error?.code || '';
      } catch {
        detail = payload.slice(0, 200);
      }
      throw new Error(`/v1/chat/completions stream error${detail ? `: ${detail}` : ''}`);
    }
    if (payload === '[DONE]') {
      sawDone = true;
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error('/v1/chat/completions stream sent malformed JSON');
    }
    if (parsed?.error) {
      throw new Error(
        `/v1/chat/completions stream error: ${parsed.error.message || parsed.error.code || 'unknown'}`
      );
    }
    const choice = parsed?.choices?.[0];
    if (!choice) return;
    const delta = choice.delta;
    if (delta && typeof delta.content === 'string') content += delta.content;
  };

  const handleLine = (rawLine) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value;
  };

  const drain = (atEof) => {
    while (!sawDone) {
      const lf = buffer.indexOf('\n');
      const cr = buffer.indexOf('\r');
      if (lf === -1 && cr === -1) return;
      let index;
      if (lf === -1) index = cr;
      else if (cr === -1) index = lf;
      else index = Math.min(lf, cr);
      let length = 1;
      if (buffer[index] === '\r') {
        if (index === buffer.length - 1 && !atEof) return;
        length = buffer[index + 1] === '\n' ? 2 : 1;
      }
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + length);
      handleLine(line);
    }
  };

  try {
    while (!sawDone) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      drain(false);
    }
    if (!sawDone) {
      buffer += decoder.decode();
      drain(true);
      if (!sawDone) {
        if (buffer.length > 0) handleLine(buffer);
        dispatch();
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Stream already closed or errored.
    }
    reader.releaseLock();
  }
  if (!content.trim()) {
    throw new Error('/v1/chat/completions stream carried no assistant content');
  }
  return content;
}

/**
 * Runs the production deploy smoke checks.
 *
 * @param {object} options - Smoke configuration.
 * @param {string} options.deploySmokeToken - Production-only deploy smoke token.
 * @param {string} [options.providerHealthToken] - Optional diagnostic token for provider health.
 * @param {string} [options.baseUrl] - Worker origin override.
 * @param {boolean} [options.allowNonProd] - Explicit override for non-production hosts.
 * @param {typeof fetch} [options.fetchImpl] - Fetch implementation for tests.
 * @param {(line: string) => void} [options.log] - Success/info logger.
 * @param {(line: string) => void} [options.logError] - Failure logger.
 * @returns {Promise<{ ok: boolean, checks: Array<{ name: string, ok: boolean, detail?: string, error?: string }> }>}
 */
export async function runDeploySmoke({
  deploySmokeToken,
  providerHealthToken = '',
  baseUrl = DEFAULT_WORKER_BASE_URL,
  allowNonProd = process.env.ALLOW_NON_PROD === '1',
  fetchImpl = fetch,
  log = console.log,
  logError = console.error,
}) {
  if (!deploySmokeToken) {
    throw new Error('DEPLOY_SMOKE_TOKEN is required for the production deploy smoke.');
  }
  const origin = String(baseUrl).replace(/\/+$/, '');
  if (!isProductionHost(origin) && !allowNonProd) {
    throw new Error(
      `Refusing to run the production deploy smoke against non-production host ${origin}; ` +
        'set ALLOW_NON_PROD=1 to override.'
    );
  }
  const secrets = [deploySmokeToken, providerHealthToken].filter(Boolean);
  const checks = [];

  const runCheck = async (name, fn) => {
    try {
      const detail = await fn();
      checks.push({ name, ok: true, detail });
      log(`PASS ${name}${detail ? `: ${detail}` : ''}`);
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : String(error), secrets);
      checks.push({ name, ok: false, error: message });
      logError(`FAIL ${name}: ${message}`);
    }
  };

  await runCheck('health', async () => {
    const response = await fetchImpl(`${origin}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    await assertStatus(response, 200, '/health', secrets);
    const body = await readJson(response, '/health');
    if (body?.status !== 'ok') {
      throw new Error('/health response status is not ok');
    }
    return `status=${body.status}`;
  });

  await runCheck('quota', async () => {
    const response = await fetchImpl(`${origin}/v1/quota`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${deploySmokeToken}` },
      signal: AbortSignal.timeout(QUOTA_TIMEOUT_MS),
    });
    await assertStatus(response, 200, '/v1/quota', secrets);
    const body = await readJson(response, '/v1/quota');
    for (const field of ['remaining', 'limit', 'resetsAt']) {
      if (typeof body?.[field] !== 'number' || !Number.isFinite(body[field])) {
        throw new Error(`/v1/quota response field ${field} is not a number`);
      }
    }
    if (body.limit !== DEPLOY_SMOKE_HOURLY_LIMIT) {
      throw new Error(`/v1/quota limit ${body.limit} does not match the deploy smoke hourly limit ${DEPLOY_SMOKE_HOURLY_LIMIT}`);
    }
    if (body.remaining < 0 || body.remaining > body.limit) {
      throw new Error(`/v1/quota remaining ${body.remaining} is outside 0..${body.limit}`);
    }
    return `limit=${body.limit} remaining=${body.remaining}`;
  });

  await runCheck('chat-completions', async () => {
    const response = await fetchImpl(`${origin}/v1/chat/completions`, {
      method: 'POST',
      headers: buildChatHeaders(deploySmokeToken),
      body: JSON.stringify(buildChatRequestBody()),
      signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    });
    await assertStatus(response, 200, '/v1/chat/completions', secrets);
    const remaining = response.headers.get('x-ratelimit-remaining');
    if (remaining === null || !/^\d+$/.test(remaining)) {
      throw new Error('/v1/chat/completions response is missing a numeric X-RateLimit-Remaining header');
    }
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
    let content;
    if (contentType.includes('text/event-stream')) {
      content = await readChatStreamContent(response);
    } else {
      const body = await readJson(response, '/v1/chat/completions');
      if (!body || typeof body !== 'object' || body.object !== 'chat.completion' || !Array.isArray(body.choices) || body.choices.length === 0) {
        throw new Error('chat completion response is not an OpenAI chat.completion object');
      }
      content = body.choices[0]?.message?.content;
    }
    const keys = assertKeyedJsonContent(content);
    return `keys=${keys.join(',')} remaining=${remaining}`;
  });

  if (providerHealthToken) {
    await runCheck('provider-health', async () => {
      const response = await fetchImpl(`${origin}/internal/provider-health`, {
        method: 'GET',
        headers: { 'x-provider-health-token': providerHealthToken },
        signal: AbortSignal.timeout(PROVIDER_HEALTH_TIMEOUT_MS),
      });
      await assertStatus(response, 200, '/internal/provider-health', secrets);
      const body = await readJson(response, '/internal/provider-health');
      const summary = body?.summary;
      if (!summary || typeof summary !== 'object' || typeof summary.broken !== 'number') {
        throw new Error('/internal/provider-health response has no summary.broken');
      }
      if (summary.broken !== 0) {
        throw new Error(`/internal/provider-health reported ${summary.broken} broken provider credential(s)`);
      }
      return `total=${summary.total} healthy=${summary.healthy} broken=${summary.broken}`;
    });
  } else {
    log('SKIP provider-health: PROVIDER_HEALTH_TOKEN is not set');
  }

  const ok = checks.every((check) => check.ok);
  const passed = checks.filter((check) => check.ok).length;
  log(`SUMMARY ${passed}/${checks.length} checks passed (${ok ? 'PASS' : 'FAIL'})`);
  return { ok, checks };
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const baseUrl = process.env.WORKER_URL || DEFAULT_WORKER_BASE_URL;
  try {
    const result = await runDeploySmoke({
      deploySmokeToken: process.env.DEPLOY_SMOKE_TOKEN || '',
      providerHealthToken: process.env.PROVIDER_HEALTH_TOKEN || '',
      baseUrl,
      allowNonProd: process.env.ALLOW_NON_PROD === '1',
    });
    if (!result.ok) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`FAIL deploy-smoke: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
