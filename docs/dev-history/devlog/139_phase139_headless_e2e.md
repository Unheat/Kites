# Devlog 139: Headless browser e2e by default

- **Date:** 2026-12-28
- **Feature/Task:** KITE-87 — run every Chrome e2e test without opening a visible window or stealing focus.
- **Status:** Completed on `workflow/20261228-headless-e2e/headless-e2e` (draft PR against `main`).

## Objective

Make `npm run e2e` and `npm run e2e:all` launch Chrome in new headless mode by default so the suite
never pops a window in front of the user. Keep `KITES_E2E_HEADED=1` as an explicit debugging opt-in;
no test silently falls back to a visible window.

## Root causes

1. **Stale headless assumption.** `scripts/e2e/harness.mjs` set `HEADLESS = false` with the comment
   "Chrome refuses to load an extension headless". Chrome 112+ loads unpacked extensions in new
   headless mode, and Puppeteer 26's `headless: true` launches the full Chrome binary with
   `--headless=new` (not `chrome-headless-shell`).
2. **Playwright's default headless cannot load extensions.** `chromium.launchPersistentContext`
   with `headless: true` and no channel selects `chrome-headless-shell`. Playwright's new headless
   requires `channel: 'chromium'` (full Chromium build) or an explicit full-Chrome `executablePath`.
3. **Legacy launchers hardcoded a window.** `smoke-extension-load.mjs`, `test-color-e2e.js`,
   `stall-e2e.mjs` and `e2eChromeBakeVisualTest.mjs` all passed `headless: false`; the bake harness
   also owned its own Puppeteer launcher instead of using `launchExtension`.
4. **Colorize launcher was already broken on Puppeteer 26.** `puppeteer.executablePath()` returns a
   Promise; `test-color-e2e.js` passed the Promise to Playwright as `executablePath`.

## Implementation

1. **Harness default** — `scripts/e2e/harness.mjs`: `HEADLESS = process.env.KITES_E2E_HEADED !== '1'`;
   `launchExtension` passes it to Puppeteer, so every harness-based test (core + reader fixtures +
   WebLLM + custom API) is headless by default.
2. **Playwright smoke load** — `scripts/smoke-extension-load.mjs`: uses `channel: 'chromium'` and
   `HEADLESS` from the harness; removed the pinned `resolveChrome()` fallback.
3. **Legacy launchers** — `scripts/test-color-e2e.js` and `scripts/stall-e2e.mjs` use `HEADLESS`;
   `scripts/e2eChromeBakeVisualTest.mjs` now calls `launchExtension` instead of its own
   `puppeteer.launch`. `test-color-e2e.js` awaits `puppeteer.executablePath()`.
4. **Regression guard** — `scripts/e2e/check.mjs` rule 6 rejects `headless: false` in any registered
   e2e script.
5. **Docs** — `docs/development/e2e-testing.md` (headless default, `KITES_E2E_HEADED=1`, Playwright
   `channel: 'chromium'` requirement, CI wording), `docs/development/testing.md`,
   `docs/development/ci-cd.md`, and the `scripts/e2e/run.mjs` usage header.

## Evidence

All runs on macOS arm64, Node 22.23.5, Chrome for Testing 160/161, headless unless noted.

- **Core suite** — `npm run e2e`: 3/3 passed — `smoke-load` 15.0s, `gg-translate` 20.6s,
  `settings-matrix` 50.0s (all six bubble/inpaint combos).
- **Extended suite, headless:**
  - `webllm-translate` — PASS 35.0s; offscreen adapter reported `{"vendor":"apple","architecture":"metal-3","isFallbackAdapter":false}` and `Successfully initialized model: LFM2.5-1.2B-Instruct-q4f16_1-MLC`.
  - `colorize` — PASS 29.4s (27.8% colored pixels).
  - `reader-paginated` — PASS 21.7s; `reader-lazy` — PASS 21.6s.
  - `bake-visual` — PASS 17.7s; `stall-recovery` — PASS 75.7s (two WebLLM jobs across a 62s idle gap).
  - `custom-api-story-context` — runs headless through the full Studio UI and pipeline; both
    `STORY_CONTEXT_JSON` blocks were captured in the gateway requests. The run fails on the live
    Kilo free gateway: the page-2 request (18 blocks + story context) exceeded the engine's 45s
    `REQUEST_TIMEOUT_MS` (`AbortError: signal is aborted without reason`), so the pipeline preserved
    source text. This is live-gateway latency, not a headless limitation; no headed fallback is
    needed.
- **Headed opt-in** — `KITES_E2E_HEADED=1 npm run e2e -- --only=smoke-load`: PASS 2.0s;
  `HEADLESS` evaluated to `false` with the env var and `true` without it.
- **Gates** — `npm run lint`: 0 errors (87 pre-existing warnings); `npm run e2e:check`: OK (10
  registered tests); `npm run docs:check`: 0 shape violations.

## Decision

Every e2e launch is headless by default through `HEADLESS` in `scripts/e2e/harness.mjs` (or
`launchExtension`). `KITES_E2E_HEADED=1` is the only way to get a visible window, and it is for
debugging only; no test may hardcode `headless: false` (`e2e:check` enforces this). Playwright
scripts must use `channel: 'chromium'` or a full-Chrome `executablePath` because
`chrome-headless-shell` cannot load extensions. New headless still exposes hardware WebGPU on macOS,
so WebLLM and colorization tests do not need a headed exception.

## Roadblocks

- Playwright's default `headless: true` launched `chrome-headless-shell` and failed to load the
  extension; `channel: 'chromium'` fixed it but required `npx playwright install chromium`
  (revision 1260 on this machine).
- A persistent profile copied from an older checkout can keep a stale extension service-worker
  script cache (same manifest `key` → same extension id), which silently ran an older background
  bundle. Deleting `Default/Service Worker/ScriptCache` refreshed it; this is a local profile
  artifact, not a repository change.
- `custom-api-story-context` also exposed a pre-existing seed race: opening `popup.html` triggers a
  background `GET_POPUP_STATE` normalization write-back that can land after `seedPopupState` and
  overwrite the seeded custom API fields. Left out of this headless change; the live gateway timeout
  is the observed failure.
