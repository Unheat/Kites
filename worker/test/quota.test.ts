import { describe, it, expect, beforeEach } from 'vitest';
import {
  QuotaAccountingService,
  MAX_USER_QUOTA,
  MAX_USER_DAILY_ATTEMPTS,
  CONSERVATIVE_GLOBAL_DAILY_CAP,
  GLOBAL_ATTEMPT_FLUSH_EVERY,
  USER_ATTEMPT_FLUSH_EVERY,
  USER_WINDOW_DURATION_MS,
} from '../src/durable/quotaService';
import { DurableSqlStore, loadDailyAttempts, queryUserRecord } from '../src/durable/quotaStore';
import { RealSqlStorage } from './helpers/sqliteStore';
import { WorkerdSqlStorage } from './helpers/workerdSqlStore';

describe('Production QuotaAccountingService & Real SQLite Migrations', () => {
  let store: RealSqlStorage;
  let quotaService: QuotaAccountingService;

  beforeEach(() => {
    store = new RealSqlStorage();
    quotaService = new QuotaAccountingService();
  });

  it('migrates legacy user_quotas table lacking attempt_count and seeds values', () => {
    // 1. Manually create pre-existing legacy table WITHOUT attempt_count
    store.db.exec(`
      CREATE TABLE user_quotas (
        user_hash TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        used_count INTEGER NOT NULL
      );
    `);
    store.db.prepare(`INSERT INTO user_quotas VALUES (?, ?, ?)`).run('legacy-user-1', 1700000000000, 42);

    // 2. Initialize schema: PRAGMA inspection must add attempt_count and seed from used_count
    quotaService.initSchema(store);

    // 3. Verify column exists in schema
    const cols = store.exec(`PRAGMA table_info(user_quotas);`);
    const colNames = cols.map((c: any) => c.name);
    expect(colNames).toContain('attempt_count');

    // 4. Verify existing record was seeded with attempt_count = used_count
    const rows = store.exec(`SELECT * FROM user_quotas WHERE user_hash = ?`, 'legacy-user-1');
    expect(rows[0].attempt_count).toBe(42);
    expect(rows[0].used_count).toBe(42);
  });

  it('enforces 100/day user success limit with atomic reservations', () => {
    quotaService.initSchema(store);
    const user = 'test-user-100';
    const now = 1700000000000;

    // Reserve and commit 100 tickets
    for (let i = 0; i < MAX_USER_QUOTA; i++) {
      const res = quotaService.reserveQuota(user, store, now + i * 100);
      expect(res.allowed).toBe(true);
      quotaService.commitSuccess(res.token!, store);
    }

    // 101st reservation must be blocked
    const overflowRes = quotaService.reserveQuota(user, store, now + 101 * 100);
    expect(overflowRes.allowed).toBe(false);
    expect(overflowRes.errorCode).toBe('quota_exhausted');
    expect(overflowRes.quota.remaining).toBe(0);
  });

  it('enforces 250/day durable attempt limit against runaway retries', () => {
    quotaService.initSchema(store);
    const user = 'flapping-retry-user';
    const now = 1700000000000;

    // Simulate 250 failed attempts (releases reservation without success commit)
    for (let i = 0; i < MAX_USER_DAILY_ATTEMPTS; i++) {
      const res = quotaService.reserveQuota(user, store, now + i * 50);
      expect(res.allowed).toBe(true);
      quotaService.releaseReservation(res.token!);
    }

    // 251st attempt must be blocked by durable attempt limit
    const blockedRes = quotaService.reserveQuota(user, store, now + 251 * 50);
    expect(blockedRes.allowed).toBe(false);
    expect(blockedRes.errorCode).toBe('attempt_limit_exceeded');
  });

  it('guarantees exact-once reservation release with duplicate release immunity', () => {
    quotaService.initSchema(store);
    const user = 'dup-release-user';
    const now = 1700000000000;

    const res = quotaService.reserveQuota(user, store, now);
    expect(res.allowed).toBe(true);

    // First release
    quotaService.releaseReservation(res.token!);

    // Second release with same token: safe no-op
    expect(() => quotaService.releaseReservation(res.token!)).not.toThrow();

    const quota = quotaService.getQuota(user, store, now);
    expect(quota.remaining).toBe(MAX_USER_QUOTA);
  });

  it('atomically resets used_count to 0 on 24-hour window rollover', () => {
    quotaService.initSchema(store);
    const user = 'rollover-user';
    const t0 = 1700000000000;

    // Consume 50 requests
    for (let i = 0; i < 50; i++) {
      const res = quotaService.reserveQuota(user, store, t0 + i * 10);
      quotaService.commitSuccess(res.token!, store);
    }

    let quota = quotaService.getQuota(user, store, t0 + 1000);
    expect(quota.remaining).toBe(50);

    // Advance past 24-hour window
    const tNextDay = t0 + USER_WINDOW_DURATION_MS + 5000;
    const resNew = quotaService.reserveQuota(user, store, tNextDay);
    expect(resNew.allowed).toBe(true);
    quotaService.commitSuccess(resNew.token!, store);

    quota = quotaService.getQuota(user, store, tNextDay);
    // After 1 request in new window, remaining should be 99
    expect(quota.remaining).toBe(99);
  });

  it('preserves quota state across crash/restart simulation via SQLite', () => {
    quotaService.initSchema(store);
    const user = 'persist-user';
    const now = 1700000000000;

    // Run 10 translations on instance 1
    for (let i = 0; i < 10; i++) {
      const res = quotaService.reserveQuota(user, store, now + i * 10);
      quotaService.commitSuccess(res.token!, store);
    }

    // Simulate DO restart: create instance 2 against the exact same SQLite database
    const instance2 = new QuotaAccountingService();
    instance2.initSchema(store);
    instance2.loadPersistedState(store, now);

    const quotaAfterRestart = instance2.getQuota(user, store, now + 1000);
    expect(quotaAfterRestart.remaining).toBe(90);
    expect(quotaAfterRestart.limit).toBe(100);
  });

  it('reserves the last allowance against concurrent requests before either settles', () => {
    quotaService.initSchema(store);
    const now = Date.now();
    store.db.prepare('INSERT INTO user_quotas VALUES (?, ?, ?, ?)').run('last-ticket', now, 99, 99);
    const reservation = quotaService.reserveQuota('last-ticket', store, now);
    expect(reservation.allowed).toBe(true);
    expect(quotaService.reserveQuota('last-ticket', store, now).allowed).toBe(false);
    quotaService.releaseReservation(reservation.token!);
    expect(quotaService.getQuota('last-ticket', store, now).remaining).toBe(1);
  });

  it('flushes the global admission counter in batches so restarts keep the cap', () => {
    quotaService.initSchema(store);
    const now = Date.UTC(2026, 0, 15, 12, 0, 0);
    const day = new Date(now).toISOString().slice(0, 10);
    store.db
      .prepare('INSERT INTO global_daily_counts VALUES (?, ?, ?)')
      .run(day, CONSERVATIVE_GLOBAL_DAILY_CAP - GLOBAL_ATTEMPT_FLUSH_EVERY, 0);
    quotaService.loadPersistedState(store, now);

    // The pending window is lost on eviction by design; fill it exactly to force the flush.
    for (let i = 0; i < GLOBAL_ATTEMPT_FLUSH_EVERY; i++) {
      const res = quotaService.reserveQuota(`batch-user-${i}`, store, now + i);
      expect(res.allowed).toBe(true);
      quotaService.releaseReservation(res.token!);
    }

    const persisted = store.db
      .prepare('SELECT attempt_count FROM global_daily_counts WHERE day_key = ?')
      .get(day) as any;
    expect(persisted.attempt_count).toBe(CONSERVATIVE_GLOBAL_DAILY_CAP);

    const restarted = new QuotaAccountingService();
    restarted.loadPersistedState(store, now);
    expect(restarted.reserveQuota('another-user', store, now).errorCode).toBe('global_daily_exhausted');
    expect(restarted.getQuota('batch-user-0', store, now).remaining).toBe(MAX_USER_QUOTA);
  });

  it('flushes pending global admissions to the previous UTC day on rotation', () => {
    quotaService.initSchema(store);
    const late = Date.UTC(2026, 0, 15, 23, 59, 30);
    const day = new Date(late).toISOString().slice(0, 10);
    quotaService.loadPersistedState(store, late);

    const res = quotaService.reserveQuota('late-user', store, late);
    expect(res.allowed).toBe(true);
    quotaService.releaseReservation(res.token!);

    // First read after midnight must land the pending admission on the old day key.
    quotaService.getQuota('late-user', store, late + 120_000);

    const persisted = store.db
      .prepare('SELECT attempt_count FROM global_daily_counts WHERE day_key = ?')
      .get(day) as any;
    expect(persisted.attempt_count).toBe(1);
  });

  it('does not charge a new user window when an older-window inference completes', () => {
    quotaService.initSchema(store);
    const now = Date.now();
    const old = quotaService.reserveQuota('crossing-window', store, now);
    const later = now + USER_WINDOW_DURATION_MS + 1;
    const current = quotaService.reserveQuota('crossing-window', store, later);
    const staleCommit = quotaService.commitSuccess(old.token!, store);
    expect(staleCommit.resetsAt).toBe(later + USER_WINDOW_DURATION_MS);
    expect(quotaService.getQuota('crossing-window', store, later).remaining).toBe(99);
    const currentCommit = quotaService.commitSuccess(current.token!, store);
    expect(currentCommit.resetsAt).toBe(later + USER_WINDOW_DURATION_MS);
    expect(quotaService.getQuota('crossing-window', store, later).remaining).toBe(99);
  });

  it('reports the next UTC midnight when the global admission cap is exhausted', () => {
    quotaService.initSchema(store);
    const now = Date.UTC(2026, 0, 15, 23, 30);
    const day = new Date(now).toISOString().slice(0, 10);
    store.db
      .prepare('INSERT INTO global_daily_counts VALUES (?, ?, ?)')
      .run(day, CONSERVATIVE_GLOBAL_DAILY_CAP, 0);
    quotaService.loadPersistedState(store, now);

    const blocked = quotaService.reserveQuota('cap-user', store, now);
    expect(blocked.allowed).toBe(false);
    expect(blocked.errorCode).toBe('global_daily_exhausted');
    expect(blocked.quota.resetsAt).toBe(Date.UTC(2026, 0, 16));
  });

  it('rolls back a failed success commit without mutating cached counters', () => {
    quotaService.initSchema(store);
    const now = Date.now();
    const reservation = quotaService.reserveQuota('commit-failure', store, now);
    const failing: DurableSqlStore = {
      sql: {
        exec: (query: string, ...params: unknown[]) => {
          if (query.includes('INSERT INTO user_quotas')) throw new Error('Injected commit failure');
          return store.exec(query, ...params);
        },
      },
      transactionSync: (callback) => store.transactionSync(callback),
    };
    expect(() => quotaService.commitSuccess(reservation.token!, failing)).toThrow('Injected commit failure');
    // Batching means the reservation itself wrote nothing; the failed commit must still leave no row.
    expect(store.db.prepare('SELECT used_count FROM user_quotas WHERE user_hash = ?').get('commit-failure')).toBeUndefined();
    quotaService.commitSuccess(reservation.token!, store);
    expect(quotaService.getQuota('commit-failure', store, now).remaining).toBe(99);
    expect(() => quotaService.commitSuccess(reservation.token!, store)).toThrow();
  });

  it('writes pending attempts with the success commit in one row update', () => {
    quotaService.initSchema(store);
    const now = Date.now();
    const reservation = quotaService.reserveQuota('commit-flush-user', store, now);
    // The reservation is in-memory only until a batch boundary or a commit.
    expect(store.db.prepare('SELECT * FROM user_quotas WHERE user_hash = ?').get('commit-flush-user')).toBeUndefined();

    quotaService.commitSuccess(reservation.token!, store);

    const row = store.db
      .prepare('SELECT used_count, attempt_count FROM user_quotas WHERE user_hash = ?')
      .get('commit-flush-user') as any;
    expect(row.used_count).toBe(1);
    expect(row.attempt_count).toBe(1);
  });

  it('rolls back a failed attempt-batch flush without counting the reservation', () => {
    quotaService.initSchema(store);
    const user = 'flush-fail-user';
    const now = 1700000000000;

    // Fill the pending window; the flush boundary reservation is the one that writes.
    for (let i = 0; i < USER_ATTEMPT_FLUSH_EVERY - 1; i++) {
      const res = quotaService.reserveQuota(user, store, now + i);
      expect(res.allowed).toBe(true);
      quotaService.releaseReservation(res.token!);
    }

    const faultyStore: DurableSqlStore = {
      sql: store.sql,
      transactionSync: () => {
        throw new Error('Injected SQL write failure');
      },
    };
    expect(() => quotaService.reserveQuota(user, faultyStore, now + 100)).toThrow('Injected SQL write failure');

    // The failed reservation was not counted; the quota is untainted and the next attempt succeeds.
    expect(quotaService.getQuota(user, store, now + 1000).remaining).toBe(MAX_USER_QUOTA);
    const next = quotaService.reserveQuota(user, store, now + 200);
    expect(next.allowed).toBe(true);
    quotaService.releaseReservation(next.token!);

    const row = store.db
      .prepare('SELECT attempt_count FROM user_quotas WHERE user_hash = ?')
      .get(user) as any;
    expect(row.attempt_count).toBe(USER_ATTEMPT_FLUSH_EVERY);
  });

  it('creates quota counter tables WITHOUT ROWID so primary keys add no index row writes', () => {
    quotaService.initSchema(store);

    const tables = store.exec(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('user_quotas', 'global_daily_counts') ORDER BY name`
    ) as Array<{ name: string; sql: string }>;
    expect(tables.map((table) => table.name)).toEqual(['global_daily_counts', 'user_quotas']);
    for (const table of tables) {
      expect(table.sql.toUpperCase()).toContain('WITHOUT ROWID');
    }

    const indexRows = store.exec(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('user_quotas', 'global_daily_counts')`
    );
    expect(indexRows).toEqual([]);
  });

  it('migrates legacy rowid quota tables to WITHOUT ROWID without losing rows', () => {
    store.db.exec(`
      CREATE TABLE user_quotas (
        user_hash TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        used_count INTEGER NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE global_daily_counts (
        day_key TEXT PRIMARY KEY,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        success_count INTEGER NOT NULL DEFAULT 0
      );
    `);
    store.db
      .prepare('INSERT INTO user_quotas VALUES (?, ?, ?, ?)')
      .run('legacy-rowid-user', 1700000000000, 7, 9);
    store.db
      .prepare('INSERT INTO global_daily_counts VALUES (?, ?, ?)')
      .run('2023-11-14', 1234, 5);

    // Precondition: legacy rowid tables carry SQLite's primary-key autoindexes.
    expect(
      store.exec(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('user_quotas', 'global_daily_counts')`
      )
    ).toHaveLength(2);

    quotaService.initSchema(store);
    // A second init on the migrated schema must be a no-op that preserves rows.
    quotaService.initSchema(store);

    const tables = store.exec(
      `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('user_quotas', 'global_daily_counts')`
    ) as Array<{ name: string; sql: string }>;
    expect(tables).toHaveLength(2);
    for (const table of tables) {
      expect(table.sql.toUpperCase()).toContain('WITHOUT ROWID');
    }
    expect(
      store.exec(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('user_quotas', 'global_daily_counts')`
      )
    ).toEqual([]);

    const userRow = store.db
      .prepare('SELECT window_start, used_count, attempt_count FROM user_quotas WHERE user_hash = ?')
      .get('legacy-rowid-user') as any;
    expect(userRow.window_start).toBe(1700000000000);
    expect(userRow.used_count).toBe(7);
    expect(userRow.attempt_count).toBe(9);
    const globalRow = store.exec(
      `SELECT attempt_count, success_count FROM global_daily_counts WHERE day_key = ?`,
      '2023-11-14'
    )[0];
    expect(globalRow.attempt_count).toBe(1234);
    expect(globalRow.success_count).toBe(5);
  });

  it('runs the WITHOUT ROWID migration inside transactionSync and leaves legacy rows intact on failure', () => {
    store.db.exec(`
      CREATE TABLE user_quotas (
        user_hash TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        used_count INTEGER NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0
      );
    `);
    store.db
      .prepare('INSERT INTO user_quotas VALUES (?, ?, ?, ?)')
      .run('tx-fail-user', 1700000000000, 4, 4);

    const failingTransactionStore: DurableSqlStore = {
      sql: store.sql,
      transactionSync: () => {
        throw new Error('Migration transaction failed');
      },
    };
    expect(() => quotaService.initSchema(failingTransactionStore)).toThrow('Migration transaction failed');

    const row = store.db
      .prepare('SELECT used_count, attempt_count FROM user_quotas WHERE user_hash = ?')
      .get('tx-fail-user') as any;
    expect(row.used_count).toBe(4);
    expect(row.attempt_count).toBe(4);
    expect(
      store.exec(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_quotas'`)[0].sql.toUpperCase()
    ).not.toContain('WITHOUT ROWID');
  });

  it('updates an existing cached user at capacity without evicting another entry', () => {
    quotaService.initSchema(store);
    const now = 1700000000000;
    for (let i = 0; i < 5000; i++) {
      const res = quotaService.reserveQuota(`capacity-user-${i}`, store, now + i);
      expect(res.allowed).toBe(true);
      quotaService.releaseReservation(res.token!);
    }

    let selects = 0;
    const countingStore: DurableSqlStore = {
      sql: {
        exec: (query: string, ...params: unknown[]) => {
          if (query.trim().toUpperCase().startsWith('SELECT')) selects += 1;
          return store.exec(query, ...params);
        },
      },
      transactionSync: (callback) => store.transactionSync(callback),
    };

    // Updating a user that is already cached must not evict another entry at capacity.
    const update = quotaService.reserveQuota('capacity-user-2500', countingStore, now + 6000);
    expect(update.allowed).toBe(true);
    quotaService.releaseReservation(update.token!);
    expect(selects).toBe(0);

    // The first cached user must still be in memory (no SQLite reload SELECT).
    expect(quotaService.getQuota('capacity-user-0', countingStore, now + 6001).remaining).toBe(MAX_USER_QUOTA);
    expect(selects).toBe(0);
  });

  it('synthesizes a first-time user record when its cache entry was evicted before commit', () => {
    quotaService.initSchema(store);
    const now = 1700000000000;
    const user = 'evicted-before-commit';
    const reservation = quotaService.reserveQuota(user, store, now);
    const released = quotaService.reserveQuota(user, store, now + 1);
    expect(reservation.allowed).toBe(true);
    expect(released.allowed).toBe(true);
    quotaService.releaseReservation(released.token!);

    // Fill the cache with pending users so the first-time record is evicted while in flight.
    for (let i = 0; i < 5000; i++) {
      const res = quotaService.reserveQuota(`eviction-filler-${i}`, store, now + i + 2);
      expect(res.allowed).toBe(true);
      quotaService.releaseReservation(res.token!);
    }

    const committed = quotaService.commitSuccess(reservation.token!, store);
    expect(committed.remaining).toBe(MAX_USER_QUOTA - 1);

    const row = store.db
      .prepare('SELECT window_start, used_count, attempt_count FROM user_quotas WHERE user_hash = ?')
      .get(user) as any;
    expect(row.window_start).toBe(now);
    expect(row.used_count).toBe(1);
    expect(row.attempt_count).toBe(2);

    expect(quotaService.getQuota(user, store, now + 6000).remaining).toBe(MAX_USER_QUOTA - 1);
  });

  it('clamps resetsAt to a future window when the user window expires during inference', () => {
    quotaService.initSchema(store);
    const t0 = 1700000000000;
    const user = 'expiry-during-inference';
    const first = quotaService.reserveQuota(user, store, t0);
    expect(first.allowed).toBe(true);
    quotaService.commitSuccess(first.token!, store, t0);

    // Reserved one second before the window expires, committed one second after it.
    const lateReservation = quotaService.reserveQuota(user, store, t0 + USER_WINDOW_DURATION_MS - 1000);
    expect(lateReservation.allowed).toBe(true);
    const commitNow = t0 + USER_WINDOW_DURATION_MS + 1000;
    const committed = quotaService.commitSuccess(lateReservation.token!, store, commitNow);

    expect(committed.resetsAt).toBe(commitNow + USER_WINDOW_DURATION_MS);
    // The old success was not charged to the new window.
    expect(quotaService.getQuota(user, store, commitNow).remaining).toBe(MAX_USER_QUOTA);
  });

  it.each([
    {
      label: 'with attempt_count present',
      userColumns: `user_hash TEXT PRIMARY KEY, window_start INTEGER NOT NULL, used_count INTEGER NOT NULL, attempt_count INTEGER NOT NULL DEFAULT 0`,
      userInsert: `INSERT INTO user_quotas VALUES ('legacy-rowid-user', 1700000000000, 7, 9)`,
      expectedAttemptCount: 9,
    },
    {
      label: 'lacking attempt_count',
      userColumns: `user_hash TEXT PRIMARY KEY, window_start INTEGER NOT NULL, used_count INTEGER NOT NULL`,
      userInsert: `INSERT INTO user_quotas VALUES ('legacy-rowid-user', 1700000000000, 7)`,
      expectedAttemptCount: 7,
    },
  ])(
    'migrates legacy rowid tables $label under workerd cursor locking',
    ({ userColumns, userInsert, expectedAttemptCount }) => {
      const cursorStore = new WorkerdSqlStorage();
      cursorStore.db.exec(`
        CREATE TABLE user_quotas (${userColumns});
        CREATE TABLE global_daily_counts (
          day_key TEXT PRIMARY KEY,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          success_count INTEGER NOT NULL DEFAULT 0
        );
      `);
      cursorStore.db.exec(userInsert);
      cursorStore.db.exec(`INSERT INTO global_daily_counts VALUES ('2023-11-14', 1234, 5)`);

      expect(() => quotaService.initSchema(cursorStore)).not.toThrow();

      const tables = cursorStore.sql
        .exec(
          `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('user_quotas', 'global_daily_counts') ORDER BY name`
        )
        .toArray() as Array<{ name: string; sql: string }>;
      expect(tables.map((table) => table.name)).toEqual(['global_daily_counts', 'user_quotas']);
      for (const table of tables) {
        expect(table.sql.toUpperCase()).toContain('WITHOUT ROWID');
      }
      expect(
        cursorStore.sql
          .exec(
            `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('user_quotas', 'global_daily_counts')`
          )
          .toArray()
      ).toEqual([]);

      const migratedUserRow = cursorStore.db
        .prepare('SELECT window_start, used_count, attempt_count FROM user_quotas WHERE user_hash = ?')
        .get('legacy-rowid-user') as any;
      expect(migratedUserRow.window_start).toBe(1700000000000);
      expect(migratedUserRow.used_count).toBe(7);
      expect(migratedUserRow.attempt_count).toBe(expectedAttemptCount);
      const globalRow = cursorStore.db
        .prepare('SELECT attempt_count, success_count FROM global_daily_counts WHERE day_key = ?')
        .get('2023-11-14') as any;
      expect(globalRow.attempt_count).toBe(1234);
      expect(globalRow.success_count).toBe(5);

      // A second init and the DO constructor's persisted-state load must run on a clean cursor.
      expect(() => quotaService.initSchema(cursorStore)).not.toThrow();
      expect(() => quotaService.loadPersistedState(cursorStore, 1700000000000)).not.toThrow();
    }
  );

  it('drains the loadDailyAttempts cursor before returning', () => {
    const cursorStore = new WorkerdSqlStorage();
    cursorStore.db.exec(`
      CREATE TABLE global_daily_counts (
        day_key TEXT PRIMARY KEY,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        success_count INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID;
    `);
    cursorStore.db.exec(`INSERT INTO global_daily_counts VALUES ('2026-12-30', 321, 0)`);

    expect(loadDailyAttempts(cursorStore.sql, '2026-12-30')).toBe(321);
    // Another statement must succeed: the read cursor was drained before returning.
    const next = cursorStore.sql.exec(`SELECT 1 AS ok`).toArray() as Array<{ ok: number }>;
    expect(next[0].ok).toBe(1);
    expect(loadDailyAttempts(cursorStore.sql, 'missing-day')).toBe(0);
    expect((cursorStore.sql.exec(`SELECT 2 AS ok`).toArray() as Array<{ ok: number }>)[0].ok).toBe(2);
  });

  it('drains the queryUserRecord cursor before returning', () => {
    const cursorStore = new WorkerdSqlStorage();
    cursorStore.db.exec(`
      CREATE TABLE user_quotas (
        user_hash TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        used_count INTEGER NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0
      ) WITHOUT ROWID;
    `);
    cursorStore.db.exec(`INSERT INTO user_quotas VALUES ('cursor-user', 1700000000000, 12, 15)`);

    expect(queryUserRecord(cursorStore.sql, 'cursor-user')).toEqual({
      windowStart: 1700000000000,
      usedCount: 12,
      attemptCount: 15,
    });
    // Another statement must succeed: the read cursor was drained before returning.
    expect((cursorStore.sql.exec(`SELECT 1 AS ok`).toArray() as Array<{ ok: number }>)[0].ok).toBe(1);
    expect(queryUserRecord(cursorStore.sql, 'missing-user')).toBeNull();
    expect((cursorStore.sql.exec(`SELECT 2 AS ok`).toArray() as Array<{ ok: number }>)[0].ok).toBe(2);
  });

  it('keeps two concurrent first-time reservations in one window after a cache eviction', () => {
    quotaService.initSchema(store);
    const t0 = 1700000000000;
    const user = 'evicted-concurrent-first-reservation';
    const first = quotaService.reserveQuota(user, store, t0);
    expect(first.allowed).toBe(true);

    // Evict the first-time record while the first reservation is still in flight.
    for (let i = 0; i < 5000; i++) {
      const filler = quotaService.reserveQuota(`concurrent-eviction-filler-${i}`, store, t0 + i + 1);
      expect(filler.allowed).toBe(true);
      quotaService.releaseReservation(filler.token!);
    }
    expect((quotaService as any).userQuotaCache.has(user)).toBe(false);

    const second = quotaService.reserveQuota(user, store, t0 + 2);
    expect(second.allowed).toBe(true);
    expect(second.token!.windowStart).toBe(t0);

    quotaService.commitSuccess(first.token!, store, t0 + 3);
    quotaService.commitSuccess(second.token!, store, t0 + 4);

    const row = store.db
      .prepare('SELECT window_start, used_count, attempt_count FROM user_quotas WHERE user_hash = ?')
      .get(user) as any;
    expect(row.window_start).toBe(t0);
    expect(row.used_count).toBe(2);
    expect(row.attempt_count).toBe(2);
    expect(quotaService.getQuota(user, store, t0 + 5).remaining).toBe(MAX_USER_QUOTA - 2);
  });

  it('deletes per-user reservation count entries once all reservations settle', () => {
    quotaService.initSchema(store);
    const now = 1700000000000;
    const first = quotaService.reserveQuota('count-settle-user', store, now);
    const second = quotaService.reserveQuota('count-settle-user', store, now + 1);
    quotaService.releaseReservation(first.token!);
    expect((quotaService as any).userReservationCounts.get('count-settle-user')).toBe(1);
    quotaService.commitSuccess(second.token!, store, now + 2);
    expect((quotaService as any).userReservationCounts.has('count-settle-user')).toBe(false);

    const released = quotaService.reserveQuota('count-release-user', store, now + 3);
    quotaService.releaseReservation(released.token!);
    expect((quotaService as any).userReservationCounts.has('count-release-user')).toBe(false);
    expect((quotaService as any).userReservationCounts.size).toBe(0);
  });

  it('commits a success without wrapping the single upsert in a transaction', () => {
    quotaService.initSchema(store);
    const now = 1700000000000;
    const reservation = quotaService.reserveQuota('no-tx-commit-user', store, now);
    const noTransactionStore: DurableSqlStore = {
      sql: store.sql,
      transactionSync: () => {
        throw new Error('commitSuccess must not open a transaction');
      },
    };

    const committed = quotaService.commitSuccess(reservation.token!, noTransactionStore, now);
    expect(committed.remaining).toBe(MAX_USER_QUOTA - 1);
    const row = store.db
      .prepare('SELECT used_count, attempt_count FROM user_quotas WHERE user_hash = ?')
      .get('no-tx-commit-user') as any;
    expect(row.used_count).toBe(1);
    expect(row.attempt_count).toBe(1);
  });
});
