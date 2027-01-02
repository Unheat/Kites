# CI/CD & Release Pipeline

**Status:** Current as of v1.5.5 (2026-12-06)
**Scope:** GitHub Actions workflows, release packaging, Cloudflare Worker deployment, and Chrome Web Store distribution.

---

## 1. Workflow Overview

| Workflow | File | Triggers | Purpose |
| --- | --- | --- | --- |
| **Kites CI/CD** | [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) | push/PR → `main` | Lint, unit tests, docs gate, API reference, production build, artifact upload |
| **Pipeline Integration Smoke Test** | [`.github/workflows/pipeline-smoke.yml`](../../.github/workflows/pipeline-smoke.yml) | push/PR touching `src/offscreen/**`, `src/shared/**`, `src/test/**`; manual dispatch | CPU-tier full-pipeline smoke matrix + visual pipeline suite |
| **Translation Gate** | [`.github/workflows/translation-gate.yml`](../../.github/workflows/translation-gate.yml) | push/PR touching `src/offscreen/**`, `src/shared/**`, the gate receipt or script; manual dispatch | Fails a pipeline change that ships without a fresh real-browser measurement, or that regresses past tolerance ([guide](translation-gate.md)) |
| **Validate Model Registry URLs** | [`.github/workflows/validate-model-registry.yml`](../../.github/workflows/validate-model-registry.yml) | push/PR, weekly (Sun 00:00 UTC) | Headless check that every external model URL in the OCR/inpaint/bubble/color registries resolves |
| **Release Notes Check** | [`.github/workflows/release-notes.yml`](../../.github/workflows/release-notes.yml) | release published/edited | Re-validates the published title and body against the release-note template and version |
| **Worker Provider Key Health** | [`.github/workflows/worker-key-health.yml`](../../.github/workflows/worker-key-health.yml) | push to `main` touching the provider catalog/probe/workflow, weekly (Mon 03:00 UTC), manual dispatch | Probes every production provider credential through the live Worker and fails when one is rejected |
| **Worker Deploy Smoke (Production)** | [`.github/workflows/worker-deploy-smoke.yml`](../../.github/workflows/worker-deploy-smoke.yml) | manual dispatch (optional `run_provider_health`), every 6 hours (`0 */6 * * *`) | Runs the extension HTTP contract against production with the production-only `DEPLOY_SMOKE_TOKEN`; fails on a broken deploy, smoke quota bucket, or provider credential |
| **Worker Staging E2E** | [`.github/workflows/worker-e2e.yml`](../../.github/workflows/worker-e2e.yml) | push/PR to `main` touching `worker/**`, `src/shared/translation/**`, `scripts/ops/worker-smoke.mjs`, `scripts/ops/verify-staging-worker-config.mjs` or the workflow; manual dispatch | Verifies the staging deploy target, deploys staging when Cloudflare secrets exist (credentials scoped to the deploy step) and runs the staging smoke with the staging-only e2e bearer token |

All workflows install pinned Node (`.nvmrc`, currently 22.23) with `npm ci`.

---

## 2. Main CI (`ci.yml`)

Job `worker-tests` separately installs `worker/` dependencies, runs the worker unit tests (`npm --prefix worker test`), runs the workerd/Miniflare Durable Object suite (`npm --prefix worker run test:workerd`), and typechecks the worker. No provider credentials or live inference are needed for this job.

Job `test-and-build` runs, in order:

1. **Lint** — `npm run lint` (Oxlint).
2. **E2E conventions** — `npm run e2e:check` (registry coverage, non-zero failure paths, no silent clicks; [rulebook](e2e-testing.md)). The browser suites themselves run locally and in the pre-push hook, because hosted runners have no hardware WebGPU or cached browser/model downloads.
3. **Unit tests** — `npm run test` (Vitest, `src/` only; visual tests are NOT part of this gate).
   The Release Notes Check step before it runs `npm run release:check -- --current`, and `npm run release:test` covers the validator's own failure modes, so a version bump must ship matching notes.
4. **Documentation gate** — `npm run docs:check` (undocumented-symbol ratchet, then TSDoc shape including the per-symbol `@param` completeness ratchet), followed by `npm run docs:test` for the gate self-tests.
5. **API reference** — `npm run docs:api` (TypeDoc; must generate without validation warnings).
6. **Build** — `npm run build` (`copy-wasm` → `tsc -b` → `vite build`). TypeScript project checks fail the build.
7. **Bundle remote-code gate** — `npm run bundle:check` scans the built `dist/` for remotely-hosted code URLs (Manifest V3 forbids them), followed by `npm run bundle:test` for the gate self-tests.
8. **Artifact** — `dist/` uploaded as `kites-extension-build`, 7-day retention.

PRs to `main` must pass this workflow before merge.

## 3. Pipeline Smoke Matrix (`pipeline-smoke.yml`)

Runs the real offscreen pipeline headlessly on CPU:

- `npm run test:pipeline:smoke` — `src/test/pipelineSmokeMatrix.ts`, multi-tier CPU matrix (Tier 2).
- `npm run test:visual:pipeline` — `src/test/pipelineVisualTest.ts`, emits baked result images.

**Model weight cache:** `src/test/models` cached under key `kites-smoke-models-v1`. Bump the key suffix when the required model set changes.

**Artifacts:** baked smoke/pipeline images are uploaded `if: always()` so a failed page can be inspected without a local rerun.

**Scope caveat:** these are smoke tests, not visual acceptance gates. Green output proves the pipeline completes and produces baked images; it does not prove typesetting parity or inpaint quality on new pages. Visual QA on real pages remains a manual step (see [testing.md](testing.md)).

## 3.1 Translation Gate (`translation-gate.yml`)

Unit tests cannot see a translation-quality change, so a pipeline change must carry a measurement of the real pipeline. CI cannot produce it (no GPU/WebGPU on hosted runners), so the job verifies the committed receipt instead and fails when it is missing, stale, or worse than baseline. Rule, commands and tolerance: [translation-gate.md](translation-gate.md).

## 4. Model Registry URL Validation (`validate-model-registry.yml`)

Runs `node scripts/validate-model-urls.mjs`, which extracts every external model download URL referenced by the OCR registry (including the Hugging Face OCR mirror), inpaint engines, bubble detection, and colorization tiers, and performs HEAD/GET reachability checks.

- **Weekly schedule** catches upstream deletions (e.g. Hugging Face repo takedowns) even without code changes.
- A red run means users would hit a broken model download at runtime — fix the registry before shipping.

## 4.1 Worker Provider Key Health (`worker-key-health.yml`)

Worker secrets are write-only, so the only proof a provider key is alive is letting the Worker use it. The job calls `GET /internal/provider-health` (404 unless `PROVIDER_HEALTH_TOKEN` is configured) and reports verdicts only — never key material.

- **What the probe measures:** every route gets a real two-slot keyed-JSON translation request (`{"b0":…,"b1":…}`, 256 output tokens) in the wire mode its catalog `outputCapability` declares — `json-schema`, `json-object`, or no `response_format` at all — and a 2xx answer is then validated against the same keyed-JSON contract production expects. The mode is derived from `resolveOutputPlan`, so adding a provider means adding a route entry plus its secret; the probe, the report and the tests adapt with no probe-side code. The report's `mode` column states which mode was exercised, so a green row means "this route translated the fixture in the mode production uses", not merely "this key is alive". A retired free tier, a renamed model alias, or a truncated generation all answer 200 and return prose; only content validation catches that. An adapter-reported safety refusal is a terminal outcome: it is reported as `invalid_output` with `detail: safety_refusal` and is not retried. `detail` reports an enumerated reason (`no_content`, `finish_length`, `finish_other`, `not_keyed_json`, `safety_refusal`) and never the model's text.
- **Single route:** `?route=<route-id>` probes exactly one route, so a suspect provider costs one upstream call instead of a full catalog sweep. An unknown id answers 400 without probing anything.
- **Timeouts:** each route probe uses `PROBE_TIMEOUT_MS = 60_000` (aligned with the pool's streamed per-route first-chunk cap), with one retry on `invalid_output`, so the worst case is 2 × 60 s; `.github/workflows/worker-key-health.yml` sets curl `--max-time 180` to cover it.
- **Gate semantics:** a rejected credential (`broken > 0`) fails the run. `request_rejected` (`configIssue`), `invalid_output` (`unusable`) and `unknown` (timeouts, 5xx, quota) are warnings — they mean the catalog shape or upstream state needs attention, not that the key is dead. `unusable` is the one to read when a provider silently degrades: it authenticated, and either answered 2xx with something that is not a translation or refused the probe on safety grounds (`detail: safety_refusal`, reported by the adapters as a terminal 400).
- **Repository secret:** `PROVIDER_HEALTH_TOKEN` in GitHub Actions must hold the **same** value as the Worker secret of that name. Both are write-only, so a rotation means generating one value and setting it twice:
  ```bash
  openssl rand -hex 32 | npx wrangler versions secret put PROVIDER_HEALTH_TOKEN --cwd worker
  npx wrangler versions deploy <version-id>@100% --cwd worker -y
  gh secret set PROVIDER_HEALTH_TOKEN --repo Unheat/Kites
  ```
  Never print the value into a log, commit, or chat transcript. A missing GitHub secret is CI wiring, not a dead credential: the job fails immediately saying so.
- **Fork safety:** the job runs only on `Unheat/Kites`, because forks cannot read these secrets.

## 4.2 Worker Production Deploy Smoke (`worker-deploy-smoke.yml`)

A deploy can answer `/health` and still break real traffic (auth, quota response, provider waterfall, or keyed-JSON output). This workflow exercises the deployed production Worker with the same HTTP request shape the extension sends.

- **Production-only token:** `DEPLOY_SMOKE_TOKEN` is a Worker secret on `kites-translate-pool`. When configured and `ENVIRONMENT` is unset or `production`, `Authorization: Bearer <token>` is compared in constant time (SHA-256 digests) and mapped to its own quota bucket with a 5-requests/hour cap on successes and attempts, separate from every Google user's 100/day bucket. A rolling per-isolate hourly limiter also caps authenticated smoke requests (including `/v1/quota`) at 5/hour. In staging (`ENVIRONMENT=staging`) or any other named environment the token is ignored and the request falls through to Google verification (401). No new route or WAF rule is involved: the token uses the existing `/v1/quota` and `/v1/chat/completions` routes.
- **Script:** `npm run worker:smoke:prod` runs `scripts/ops/worker-deploy-smoke.mjs` (Node built-ins only; no dependency install needed). Env: `WORKER_URL` (default `https://api.12094852.xyz`), `DEPLOY_SMOKE_TOKEN` (required), optional `PROVIDER_HEALTH_TOKEN`. It refuses any host other than `api.12094852.xyz` unless `ALLOW_NON_PROD=1` is set (inverse of the staging smoke guard). Checks, each `PASS`/`FAIL` with status:
  1. `GET /health` → 200 with `status: "ok"`.
  2. `GET /v1/quota` with `Authorization: Bearer` → 200 with numeric `remaining`, `limit`, `resetsAt`, and `limit === 5` proving the smoke bucket.
  3. `POST /v1/chat/completions` with the extension headers (`Content-Type: application/json`, `Authorization: Bearer`, `HTTP-Referer: https://kites.ai`, `X-Title: Kites Manga Translator`) and streaming body (`model: "kites-translation"`, structured `messages` with a `SOURCE:` keyed-JSON block, `temperature: 0`, `max_tokens`, `stream: true`, `client_timeout_ms: 120000`, `response_format` from `createJsonSchemaResponseFormat(buildSchema(2))`). `CloudflareTranslateEngine.test.ts` asserts this request shape equals the engine's captured fetch request. Only the public response contract is asserted: 200 `text/event-stream` SSE chunks whose accumulated `choices[0].delta.content` parses to a JSON object with exactly the schema keys as non-empty strings, a final chunk with `finish_reason: "stop"` and `data: [DONE]`, and a numeric `X-RateLimit-Remaining` header; a 200 JSON completion body is also accepted.
  4. Optional `GET /internal/provider-health` when `PROVIDER_HEALTH_TOKEN` is set → 200 with `summary.broken === 0`; skipped when the secret is absent.
  The script prints a short `SUMMARY` line, redacts token values from diagnostics, and exits non-zero on any failure.
- **Workflow:** `worker-deploy-smoke.yml` runs on manual dispatch (optional `run_provider_health` input, default true) and every 6 hours (`0 */6 * * *` UTC). It fails immediately when `DEPLOY_SMOKE_TOKEN` or `PROVIDER_HEALTH_TOKEN` is missing, passes `PROVIDER_HEALTH_TOKEN` unless provider health is skipped, and is limited to `Unheat/Kites`.
- **Repository secret:** `DEPLOY_SMOKE_TOKEN` in GitHub Actions must hold the **same** value as the production Worker secret of that name; `PROVIDER_HEALTH_TOKEN` is shared with section 4.1. Both are write-only, so setting or rotating means generating one value and storing it twice without printing it (no `--env`: the top-level Worker is production):
  ```bash
  openssl rand -hex 32 | (cd worker && npx wrangler secret put DEPLOY_SMOKE_TOKEN)
  gh secret set DEPLOY_SMOKE_TOKEN --repo Unheat/Kites
  ```
  Never print the value into a log, commit, or chat transcript. A missing GitHub secret is CI wiring, not a dead credential: the job fails immediately saying so.
- **Fork safety:** the job runs only on `Unheat/Kites`, because forks cannot read these secrets. Scheduled runs execute from the default branch.

## 4.3 Worker Staging E2E (`worker-e2e.yml`)

Runs `scripts/ops/worker-smoke.mjs` against the staging Worker (`kites-translate-pool-staging`). Staging requires a credential on every route; the e2e machine token `E2E_BEARER_TOKEN` is a staging Worker secret and a GitHub Actions secret, and is never set on production (it is a 401 there). The job:

- installs Node 22 and `npm ci --prefix worker`;
- runs `node scripts/ops/verify-staging-worker-config.mjs`, which fails unless `env.staging.name` is `kites-translate-pool-staging`, `env.staging.routes` is an empty array, and `env.staging.vars.ENVIRONMENT` is `staging` — a same-repo PR cannot retarget the deploy at production by editing `worker/wrangler.jsonc`;
- runs `npx wrangler deploy --env staging` only when `secrets.CLOUDFLARE_API_TOKEN` is set, using `secrets.CLOUDFLARE_ACCOUNT_ID`; both credentials are scoped to the deploy step (not job-level env) and gated on a prior step output, then waits 10 seconds for edge propagation so the first smoke request does not hit a previous version's isolate;
- runs `node scripts/ops/worker-smoke.mjs` with `WORKER_URL=${{ vars.STAGING_WORKER_URL }}` and `E2E_BEARER_TOKEN=${{ secrets.E2E_BEARER_TOKEN }}`. An empty `STAGING_WORKER_URL` repository variable fails the step with an explicit message instead of skipping.

The smoke sends the released legacy extension HTTP headers and non-streaming keyed-JSON chat body (`stream: false`, `client_timeout_ms: 30000`) so staging keeps exercising the backward-compatible path for old clients, and asserts the public response contract (`/health`, `/v1/quota` shape, OpenAI-shaped completion with valid keyed JSON and a decremented `X-RateLimit-Remaining`, follow-up quota matching, bad bearer 401, malformed body 400); it prints PASS/FAIL with HTTP statuses and exits non-zero on any failure. It refuses the production host `api.12094852.xyz` unless `ALLOW_PROD=1`, supports optional `CF_ACCESS_CLIENT_ID`/`CF_ACCESS_CLIENT_SECRET`, and never prints the token. Rotating the token means writing one new value to both the staging Worker secret (`npx wrangler secret put E2E_BEARER_TOKEN --env staging --cwd worker`) and the GitHub secret (`gh secret set E2E_BEARER_TOKEN --repo Unheat/Kites`) from stdin; never print or commit it. The workflow skips forks because they cannot read these secrets.

## 5. Release Process (Extension)

The runbook and single validated publish command live in [releasing.md](releasing.md). Version bumps
must keep `package.json` and `manifest.json` identical; `npm run release:check -- --current` enforces
the notes and version, and `npm run release:publish -- --version X.Y.Z` is the only documented path
to create the GitHub release. The Chrome Web Store upload remains a manual post-release step.

Historical note: re-pointing an existing tag makes its release a draft — republish with `gh release edit --draft=false --latest`.

## 6. Cloudflare Worker Deployment (`worker/`)

Never deploy directly to production users (AGENTS.md §10). The promotion ladder is:

1. **Local verification** — run `npm --prefix worker test`, `npm --prefix worker run test:workerd`, and the worker TypeScript check. CI runs all three without live credentials.
2. **Isolated staging** — after deployment authorization, `npx wrangler deploy --env staging --cwd worker`. The explicit staging configuration names a separate Worker and its own Durable Object binding; verify the deployed namespace is distinct before stateful tests. Configure staging secrets separately. A deploy command does not itself run end-to-end tests. Protect the staging endpoint before testing it.
3. **Version candidate** — `npx wrangler versions upload --cwd worker` uploads a candidate without promoting live traffic. Existing encrypted secrets on the same Worker can be retained; separate staging does not inherit them. **Workers implementing Durable Objects do not receive ordinary version URLs under the current platform rules.** A version upload is not a promise of a runnable preview URL. For adapter checks using existing server secrets, a separately authorized diagnostic build can be included at 0% traffic and targeted with a version override. This changes deployment configuration and is not an isolated sandbox. Restrict it to verified developer authentication, fixed synthetic fixtures, no normal translation routes, and no production Durable Object calls. Inspect actual bindings/exposure and remove the diagnostic version after use.
4. **Production** — only after tests and staging/preview checks pass, with explicit promotion authorization: `npm --prefix worker run deploy` (or `npx wrangler versions deploy`). Deploy the backward-compatible worker before publishing client hardening. After promotion, dispatch `worker-deploy-smoke.yml` (or run `npm run worker:smoke:prod` with the production token) to verify the live routes (section 4.2).

Provider checks are opt-in: `npm --prefix worker run test:providers -- --run --route=<route-id>` sends one synthetic request using environment credentials and consumes provider allowance. Without `--run`, the script only lists the catalog. Never commit credentials, log raw responses, infer live model health from invalid local keys, or run paid probes without a budget decision.

The weekly `worker-key-health.yml` gate is the credential path instead: it probes every catalog route through the deployed Worker using the `PROVIDER_HEALTH_TOKEN` GitHub secret (section 4.1).

Production `workers.dev` exposure is a separate rollout check: verify the custom-domain auth/WAF path first, then disable alternate production endpoints explicitly. Staging may retain its own controlled `workers.dev` endpoint. Local configuration alone does not prove the current dashboard exposure state.

Production endpoint: `api.12094852.xyz` (see `src/shared/constants.ts` for client-side endpoint constants).

---

## 7. What Is NOT Automated

- **Chrome Web Store upload** — manual dashboard step after each release.
- **Visual acceptance QA** — smoke artifacts are evidence, not gates; real-page visual checks stay manual.
- **Extension store listing copy** — description updates are committed to the repo (`chrome_store/`) but applied manually.
- **Website deploy** (`site/`) — deployed out-of-band; `site/index.html` and assets are not built by CI.
