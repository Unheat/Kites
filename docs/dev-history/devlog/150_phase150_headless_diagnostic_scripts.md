# Devlog 150: Headless matrix and diagnostic browser scripts by default

- **Date:** 2026-12-29
- **Feature/Task:** KITE-126 on base `a8cab618` (PR against `main`).
- **Status:** Completed on `fix/kite-126-headless-scripts` (PR against `main`).

## Objective

Make every remaining browser-launching script in the repository — the WebLLM matrices, the
language stress sweep, the OCR resolution matrix, the bubble probe and the WebLLM visual runner —
headless by default with `KITES_E2E_HEADED=1` as the explicit opt-in, and make `npm run e2e:check`
reject a hardcoded `headless: false` in any of them.

## Root causes

1. **Six launchers still hardcoded a window.** Devlog 139 made the registered e2e suite headless
   through `scripts/e2e/harness.mjs` (`HEADLESS = process.env.KITES_E2E_HEADED !== '1'`), but
   `scripts/webllm-matrix.mjs`, `scripts/llm-language-stress.mjs`, `scripts/webllm-local-run.mjs`
   (Playwright persistent contexts), `scripts/ocr-resolution-matrix.mjs`,
   `scripts/chromeBubbleProbe.mjs` and `src/test/pipelineVisualTestWebLlm.ts` (Puppeteer) still
   passed `headless: false`. A translation-gate receipt run therefore popped a visible
   "Kites Offscreen Worker" Chrome window while lanes worked.
2. **The regression guard only saw registered tests.** `scripts/e2e/check.mjs` rule 6 iterated
   `E2E_TESTS`, so `e2e:not-a-test` diagnostics and `src/test` visual runners were never checked.
3. **Stale headless comment.** `chromeBubbleProbe.mjs` justified `headless: false` with
   "extensions require the full browser". Chrome 112+ loads unpacked extensions in new headless
   mode, and Puppeteer 26's `headless: true` launches the full Chrome binary, not
   `chrome-headless-shell`.

## Implementation

1. **Rule 6 coverage** — `scripts/e2e/check.mjs` walks `scripts/` (`.mjs`/`.js`) and `src/test/`
   (`.ts`/`.tsx`/`.mjs`/`.js`) for `puppeteer`/`playwright-core`/`playwright` imports, unions those
   with the registered `E2E_TESTS`, and rejects `headless: false` in every one. The registration
   rule (rule 5) still applies only to `scripts/`.
2. **Playwright runners** — `webllm-matrix.mjs`, `llm-language-stress.mjs` and
   `webllm-local-run.mjs` import `HEADLESS` from `./e2e/harness.mjs` and pass it to
   `chromium.launchPersistentContext`. They keep the explicit full-Chrome
   `executablePath: resolveChrome()` because Playwright's default headless build
   (`chrome-headless-shell`) cannot load extensions.
3. **Puppeteer runners** — `ocr-resolution-matrix.mjs`, `chromeBubbleProbe.mjs` and
   `src/test/pipelineVisualTestWebLlm.ts` use `HEADLESS`; the TS runner defines
   `process.env.KITES_E2E_HEADED !== '1'` locally because `tsconfig.app.json` includes `src`
   without `allowJs`. The stale comment in `chromeBubbleProbe.mjs` now states why headless works.
4. **Docs** — `docs/development/e2e-testing.md` lists the diagnostic scripts under "Headless by
   default" and notes that `e2e:check` covers `scripts/` and `src/test/`; `docs/development/testing.md`
   and the six script usage headers carry the same `KITES_E2E_HEADED=1` opt-in.

## Evidence

All runs on macOS arm64, Node 22.23.5, Chrome for Testing 151 (Playwright `chromium-1234`), on
2026-12-29.

- **RED (rule extended, scripts unfixed):** `node scripts/e2e/check.mjs` exited 1 with exactly six
  violations, one per named script.
- **GREEN:** `npm run e2e:check` exited 0 — "OK — 10 registered tests follow the e2e convention".
- **Headless matrix:** `node scripts/webllm-matrix.mjs --label headless-check --only auto-en-zh
  --repeats 1` exited 0 (`auto-en-zh` 0/18 failed, `auto-en-zh-real` 1/20 failed, 0 truncations);
  result `/tmp/kites-matrix-headless-check.json`. While it ran, the Chrome main process args
  contained `--headless`, `--load-extension=.../dist` and `--user-data-dir=~/.kites-webllm-profile`.
- **Hardware WebGPU:** a probe using the same Playwright launch config in headless mode returned
  `{"supported":true,"isFallbackAdapter":false,"vendor":"apple","architecture":"metal-3"}`.
- **Headed opt-in:** `KITES_E2E_HEADED=1 node scripts/webllm-matrix.mjs --profile
  /tmp/kite126-headed-profile --label headed-check --only auto-en-zh --repeats 1` exited 0 with the
  same 0/18 and 1/20 counts; the Chrome main process had no `--headless` flag and
  `CGWindowListCopyWindowInfo` listed a visible "Kites Offscreen Worker" window.
- **Gates:** `npm run lint` 0 errors (93 pre-existing warnings); `npm run docs:check` 794
  undocumented symbols (baseline 880, delta -86), 0 docstring-shape violations; `npm run docs:api`
  exit 0; `npm test` 186 files / 4366 tests passed; `npm run build` exit 0;
  `npm run gate:translation` exit 0 ("no pipeline files changed, nothing to prove").

## Decision

Every browser-launching script in the repository — registered e2e tests, `e2e:not-a-test`
diagnostics under `scripts/`, and visual runners under `src/test/` — is headless by default through
`HEADLESS` (`KITES_E2E_HEADED=1` opts into a visible window), and `e2e:check` rule 6 enforces it.
Playwright persistent contexts must keep a full-Chrome executable or `channel: 'chromium'`;
Puppeteer 26 `headless: true` already launches full Chrome in new headless mode.

## Roadblocks

- The first `npm test` run overlapped heavy lane load (load average ~109) and failed the
  timing-sensitive popup serialization test (`setTimeout(20)` writes under an 80 ms budget); rerunning
  the suite on a quiet machine (load 7.5) passed 4366/4366. No test was changed.
- `~/.kites-webllm-profile` is shared across lanes: another lane held its `SingletonLock` during the
  headed check, so that run used a cloned `--profile` directory instead of waiting or deleting the
  live lock.
