# Devlog 161: Drain workerd SQLite cursors in worker quota storage

- **Date:** 2026-12-30
- **Feature/Task:** KITE-138 (hotfix after the v1.6.0 worker deploy) on base `80ed663e`.
- **Status:** Completed on a PR against `main`.

## Objective

Restore Durable Object startup after the 1.6.0 worker deploy by ensuring every `sql.exec(...)` cursor
in quota storage is fully consumed before the next SQL statement runs, and make the worker unit tests
model workerd cursor locking so an early loop exit cannot regress silently.

## Root causes

1. **Unconsumed cursors in quota storage.** `worker/src/durable/quotaStore.ts` exited `sql.exec(...)`
   loops early: `tableUsesWithoutRowid` returned from inside `for...of`, both `PRAGMA table_info(...)`
   loops broke once `attempt_count` was found, and `loadDailyAttempts`/`queryUserRecord` returned from
   the first row. In workerd Durable Objects an unconsumed `SqlStorageCursor` keeps the SQLite
   statement active, so the next `sql.exec` throws `database table is locked: SQLITE_LOCKED`.
2. **Migration DDL hit the lock during DO construction.** On a persisted legacy rowid schema, the
   `WITHOUT ROWID` rebuild inside `transactionSync` ran after those early exits, threw `SQLITE_LOCKED`,
   and made the `SharedPoolDO` constructor fail. Every `/v1/chat/completions` and `/v1/quota` request
   returned HTTP 500 `Internal translation pool error occurred` on the worker version deployed at
   2026-12-30 05:34 UTC (`main` @ `80ed663e`, containing #182/#183). Production was rolled back to
   worker version `99d79702` (pre-#182) at 06:10 UTC.
3. **Unit tests could not see the lock.** `worker/test/helpers/sqliteStore.ts` returned materialized
   arrays from `sql.exec` with no cursor state, so early loop exits passed every Vitest case.

## Implementation

1. **Cursor materialization** — `worker/src/durable/quotaStore.ts`: `tableUsesWithoutRowid` and both
   `PRAGMA table_info` checks call `.toArray()` and use `.some(...)`; `loadDailyAttempts` and
   `queryUserRecord` materialize `.toArray()` and read `rows[0]` or the empty fallback (`0` / `null`).
   SQL text, parameters, transactions and return values are unchanged. A module-header note records
   the drain invariant.
2. **Cursor audit** — `sql.exec` appears only in `worker/src/durable/quotaStore.ts`; every other worker
   SQL statement is a write/DDL whose cursor is not iterated.
3. **Test storage API parity** — `worker/test/helpers/sqliteStore.ts` now returns a
   `MaterializedSqlCursor` (iterable + `toArray()`) from `RealSqlStorage.sql.exec`, so existing tests
   exercise the same cursor API as workerd.
4. **Workerd lock model** — `worker/test/helpers/workerdSqlStore.ts` adds `WorkerdSqlStorage`: every
   `exec` returns a cursor that stays active until `toArray()` or iteration observes `done` (an early
   `return`/`break` leaves it open, even on a one-row result), and the next `exec` while a cursor is
   active throws `Error: database table is locked: SQLITE_LOCKED`. Zero-row statements are drained.
5. **Regression tests** — `worker/test/quota.test.ts` covers legacy rowid migration under cursor
   locking with `attempt_count` present and absent (verifying `WITHOUT ROWID`, no autoindexes,
   preserved rows, second init, and `loadPersistedState`), plus `loadDailyAttempts` and
   `queryUserRecord` returning values and leaving a clean cursor for the next statement.
6. **Docs** — `docs/architecture/backend-worker.md` records the cursor-drain invariant and test fake;
   `docs/fullplan.md` records Phase 161.

## Evidence

- RED `c6b664f3`: `npm --prefix worker test -- test/quota.test.ts` (Node v22.23.5) → 4 failed |
  21 passed, all with `Error: database table is locked: SQLITE_LOCKED` (2 legacy migrations,
  `loadDailyAttempts`, `queryUserRecord`).
- GREEN `19ffdca4`: same command → **25 passed**. `npm --prefix worker test` → **14 files / 230 tests
  passed**. `npm --prefix worker exec -- tsc --project worker/tsconfig.json --noEmit` → exit 0.
- Local workerd (`wrangler dev`, temp worktree, legacy rowid state persisted via `--persist-to`):
  pre-fix `origin/main` probe → HTTP 500 `Error: database table is locked: SQLITE_LOCKED`; fixed branch
  probe on the same persist dir → HTTP 200 with both tables `WITHOUT ROWID`, rows preserved
  (`legacy-user` 7/9, `2023-11-14` 1234/5), quota `remaining: 93`. Temp entry not committed.
- Repo gates: `npm test` → **191 files / 4442 tests passed**; `npm run lint` → 0 errors, 93 warnings
  (706 files); `npm run docs:check` → undocumented 798 (baseline 880, delta -82), shape violations 0,
  legacy param-tag-missing 118 on 117 symbols (new 0); `npm run docs:api` → exit 0.
- Not verified here: staging/production deploy and `rowsWritten` after the schema migration (Captain
  handles deploys after merge).

## Decision

In Durable Object SQLite, every `sql.exec(...)` cursor must be fully drained (`toArray()` or iteration
to `done`) before the next statement, especially inside `transactionSync` migrations; never return or
`break` out of a cursor loop. Tests that stand in for `ctx.storage.sql` must model workerd cursor
locking rather than returning plain arrays, so early-exit cursor bugs fail in CI instead of production.
