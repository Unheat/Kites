/**
 * Miniflare (workerd) harness for worker Durable Object and HTTP tests.
 *
 * Boots the real worker bundle inside workerd with SQLite-backed Durable Object storage and drives
 * it through the HTTP endpoints using the same request shape the extension sends. Direct
 * Durable Object storage access is reserved for seeding legacy rows and inspecting SQLite state
 * that HTTP cannot expose. `@cloudflare/vitest-pool-workers` peers on vitest ^4.1.0 while this
 * package uses vitest ^5.1.2, so the harness uses the Miniflare copy shipped with wrangler directly.
 */

import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {
  Miniflare,
  convertV4MiniflareOptions,
  type DurableObjectStorageHandle,
  type V4MiniflareOptions,
  type V4ServiceDesignator,
} from 'miniflare';
import { CLOUDFLARE_TRANSLATE_MODEL } from '../../../src/shared/constants';
import {
  createJsonSchemaResponseFormat,
  POOL_CLIENT_TIMEOUT_MS,
} from '../../../src/shared/translation/poolContract';
import { buildSchema } from '../../../src/shared/translation/keyedJson';
import { maxTokensForBatch } from '../../../src/shared/translation/tokenEstimation';

/** Worker script name; the Durable Object namespace key includes it, so seed and real runs match. */
export const WORKER_NAME = 'kites-translate-pool';
/** Durable Object instance name used by the HTTP handlers for the shared pool. */
export const POOL_OBJECT_NAME = 'global-kites-pool';
/** OAuth client ID configured on the test worker and echoed by the tokeninfo stub. */
export const TEST_GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
/** JWT salt configured on the test worker; used to compute expected user hashes for seeded rows. */
export const TEST_JWT_SALT = 'test-salt-secret';
/** Outbound provider URL the Groq route calls when its API key is bound. */
export const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';
/** Keyed JSON translation the provider stub returns for the one-slot extension request. */
export const EXTENSION_SUCCESS_CONTENT = '{"b0":"Hello."}';

const TEMP_DIR_PREFIX = 'kites-workerd-';
const DURABLE_OBJECT_CLASS = 'SharedPoolDO';
const WORKER_ENTRY = fileURLToPath(new URL('../../src/index.ts', import.meta.url).href);
const COMPATIBILITY_DATE = '2024-09-23';
const COMPATIBILITY_FLAGS = ['nodejs_compat'];
const TEST_ACCESS_TOKEN_PREFIX = 'ya29.workerd-test-';
const TOKENINFO_URL_PREFIX = 'https://oauth2.googleapis.com/tokeninfo';
const GROQ_API_PREFIX = 'https://api.groq.com/openai/v1';
const TEST_ORIGIN = 'http://localhost';
const QUOTA_PATH = '/v1/quota';
const COMPLETIONS_PATH = '/v1/chat/completions';
const EXTENSION_REFERER = 'https://kites.ai';
const EXTENSION_TITLE = 'Kites Manga Translator';
const SOURCE_TEXT = 'こんにちは';
const SOURCE_LANG = 'Japanese';
const TARGET_LANG = 'English';
const EXTENSION_SYSTEM_PROMPT =
  `You translate manga/comic OCR text from ${SOURCE_LANG} into natural ${TARGET_LANG}.\n\n` +
  `Return only one JSON object with the exact same keys as SOURCE, mapping each key to its translated text.\n\n` +
  `Rules:\n` +
  `- Write translations using natural sentence capitalization (capitalize only sentence starts and proper nouns).\n` +
  `- Keep every key from SOURCE unchanged; do not add, omit, merge, or rename keys.\n` +
  `- Use surrounding values for dialogue context, natural tone, and pronouns.\n` +
  `- Translate every value. Only return a value unchanged when it has no words at all or is already in ${TARGET_LANG}; translate damaged or garbled text as best you can.\n` +
  `- Output raw JSON only. Do not add markdown code fences, explanations, or commentary.`;

/** Seed worker with a storage-only SharedPoolDO so legacy tables can be written before migration. */
const SEED_SCRIPT = `
import { DurableObject } from 'cloudflare:workers';

export class SharedPoolDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }
}

export default {
  fetch() {
    return new Response('seed');
  },
};
`;

/** Legacy non-streaming request body matching released CloudflareTranslateEngine clients. */
export const EXTENSION_CHAT_REQUEST = {
  model: CLOUDFLARE_TRANSLATE_MODEL,
  messages: [
    { role: 'system', content: EXTENSION_SYSTEM_PROMPT },
    {
      role: 'user',
      content: `Translate SOURCE from ${SOURCE_LANG} to ${TARGET_LANG}.\n\nSOURCE:\n${JSON.stringify({ b0: SOURCE_TEXT })}`,
    },
  ],
  temperature: 0,
  max_tokens: maxTokensForBatch([SOURCE_TEXT]),
  stream: false,
  client_timeout_ms: POOL_CLIENT_TIMEOUT_MS,
  response_format: createJsonSchemaResponseFormat(buildSchema(1)),
};

/** Streamed request body matching the current CloudflareTranslateEngine client. */
export const EXTENSION_STREAM_CHAT_REQUEST = {
  ...EXTENSION_CHAT_REQUEST,
  stream: true,
};

/** Options for booting the real worker in Miniflare. */
export interface WorkerHarnessOptions {
  /** Directory for persisted Durable Object SQLite files; omit for an ephemeral instance. */
  persistencePath?: string;
  /** Extra Worker bindings merged over the auth test defaults. */
  bindings?: Record<string, string>;
  /** Outbound fetch interceptor; defaults to a fail-closed 500 so tests never reach the network. */
  outboundService?: V4ServiceDesignator;
  /** Optional sink receiving worker console log lines as JSON strings. */
  logs?: string[];
}

/** Options for the outbound stub that answers Google tokeninfo and Groq chat requests. */
export interface OutboundStubOptions {
  /** Callback receiving each intercepted provider request URL. */
  onProviderRequest?: (url: string) => void;
  /** Callback receiving each intercepted tokeninfo request URL. */
  onTokeninfoRequest?: (url: string) => void;
  /** Callback receiving each intercepted provider request body (parsed JSON, when available). */
  onProviderBody?: (body: any) => void;
  /** Completion content returned by the provider stub. */
  providerContent?: string;
  /** Answer Groq requests with an OpenAI-compatible SSE stream instead of JSON. */
  providerStream?: boolean;
}

/** Response returned by Miniflare's fetch dispatcher. */
export type HttpResponse = Awaited<ReturnType<Miniflare['dispatchFetch']>>;

/** Request options for {@link dispatchHttp}. */
export interface HttpDispatchOptions {
  method: 'GET' | 'POST';
  clientIp: string;
  headers?: Record<string, string>;
  body?: unknown;
}

/** Quota response contract for GET /v1/quota. */
export interface QuotaResponseBody {
  remaining: number;
  limit: number;
  resetsAt: number;
}

/** OpenAI chat completion response contract for POST /v1/chat/completions. */
export interface ChatCompletionResponseBody {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: { role: string; content: string };
    finish_reason: string;
  }>;
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

/** Error response contract shared by auth and quota failures. */
export interface ErrorResponseBody {
  error: {
    message: string;
    type: string;
    code: string;
    cause?: string;
  };
}

let workerBundlePromise: Promise<string> | undefined;

/**
 * Bundles the worker TypeScript entrypoint into a single ESM module for Miniflare.
 *
 * @returns The bundled worker module source.
 */
export async function bundleWorker(): Promise<string> {
  workerBundlePromise ??= build({
    entryPoints: [WORKER_ENTRY],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    external: ['cloudflare:workers', 'node:*'],
    write: false,
    logLevel: 'silent',
  }).then((result) => {
    const output = result.outputFiles?.[0];
    if (!output) {
      throw new Error('esbuild produced no worker bundle');
    }
    return output.text;
  });
  return workerBundlePromise;
}

/**
 * Returns the fake Google access token for a test user key.
 *
 * @param userKey - Short test user identifier used as the tokeninfo subject.
 * @returns OAuth access token accepted by the worker's `ya29.` verification path.
 */
export function testAccessToken(userKey: string): string {
  return `${TEST_ACCESS_TOKEN_PREFIX}${userKey}`;
}

/**
 * Computes the HMAC user hash the worker derives for a test user's Google subject.
 *
 * @param userKey - Short test user identifier returned as `sub` by the tokeninfo stub.
 * @returns 64-character lowercase hex user hash stored in `user_quotas`.
 */
export function testUserHash(userKey: string): string {
  return createHmac('sha256', TEST_JWT_SALT).update(`google:${userKey}`).digest('hex');
}

/**
 * Returns headers matching the extension's CloudflareTranslateEngine request.
 *
 * @param userKey - Test user key whose bearer token authenticates the request.
 * @returns Request headers for the chat completion endpoint.
 */
export function extensionHeaders(userKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${testAccessToken(userKey)}`,
    'HTTP-Referer': EXTENSION_REFERER,
    'X-Title': EXTENSION_TITLE,
  };
}

/**
 * Returns a unique documentation-range client IP for a request index.
 *
 * @param index - 1-based request index within a test.
 * @returns IPv4 address used as `cf-connecting-ip` to keep the isolate limiter isolated.
 */
export function clientIp(index: number): string {
  return `198.51.100.${index}`;
}

/**
 * Builds JSON response used by the outbound stubs.
 *
 * @param data - JSON-serializable payload.
 * @param status - HTTP status.
 * @returns Response with application/json content type.
 */
function jsonStubResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const FAIL_CLOSED_OUTBOUND: V4ServiceDesignator = (request) =>
  jsonStubResponse(
    { error: { message: `Unexpected outbound request in workerd test: ${request.url}` } },
    500
  );

/**
 * Builds Miniflare v4-compatible options matching worker/wrangler.jsonc bindings.
 *
 * @param script - Worker module source.
 * @param options - Harness options.
 * @returns Miniflare v4 options.
 */
function buildMiniflareOptions(script: string, options: WorkerHarnessOptions): V4MiniflareOptions {
  return {
    name: WORKER_NAME,
    modules: true,
    script,
    compatibilityDate: COMPATIBILITY_DATE,
    compatibilityFlags: COMPATIBILITY_FLAGS,
    cf: false,
    durableObjects: {
      SHARED_POOL: { className: DURABLE_OBJECT_CLASS, useSQLite: true },
    },
    bindings: {
      GOOGLE_CLIENT_ID: TEST_GOOGLE_CLIENT_ID,
      JWT_SALT: TEST_JWT_SALT,
      ...options.bindings,
    },
    outboundService: options.outboundService ?? FAIL_CLOSED_OUTBOUND,
    handleStructuredLogs: (log) => {
      options.logs?.push(log.message);
    },
    unsafeInspectDurableObjects: true,
    ...(options.persistencePath ? { resourcePersistencePath: options.persistencePath } : {}),
  };
}

/**
 * Boots the real worker bundle inside workerd with a SQLite-backed SharedPoolDO.
 *
 * @param options - Harness options.
 * @returns Running Miniflare instance; call `dispose()` when finished.
 */
export async function createWorkerHarness(options: WorkerHarnessOptions = {}): Promise<Miniflare> {
  const script = await bundleWorker();
  return new Miniflare(convertV4MiniflareOptions(buildMiniflareOptions(script, options)));
}

/**
 * Boots a storage-only seed worker sharing the real worker's Durable Object namespace identity.
 *
 * @param persistencePath - Persistence directory shared with the subsequent real-worker run.
 * @returns Running Miniflare instance; call `dispose()` before booting the real worker.
 */
export function createSeedHarness(persistencePath: string): Miniflare {
  return new Miniflare(
    convertV4MiniflareOptions(buildMiniflareOptions(SEED_SCRIPT, { persistencePath }))
  );
}

/**
 * Returns an outbound stub answering Google tokeninfo and Groq chat completion requests.
 *
 * @param options - Callbacks and provider content overrides.
 * @returns Outbound service designator for Miniflare.
 */
export function createOutboundStub(options: OutboundStubOptions = {}): V4ServiceDesignator {
  const providerContent = options.providerContent ?? EXTENSION_SUCCESS_CONTENT;
  return async (request) => {
    const url = request.url;
    if (url.startsWith(TOKENINFO_URL_PREFIX)) {
      options.onTokeninfoRequest?.(url);
      const token = new URL(url).searchParams.get('access_token') ?? '';
      const userKey = token.startsWith(TEST_ACCESS_TOKEN_PREFIX)
        ? token.slice(TEST_ACCESS_TOKEN_PREFIX.length)
        : '';
      return jsonStubResponse({
        sub: userKey,
        aud: TEST_GOOGLE_CLIENT_ID,
        email: `${userKey}@example.com`,
        expires_in: 3600,
      });
    }
    if (url.startsWith(GROQ_API_PREFIX)) {
      options.onProviderRequest?.(url);
      const requestBody = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      options.onProviderBody?.(requestBody);
      if (options.providerStream && requestBody?.stream === true) {
        const encoder = new TextEncoder();
        const midpoint = Math.max(1, Math.floor(providerContent.length / 2));
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const send = (payload: unknown) =>
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            send({
              id: 'chatcmpl-workerd-test',
              object: 'chat.completion.chunk',
              created: 1_700_000_000,
              model: 'openai/gpt-oss-120b',
              choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
            });
            send({
              id: 'chatcmpl-workerd-test',
              object: 'chat.completion.chunk',
              created: 1_700_000_000,
              model: 'openai/gpt-oss-120b',
              choices: [{ index: 0, delta: { content: providerContent.slice(0, midpoint) }, finish_reason: null }],
            });
            send({
              id: 'chatcmpl-workerd-test',
              object: 'chat.completion.chunk',
              created: 1_700_000_000,
              model: 'openai/gpt-oss-120b',
              choices: [{ index: 0, delta: { content: providerContent.slice(midpoint) }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
            });
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return jsonStubResponse({
        id: 'chatcmpl-workerd-test',
        object: 'chat.completion',
        created: 1_700_000_000,
        model: 'openai/gpt-oss-120b',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: providerContent },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }
    return jsonStubResponse(
      { error: { message: `Unexpected outbound request in workerd test: ${url}` } },
      500
    );
  };
}

/**
 * Sends an HTTP request to the worker entrypoint with a test client IP.
 *
 * @param mf - Running Miniflare instance.
 * @param path - Request path.
 * @param options - Method, client IP, headers and optional JSON body.
 * @returns HTTP response.
 */
export function dispatchHttp(
  mf: Miniflare,
  path: string,
  options: HttpDispatchOptions
): Promise<HttpResponse> {
  const body =
    options.body === undefined
      ? undefined
      : typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body);
  return mf.dispatchFetch(`${TEST_ORIGIN}${path}`, {
    method: options.method,
    headers: {
      'cf-connecting-ip': options.clientIp,
      ...(options.headers ?? {}),
    },
    body,
  });
}

/**
 * Calls GET /v1/quota with a valid test bearer token.
 *
 * @param mf - Running Miniflare instance.
 * @param options - Test user key and client IP.
 * @returns HTTP response.
 */
export function getQuotaHttp(
  mf: Miniflare,
  options: { userKey: string; clientIp: string }
): Promise<HttpResponse> {
  return dispatchHttp(mf, QUOTA_PATH, {
    method: 'GET',
    clientIp: options.clientIp,
    headers: { Authorization: `Bearer ${testAccessToken(options.userKey)}` },
  });
}

/**
 * Calls POST /v1/chat/completions with the extension request shape and a valid test bearer token.
 *
 * @param mf - Running Miniflare instance.
 * @param options - Test user key, client IP and optional request body override.
 * @returns HTTP response.
 */
export function postExtensionChat(
  mf: Miniflare,
  options: { userKey: string; clientIp: string; body?: unknown }
): Promise<HttpResponse> {
  return dispatchHttp(mf, COMPLETIONS_PATH, {
    method: 'POST',
    clientIp: options.clientIp,
    headers: extensionHeaders(options.userKey),
    body: options.body ?? EXTENSION_CHAT_REQUEST,
  });
}

/**
 * Parses a JSON response body.
 *
 * @param response - Worker HTTP response.
 * @returns Parsed JSON body.
 */
export async function readJsonBody<T>(response: HttpResponse): Promise<T> {
  return (await response.json()) as T;
}

/**
 * Returns SQL access to the shared pool Durable Object; starts the object if it is not active.
 *
 * @param mf - Running Miniflare instance.
 * @param objectName - Durable Object name; defaults to the shared pool object.
 * @returns SQLite exec handle for the object.
 */
export async function getDoStorage(
  mf: Miniflare,
  objectName: string = POOL_OBJECT_NAME
): Promise<DurableObjectStorageHandle> {
  return mf.unsafeGetDurableObjectStorage(WORKER_NAME, DURABLE_OBJECT_CLASS, { name: objectName });
}

/**
 * Runs a SQL query and returns plain JSON-compatible rows.
 *
 * @param storage - Durable Object SQLite handle.
 * @param query - SQL statement.
 * @param params - Bound parameters.
 * @returns Plain row objects.
 */
export async function querySql<T>(
  storage: DurableObjectStorageHandle,
  query: string,
  ...params: Array<string | number | null>
): Promise<T[]> {
  const rows = await storage.exec(query, ...params);
  return JSON.parse(JSON.stringify(rows)) as T[];
}

/**
 * Creates a temp directory for persisted Durable Object SQLite files.
 *
 * @returns Absolute temp directory path.
 */
export async function createTempPersistenceDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), TEMP_DIR_PREFIX));
}

/**
 * Removes a temp persistence directory.
 *
 * @param path - Directory returned by {@link createTempPersistenceDir}.
 */
export async function removeTempPersistenceDir(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}
