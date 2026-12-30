/**
 * Durable Quota Storage Layer and SQLite Migrations
 *
 * Encapsulates all SQL execution, PRAGMA schema inspection, column migrations,
 * and persistence statements for user quotas and daily global counts.
 *
 * Every `sql.exec(...)` cursor is materialized with `.toArray()` before another statement runs:
 * an unconsumed workerd `SqlStorageCursor` keeps the SQLite statement active, so the next
 * statement (including migration DDL inside `transactionSync`) throws SQLITE_LOCKED.
 */

import { UserQuotaRecord } from '../types';

export interface DurableSqlStore {
  sql: any;
  transactionSync<T>(cb: () => T): T;
}

/**
 * Reports whether a table's `sqlite_master` definition already declares `WITHOUT ROWID`.
 *
 * @param sql - Cloudflare DO SQL handle.
 * @param tableName - Table to inspect.
 * @returns True when the table is a WITHOUT ROWID table.
 */
function tableUsesWithoutRowid(sql: any, tableName: string): boolean {
  const rows = sql.exec(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`, tableName).toArray();
  return rows.some((row: any) => /\bWITHOUT\s+ROWID\b/i.test(String(row.sql ?? '')));
}

/**
 * Initializes and migrates SQLite tables using PRAGMA and sqlite_master inspection.
 * Counter tables are WITHOUT ROWID, and legacy rowid tables are rebuilt inside `transactionSync`
 * so the primary key is the table B-tree with no autoindex row to bill on writes.
 *
 * @param sql - Cloudflare DO SQL handle.
 * @param transactionSync - Runs the copy/drop/rename migration atomically.
 */
export function initQuotaDatabase(
  sql: any,
  transactionSync: <T>(cb: () => T) => T
): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS user_quotas (
      user_hash TEXT PRIMARY KEY,
      window_start INTEGER NOT NULL,
      used_count INTEGER NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS global_daily_counts (
      day_key TEXT PRIMARY KEY,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      success_count INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS provider_metrics (
      route_id TEXT PRIMARY KEY,
      ema_ms_per_token REAL NOT NULL,
      sample_count INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  // Migrate user_quotas if attempt_count column is missing
  const userCols = sql.exec(`PRAGMA table_info(user_quotas);`).toArray();
  const hasAttempt = userCols.some((col: any) => col.name === 'attempt_count');
  if (!hasAttempt) {
    sql.exec(`ALTER TABLE user_quotas ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;`);
    sql.exec(`UPDATE user_quotas SET attempt_count = used_count WHERE attempt_count = 0;`);
  }

  // Migrate global_daily_counts if attempt_count column is missing
  const globalCols = sql.exec(`PRAGMA table_info(global_daily_counts);`).toArray();
  const hasGlobalAttempt = globalCols.some((col: any) => col.name === 'attempt_count');
  if (!hasGlobalAttempt) {
    sql.exec(`ALTER TABLE global_daily_counts ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0;`);
  }

  // Rebuild legacy rowid counter tables as WITHOUT ROWID. A TEXT PRIMARY KEY on a rowid table
  // creates a sqlite_autoindex that Cloudflare bills as an extra row written; WITHOUT ROWID makes
  // the primary key the table B-tree so each insert/update bills one row.
  if (!tableUsesWithoutRowid(sql, 'user_quotas')) {
    transactionSync(() => {
      sql.exec(`
        DROP TABLE IF EXISTS user_quotas_without_rowid;
        CREATE TABLE user_quotas_without_rowid (
          user_hash TEXT PRIMARY KEY,
          window_start INTEGER NOT NULL,
          used_count INTEGER NOT NULL,
          attempt_count INTEGER NOT NULL DEFAULT 0
        ) WITHOUT ROWID;
        INSERT INTO user_quotas_without_rowid (user_hash, window_start, used_count, attempt_count)
          SELECT user_hash, window_start, used_count, attempt_count FROM user_quotas;
        DROP TABLE user_quotas;
        ALTER TABLE user_quotas_without_rowid RENAME TO user_quotas;
      `);
    });
  }
  if (!tableUsesWithoutRowid(sql, 'global_daily_counts')) {
    transactionSync(() => {
      sql.exec(`
        DROP TABLE IF EXISTS global_daily_counts_without_rowid;
        CREATE TABLE global_daily_counts_without_rowid (
          day_key TEXT PRIMARY KEY,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          success_count INTEGER NOT NULL DEFAULT 0
        ) WITHOUT ROWID;
        INSERT INTO global_daily_counts_without_rowid (day_key, attempt_count, success_count)
          SELECT day_key, attempt_count, success_count FROM global_daily_counts;
        DROP TABLE global_daily_counts;
        ALTER TABLE global_daily_counts_without_rowid RENAME TO global_daily_counts;
      `);
    });
  }
}

/**
 * Preloads today's persisted global attempt count from SQLite.
 */
export function loadDailyAttempts(sql: any, dayKey: string): number {
  const rows = sql.exec(`SELECT attempt_count FROM global_daily_counts WHERE day_key = ?`, dayKey).toArray();
  if (rows.length === 0) return 0;
  return Number(rows[0].attempt_count) || 0;
}

/**
 * Queries user quota record from SQLite. Fails closed (bubbles error) on query failure.
 */
export function queryUserRecord(sql: any, userHash: string): UserQuotaRecord | null {
  const rows = sql.exec(`SELECT window_start, used_count, attempt_count FROM user_quotas WHERE user_hash = ?`, userHash).toArray();
  if (rows.length === 0) return null;
  const row = rows[0];
  return {
    windowStart: Number(row.window_start),
    usedCount: Number(row.used_count),
    attemptCount: Number(row.attempt_count),
  };
}

/**
 * Persists one user's quota record: success count plus the current attempt snapshot.
 *
 * Exactly one row is written per call; the WITHOUT ROWID primary key means no secondary index
 * row is billed on insert or update. The window guard stops a commit that settles an older
 * reservation from rolling a newer window (or its counters) backwards.
 */
export function persistUserQuota(
  sql: any,
  userHash: string,
  record: UserQuotaRecord
): void {
  sql.exec(
    `INSERT INTO user_quotas (user_hash, window_start, used_count, attempt_count)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_hash) DO UPDATE SET
       window_start = excluded.window_start,
       used_count = excluded.used_count,
       attempt_count = excluded.attempt_count
     WHERE user_quotas.window_start <= excluded.window_start;`,
    userHash,
    record.windowStart,
    record.usedCount,
    record.attemptCount
  );
}

/**
 * Adds a batch of pool-wide admissions to one UTC day's counter.
 *
 * Called once per GLOBAL_ATTEMPT_FLUSH_EVERY admissions instead of once per admission.
 * `success_count` stays in the schema for compatibility but is no longer written per success.
 */
export function flushGlobalAttempts(sql: any, dayKey: string, delta: number): void {
  sql.exec(
    `INSERT INTO global_daily_counts (day_key, attempt_count, success_count)
     VALUES (?, ?, 0)
     ON CONFLICT(day_key) DO UPDATE SET attempt_count = global_daily_counts.attempt_count + ?;`,
    dayKey,
    delta,
    delta
  );
}


