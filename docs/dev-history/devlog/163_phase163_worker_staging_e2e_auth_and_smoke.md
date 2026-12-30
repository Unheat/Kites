# Devlog 163: Staging-only e2e machine credential, staging gate, and Worker smoke workflow

- **Date:** 2026-12-30
- **Feature/Task:** KITE-140 (lane KITE-140), starting from `80ed663e`, rebased onto `173dc7a5` (includes the KITE-138 hotfix devlog 161 and KITE-141 production deploy smoke).
- **Status:** Completed on a PR against `main`.

## Objective

Let headless CI smoke the staging Worker (`kites-translate-pool-staging`) without a Google OAuth user token, while making staging refuse every unauthenticated request and leaving production behaviour, routes, and WAF rules unchanged.

## Implementation

1. `wrangler.jsonc` sets `vars.ENVIRONMENT` to `production` at the top level and `staging` under `env.staging` (wrangler `vars` are not inherited by environments); `Env` adds `ENVIRONMENT?: 'production' | 'staging'` and `E2E_BEARER_TOKEN?: string`. An unset `ENVIRONMENT` is treated as production (fail closed).
2. `worker/src/auth/e2e.ts` adds `E2eBearerVerifier` (`provider: 'e2e'`, `sub: 'e2e-smoke'`) and `isE2eAuthEnabled(env)` (staging + non-empty secret). Tokens are compared in constant time through the shared `constantTimeTokenMatches` helper (SHA-256 digests); error messages never include the token. `AuthManager.registerWhen(isE2eAuthEnabled, ...)` resolves the verifier only for staging environments after Google, so production never registers or accepts it.
3. `worker/src/http/router.ts` runs `authenticateProtectedRequest` for every staging route that does not authenticate inside its handler (`/health`, `/internal/provider-health`, unknown paths); `/v1/quota` and `/v1/chat/completions` keep their in-handler auth. Production and unset `ENVIRONMENT` skip the gate, so `/health` stays public.
4. `scripts/ops/worker-smoke.mjs` (plain Node, no dependencies; kept out of `scripts/e2e/` so the Playwright manifest gate stays valid) sends the extension's real HTTP headers and keyed-JSON body (`CloudflareTranslateEngine` + `poolContract` shape) and checks `/health`, quota shape, an OpenAI-shaped completion with valid keyed JSON and decremented `X-RateLimit-Remaining`, the follow-up quota, a bad bearer 401, and a malformed body 400. It refuses `api.12094852.xyz` unless `ALLOW_PROD=1`, supports optional Cloudflare Access service-token headers, and never prints the token.
5. `.github/workflows/worker-e2e.yml` runs on `workflow_dispatch` and on PR/push to `main` touching `worker/**`, `scripts/ops/worker-smoke.mjs` or the workflow; it installs Node 22 and worker dependencies, optionally deploys staging when `secrets.CLOUDFLARE_API_TOKEN` is set, and runs the smoke with `vars.STAGING_WORKER_URL` / `secrets.E2E_BEARER_TOKEN` (fails explicitly when the variable is empty; skips forks).
6. Staging Worker secrets were set via stdin: `E2E_BEARER_TOKEN`, `GOOGLE_CLIENT_ID`, `GOOGLE_EXTENSION_CLIENT_ID`, `JWT_SALT`; the GitHub secret `E2E_BEARER_TOKEN` and repo variable `STAGING_WORKER_URL` were set too. Production secrets were not touched.

## Evidence

- RED `2dca7ac7`: `npm --prefix worker test -- test/e2e-auth.test.ts` -> exit 1, `Cannot find module '../src/auth/e2e'`.
- GREEN `41eec7cc`: `npm --prefix worker test` -> 15 files / 245 tests passed (19 new); worker `tsc --noEmit` -> exit 0.
- Root checks after the smoke/docs commit: `npm test` 191 files / 4442 tests passed; `npm run lint` 0 errors / 93 warnings (baseline); `npm run docs:check` exit 0; `npm run docs:api` exit 0; `npm run e2e:check` 10 registered tests OK; `npm run build` exit 0.
- Staging deploy (branch without the KITE-138 fix, fresh WITHOUT ROWID tables): `GET /health` without auth -> 401, with the e2e token -> 200; `/v1/quota` with a bad token -> 401; `node scripts/ops/worker-smoke.mjs` -> 6/6 PASS (HTTP 200/200/200/200/401/400).
- Live staging proof on final head `e7411c4c` (rebased onto `173dc7a5`), staging URL `https://kites-translate-pool-staging.andangtruong085.workers.dev`:
  1. Fixed branch deployed by the new workflow (run 52708923314 -> version `ca9c2b0e`): `worker-smoke.mjs` 6/6 PASS (200/200/200/200/401/400); the workflow waits 10 s after deploy for edge propagation.
  2. Staging DO seeded with the pre-#182 legacy rowid schema via a temporary uncommitted staging-only deploy (version `43fb0cef`; the staging DO had already been migrated to WITHOUT ROWID, unlike production's legacy state), then `worker/src/durable/quotaStore.ts` reverted to `80ed663e` (only that file) and deployed (version `4aa2ffff`).
  3. Pre-fix smoke FAILED 3/6: `/v1/quota` -> HTTP 500 `quota_query_failed` (`Failed querying quota from translation pool`), `/v1/chat/completions` -> HTTP 500 `internal_error` (`Internal translation pool error occurred`), follow-up `/v1/quota` -> HTTP 500; `wrangler tail` showed `database table is locked: SQLITE_LOCKED` at `src/durable/quotaStore.ts:94:11` through `transactionSync` (`SharedPoolDO.ts:39:73`) / `quotaService.ts:101:54` / `initQuotaDatabase` / `new SharedPoolDO`, and the handler log `{"event":"internal_error","requestId":"...","code":"quota_query_failed","error":"database table is locked: SQLITE_LOCKED"}`.
  4. Fixed branch restored and redeployed (version `d4129182`): the DO migrated the legacy tables and `worker-smoke.mjs` 6/6 PASS again (200/200/200/200/401/400); staging is left on the fixed version, production untouched.
- Rebased onto `173dc7a5` (KITE-141): reused the shared `constantTimeTokenMatches` helper for the e2e token and kept both docs sections (production deploy smoke §4.2 and staging e2e §4.3); the new `ENVIRONMENT` vars make KITE-141's staging-ignore rule for `DEPLOY_SMOKE_TOKEN` true on both deployments.

## Decision

Staging-only auth is an env-gated verifier resolved per request rather than a second Worker or a public debug endpoint; production's verifier chain stays the Google path, so the e2e token is a 401 there. The smoke stays a plain HTTP client using the extension's exact request shape so it tests the public contract, not internal imports. Recorded deviation: no new ADR — this is reversible staging-only configuration following the existing auth strategy pattern.
