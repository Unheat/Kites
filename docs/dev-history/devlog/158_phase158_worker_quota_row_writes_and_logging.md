# Devlog 158: Worker quota row-write safety (WITHOUT ROWID), cache/commit fixes, and internal error logging

- **Date:** 2026-12-29
- **Feature/Task:** KITE-133 (KITE-131 findings F1, F2, F3, F5, F10, F11) on base `e0e7ca52`.
- **Status:** Completed on a PR against `main`.

## Objective

Keep the 99,000/day admission cap inside the Workers Free 100,000 rows-written allowance by removing the
primary-key autoindex row write from the quota counter tables, stop avoidable quota cache eviction and
commit failures after cache eviction, report a future quota reset after an expired inference window, drop
the redundant transaction around the single success upsert, and log request-ID-correlated internal errors
from the HTTP handlers and router.

## Root causes

1. **PK autoindex doubled first-user writes (F1).** `initQuotaDatabase` created `user_quotas` and
   `global_daily_counts` as rowid tables with `TEXT PRIMARY KEY` (`worker/src/durable/quotaStore.ts:22-31`),
   which SQLite backs with `sqlite_autoindex_*` index B-trees. Cloudflare bills index rows as extra rows
   written, so a first success for a distinct user cost 2 rows; at 99,000 admissions, ≥614 distinct users
   overflowed the 100,000/day allowance and SQLite DOs in the account could not start until 00:00 UTC.
2. **Capacity updates evicted a peer (F2).** `setCachedRecord` checked `size >= 5000` without checking
   whether `userHash` was already cached, so every repeat update at capacity evicted another user even
   though `Map.set` would update in place (`quotaService.ts:103-118`).
3. **Evicted first-time reservations threw 500 (F3).** A new user's reservation lived only in memory until
   commit; if the cache evicted it, `commitSuccess` reloaded null from SQLite and threw
   `User quota record not found for active reservation` after a successful upstream translation.
4. **Silent 500s (F5).** `handlers.ts:64,124` and `router.ts:78` returned generic 500s without any
   `console.error`, hiding DO/SQL failures and leaving `X-Request-Id` with no matching log line.
5. **Past `resetsAt` (F10).** `commitSuccess` reported `currentRecord.windowStart + 24h`; if the window
   lapsed during inference with no newer reservation, the returned reset timestamp was already past.
6. **Redundant transaction (F11).** `commitSuccess` wrapped the single `INSERT ... ON CONFLICT` statement
   in `store.transactionSync` on every success (~99k/day).

## Implementation

1. **WITHOUT ROWID schema + migration** — `worker/src/durable/quotaStore.ts`: fresh DDL creates
   `user_quotas` (with `attempt_count`) and `global_daily_counts` as `WITHOUT ROWID`. `initQuotaDatabase`
   takes a `transactionSync` callback; after the existing `attempt_count` migrations, it detects
   `WITHOUT ROWID` from `sqlite_master.sql` and rebuilds legacy rowid tables via
   `DROP TABLE IF EXISTS <tmp>; CREATE TABLE <tmp> (... ) WITHOUT ROWID; INSERT ... SELECT; DROP TABLE <t>;
   ALTER TABLE <tmp> RENAME TO <t>` inside `transactionSync`.
2. **Accounting comment** — `worker/src/durable/quotaService.ts` header now records the WITHOUT ROWID
   invariant: 99,000 all-success admissions = 99,000 user rows + 386 global flushes + 1 initial insert =
   99,387 rows, 613 headroom under 100,000; failed attempts add one row per 24 attempts.
3. **Cache eviction guard** — `setCachedRecord` only evicts when `!userQuotaCache.has(userHash)` and the
   cache is at 5,000 entries.
4. **Eviction-before-commit synthesis** — `commitSuccess` captures `pendingUserAttempts` before
   `getUserRecord`; when the record is null it synthesizes `{ windowStart: token.windowStart, usedCount: 0,
   attemptCount: Math.max(1, pendingAttempts) }`, persists via the same upsert, and continues settlement.
5. **Expired-window reset clamp** — `commitSuccess` accepts an optional `now = Date.now()` and reports
   `now + USER_WINDOW_DURATION_MS` when `now >= currentRecord.windowStart + USER_WINDOW_DURATION_MS`;
   accounting is unchanged (the old success is not charged to a new window).
6. **Single-statement commit** — `commitSuccess` calls `persistUserQuota(store.sql, ...)` directly;
   `reserveQuota`'s multi-row flush and the schema migration keep `transactionSync`.
7. **Internal error logs** — `worker/src/http/handlers.ts` (`quota_query_failed`, `internal_error`) and
   `worker/src/http/router.ts` log `JSON.stringify({ event: 'internal_error', requestId, code, error })`
   before the generic response; no request body, prompt, or OCR text is logged.
8. **Docs** — `docs/architecture/backend-worker.md` documents the WITHOUT ROWID accounting, reset clamp,
   and internal error log shape; `docs/fullplan.md` records Phase 158.

## Evidence

- RED `e21e3904`: `npm --prefix worker test -- test/quota.test.ts test/http.test.ts` (Node v22.23.5) →
  2 files failed, **10 failed | 32 passed** (7 quota tests: missing WITHOUT ROWID/index rows, legacy
  migration, transactionSync migration, capacity eviction SELECT, evicted-commit throw, past `resetsAt`,
  transactionSync in commit; 3 HTTP tests: zero `console.error` calls on DO quota/translation rejection and
  router catch).
- GREEN `f12a7dad`: same command → **42 passed**. `npm run worker:test` → **14 files / 213 tests passed**.
  `npm --prefix worker exec -- tsc --project worker/tsconfig.json --noEmit` → exit 0.
- `npm run lint` → 0 errors, 93 warnings (705 files; baseline). `npm run docs:check` → undocumented 798
  (baseline 880, delta -82), shape violations 0, legacy param-tag-missing 118 on 117 symbols (new 0).
  `npm run docs:api` → exit 0. `npm test` → **191 files / 4438 tests passed**. `npm run build` → exit 0.
- Not verified on staging: `sql.exec(...).rowsWritten` for a new-user insert vs an update (no deployed
  Worker in this environment); the unit tests assert `sqlite_master` has no index row for `user_quotas`
  and `global_daily_counts` after init and that legacy rows survive migration.

## Decision

Single-PK quota counter tables must be `WITHOUT ROWID`; SQL statement counts are not row-write counts
while an autoindex exists. The 99,000 admission cap stays unchanged because the autoindex removal brings
the all-success worst case to 99,387 rows written. A successful upstream translation must never become a
500 because of quota cache eviction, and every handler/router 500 must emit a request-ID-correlated
`internal_error` log line containing no request body or OCR text.
