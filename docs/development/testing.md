# Testing & Verification Guide
Kites enforces a strict multi-tier testing strategy to ensure that background workers, neural models, spatial clustering algorithms, and browser overlays remain robust across Chromium releases.

---

## Testing Strategy Overview

```mermaid
graph TD
    classDef unit fill:#1e293b,stroke:#38bdf8,stroke-width:2px,color:#fff;
    classDef e2e fill:#1e293b,stroke:#a855f7,stroke-width:2px,color:#fff;
    classDef visual fill:#1e293b,stroke:#10b981,stroke-width:2px,color:#fff;

    subgraph Tier1["Tier 1: Fast Automated Checks (CI/CD — see ci-cd.md)"]
        Lint["Oxlint Static Analysis<br/>(npm run lint)"]:::unit
        Unit["Vitest Unit Suite<br/>(npm test — 200+ tests)"]:::unit
    end

    subgraph Tier2["Tier 2: Interactive Browser Testing"]
        PuppeteerE2E["Browser E2E suite<br/>(npm run e2e)"]:::e2e
    end

    subgraph Tier3["Tier 3: Visual Model Verification"]
        VisualWebLLM["WebLLM WebGPU Test<br/>(npm run test:visual:webllm)"]:::visual
        VisualCloud["Cloudflare Pool Test<br/>(npm run test:visual:cloudflare)"]:::visual
        VisualCustom["Custom API Test<br/>(npm run test:visual:custom-api)"]:::visual
    end

    Tier1 --> Tier2
    Tier2 --> Tier3
```

---

## Tier 1: Automated Unit Tests (`npm test`)

Unit tests run via **Vitest** under `src/`. Measured 2026-11-15 with Vitest 4.1.10: `126` files / `1,484` passing tests; duration depends on hardware and parallel workers. These checks do not establish visual parity:

```bash
npm test
```

### What is tested:
- **Backend Orchestrators:** Translation waterfall failover logic, circuit breaking, token-bucket rate limiting, and Delimiter formatting (`TranslationManager.test.ts`).
- **Spatial Clustering Math:** Kruskal's MST algorithm, Euclidean distance thresholds, direction majority scoring, and convex hull overlap logic.
- **Typesetting Heuristics:** 4-pass font fitting bounds, hyphenation triggers, tall-box aspect ratio clamping, and decollision matrix math. CJK token segmentation in Pass 1 prevents whole-sentence word width inflation and 14px collapse; soft line-break hyphens rejoin during reflow without stripping intentional compound hyphens (`typesetLayout.test.ts`, `studioTypeset.test.ts`, `persistedTextObjects.test.ts`).
- **Studio Upload and Layout Persistence:** Atomic page/job persistence, acknowledged background queue routing, serialized website/upload processing, and restoration of final renderer boxes, lines, direction, rotation, and baseline spacing. `studioUpload.test.ts`, `queueResilience.test.ts`, `PipelineOrchestrator.test.ts`, `canvasTypesetting.test.ts`, and `persistedTextObjects.test.ts` cover these boundaries. Folder upload filtering/natural ordering and the folder picker controls are covered by `studioUpload.test.ts` and `ImageLayerSettings.test.tsx`. Sticker upload remains a separate layer action; the editor's **Upload & translate page** action shares the Library entry point.
- **Studio Layout Ownership:** Initial pipeline lines remain unchanged under either editing mode. Mode selection and unchanged inline editing do not fit again; actual text/font/dimension edits use the selected existing engine. `studioTypeset.test.ts`, `TypographySettings.test.tsx`, `StudioCanvas.test.tsx`, `Studio.layout.test.tsx`, `offscreenStudioBridge.test.ts`, and `FindReplaceModal.test.tsx` cover initial preparation, global/local mode scope, edit routing, and paint-only rendering.
- **Database & Queue Lifecycle:** Dexie.js IndexedDB schema migrations, orphan job cleanup, and configurable history retention (1 day, 1 week, 1 month, or Never). Cleanup excludes active jobs and skips deletion when settings cannot be read.
- **Chapter ZIP Export:** Page-scoped reading order, detached-image retention, ZIP contents, size limits, partial failures, and duplicate-export protection (`chapterZip.test.ts`).
- **Translation Glossary:** Bounded dictionary normalization (optional category/gender/aliases/description/origin fields, 100-entry and field caps), per-request terminology snapshots, bounded prompt data boundaries, alias matching, JSON/TSV/TXT import/export with BOM/duplicate/cap handling, and forwarding through the translation waterfall (`glossary.test.ts`, `GlossaryPanel.test.tsx`, `BaseLlmTranslationEngine.test.ts`, `TranslationManager.test.ts`).
- **Reading Shortcuts:** Editable-field and modifier guards, original/translated toggling, and top-frame command routing (`readingShortcuts.test.ts`, `readingCommands.test.ts`).

### Source-port contour validation

The `utils/contour/` suites test pinned donor search/policy, profiled/uniform DP, f32 boundaries, ink placement, and honest overflow. `typography/contourSegments.test.ts` and `HyphenationService.test.ts` include source-derived hypher vectors, main-route/contour-route parity for trie-backed languages, and readiness/cache semantics. Studio generation/readiness tests guard cancellation, manual resize, undo, deletion, and resource-wait edits. These are source-derived TypeScript checks; no live Rust oracle has been executed in the current host environment.

`npm run test:visual:koharu` remains separate. It renders `src/test/result/pipeline_bubble_neural/image6_koharu_exact.png` and writes a JSON sidecar with source/font hashes and each block's actual strategy and output. The transcription uses `UNDERSTOOD!` without pre-inserted hyphens. Several regions can still fall back to Auto Balloon after geometry rejection; inspect the sidecar before attributing every visible hyphen to contour DP. A clean runner exit is not full-page visual parity, and original ink/inpainting artifacts are outside the pure solver proof.

### Translation lifecycle contracts

The queue admission, auto-translate retry, page-rail freshness, Referer scope, and failure-copy contracts have focused suites: `queueAdmission.test.ts` and `queueResilience.test.ts`, `autoTranslateState.test.ts`, `PageRail.test.tsx` and `thumbnailRenderer.test.ts`, `dnrRefererRule.test.ts`, and `translationErrors.test.ts`. They pin the behavior described in [Translation Lifecycle & By-Design Registry](translation-lifecycle-and-design-registry.md); change a contract there and the matching suite in the same PR. These are unit-level checks — they do not open a Chrome tab, so the crop overlay, batch panel, rail repaint, and DNR fetch still need a manual pass.

Use the supported `npm test` command. Bare `npx vitest run` also discovers archived engines under `archive/`; those preserved tests refer to removed dependencies and old import paths and are not part of the active source suite.

### Worker runtime tests (Node + workerd)

The translation worker (`worker/`) has two layers:

- `npm --prefix worker test` — Node Vitest suite against the SQLite shim (`worker/test/*.test.ts`).
- `npm --prefix worker run test:workerd` — boots the bundled worker inside workerd via Miniflare with SQLite-backed `SharedPoolDO` (`worker/test/workerd/*.test.ts`): fresh WITHOUT ROWID schema, legacy rowid migration, quota RPC accounting, and 401 auth paths.

Both run in CI's `Test and Typecheck Translation Worker` job alongside `npm --prefix worker exec -- tsc --project worker/tsconfig.json --noEmit`. The workerd layer exists because Node SQLite arrays hide runtime cursor semantics; the 1.6.0 `SQLITE_LOCKED` migration failure only reproduced under workerd. `@cloudflare/vitest-pool-workers` is not used because it peer-depends on vitest `^4.1.0` while the worker uses vitest `^5.1.2`.

---

## Tier 2: Browser End-to-End Tests (`npm run e2e`)

The registry, suites, shared harness and the convention every browser test must follow are in
**[e2e-testing.md](e2e-testing.md)**. Do not add another standalone browser script; register it.

```bash
npm run e2e          # core: smoke load + Google Translate flow + settings matrix (no credentials)
npm run e2e:all      # core + WebLLM, colorization, stall recovery, bake visual, reader fixtures
npm run e2e:list     # registry, including tests that would be skipped and why
npm run e2e:check    # enforce the convention (also runs in CI and pre-push)
```

The core suite launches headless Chromium (new headless mode, no visible window) with `dist/`
loaded, waits for the content-script overlay, scrolls a real image into view, hovers it with a real
pointer, clicks the translate control, and waits for the baked `blob:` image. Set
`KITES_E2E_HEADED=1` to watch a run in a visible window. The matrix and diagnostic scripts
(`scripts/webllm-matrix.mjs`, `scripts/llm-language-stress.mjs`, `scripts/webllm-local-run.mjs`,
`scripts/ocr-resolution-matrix.mjs`, `scripts/chromeBubbleProbe.mjs`,
`src/test/pipelineVisualTestWebLlm.ts`) are headless by default too; set `KITES_E2E_HEADED=1` to
watch them. It then asserts the selected engine ran the
job (`[GoogleTranslateEngine] Translating N text blocks`, `[BaseLlmTranslationEngine] Translating`,
plus the WebLLM model-init line), so an engine fallback cannot pass as success. The settings matrix
repeats the flow for bubble `off`/`heuristic`/`neural` and two inpaint tiers.

The runner rebuilds `dist/` when it is missing or older than `src/`. WebLLM runs use a persistent
profile at `test/model/.chrome-profile`, where the model weights are cached after the first
download; they are not shipped in the repository.

---

## Tier 3: Real-Model Visual Verification (Manual Visual Gate)

> **Rule:** Real-model visual tests remain separate from `npm test`. Requirements vary: native Node ONNX runners can run on CPU; browser neural tests may need WebGPU/model caches; cloud/custom API runners require appropriate credentials. The pipeline smoke workflow runs selected checks, but does not supply an automatic visual-acceptance gate. Do not infer image quality from a successful exit.

To run end-to-end visual tests with real models:

### 1. WebLLM Local WebGPU Pipeline
```bash
npm run test:visual:webllm
```
- Tests on-device WebLLM inference using `@mlc-ai/web-llm` and local ONNX PaddleOCR.
- Outputs rendered images to `result/pipeline_webllm/` for manual visual inspection.

### 1b. Real browser, real local model, text-in / text-out

```bash
npm run build
npm run test:webllm:local -- --pages '[["こんにちは","猫が好き"]]' --label ja-smoke --src ja
npm run test:webllm:local:analyze -- ja-smoke
```

- Loads the built extension into a Chromium that can load unpacked extensions (headless by default;
  `KITES_E2E_HEADED=1` to watch), writes the popup state directly, and calls the real
  `TranslationManager` in the offscreen page. Console output
  from the extension is captured, so engine warnings (`Model echoed 5/6 slots back unchanged`,
  `interrupting a stuck generation`) show up next to the translations.
- Writes `kites-<label>-result.json` and `kites-<label>-console.log` to `/tmp` (`--out-dir` to change).
- `--src`/`--target` mirror the popup settings and matter more than any prompt wording: a Japanese
  page declared as Chinese (or the reverse) is a common cause of a page that "was not translated".
- When a model fails, compare builds with the analyzer rather than reading one run:
  `npm run test:webllm:local:analyze -- before after` prints slots unchanged, source-script
  leftovers, per-page timings and how many losses the engine reported after recovery.
- Chrome stable ignores `--load-extension`; the script prefers the Playwright-managed Chromium.
  Pass `--chrome <path>` to use another build.

### 1c. Sampling temperature sweep

```bash
npm run test:webllm:local:bench -- --source zh --pages scripts/fixtures/webllm-bench-pages-zh.json
```

Measures the **first pass only** (the recovery pass is disabled for the sweep) across
`0 0.1 0.2 0.3 0.5` and prints slots left untranslated, fully failed pages and average page time.
Fixtures live in `scripts/fixtures/`.

Result on Qwen3.5-0.8B, 3 Chinese pages × 2 repeats, `zh → en`:

| temperature | unchanged | pages fully failed |
| --- | --- | --- |
| 0 | 8/42 | 0/6 |
| 0.1 | 13/42 | 0/6 |
| 0.2 | 8/42 | 0/6 |
| 0.3 | 26/42 | 1/6 |
| 0.5 | 19/42 | 1/6 |

A hotter first pass copies more, not less, so `WEBLLM_TEMPERATURE` stays at 0. The hotter sample is
spent on the recovery request (`WEBLLM_RECOVERY_TEMPERATURE`), which only runs after a page has
already failed — where 0.3 recovered 6/6 slots that 0 had echoed.

### 2. Cloudflare Shared Pool Pipeline
```bash
npm run test:visual:cloudflare
```
- Exercises the authenticated Cloudflare Worker backend and multi-model waterfall.

### 3. Custom API Pipeline (BYOK)
```bash
npm run test:visual:custom-api
```
- Tests user-supplied OpenAI, Gemini, or Anthropic API endpoints.

---

## Contour and font regression evidence

```bash
# Native reference runner; hardcoded transcription, not the production orchestrator
npm run test:visual:koharu

# Real-browser diagnostic scripts; build first (headless by default, KITES_E2E_HEADED=1 to watch)
npm run build
node scripts/chromeBubbleProbe.mjs --bubbles-only
node scripts/e2eChromeBakeVisualTest.mjs
```

The Node runner uses native inference/canvas, manually builds neural evidence, directly registers a reference font, and hardcodes translated text. It can reveal layout regressions but does not cover Chrome CSS parsing, popup hydration, Studio edits, or addressed extension messaging.

The bubble probe drives Studio OCR. Its saved patch is an inpaint/background response, not proof of rendered translated text. The bake harness caches the YOLO weights in the extension Cache API, asserts neural detections, and directly calls an exposed orchestrator in an extension page. It prints blocks and writes `src/test/result/e2e_chrome_baked_wildwords.png`; it currently has no image-diff assertions and does not exercise the complete content-script or Studio interaction path. Temporary browser profiles do not share IndexedDB across separate launches.

Before claiming equivalence:

1. Hold input pixels, transcription, OCR boxes, contour geometry, source/target language, face bytes, weight/style, and layout options constant.
2. Verify the resulting `ctx.font`, not only the requested string, at different probe sizes. Invalid CSS assignments keep the previous font. Test a fresh context and a context reused after another block.
3. Confirm fonts are loaded in the actual measuring/painting document before fitting. A hash check or `font-display: block` alone is insufficient.
4. Compare font size, lines, positioned coordinates, route, accepted/rejected geometry, and skip flags. Then open and inspect the rendered output; preserve comparable artifacts with settings/revision metadata.
5. Separately exercise Studio initial-open preservation, font changes, resize/move/rotation, local/global mode switches, reset, undo/redo, save/reload, and export.

The 2026-10-28 investigation reproduced and repaired font syntax, but did not complete this controlled matrix. See [Devlog 078](../dev-history/devlog/078_phase78_koharu_typesetting_visual_parity_browser_canvas_discrepancy.md). A green unit suite or a screenshot with different words does not prove exact parity.

## Code Linting & Static Checks

```bash
npm run lint
```
Runs **Oxlint** across all TypeScript source files to catch unused variables, missing hook dependencies, and syntax anomalies.
