# Devlog 162: Worker workerd-level tests for Durable Object SQLite migration and quota

- **Date:** 2026-12-30
- **Feature/Task:** KITE-139 workerd test layer, starting from `80ed663e` (rebased onto `87243f5c`, the KITE-138 hotfix).
- **Status:** Completed on a PR against `main`.

## Objective

Add a test layer that runs the real translation worker inside workerd with SQLite-backed Durable Object storage, so cursor and transaction semantics are exercised before deploy.

## Root cause

Production 1.6.0 answered every `/v1/chat/completions` and `/v1/quota` with 500 after the WITHOUT ROWID migration. `initQuotaDatabase` in `worker/src/durable/quotaStore.ts` iterated `PRAGMA table_info(global_daily_counts)` and broke on `attempt_count`, leaving the workerd `SqlStorageCursor` unconsumed; the following `transactionSync` DDL threw `SQLITE_LOCKED` and the `SharedPoolDO` constructor failed. The Node Vitest suite missed it because its fake `sql` returns materialized arrays, not workerd cursors. Empirically, a single-row `sqlite_master ... WHERE name = ?` early return closes after its row; the multi-row PRAGMA cursor is the lock trigger.

## Implementation

1. `worker/test/workerd/harness.ts` bundles `worker/src/index.ts` in memory with esbuild and boots it in Miniflare with the wrangler compatibility date, `nodejs_compat`, `SHARED_POOL` as SQLite-backed `SharedPoolDO`, `cf: false`, structured log capture, and a fail-closed outbound fetch. `@cloudflare/vitest-pool-workers` 0.23.0 peers on vitest `^4.1.0` while the worker uses `^5.1.2`, so the harness uses `miniflare` 5.20261217.1 (shipped with wrangler) directly.
2. Tests drive the public HTTP entrypoint with the extension request shape: `Content-Type: application/json`, `Authorization: Bearer ya29.workerd-test-<user>`, `HTTP-Referer: https://kites.ai`, `X-Title: Kites Manga Translator`, and the body built with `createJsonSchemaResponseFormat(buildSchema(1))`, `maxTokensForBatch`, and `POOL_CLIENT_TIMEOUT_MS`. A Miniflare `outboundService` answers Google tokeninfo and the Groq completion locally; no network is used.
3. `doSchema.test.ts` covers fresh storage (`user_quotas`/`global_daily_counts` WITHOUT ROWID, no autoindex) and the legacy rowid migration: a seed worker sharing worker name and persistence path writes pre-1.6.0 tables/rows, then the real worker serves GET `/v1/quota` and POST `/v1/chat/completions` and SQL inspection confirms rows and schema.
4. `quotaHttp.test.ts` covers a full extension chat request (OpenAI shape, `X-RateLimit-*`/`X-Request-Id`/`Cache-Control`/`X-Provider`/`X-Model`, keyed JSON content), GET `/v1/quota`, persistence across restart, expired-window reset, and 429 quota/attempt exhaustion with zero provider calls.
5. `httpAuth.test.ts` covers 401 missing/malformed bearer on both protected routes. Direct Durable Object storage access is limited to seeding legacy/expired/exhausted rows and reading SQLite state HTTP cannot expose.
6. Wiring: `worker/package.json` adds `miniflare`, `esbuild`, and `test:workerd`; `worker/vitest.workerd.config.ts` isolates the suite and the default config excludes `test/workerd/**`; root `worker:test` runs both layers; CI's `worker-tests` job runs `npm --prefix worker run test:workerd`; `CONTRIBUTING.md`, `docs/development/testing.md`, and `docs/development/ci-cd.md` document the commands.

## Evidence

- RED `80ed663e` (pre-fix): `npm --prefix worker run test:workerd` -> 3 files, 1 failed | 6 passed; legacy migration test failed with worker log `"error":"database table is locked: SQLITE_LOCKED"` (`quota_query_failed`, HTTP 500 vs expected 200).
- GREEN on rebased `87243f5c` (KITE-138 hotfix): `npm --prefix worker run test:workerd` -> 3 files / 7 tests passed; `npm --prefix worker test` -> 14 files / 230 tests passed (the original 226 plus KITE-138's 4 cursor-aware tests); `npm --prefix worker exec -- tsc --project worker/tsconfig.json --noEmit` -> exit 0.
- Mutation check on the rebased hotfix: restoring the full pre-fix `quotaStore.ts` or the PRAGMA table_info early `break` fails the migration test with `SQLITE_LOCKED` (HTTP 500 `quota_query_failed`); restoring the fix returns 7/7 green. Reverting only `tableUsesWithoutRowid` to `for...of` early return passes because the 1-row cursor is closed; recorded for accuracy.
- Root checks: `npm run docs:check` unchanged (798 undocumented, 0 shape violations); `npm run docs:api` exit 0; `npm run lint` 0 errors / 93 baseline warnings; `npm test` 191 files / 4442 tests passed; `npm run build` exit 0.

## Decision

Test the real runtime through the public HTTP contract, not internal functions. A Node SQLite shim cannot prove workerd cursor safety, and internal DO/RPC assertions would make refactors noisy; HTTP tests plus direct storage only for unobservable state pin the user-facing contract and still catch the production `SQLITE_LOCKED` migration failure.
