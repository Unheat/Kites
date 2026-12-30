# Devlog 161: Production deploy smoke for the translation Worker

- **Date:** 2026-12-30
- **Feature/Task:** KITE-141 (Layer 3 production deploy smoke)
- **Status:** `kite-141-deploy-smoke` (pre-merge)

## Objective

Prove the deployed production Worker still accepts the extension's real HTTP request and returns usable keyed JSON, without adding a new route, WAF rule, or a way to spend a normal user's quota. A deploy can answer `/health` and still fail auth, quota, or the provider waterfall; the smoke has to exercise those paths end to end and fail loudly when they break.

## Root causes

- There was no production-only credential for automated checks. The existing `PROVIDER_HEALTH_TOKEN` only probes provider credentials through `/internal/provider-health`; it never proves the user-facing `/v1/quota` or `/v1/chat/completions` routes, and reusing a Google token in CI is not possible.
- The worker had no way to grant an operational identity its own quota policy: `QuotaAccountingService` hardcoded 100 successes / 250 attempts per 24 hours for every `userHash`, so any shared smoke identity would either consume a real user's bucket or inherit the full daily allowance.
- Token comparison existed only as a local helper in `provider-health.ts` using `Array.every`, which short-circuits on the first differing byte.

## Implementation

1. **Production-only verifier** — `worker/src/security/deploy-smoke.ts` is called from `worker/src/http/auth-guard.ts` before Google verification. It is active only when `env.DEPLOY_SMOKE_TOKEN` is non-empty and `isProductionEnvironment(env)` is true (`ENVIRONMENT` unset or `production`; `staging` and any other named environment fail closed), compares the bearer token with `constantTimeTokenMatches` from `worker/src/security/token-match.ts`, and maps a match to `hashUserSubject('deploy-smoke:production', env.JWT_SALT)`. A rolling per-isolate hourly limiter caps all authenticated smoke requests (including `/v1/quota`) at 5/hour and answers 429 with `Retry-After`.
2. **Own hourly quota bucket** — `QuotaPolicy` exported from `worker/src/durable/quotaService.ts` lets `QuotaAccountingService` apply a per-bucket `limit`, `windowMs`, `attemptLimit`, and `attemptFlushEvery`. `DEPLOY_SMOKE_QUOTA_POLICY` grants 5 successes and 5 attempts per rolling hour with `attemptFlushEvery: 1`, so failed smoke admissions persist immediately and survive DO eviction. `SharedPoolDO` forwards the policy to `reserveQuota`, every `getQuota` response, and `getQuota` RPC; `worker/src/http/handlers.ts` passes it only for the smoke identity. Google users keep the 100/250/24h default unchanged.
3. **Constant-time comparison shared** — `provider-health.ts` now imports `constantTimeTokenMatches`, which SHA-256 digests both inputs and accumulates XOR differences over all bytes instead of short-circuiting.
4. **Smoke script** — `scripts/ops/worker-deploy-smoke.mjs` (wired as `npm run worker:smoke:prod`) reads `WORKER_URL`, `DEPLOY_SMOKE_TOKEN`, optional `PROVIDER_HEALTH_TOKEN`, and refuses any host other than `api.12094852.xyz` unless `ALLOW_NON_PROD=1`. It checks `/health`, `/v1/quota`, one keyed-JSON `/v1/chat/completions`, and optional `/internal/provider-health` (`summary.broken === 0`) when `PROVIDER_HEALTH_TOKEN` is set. The chat request reproduces the engine's headers (`Content-Type`, `Authorization`, `HTTP-Referer: https://kites.ai`, `X-Title: Kites Manga Translator`) and body (`model: "kites-translation"`, structured `messages`, `temperature: 0`, `max_tokens` from `maxTokensForBatch`, `stream: false`, `client_timeout_ms: 30000`, `response_format` from `createJsonSchemaResponseFormat(buildSchema(2))`). Assertions cover only the public response contract, including the `X-RateLimit-Remaining` header; tokens are redacted from diagnostics, a summary line is printed, and the script exits non-zero on any failure.
5. **Workflow and docs** — `.github/workflows/worker-deploy-smoke.yml` runs on `workflow_dispatch` (optional `run_provider_health` input) and every 6 hours (`0 */6 * * *`), fails immediately when either secret is missing, and is limited to `Unheat/Kites`. `docs/development/ci-cd.md` §4.2 and `docs/architecture/backend-worker.md` document the token, bucket, script, and rotation commands.

## Evidence

- `npm --prefix worker test` — 16 files, 250 tests passed (new: `deploy-smoke.test.ts` 10 tests, `worker-deploy-smoke-script.test.ts` 14 tests).
- `npm --prefix worker exec -- tsc --project worker/tsconfig.json --noEmit` — exit 0.
- `npx vitest run src/offscreen/engines/translation/CloudflareTranslateEngine.test.ts` — 24 tests passed, including the parity test that asserts the engine's captured fetch body and headers equal the script's request shape.
- `npm test` — 191 files, 4443 tests passed.
- `npm run lint` — 0 errors (93 warnings); `npm run e2e:check` — OK; `npm run docs:check`, `npm run docs:test`, `npm run docs:api` — pass; `npm run build` — exit 0.
- Local `wrangler dev --local` with `DEPLOY_SMOKE_TOKEN=smoke-token`, `ENVIRONMENT=production`: `GET /v1/quota` with the token returned 200 `{"remaining":5,"limit":5,...}` and `X-RateLimit-Limit: 5`; without a token 401 `missing_token`; `POST /v1/chat/completions` with the extension shape passed auth and validation and reached the provider waterfall (502 `all_providers_cooling_down` only because local dev has no provider keys), with quota headers `limit=5`. Running the script against that local instance with `ALLOW_NON_PROD=1` printed `PASS health`, `PASS quota`, and failed only at chat for the missing local provider keys; the sixth authenticated smoke request returned 429. The same local run with `ENVIRONMENT=staging` rejected the smoke token with 401 `invalid_token`.
- Production secrets `DEPLOY_SMOKE_TOKEN` (Worker and GitHub) are set; the live production smoke run requires the worker deploy containing this PR.

## Decision

Operational verification of the production Worker uses a dedicated production-only bearer secret mapped to its own hourly quota bucket, and the smoke script reproduces the extension's real HTTP request shape rather than a simplified probe. A test pins that request shape to `CloudflareTranslateEngine` so drift in headers or body fails CI before the deploy smoke does.
