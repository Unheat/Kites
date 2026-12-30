import { describe, expect, it } from 'vitest';
import {
  EXTENSION_CHAT_REQUEST,
  EXTENSION_SUCCESS_CONTENT,
  GROQ_CHAT_COMPLETIONS_URL,
  clientIp,
  createOutboundStub,
  createTempPersistenceDir,
  createWorkerHarness,
  getDoStorage,
  getQuotaHttp,
  postExtensionChat,
  querySql,
  readJsonBody,
  removeTempPersistenceDir,
  testUserHash,
} from './harness';
import type {
  ChatCompletionResponseBody,
  ErrorResponseBody,
  QuotaResponseBody,
} from './harness';

const DAY_MS = 24 * 60 * 60 * 1000;
const USER_QUOTA_LIMIT = 100;
const USER_ATTEMPT_LIMIT = 250;
const TEST_PROVIDER_KEY = 'test-groq-key';
const SEEDED_WINDOW_AGE_MS = 60_000;
const QUOTA_USER_KEY = 'quota-user';
const WINDOW_USER_KEY = 'window-user';
const EXHAUSTED_USER_KEY = 'exhausted-user';
const ATTEMPT_LIMIT_USER_KEY = 'attempt-limit-user';

interface UserQuotaRow {
  user_hash: string;
  window_start: number;
  used_count: number;
  attempt_count: number;
}

/**
 * Inserts a user_quotas row directly before the service has queried that user.
 *
 * @param storage - Durable Object SQLite handle.
 * @param userHash - HMAC user hash derived for the test user.
 * @param windowStart - Rolling window start timestamp.
 * @param usedCount - Committed success count.
 * @param attemptCount - Recorded attempt count.
 */
async function seedUserQuotaRow(
  storage: Awaited<ReturnType<typeof getDoStorage>>,
  userHash: string,
  windowStart: number,
  usedCount: number,
  attemptCount: number
): Promise<void> {
  await storage.exec(
    `INSERT INTO user_quotas (user_hash, window_start, used_count, attempt_count) VALUES (?, ?, ?, ?)`,
    userHash,
    windowStart,
    usedCount,
    attemptCount
  );
}

/**
 * Reads one user's persisted quota row.
 *
 * @param storage - Durable Object SQLite handle.
 * @param userHash - HMAC user hash to read.
 * @returns Matching rows.
 */
async function readUserQuotaRows(
  storage: Awaited<ReturnType<typeof getDoStorage>>,
  userHash: string
): Promise<UserQuotaRow[]> {
  return querySql<UserQuotaRow>(
    storage,
    `SELECT user_hash, window_start, used_count, attempt_count FROM user_quotas WHERE user_hash = ?`,
    userHash
  );
}

describe('Worker quota accounting over HTTP in workerd', () => {
  it('serves the extension chat request, exposes quota headers, and persists across restart', async () => {
    const persistencePath = await createTempPersistenceDir();
    const providerCalls: string[] = [];
    let committedResetsAt = 0;
    try {
      const mf = await createWorkerHarness({
        persistencePath,
        bindings: { GROQ_API_KEY: TEST_PROVIDER_KEY },
        outboundService: createOutboundStub({
          onProviderRequest: (url) => providerCalls.push(url),
        }),
      });
      try {
        const before = await getQuotaHttp(mf, {
          userKey: QUOTA_USER_KEY,
          clientIp: clientIp(1),
        });
        expect(before.status).toBe(200);
        const beforeBody = await readJsonBody<QuotaResponseBody>(before);
        expect(beforeBody.remaining).toBe(USER_QUOTA_LIMIT);
        expect(beforeBody.limit).toBe(USER_QUOTA_LIMIT);
        expect(beforeBody.resetsAt).toBeGreaterThan(Date.now());
        expect(before.headers.get('x-ratelimit-limit')).toBe(String(USER_QUOTA_LIMIT));
        expect(before.headers.get('x-ratelimit-remaining')).toBe(String(USER_QUOTA_LIMIT));
        expect(before.headers.get('x-ratelimit-reset')).toBe(String(beforeBody.resetsAt));

        const chat = await postExtensionChat(mf, {
          userKey: QUOTA_USER_KEY,
          clientIp: clientIp(2),
        });
        expect(chat.status).toBe(200);
        expect(chat.headers.get('content-type')).toBe('application/json');
        expect(chat.headers.get('cache-control')).toBe('no-store');
        expect(chat.headers.get('x-request-id')).toBeTruthy();
        expect(chat.headers.get('x-ratelimit-limit')).toBe(String(USER_QUOTA_LIMIT));
        expect(chat.headers.get('x-ratelimit-remaining')).toBe(String(USER_QUOTA_LIMIT - 1));
        expect(chat.headers.get('x-provider')).toBe('groq-gpt-oss-120b');
        expect(chat.headers.get('x-model')).toBe('openai/gpt-oss-120b');
        const resetHeader = chat.headers.get('x-ratelimit-reset');
        expect(resetHeader).toBeTruthy();
        committedResetsAt = Number(resetHeader);
        expect(committedResetsAt).toBeGreaterThan(Date.now());

        const chatBody = await readJsonBody<ChatCompletionResponseBody>(chat);
        expect(chatBody.id).toBeTruthy();
        expect(chatBody.object).toBe('chat.completion');
        expect(typeof chatBody.created).toBe('number');
        expect(chatBody.model).toBe('openai/gpt-oss-120b');
        expect(chatBody.choices).toHaveLength(1);
        expect(chatBody.choices[0]).toEqual({
          index: 0,
          message: { role: 'assistant', content: EXTENSION_SUCCESS_CONTENT },
          finish_reason: 'stop',
        });
        expect(JSON.parse(chatBody.choices[0].message.content)).toEqual({ b0: 'Hello.' });
        expect(chatBody.usage).toEqual({
          prompt_tokens: 10,
          completion_tokens: 5,
          total_tokens: 15,
        });
        expect(providerCalls).toEqual([GROQ_CHAT_COMPLETIONS_URL]);
        expect(EXTENSION_CHAT_REQUEST.client_timeout_ms).toBe(30_000);

        const after = await getQuotaHttp(mf, {
          userKey: QUOTA_USER_KEY,
          clientIp: clientIp(3),
        });
        expect(after.status).toBe(200);
        const afterBody = await readJsonBody<QuotaResponseBody>(after);
        expect(afterBody).toEqual({
          remaining: USER_QUOTA_LIMIT - 1,
          limit: USER_QUOTA_LIMIT,
          resetsAt: committedResetsAt,
        });
        expect(after.headers.get('x-ratelimit-remaining')).toBe(String(USER_QUOTA_LIMIT - 1));
        expect(after.headers.get('x-ratelimit-reset')).toBe(String(committedResetsAt));

        const storage = await getDoStorage(mf);
        expect(await readUserQuotaRows(storage, testUserHash(QUOTA_USER_KEY))).toEqual([
          {
            user_hash: testUserHash(QUOTA_USER_KEY),
            window_start: committedResetsAt - DAY_MS,
            used_count: 1,
            attempt_count: 1,
          },
        ]);
      } finally {
        await mf.dispose();
      }

      const restarted = await createWorkerHarness({
        persistencePath,
        outboundService: createOutboundStub(),
      });
      try {
        const afterRestart = await getQuotaHttp(restarted, {
          userKey: QUOTA_USER_KEY,
          clientIp: clientIp(4),
        });
        expect(afterRestart.status).toBe(200);
        const body = await readJsonBody<QuotaResponseBody>(afterRestart);
        expect(body.remaining).toBe(USER_QUOTA_LIMIT - 1);
        expect(body.resetsAt).toBe(committedResetsAt);
      } finally {
        await restarted.dispose();
      }
    } finally {
      await removeTempPersistenceDir(persistencePath);
    }
  });

  it('starts a new 24-hour window when the stored window has expired', async () => {
    const providerCalls: string[] = [];
    const mf = await createWorkerHarness({
      bindings: { GROQ_API_KEY: TEST_PROVIDER_KEY },
      outboundService: createOutboundStub({
        onProviderRequest: (url) => providerCalls.push(url),
      }),
    });
    try {
      const storage = await getDoStorage(mf);
      const userHash = testUserHash(WINDOW_USER_KEY);
      const expiredWindowStart = Date.now() - DAY_MS - SEEDED_WINDOW_AGE_MS;
      await seedUserQuotaRow(
        storage,
        userHash,
        expiredWindowStart,
        USER_QUOTA_LIMIT,
        USER_QUOTA_LIMIT
      );

      const beforeReset = Date.now();
      const quotaResponse = await getQuotaHttp(mf, {
        userKey: WINDOW_USER_KEY,
        clientIp: clientIp(1),
      });
      const afterReset = Date.now();
      expect(quotaResponse.status).toBe(200);
      const quotaBody = await readJsonBody<QuotaResponseBody>(quotaResponse);
      expect(quotaBody.remaining).toBe(USER_QUOTA_LIMIT);
      expect(quotaBody.limit).toBe(USER_QUOTA_LIMIT);
      expect(quotaBody.resetsAt).toBeGreaterThanOrEqual(beforeReset + DAY_MS);
      expect(quotaBody.resetsAt).toBeLessThanOrEqual(afterReset + DAY_MS);
      expect(quotaResponse.headers.get('x-ratelimit-reset')).toBe(String(quotaBody.resetsAt));

      const startedAt = Date.now();
      const chatResponse = await postExtensionChat(mf, {
        userKey: WINDOW_USER_KEY,
        clientIp: clientIp(2),
      });
      const finishedAt = Date.now();
      expect(chatResponse.status).toBe(200);
      const chatBody = await readJsonBody<ChatCompletionResponseBody>(chatResponse);
      expect(chatBody.choices[0].message.content).toBe(EXTENSION_SUCCESS_CONTENT);
      expect(chatResponse.headers.get('x-ratelimit-remaining')).toBe(String(USER_QUOTA_LIMIT - 1));
      const resetHeader = chatResponse.headers.get('x-ratelimit-reset');
      expect(resetHeader).toBeTruthy();
      const committedResetsAt = Number(resetHeader);
      expect(committedResetsAt).toBeGreaterThanOrEqual(startedAt + DAY_MS);
      expect(committedResetsAt).toBeLessThanOrEqual(finishedAt + DAY_MS);
      expect(providerCalls).toEqual([GROQ_CHAT_COMPLETIONS_URL]);

      expect(await readUserQuotaRows(storage, userHash)).toEqual([
        {
          user_hash: userHash,
          window_start: committedResetsAt - DAY_MS,
          used_count: 1,
          attempt_count: 1,
        },
      ]);
    } finally {
      await mf.dispose();
    }
  });

  it('rejects exhausted quota and attempt limits over HTTP without calling a provider', async () => {
    const providerCalls: string[] = [];
    const mf = await createWorkerHarness({
      bindings: { GROQ_API_KEY: TEST_PROVIDER_KEY },
      outboundService: createOutboundStub({
        onProviderRequest: (url) => providerCalls.push(url),
      }),
    });
    try {
      const storage = await getDoStorage(mf);
      const windowStart = Date.now() - SEEDED_WINDOW_AGE_MS;
      await seedUserQuotaRow(
        storage,
        testUserHash(EXHAUSTED_USER_KEY),
        windowStart,
        USER_QUOTA_LIMIT,
        USER_QUOTA_LIMIT
      );
      await seedUserQuotaRow(
        storage,
        testUserHash(ATTEMPT_LIMIT_USER_KEY),
        windowStart,
        0,
        USER_ATTEMPT_LIMIT
      );

      const exhausted = await postExtensionChat(mf, {
        userKey: EXHAUSTED_USER_KEY,
        clientIp: clientIp(1),
      });
      expect(exhausted.status).toBe(429);
      expect(exhausted.headers.get('x-ratelimit-limit')).toBe(String(USER_QUOTA_LIMIT));
      expect(exhausted.headers.get('x-ratelimit-remaining')).toBe('0');
      expect(exhausted.headers.get('x-ratelimit-reset')).toBe(String(windowStart + DAY_MS));
      const exhaustedBody = await readJsonBody<ErrorResponseBody>(exhausted);
      expect(exhaustedBody.error.code).toBe('quota_exhausted');
      expect(exhaustedBody.error.type).toBe('insufficient_quota');

      const attemptLimited = await postExtensionChat(mf, {
        userKey: ATTEMPT_LIMIT_USER_KEY,
        clientIp: clientIp(2),
      });
      expect(attemptLimited.status).toBe(429);
      expect(attemptLimited.headers.get('x-ratelimit-limit')).toBe(String(USER_QUOTA_LIMIT));
      expect(attemptLimited.headers.get('x-ratelimit-remaining')).toBe('0');
      expect(attemptLimited.headers.get('x-ratelimit-reset')).toBe(String(windowStart + DAY_MS));
      const attemptBody = await readJsonBody<ErrorResponseBody>(attemptLimited);
      expect(attemptBody.error.code).toBe('attempt_limit_exceeded');
      expect(attemptBody.error.type).toBe('insufficient_quota');

      expect(providerCalls).toEqual([]);
    } finally {
      await mf.dispose();
    }
  });
});
