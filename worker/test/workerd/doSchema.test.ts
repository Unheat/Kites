import { describe, expect, it } from 'vitest';
import type { DurableObjectStorageHandle } from 'miniflare';
import {
  EXTENSION_SUCCESS_CONTENT,
  GROQ_CHAT_COMPLETIONS_URL,
  POOL_OBJECT_NAME,
  clientIp,
  createOutboundStub,
  createSeedHarness,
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
  QuotaResponseBody,
} from './harness';

const DAY_MS = 24 * 60 * 60 * 1000;
const USER_QUOTA_LIMIT = 100;
const TEST_PROVIDER_KEY = 'test-groq-key';
const FRESH_USER_KEY = 'fresh-user';
const LEGACY_USER_KEY = 'legacy-user';
const LEGACY_USED_COUNT = 42;
const LEGACY_WINDOW_AGE_MS = 60_000;
const LEGACY_GLOBAL_ATTEMPTS = 123;
const LEGACY_GLOBAL_SUCCESSES = 7;
const COUNTER_TABLES = ['user_quotas', 'global_daily_counts'] as const;

interface TableRow {
  name: string;
  sql: string;
}

interface IndexRow {
  name: string;
  tbl_name: string;
}

interface UserQuotaRow {
  user_hash: string;
  window_start: number;
  used_count: number;
  attempt_count: number;
}

interface GlobalDailyRow {
  day_key: string;
  attempt_count: number;
  success_count: number;
}

/**
 * Reports whether a CREATE TABLE statement declares WITHOUT ROWID.
 *
 * @param sql - Stored sqlite_master CREATE TABLE SQL.
 * @returns True when the table is WITHOUT ROWID.
 */
function isWithoutRowid(sql: string): boolean {
  return /\bWITHOUT\s+ROWID\b/i.test(sql);
}

/**
 * Reads CREATE TABLE statements for the quota counter tables.
 *
 * @param storage - Durable Object SQLite handle.
 * @returns Counter table rows keyed by table name.
 */
async function readCounterTables(
  storage: DurableObjectStorageHandle
): Promise<Map<string, TableRow>> {
  const rows = await querySql<TableRow>(
    storage,
    `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN (?, ?)`,
    COUNTER_TABLES[0],
    COUNTER_TABLES[1]
  );
  return new Map(rows.map((row) => [row.name, row]));
}

/**
 * Reads sqlite_autoindex entries attached to the quota counter tables.
 *
 * @param storage - Durable Object SQLite handle.
 * @returns Autoindex rows for user_quotas and global_daily_counts.
 */
async function readCounterAutoindexes(
  storage: DurableObjectStorageHandle
): Promise<IndexRow[]> {
  const rows = await querySql<IndexRow>(
    storage,
    `SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name LIKE 'sqlite_autoindex%'`
  );
  return rows.filter((row) =>
    COUNTER_TABLES.includes(row.tbl_name as (typeof COUNTER_TABLES)[number])
  );
}

/**
 * Seeds the pre-1.6.0 rowid quota schema and rows, matching production before WITHOUT ROWID.
 *
 * @param storage - Seed worker's Durable Object SQLite handle.
 * @param userHash - HMAC user hash the worker derives for the legacy user.
 * @param windowStart - Active quota window start stored for the legacy user.
 * @param dayKey - UTC day key stored in global_daily_counts.
 */
async function seedLegacyRowidTables(
  storage: DurableObjectStorageHandle,
  userHash: string,
  windowStart: number,
  dayKey: string
): Promise<void> {
  await storage.exec(
    `CREATE TABLE user_quotas (
      user_hash TEXT PRIMARY KEY,
      window_start INTEGER NOT NULL,
      used_count INTEGER NOT NULL
    )`
  );
  await storage.exec(
    `INSERT INTO user_quotas (user_hash, window_start, used_count) VALUES (?, ?, ?)`,
    userHash,
    windowStart,
    LEGACY_USED_COUNT
  );
  await storage.exec(
    `CREATE TABLE global_daily_counts (
      day_key TEXT PRIMARY KEY,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      success_count INTEGER NOT NULL DEFAULT 0
    )`
  );
  await storage.exec(
    `INSERT INTO global_daily_counts (day_key, attempt_count, success_count) VALUES (?, ?, ?)`,
    dayKey,
    LEGACY_GLOBAL_ATTEMPTS,
    LEGACY_GLOBAL_SUCCESSES
  );
}

describe('SharedPoolDO SQLite schema in workerd', () => {
  it('creates WITHOUT ROWID quota counters with no autoindex rows on fresh storage', async () => {
    const mf = await createWorkerHarness({ outboundService: createOutboundStub() });
    try {
      const response = await getQuotaHttp(mf, {
        userKey: FRESH_USER_KEY,
        clientIp: clientIp(1),
      });
      expect(response.status).toBe(200);
      const body = await readJsonBody<QuotaResponseBody>(response);
      expect(body.remaining).toBe(USER_QUOTA_LIMIT);
      expect(body.limit).toBe(USER_QUOTA_LIMIT);
      expect(body.resetsAt).toBeGreaterThan(Date.now());
      expect(response.headers.get('x-ratelimit-limit')).toBe(String(USER_QUOTA_LIMIT));
      expect(response.headers.get('x-ratelimit-remaining')).toBe(String(USER_QUOTA_LIMIT));
      expect(response.headers.get('x-ratelimit-reset')).toBe(String(body.resetsAt));

      const storage = await getDoStorage(mf);
      const tables = await readCounterTables(storage);
      for (const tableName of COUNTER_TABLES) {
        const table = tables.get(tableName);
        expect(table, `${tableName} should exist`).toBeDefined();
        expect(isWithoutRowid(table!.sql), `${tableName} should be WITHOUT ROWID`).toBe(true);
      }
      expect(await readCounterAutoindexes(storage)).toEqual([]);
    } finally {
      await mf.dispose();
    }
  });

  it('migrates legacy rowid quota tables to WITHOUT ROWID and serves HTTP requests', async () => {
    const persistencePath = await createTempPersistenceDir();
    const windowStart = Date.now() - LEGACY_WINDOW_AGE_MS;
    const dayKey = new Date().toISOString().slice(0, 10);
    const legacyUserHash = testUserHash(LEGACY_USER_KEY);
    try {
      const seed = createSeedHarness(persistencePath);
      try {
        const seedStorage = await getDoStorage(seed, POOL_OBJECT_NAME);
        await seedLegacyRowidTables(seedStorage, legacyUserHash, windowStart, dayKey);
        const seededTables = await readCounterTables(seedStorage);
        for (const tableName of COUNTER_TABLES) {
          expect(
            isWithoutRowid(seededTables.get(tableName)!.sql),
            `${tableName} seed should be a rowid table`
          ).toBe(false);
        }
      } finally {
        await seed.dispose();
      }

      const logs: string[] = [];
      const providerCalls: string[] = [];
      const mf = await createWorkerHarness({
        persistencePath,
        bindings: { GROQ_API_KEY: TEST_PROVIDER_KEY },
        outboundService: createOutboundStub({
          onProviderRequest: (url) => providerCalls.push(url),
        }),
        logs,
      });
      try {
        const quotaResponse = await getQuotaHttp(mf, {
          userKey: LEGACY_USER_KEY,
          clientIp: clientIp(1),
        });
        const quotaText = await quotaResponse.text();
        expect(
          quotaResponse.status,
          `worker logs:\n${logs.join('\n')}\nresponse body: ${quotaText}`
        ).toBe(200);
        const quotaBody = JSON.parse(quotaText) as QuotaResponseBody;
        expect(quotaBody).toEqual({
          remaining: USER_QUOTA_LIMIT - LEGACY_USED_COUNT,
          limit: USER_QUOTA_LIMIT,
          resetsAt: windowStart + DAY_MS,
        });
        expect(quotaResponse.headers.get('x-ratelimit-limit')).toBe(String(USER_QUOTA_LIMIT));
        expect(quotaResponse.headers.get('x-ratelimit-remaining')).toBe(
          String(USER_QUOTA_LIMIT - LEGACY_USED_COUNT)
        );
        expect(quotaResponse.headers.get('x-ratelimit-reset')).toBe(String(windowStart + DAY_MS));

        const chatResponse = await postExtensionChat(mf, {
          userKey: LEGACY_USER_KEY,
          clientIp: clientIp(2),
        });
        expect(chatResponse.status).toBe(200);
        const chatBody = await readJsonBody<ChatCompletionResponseBody>(chatResponse);
        expect(chatBody.choices[0].message.content).toBe(EXTENSION_SUCCESS_CONTENT);
        expect(chatBody.choices[0].finish_reason).toBe('stop');
        expect(chatResponse.headers.get('x-ratelimit-limit')).toBe(String(USER_QUOTA_LIMIT));
        expect(chatResponse.headers.get('x-ratelimit-remaining')).toBe(
          String(USER_QUOTA_LIMIT - LEGACY_USED_COUNT - 1)
        );
        expect(chatResponse.headers.get('x-ratelimit-reset')).toBe(String(windowStart + DAY_MS));
        expect(providerCalls).toEqual([GROQ_CHAT_COMPLETIONS_URL]);

        const storage = await getDoStorage(mf);
        const tables = await readCounterTables(storage);
        for (const tableName of COUNTER_TABLES) {
          expect(
            isWithoutRowid(tables.get(tableName)!.sql),
            `${tableName} should be migrated to WITHOUT ROWID`
          ).toBe(true);
        }
        expect(await readCounterAutoindexes(storage)).toEqual([]);

        const users = await querySql<UserQuotaRow>(
          storage,
          `SELECT user_hash, window_start, used_count, attempt_count FROM user_quotas WHERE user_hash = ?`,
          legacyUserHash
        );
        expect(users).toEqual([
          {
            user_hash: legacyUserHash,
            window_start: windowStart,
            used_count: LEGACY_USED_COUNT + 1,
            attempt_count: LEGACY_USED_COUNT + 1,
          },
        ]);

        const daily = await querySql<GlobalDailyRow>(
          storage,
          `SELECT day_key, attempt_count, success_count FROM global_daily_counts`
        );
        expect(daily).toEqual([
          {
            day_key: dayKey,
            attempt_count: LEGACY_GLOBAL_ATTEMPTS,
            success_count: LEGACY_GLOBAL_SUCCESSES,
          },
        ]);
      } finally {
        await mf.dispose();
      }
    } finally {
      await removeTempPersistenceDir(persistencePath);
    }
  });
});
