import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

interface SmokeScriptModule {
  runDeploySmoke: (options: {
    deploySmokeToken: string;
    providerHealthToken?: string;
    baseUrl?: string;
    allowNonProd?: boolean;
    log?: (line: string) => void;
    logError?: (line: string) => void;
  }) => Promise<{
    ok: boolean;
    checks: Array<{ name: string; ok: boolean; detail?: string; error?: string }>;
  }>;
  isProductionHost: (baseUrl: string) => boolean;
  assertChatResponse: (body: unknown) => string[];
  readChatStreamContent: (response: Response) => Promise<string>;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const scriptUrl = pathToFileURL(path.join(repoRoot, 'scripts/ops/worker-deploy-smoke.mjs')).href;
const script = (await import(/* @vite-ignore */ scriptUrl)) as SmokeScriptModule;

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface TestServer {
  url: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

function json(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function chatResponse(content = '{"b0":"Hello.","b1":"Thank you!"}'): Record<string, unknown> {
  return {
    id: 'chatcmpl-smoke',
    object: 'chat.completion',
    created: 1700000000,
    model: 'smoke-model',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 },
  };
}

/**
 * Writes an OpenAI-compatible SSE chat completion response.
 *
 * @param res - HTTP response to write.
 * @param content - Full assistant content, split across two deltas.
 * @param headers - Extra response headers.
 */
function sseChatResponse(
  res: http.ServerResponse,
  content = '{"b0":"Hello.","b1":"Thank you!"}',
  headers: Record<string, string> = {}
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', ...headers });
  const midpoint = Math.max(1, Math.floor(content.length / 2));
  const deltas = [
    {
      id: 'chatcmpl-smoke',
      object: 'chat.completion.chunk',
      created: 1700000000,
      model: 'smoke-model',
      choices: [{ index: 0, delta: { content: content.slice(0, midpoint) }, finish_reason: null }],
    },
    {
      id: 'chatcmpl-smoke',
      object: 'chat.completion.chunk',
      created: 1700000000,
      model: 'smoke-model',
      choices: [{ index: 0, delta: { content: content.slice(midpoint) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 },
    },
  ];
  res.write(': keep-alive\n\n');
  for (const delta of deltas) {
    res.write(`data: ${JSON.stringify(delta)}\n\n`);
  }
  res.end('data: [DONE]\n\n');
}

function startServer(
  handler: (request: RecordedRequest, res: http.ServerResponse) => void
): Promise<TestServer> {
  return new Promise((resolve) => {
    const requests: RecordedRequest[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const recorded: RecordedRequest = {
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body,
        };
        requests.push(recorded);
        handler(recorded, res);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        requests,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function happyHandler(request: RecordedRequest, res: http.ServerResponse): void {
  if (request.url === '/health') {
    json(res, 200, { status: 'ok', time: '2026-12-30T00:00:00.000Z' });
    return;
  }
  if (request.url === '/v1/quota') {
    json(res, 200, { remaining: 4, limit: 5, resetsAt: 1700003600000 });
    return;
  }
  if (request.url === '/v1/chat/completions') {
    sseChatResponse(res, undefined, { 'X-RateLimit-Remaining': '4' });
    return;
  }
  if (request.url === '/internal/provider-health') {
    json(res, 200, { summary: { total: 9, healthy: 6, broken: 0, configIssue: 0, unusable: 0, unknown: 3 }, results: [] });
    return;
  }
  json(res, 404, { error: { message: 'not found' } });
}

const servers: TestServer[] = [];

async function withServer(
  handler: (request: RecordedRequest, res: http.ServerResponse) => void = happyHandler
): Promise<TestServer> {
  const server = await startServer(handler);
  servers.push(server);
  return server;
}

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close();
  }
});

describe('worker-deploy-smoke script HTTP contract', () => {
  it('sends the extension chat request shape and checks every public response contract', async () => {
    const server = await withServer();
    const logs: string[] = [];
    const errors: string[] = [];

    const result = await script.runDeploySmoke({
      deploySmokeToken: 'smoke-token',
      providerHealthToken: 'diag-token',
      baseUrl: server.url,
      allowNonProd: true,
      log: (line) => logs.push(line),
      logError: (line) => errors.push(line),
    });

    expect(errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.checks.map((check) => check.name)).toEqual([
      'health',
      'quota',
      'chat-completions',
      'provider-health',
    ]);
    expect(logs.some((line) => line.startsWith('PASS chat-completions'))).toBe(true);
    expect(logs).toContain('SUMMARY 4/4 checks passed (PASS)');

    expect(server.requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      'GET /health',
      'GET /v1/quota',
      'POST /v1/chat/completions',
      'GET /internal/provider-health',
    ]);

    const quotaRequest = server.requests[1];
    expect(quotaRequest.headers.authorization).toBe('Bearer smoke-token');

    const chatRequest = server.requests[2];
    expect(chatRequest.headers['content-type']).toBe('application/json');
    expect(chatRequest.headers.authorization).toBe('Bearer smoke-token');
    expect(chatRequest.headers['http-referer']).toBe('https://kites.ai');
    expect(chatRequest.headers['x-title']).toBe('Kites Manga Translator');

    const chatBody = JSON.parse(chatRequest.body);
    expect(chatBody.model).toBe('kites-translation');
    expect(chatBody.temperature).toBe(0);
    expect(chatBody.max_tokens).toBe(94);
    expect(chatBody.stream).toBe(true);
    expect(chatBody.client_timeout_ms).toBe(120_000);
    expect(chatBody.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'translation_response',
        strict: true,
        schema: {
          type: 'object',
          properties: { b0: { type: 'string' }, b1: { type: 'string' } },
          required: ['b0', 'b1'],
          additionalProperties: false,
        },
      },
    });
    expect(chatBody.messages).toHaveLength(2);
    expect(chatBody.messages[0].role).toBe('system');
    expect(chatBody.messages[0].content).toContain('You translate manga/comic OCR text from Japanese into natural English.');
    expect(chatBody.messages[0].content).toContain('Keep every key from SOURCE unchanged; do not add, omit, merge, or rename keys.');
    expect(chatBody.messages[1]).toEqual({
      role: 'user',
      content: 'Translate SOURCE from Japanese to English.\n\nSOURCE:\n{"b0":"こんにちは。","b1":"ありがとう！"}',
    });

    const providerHealthRequest = server.requests[3];
    expect(providerHealthRequest.headers['x-provider-health-token']).toBe('diag-token');
  });

  it('reads streamed SSE chunks with comments, CRLF and a usage-only final chunk', async () => {
    const body = [
      ': keep-alive',
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '{"b0":"Hello.",' }, finish_reason: null }] })}`,
      '',
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '"b1":"Thank you!"}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } })}`,
      '',
      'data: [DONE]',
      '',
    ].join('\r\n');
    const content = await script.readChatStreamContent(
      new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );
    expect(content).toBe('{"b0":"Hello.","b1":"Thank you!"}');
  });

  it('fails the chat check on an SSE error event', async () => {
    const server = await withServer((request, res) => {
      if (request.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-RateLimit-Remaining': '4' });
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '{"b0":"Hel' }, finish_reason: null }] })}\n\n`);
        res.end('event: error\ndata: {"error":{"message":"Upstream model timed out","code":"timeout"}}\n\n');
        return;
      }
      happyHandler(request, res);
    });

    const result = await script.runDeploySmoke({
      deploySmokeToken: 'smoke-token',
      baseUrl: server.url,
      allowNonProd: true,
      log: () => {},
      logError: () => {},
    });

    expect(result.ok).toBe(false);
    const chat = result.checks.find((check) => check.name === 'chat-completions');
    expect(chat?.error).toContain('stream error: Upstream model timed out');
  });

  it('skips provider-health when PROVIDER_HEALTH_TOKEN is not configured', async () => {
    const server = await withServer();
    const logs: string[] = [];

    const result = await script.runDeploySmoke({
      deploySmokeToken: 'smoke-token',
      baseUrl: server.url,
      allowNonProd: true,
      log: (line) => logs.push(line),
      logError: () => {},
    });

    expect(result.ok).toBe(true);
    expect(result.checks.map((check) => check.name)).toEqual(['health', 'quota', 'chat-completions']);
    expect(server.requests.map((request) => request.url)).not.toContain('/internal/provider-health');
    expect(logs.some((line) => line.startsWith('SKIP provider-health'))).toBe(true);
    expect(logs).toContain('SUMMARY 3/3 checks passed (PASS)');
  });

  it('refuses a non-production host unless allowNonProd is enabled', async () => {
    const server = await withServer();

    await expect(
      script.runDeploySmoke({
        deploySmokeToken: 'smoke-token',
        baseUrl: server.url,
        allowNonProd: false,
        log: () => {},
        logError: () => {},
      })
    ).rejects.toThrow('Refusing to run the production deploy smoke against non-production host');

    expect(server.requests).toEqual([]);
  });

  it('recognizes only the production custom domain as a production host', () => {
    expect(script.isProductionHost('https://api.12094852.xyz')).toBe(true);
    expect(script.isProductionHost('https://api.12094852.xyz/v1/chat/completions')).toBe(true);
    expect(script.isProductionHost('https://kites-translate-pool-staging.workers.dev')).toBe(false);
    expect(script.isProductionHost('http://127.0.0.1:8787')).toBe(false);
    expect(script.isProductionHost('not a url')).toBe(false);
  });

  it('fails when a chat completion does not return keyed JSON matching the request schema', async () => {
    const server = await withServer((request, res) => {
      if (request.url === '/v1/chat/completions') {
        json(res, 200, chatResponse('I cannot translate this.'), { 'X-RateLimit-Remaining': '4' });
        return;
      }
      happyHandler(request, res);
    });

    const result = await script.runDeploySmoke({
      deploySmokeToken: 'smoke-token',
      baseUrl: server.url,
      allowNonProd: true,
      log: () => {},
      logError: () => {},
    });

    expect(result.ok).toBe(false);
    const chat = result.checks.find((check) => check.name === 'chat-completions');
    expect(chat?.ok).toBe(false);
    expect(chat?.error).toContain('not valid JSON');
  });

  it('fails when chat completions drops a schema key or returns prose-shaped keys', async () => {
    const server = await withServer((request, res) => {
      if (request.url === '/v1/chat/completions') {
        json(res, 200, chatResponse('{"b0":"Hello."}'), { 'X-RateLimit-Remaining': '4' });
        return;
      }
      happyHandler(request, res);
    });

    const result = await script.runDeploySmoke({
      deploySmokeToken: 'smoke-token',
      baseUrl: server.url,
      allowNonProd: true,
      log: () => {},
      logError: () => {},
    });

    expect(result.ok).toBe(false);
    const chat = result.checks.find((check) => check.name === 'chat-completions');
    expect(chat?.error).toContain('keys mismatch');
  });

  it('fails when chat completions is missing the X-RateLimit-Remaining header', async () => {
    const server = await withServer((request, res) => {
      if (request.url === '/v1/chat/completions') {
        json(res, 200, chatResponse());
        return;
      }
      happyHandler(request, res);
    });

    const result = await script.runDeploySmoke({
      deploySmokeToken: 'smoke-token',
      baseUrl: server.url,
      allowNonProd: true,
      log: () => {},
      logError: () => {},
    });

    expect(result.ok).toBe(false);
    const chat = result.checks.find((check) => check.name === 'chat-completions');
    expect(chat?.error).toContain('X-RateLimit-Remaining');
  });

  it('fails when chat completions is not an OpenAI chat.completion body', async () => {
    const server = await withServer((request, res) => {
      if (request.url === '/v1/chat/completions') {
        json(
          res,
          200,
          { choices: [{ message: { role: 'assistant', content: '{"b0":"Hello.","b1":"Thank you!"}' } }] },
          { 'X-RateLimit-Remaining': '4' }
        );
        return;
      }
      happyHandler(request, res);
    });

    const result = await script.runDeploySmoke({
      deploySmokeToken: 'smoke-token',
      baseUrl: server.url,
      allowNonProd: true,
      log: () => {},
      logError: () => {},
    });

    expect(result.ok).toBe(false);
    const chat = result.checks.find((check) => check.name === 'chat-completions');
    expect(chat?.error).toContain('chat.completion');
  });

  it('fails when /v1/quota is not on the deploy smoke hourly bucket', async () => {
    const server = await withServer((request, res) => {
      if (request.url === '/v1/quota') {
        json(res, 200, { remaining: 99, limit: 100, resetsAt: 1700003600000 });
        return;
      }
      happyHandler(request, res);
    });

    const result = await script.runDeploySmoke({
      deploySmokeToken: 'smoke-token',
      baseUrl: server.url,
      allowNonProd: true,
      log: () => {},
      logError: () => {},
    });

    expect(result.ok).toBe(false);
    const quota = result.checks.find((check) => check.name === 'quota');
    expect(quota?.error).toContain('does not match the deploy smoke hourly limit 5');
  });

  it('fails when provider health reports any broken credential', async () => {
    const server = await withServer((request, res) => {
      if (request.url === '/internal/provider-health') {
        json(res, 200, { summary: { total: 9, healthy: 5, broken: 1, configIssue: 0, unusable: 0, unknown: 3 }, results: [] });
        return;
      }
      happyHandler(request, res);
    });

    const result = await script.runDeploySmoke({
      deploySmokeToken: 'smoke-token',
      providerHealthToken: 'diag-token',
      baseUrl: server.url,
      allowNonProd: true,
      log: () => {},
      logError: () => {},
    });

    expect(result.ok).toBe(false);
    const health = result.checks.find((check) => check.name === 'provider-health');
    expect(health?.error).toContain('1 broken provider credential');
  });

  it('reports an HTTP error with the Worker error code and never prints token values', async () => {
    const server = await withServer((request, res) => {
      if (request.url === '/v1/chat/completions') {
        json(res, 401, { error: { message: 'Authentication failed', type: 'authentication_error', code: 'invalid_token' } });
        return;
      }
      happyHandler(request, res);
    });
    const errors: string[] = [];

    const result = await script.runDeploySmoke({
      deploySmokeToken: 'super-secret-smoke-token',
      baseUrl: server.url,
      allowNonProd: true,
      log: () => {},
      logError: (line) => errors.push(line),
    });

    expect(result.ok).toBe(false);
    const chat = result.checks.find((check) => check.name === 'chat-completions');
    expect(chat?.error).toContain('HTTP 401 code=invalid_token');
    expect(errors.join('\n')).not.toContain('super-secret-smoke-token');
  });

  it('rejects a missing DEPLOY_SMOKE_TOKEN with a clear error', async () => {
    await expect(
      script.runDeploySmoke({
        deploySmokeToken: '',
        baseUrl: 'http://127.0.0.1:9',
        allowNonProd: true,
        log: () => {},
        logError: () => {},
      })
    ).rejects.toThrow('DEPLOY_SMOKE_TOKEN is required');
  });

  it('exits non-zero from the CLI when DEPLOY_SMOKE_TOKEN is missing', () => {
    const result = spawnSync(process.execPath, ['scripts/ops/worker-deploy-smoke.mjs'], {
      cwd: repoRoot,
      env: { ...process.env, DEPLOY_SMOKE_TOKEN: '', PROVIDER_HEALTH_TOKEN: '', WORKER_URL: '' },
      encoding: 'utf8',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('DEPLOY_SMOKE_TOKEN is required');
  });

  it('exits non-zero from the CLI when WORKER_URL points at a non-production host without ALLOW_NON_PROD=1', () => {
    const result = spawnSync(process.execPath, ['scripts/ops/worker-deploy-smoke.mjs'], {
      cwd: repoRoot,
      env: {
        ...process.env,
        DEPLOY_SMOKE_TOKEN: 'smoke-token',
        PROVIDER_HEALTH_TOKEN: '',
        WORKER_URL: 'http://127.0.0.1:9',
        ALLOW_NON_PROD: '',
      },
      encoding: 'utf8',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Refusing to run the production deploy smoke against non-production host');
  });
});
