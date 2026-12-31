# Browser end-to-end test convention

**Status:** Current as of 2026-12-29
**Scope:** every browser test that loads `dist/` in Chrome. Unit tests (`npm test`), Node-side visual
runners (`npm run test:visual:*`) and the translation gate keep their own guides.

## Why this exists

The repository had a dozen browser scripts written years apart. Several shared one failure mode:
they clicked with `if (btn) btn.click()`, accepted any image change as success, or printed
`SUCCESS` while no engine ran. Two of them were duplicates of flows that already had a better
script. This guide defines one registry, one harness, and one set of assertions, so a new e2e test
cannot reintroduce a silent pass.

## Commands

| Command | What it runs |
|---|---|
| `npm run e2e` | **Core** suite: extension smoke load, Google Translate flow, settings matrix. No credentials, no live third-party sites. Runs in the pre-push hook. |
| `npm run e2e:all` | Core + extended (WebLLM, colorization, stall recovery, bake visual, both reader fixtures). |
| `npm run e2e -- --only=<id>` | One registered test by id. |
| `npm run e2e:list` | Print the registry, including requirements that would skip a test. |
| `npm run e2e:check` | Enforce this convention. Runs in CI and before the browser suite in pre-push. |

The runner rebuilds `dist/` once when it is missing or older than `src/`, `vite.config.ts`,
`manifest.json` or `package.json`. Pass `--no-build` only when you deliberately want to test an
existing build.

**Headless by default.** Every e2e launch runs in Chrome's new headless mode (the full Chrome
binary, which loads unpacked extensions since Chrome 112), so the suite does not open a visible
window or steal focus. Hardware WebGPU is still available there on macOS, so the WebLLM and
colorization flows run headless too. The matrix and diagnostic scripts follow the same convention:
`scripts/webllm-matrix.mjs`, `scripts/llm-language-stress.mjs`, `scripts/webllm-local-run.mjs`,
`scripts/ocr-resolution-matrix.mjs`, `scripts/chromeBubbleProbe.mjs` and
`src/test/pipelineVisualTestWebLlm.ts` are headless by default as well. Set `KITES_E2E_HEADED=1` to
watch any run in a real window while debugging:

```bash
KITES_E2E_HEADED=1 npm run e2e -- --only=gg-translate
KITES_E2E_HEADED=1 node scripts/webllm-matrix.mjs --label watch --only auto-en-zh --repeats 1
```

`scripts/e2e/harness.mjs` exports `HEADLESS` for this; scripts must use it (or `launchExtension`)
instead of hardcoding `headless: false`. `npm run e2e:check` rejects `headless: false` in every
browser-launching script under `scripts/` (registered tests and `e2e:not-a-test` diagnostics) and
`src/test/`. Playwright scripts also need `channel: 'chromium'` (or an explicit full-Chrome
`executablePath`): Playwright's default headless build is `chrome-headless-shell`, which cannot load
extensions.

**Fresh clone prerequisites.** Run `npm install` and `npx playwright install chromium` once;
`playwright-core` does not download a browser by itself. The first run of a test that needs model
weights (OCR, WebLLM, neural bubble detector) downloads them into `test/model/.chrome-profile`,
which is gitignored and survives later runs. After that, only the Google Translate engine itself
uses the network.

## The rules

1. **Register every browser script.** Add it to `scripts/e2e/manifest.mjs` with an id, title, suite,
   script path and timeout. `e2e:check` fails on an unregistered script under `scripts/e2e/` or a
   manifest entry whose script is gone.
2. **Import the shared harness.** `scripts/e2e/harness.mjs` owns Chromium arguments, console
   capture, service-worker readiness, popup-state seeding, overlay waits, real-pointer hover,
   baked-image polling and engine assertions. Every new browser test must use it; the three
   Playwright members (`smoke-load`, `colorize`, `stall-recovery`) still own their launchers and
   should move onto the harness when they are next touched. Do not add another launcher.
3. **Drive the user path.** Tag the image, scroll it into view, move the real pointer onto it, wait
   for `#kites-translate-btn` to be visible, then click. A synthetic event or an off-screen image
   proves nothing about the product.
4. **Assert the engine actually ran.** An image `src` change alone can come from a fallback. Assert
   the job-level log marker (`[GoogleTranslateEngine] Translating N text blocks`,
   `[BaseLlmTranslationEngine] Translating`) and, for WebLLM, `Successfully initialized model: <id>`.
   `assertEngineRan()` implements both.
5. **Fail loudly.** Every registered script ends with `runE2E(...)` or sets `process.exitCode = 1`
   on failure. Never `if (control) control.click()` or `control?.click()`; a missing control is a
   failure. `e2e:check` rejects multi-line `if` clicks, optional-chained clicks and non-zero exit
   paths that do not actually exit. The only exception is an optional overlay unrelated to the flow
   (an ad skip), marked inline with `// e2e:allow-silent-click — <reason>`.
6. **No `networkidle0`.** Pages that hold a connection open never reach it. Use
   `waitUntil: 'load'`/`'domcontentloaded'` plus an explicit selector.
7. **Poll from Node, not inside one CDP call.** Keep each `page.evaluate` short so a slow pipeline
   cannot hit `protocolTimeout` (the old 180 s in-page wait equalled it exactly).
8. **Choose the profile deliberately.** Tests that need cached weights (Google Translate's OCR,
   WebLLM, the neural bubble detector) share `test/model/.chrome-profile`; the models download on
   first use and are not shipped in the repository. Call `releaseProfileLock()` first and
   `resetExtensionDatabase()` before seeding. Throwaway profiles remain fine for flows that need
   neither weights nor a clean extension database.
9. **No credentials, no live reader sites.** Cloudflare-pool and custom-API tiers need keys the
   repository does not have, so they stay out. The Google Translate flow necessarily calls Google's
   API; reader regressions run against the local fixtures in
   `scripts/e2e/fixtures/`; never point a gating test at a live reader, which can answer with a bot
   challenge instead of the page under test.
10. **Budget the timeout.** Set `timeoutMs` on the manifest entry and keep in-script timeouts below
    it. First-run model downloads are allowed a wide budget; cached runs are expected to be fast.

## Adding a test

1. Put it in `scripts/e2e/` unless it is an older flow the registry already points at.
2. Import `runE2E` and the helpers you need from `harness.mjs`.
3. Assert both the user-visible result and the engine/job evidence.
4. Register it with the smallest suite that fits; core must stay credential-free.
5. Run `npm run e2e:check` and `npm run e2e -- --only=<id>` twice: once with a cold profile and
   once with the cache warm.
6. Update `docs/development/testing.md` only if the command surface changes.

## What a green run does not prove

- It does not prove typesetting parity or inpaint quality; inspect the baked image.
- It does not prove the cloud/custom API tiers work.
- A cached run does not prove first-run downloads work; clear the profile before release checks.
- The reader fixtures cover the DOM shapes that caused past bugs, not arbitrary third-party readers.

## CI and pre-push

CI runs `npm run e2e:check` (fast, no browser). GitHub-hosted runners cannot provide hardware
WebGPU or the cached model weights, so no browser suite runs there.

The gate is tracked at [`.githooks/pre-push`](../../.githooks/pre-push) and runs `npm test`,
`npm run e2e:check`, and the core `npm run e2e` suite. `npm install` activates it automatically
through the `prepare` script (which sets `core.hooksPath`); run `npm run hooks:install` to re-enable
it manually. Set `KITES_SKIP_E2E=1` for a deliberate hotfix push.
