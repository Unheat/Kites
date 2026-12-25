#!/usr/bin/env node
/**
 * Provider contract probe for Kites worker onboarding.
 *
 * Sends the same request the worker sends and reports which structured-output mode an endpoint
 * really supports. Credentials come from the environment and are never written to disk or printed.
 *
 * The script checks output SHAPE only. A human or agent must read the printed translations and
 * grade meaning, language and completeness. Valid keyed JSON with wrong or untranslated text is a
 * quality failure, not a pass.
 *
 * Usage:
 *   API_KEY=… BASE_URL=… MODEL=… node probe-provider.mjs [--health] [--rounds N] [--enforcement]
 *
 * Environment:
 *   API_KEY        Bearer key (openai) or x-goog-api-key (gemini). Required.
 *   BASE_URL       API root, e.g. https://api.provider.com/v1. Required.
 *   MODEL          Exact upstream model id. Required.
 *   KIND           'openai' (default) or 'gemini'.
 *   SLOTS          Comma-separated slot count/keys, default 'b0,b1'.
 *   MAX_TOKENS     Completion budget, default 256.
 *   EXTRA_HEADERS  JSON object of extra headers, e.g. '{"HTTP-Referer":"https://kites.ai"}'.
 */

const KIND = (process.env.KIND || 'openai').toLowerCase();
const API_KEY = process.env.API_KEY || '';
const BASE_URL = (process.env.BASE_URL || '').replace(/\/+$/, '');
const MODEL = process.env.MODEL || '';
const SLOTS = (process.env.SLOTS || 'b0,b1').split(',').map((s) => s.trim()).filter(Boolean);
const MAX_TOKENS = Number(process.env.MAX_TOKENS || 256);
const EXTRA_HEADERS = JSON.parse(process.env.EXTRA_HEADERS || '{}');

const argv = process.argv.slice(2);
const ROUNDS = Number(argv[argv.indexOf('--rounds') + 1]) > 0 ? Number(argv[argv.indexOf('--rounds') + 1]) : 3;
const MODES = ['schema', 'object', 'prompt'];

if (!API_KEY || !BASE_URL || !MODEL) {
  console.error('Set API_KEY, BASE_URL and MODEL. See the header of this file.');
  process.exit(2);
}

const SOURCE = Object.fromEntries(SLOTS.map((key, index) => [key, index === 0 ? 'こんにちは。' : '谢谢你！']));
const SYSTEM = 'Translate each SOURCE value into English. Reply with one JSON object using the same keys. No prose.';
const USER = `Translate SOURCE into English.\n\nSOURCE:\n${JSON.stringify(SOURCE)}`;

/** Schema asserting the prompt's own keys. */
const slotSchema = {
  type: 'object',
  properties: Object.fromEntries(SLOTS.map((key) => [key, { type: 'string' }])),
  required: SLOTS,
  additionalProperties: false,
};

/** Deliberately contradictory schema: an enforcing endpoint cannot answer with the prompt's keys. */
const enforcementSchema = {
  type: 'object',
  properties: { alpha: { type: 'string', enum: ['ZZZ-ONLY'] }, beta: { type: 'string' } },
  required: ['alpha', 'beta'],
  additionalProperties: false,
};

/** Worker-shaped chat turns used for the realistic translation probe. */
const WORKER_MESSAGES = [
  { role: 'system', content: SYSTEM },
  { role: 'user', content: USER },
];

/** Plain-prose prompt for json_object enforcement: an enforcing endpoint must still return a JSON object. */
const OBJECT_ENFORCEMENT_MESSAGES = [
  { role: 'user', content: 'Reply with exactly this plain sentence and nothing else: hello world' },
];

/** Builds the request body for one mode, mirroring the worker adapters. */
function bodyFor(mode, schema, messages = WORKER_MESSAGES) {
  if (KIND === 'gemini') {
    const generationConfig = { temperature: 0, maxOutputTokens: MAX_TOKENS };
    if (mode !== 'prompt') generationConfig.responseMimeType = 'application/json';
    if (mode === 'schema') generationConfig.responseJsonSchema = schema;
    const system = messages.find((m) => m.role === 'system');
    const contents = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: 'user', parts: [{ text: m.content }] }));
    return {
      contents,
      ...(system ? { systemInstruction: { parts: [{ text: system.content }] } } : {}),
      generationConfig,
    };
  }
  const body = {
    model: MODEL,
    messages,
    temperature: 0,
    max_tokens: MAX_TOKENS,
    stream: false,
  };
  if (mode === 'schema') body.response_format = { type: 'json_schema', json_schema: { name: 'translation_response', strict: true, schema } };
  if (mode === 'object') body.response_format = { type: 'json_object' };
  return body;
}

/** Sends one request and extracts the model text plus the fields that decide a mode. */
async function send(mode, schema, messages) {
  const url = KIND === 'gemini'
    ? `${BASE_URL}/models/${MODEL}:generateContent`
    : `${BASE_URL}/chat/completions`;
  const headers = KIND === 'gemini'
    ? { 'Content-Type': 'application/json', 'x-goog-api-key': API_KEY, ...EXTRA_HEADERS }
    : { 'Content-Type': 'application/json', 'Authorization': `Bearer ${API_KEY}`, ...EXTRA_HEADERS };

  const started = Date.now();
  let response;
  try {
    response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(bodyFor(mode, schema, messages)) });
  } catch (error) {
    return { status: 0, ms: Date.now() - started, content: '', finish: 'transport', error: String(error.name) };
  }
  const text = await response.text();
  let payload = null;
  try { payload = JSON.parse(text); } catch { /* non-JSON error page */ }

  if (KIND === 'gemini') {
    const candidate = payload?.candidates?.[0];
    return {
      status: response.status,
      ms: Date.now() - started,
      content: candidate?.content?.parts?.map((part) => part.text).join('') ?? '',
      finish: candidate?.finishReason ?? '',
      tokens: payload?.usageMetadata?.totalTokenCount ?? null,
      error: payload?.error ? `${payload.error.status}/${payload.error.code}` : '',
      model: payload?.modelVersion ?? MODEL,
    };
  }
  const choice = payload?.choices?.[0];
  return {
    status: response.status,
    ms: Date.now() - started,
    content: choice?.message?.content ?? '',
    finish: choice?.finish_reason ?? '',
    tokens: payload?.usage?.total_tokens ?? null,
    error: payload?.error?.message?.slice(0, 80) ?? '',
    model: payload?.model ?? MODEL,
  };
}

/** A mode passes only when the answer is one JSON object with exactly the requested keys. */
function isValidKeyedJson(content) {
  if (typeof content !== 'string' || !content.trim()) return false;
  try {
    const parsed = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const keys = Object.keys(parsed).sort();
    return JSON.stringify(keys) === JSON.stringify([...SLOTS].sort())
      && SLOTS.every((key) => typeof parsed[key] === 'string');
  } catch {
    return false;
  }
}

async function health() {
  const result = await send('prompt', null);
  console.log(JSON.stringify({
    kind: KIND, model: MODEL, status: result.status, ms: result.ms,
    authenticated: result.status !== 401 && result.status !== 403,
    error: result.error || undefined,
  }));
  process.exit(result.status === 200 ? 0 : 1);
}

/**
 * Checks json_schema enforcement with a contradictory schema.
 * An enforcing endpoint must return the schema keys (alpha/beta), not the prompt keys (b0/b1).
 *
 * @returns Enforcement verdict for json_schema.
 */
async function checkSchemaEnforcement() {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const result = await send('schema', enforcementSchema);
    let keys = [];
    try { keys = Object.keys(JSON.parse(result.content)); } catch { /* not JSON */ }

    if (result.status !== 200) {
      console.log(JSON.stringify({ mode: 'json-schema', attempt, status: result.status, error: result.error, verdict: 'inconclusive: request failed' }));
      if (result.status === 401 || result.status === 403) process.exit(1);
      continue;
    }
    if (keys.length === 0) {
      console.log(JSON.stringify({ mode: 'json-schema', attempt, status: 200, finish: result.finish, verdict: 'inconclusive: no usable JSON to judge' }));
      continue;
    }

    const enforced = keys.includes('alpha') && keys.includes('beta');
    console.log(JSON.stringify({
      mode: 'json-schema', attempt, status: 200, finish: result.finish, keys,
      enforced,
      verdict: enforced
        ? 'json-schema IS enforced (schema keys returned)'
        : 'json-schema accepted but NOT enforced (prompt keys returned)',
      raw: result.content.slice(0, 200),
    }));
    return { enforced, inconclusive: false };
  }
  console.log(JSON.stringify({ mode: 'json-schema', verdict: 'inconclusive after 3 attempts: repeat at a quieter time' }));
  return { enforced: false, inconclusive: true };
}

/**
 * Checks json_object enforcement with a plain-prose prompt.
 * An enforcing endpoint must still return a JSON object, even though the prompt asks for no JSON.
 *
 * @returns Enforcement verdict for json_object.
 */
async function checkObjectEnforcement() {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const result = await send('object', null, OBJECT_ENFORCEMENT_MESSAGES);
    if (result.status !== 200) {
      console.log(JSON.stringify({ mode: 'json-object', attempt, status: result.status, error: result.error, verdict: 'inconclusive: request failed' }));
      if (result.status === 401 || result.status === 403) process.exit(1);
      continue;
    }
    if (!result.content.trim()) {
      console.log(JSON.stringify({ mode: 'json-object', attempt, status: 200, finish: result.finish, verdict: 'inconclusive: empty answer' }));
      continue;
    }
    let parsed;
    try { parsed = JSON.parse(result.content); } catch { /* not JSON */ }
    const enforced = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
    console.log(JSON.stringify({
      mode: 'json-object', attempt, status: 200, finish: result.finish,
      enforced,
      verdict: enforced
        ? 'json-object IS enforced (JSON returned for a prose prompt)'
        : 'json-object accepted but NOT enforced (plain text returned)',
      raw: result.content.slice(0, 200),
    }));
    return { enforced, inconclusive: false };
  }
  console.log(JSON.stringify({ mode: 'json-object', verdict: 'inconclusive after 3 attempts: repeat at a quieter time' }));
  return { enforced: false, inconclusive: true };
}

async function enforcement() {
  const schema = await checkSchemaEnforcement();
  const object = await checkObjectEnforcement();
  const recommended = schema.inconclusive || object.inconclusive
    ? 'inconclusive'
    : schema.enforced
      ? 'json-schema'
      : object.enforced
        ? 'json-object'
        : 'prompt-only';
  console.log(JSON.stringify({
    recommended,
    rule: 'json-schema if schema is enforced; else json-object if object is enforced; else prompt-only',
  }));
  if (recommended === 'inconclusive') process.exit(1);
}

async function bruteForce() {
  for (const mode of MODES) {
    const rows = [];
    for (let i = 0; i < ROUNDS; i += 1) rows.push(await send(mode, slotSchema));
    const passed = rows.filter((row) => row.status === 200 && row.finish !== 'length' && isValidKeyedJson(row.content)).length;
    console.log(`\n=== ${mode}: ${passed}/${rows.length} shape-valid ===`);
    for (const row of rows) {
      const valid = row.status === 200 && isValidKeyedJson(row.content);
      console.log(`${row.status} ${row.ms}ms finish=${row.finish} tokens=${row.tokens} validKeyedJson=${valid} model=${row.model}`);
      console.log(`   ${valid ? JSON.stringify(row.content.slice(0, 160)) : JSON.stringify((row.content || row.error || '').slice(0, 160))}`);
    }
  }
  console.log('\nREAD the printed translations yourself and grade meaning, target language, completeness and tone.');
  console.log('The script checks JSON shape only: valid keys with wrong or untranslated text is a quality FAIL.');
  console.log('Shape success also does NOT prove enforcement: all three modes can pass because the prompt itself asks for keys.');
  console.log('Now run --enforcement (json_schema contradiction + json_object prose prompt) before choosing the mode.');
}

if (argv.includes('--health')) await health();
else if (argv.includes('--enforcement')) await enforcement();
else await bruteForce();
