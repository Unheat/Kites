# Known limitations

**Status:** Living document. Every number here was measured on this repository's own runs; a claim
without a number is a bug in this file.

This exists so that "we know" is written down instead of remembered. It is not a roadmap: nothing
here is promised. It is the honest edge of what the pipeline does today.

## Translation quality

### Short lines are the weak spot

A bubble of 1–4 glyphs has no context, no grammar and nothing for the model to hold on to, so it
fails far more often than a full sentence. The `zh-short-imperatives` fixture is eight such lines
(`站住！`, `不许动`, `快点`) per page, so one run is a small sample.

Reference-build band, per run of 16 slots (`--repeats 2`): **1–3 failed**. Across 116 recorded runs
of every build in this investigation the per-page spread was:

| failed lines (of 8) | runs |
| --- | --- |
| 0 | 29 |
| 1 | 18 |
| 2 | 24 |
| 3 | 13 |
| 4 | 5 |
| 8 (whole page echoed) | 27 |

The 27 total failures include deliberately broken builds used for other investigations, but they
show the shape of the failure mode: short lines do not degrade gracefully, they either translate or
the page echoes. The pipeline spends recovery here first; it cannot make context exist.

### A truncated line renders as a partial sentence

`finish_reason: length` means the model ran out of context mid-answer. The pipeline detects it,
retries, and then uses what it has: a line that reads `Where are you` instead of `Where are you
going?`. Every truncation is counted in the matrix output (`truncations` column) so it is visible,
but it is not hidden from the reader — there is no placeholder that would make a wrong line honest.

### Echoes still happen, and escalation needs almost the whole page

`returnedPageUntranslated` escalates to the next engine only when **every** translatable line came
back unchanged. Measured over 1187 matrix pages:

| share of lines unchanged | pages | share |
| --- | --- | --- |
| 0 % | 735 | 61.9 % |
| 1–49 % | 299 | 25.2 % |
| 50–79 % | 115 | 9.7 % |
| 80–99 % | 1 | 0.1 % |
| 100 % | 37 | 3.1 % |

So a page at 83 % untranslated never escalates: it is one page in 1187, but it is a real page the
user sees as broken. The 50–79 % band is big enough to matter (115 pages) and is deliberately left
alone: escalating there throws away the lines that *did* translate and spends a paid request for
them. Lowering the floor is a product decision, not a bug fix, and it is unmeasurable on this
machine because the matrix runs a single local engine with nothing to fall back to.

### The matrix cannot see a small change

The gate compares against a measured band per combo. `auto-vi-zh` spans 2–11 of 36 slots across
twelve reference-build runs, so a change worth fewer than nine slots on that fixture is invisible to
it. Targeted fixtures (`fr-en-fr`, `short-vi-zh`) exist for targeted changes; the wide matrix is a
regression net, not a precision instrument.

### Coverage is 11 combos over 4 source languages

Chinese, Japanese, French, Vietnamese (as an `auto` page) — and ~55 other target languages are
supported and unmeasured. The stress runner (`scripts/llm-language-stress.mjs`) samples 12 source
languages against 10 targets with a seed; a seed is evidence for the directions it ran and nothing
else.

### Remote engines are verified for one provider

Cloudflare's worker fallback is the only remote path with real measurements behind it. Other remote
engines are covered by unit tests over mocked transports, which prove the plumbing, not the output.

## Language identification

The page counter resolves **only** Japanese, Korean and Chinese (`resolvePageSourceLanguage`), and
only Chinese has a measured reason to exist (10/18 failures under `auto` vs 0/18 pinned). Everything
else stays `auto`, and the prompt is deliberately told nothing about the source language because the
counter can be wrong: a Chinese manhua with katakana sound effects measures a 0.375 kana share and
resolves as `ja`.

Two general-purpose detectors were measured and rejected for the hard path:

- **tinyLD** calls `"Tokyo is large"` Afrikaans, and maps romaji to `it`/`id`/`af`.
- **NITO-ELD XS** is perfect on ja/zh/ko/ar/th/vi/ru/hi/fr but gets 5 of 7 short English lines
  wrong (`"Wait a minute"` → `ro`, `"I like cats"` → `no`, `"Yes"` → empty) and never maps romaji
  to `ja`.

The one detector that is used, `eld/large`, is confined to skipping lines that are **already in the
target language** — it can never reject a translation, never mark a page untranslated, and never
reach the prompt. Its precision at the shipped threshold is 22/22 English skipped with 0 false skips
once bubbles shorter than 4 Latin letters are excluded.

## OCR

- **Thin vertical CJK columns are near the detector's limit.** `DETECTION_MAX_SIDE` was raised from
  960 to 1920 because a 1280×1808 page was being downscaled 0.53× before detection, turning a
  readable column into fragments (`了这了吧一`). At native resolution the same column reads
  `让我干等了这么久的学生小穴，也太舒服了吧`. Pages beyond 1920 px long side are still downscaled.
- **A staggered multi-column balloon can split into separate blocks.** One balloon with three
  offset vertical columns was observed producing four regions. Detection resolution was improved but
  this specific page was never measured, so the split is neither fixed nor proven independent of it.
- **Furigana** is suppressed only when a Kanji parent is found next to it. Standalone kana above
  artwork is treated as text.

## Storage and delivery

- **Three full-page images are stored per job** (source, inpainted plate, baked page). Retention
  deletes them with the job after the configured period, and the app requests persistent storage,
  but there is no per-job byte cap: a 40-page chapter at high resolution is a large amount of disk.
  The storage meter counts all three (it counted two until it was fixed).
- **A lost offscreen response is recovered by re-reading the stored page**, which is why the baked
  page is persisted at all. Without that row the job reports `Translation finished but its page
  could not be recovered.` rather than leaving the tab spinning.

## Visibility controls

- **Off is silent.** With the translate button off, auto-translate and right-click menu
  translations still run and swap images, but show no on-page spinner, progress, or error
  feedback. A non-interactive progress indicator while off is not implemented.
- **Canvas-rendered pages are not hover targets.** `<canvas>` pixels cannot be swapped by DOM
  attribute changes, so Kites does not offer the translate button or hover/persistent controls on
  canvases; use the Screen Crop tool for canvas readers.
- **Batch and chapter translations never spin floating buttons**, even when the button is on; they
  keep the popup gallery badges and the chapter reader header/pills.
- **The reader pill needs at least two translated pages**, is independent of the translate-button
  switch, and stays hidden while dismissed or while the reader is open.
- **0% and off are the same state.** Effective visibility is switch on and opacity > 0; legacy
  stored 0% folds to off when popup state is normalized. The reader pill dims to
  `opacity × 0.35` while the page scrolls.
- **Menu-triggered jobs count toward busy** while pending, like button-click, shortcut, and
  auto-translate jobs; they spin the mounted button only when it is visible.

## Reader resume

- **Progress is keyed by `getChapterScopeId(window.location.href)`**, which preserves URL hashes and
  does not normalize `/chapter/1/2`-style paths. Hash-paginated readers therefore share one saved
  position per chapter hash, and `/chapter/1/2`-style URLs save separately per page until per-site
  URL rules land.
- **Custom reader pages opened from the Batch Scan hub** are keyed by the active tab URL, not by the
  first history page's chapter.
- **Only the page index is remembered.** View mode, webtoon width, reading direction, and the
  original/translated toggle reset when the reader reopens.
- **Storage is bounded to the newest 50 chapters and 30 days**; older entries are pruned on save.
  A storage read/write failure logs and skips persistence rather than interrupting reading.

## Story context (v1)

- **Global feature toggle default off.** `PopupState.storyContextFeatureEnabled` gates the whole
  feature: while off, no panel/editor renders, background handlers reject story-context messages,
  the context-menu item is absent, `queueTranslation` omits chapter scope fields, and both resolvers
  return `undefined`. The toggle lives in Settings → Advanced → Integrations → Story context.
- **Custom API only, opt-in default off.** WebLLM, Google Translate and the Cloudflare shared pool
  never receive story context; `TranslationManager` strips it for those engines even when a fallback
  chain contains an opted-in Custom API. A saved API must set `storyContextEnabled: true`, and the
  per-API controls/badges are hidden while the global toggle is off (saved fields are preserved on
  save).
- **Narrative only.** Story context carries the "Story so far" note and previous translated
  dialogue; the former per-project tone/style directive was removed from the payload, prompt rules,
  budget/drop order, Studio UI, and resolvers. Legacy stored `storyContextDirective` values are
  ignored, not migrated; tone/style guidance belongs in the Custom prompt.
- **Live chapter sessions are explicit and in-memory.** The chapter note lives in
  `chrome.storage.session` (`kites_story_context_session`, newest 50 entries by `updatedAt`) and is
  cleared when the browser restarts; it is not synced or persisted to IndexedDB until the user
  promotes the chapter to a Studio project. Content scripts, popup, and offscreen never read session
  storage directly; if `chrome.storage.session` is unavailable, live story context reports
  `supported: false` and writes fail with an error.
- **No automatic project linking.** A live chapter links to a Studio project only when the user
  chooses one in the popup (or promotes the chapter). The linked project's note comes first, then
  the chapter note; its span applies, its previous-pages window is preferred, and the chapter window
  is used only when the project has no completed pages.
- **Chapter scope follows `getChapterScopeId`.** Live sessions are keyed by the top-level tab URL
  plus the language pair. Hash-paginated readers share one session per hash, and `/chapter/1/2`-style
  paths save separately per page until per-site URL rules land. The chapter-like flag is in-memory
  per tab and is not cleared when a tab navigates to a page without the content script.
- **Chapter page indexes are captured at queue time.** Single-image requests carry `pageIndex` only
  when the URL is in the detected chapter list; context-menu image translations capture the scope
  key but no page index. Jobs created before `chapterScopeKey` existed cannot contribute to live
  chapter windows and are not adopted by promote-to-project; there is no backfill.
- **Promote-to-project adopts only matching chapter jobs.** It creates one project, adopts jobs
  with the same `chapterScopeKey` in page order, moves the chapter note into the project's
  `storyContext`, and links the session with an empty chapter note. If the session is already
  linked, promote returns the existing project without creating a duplicate.
- **Select-to-add appends to the chapter note only.** The context-menu item skips empty selections
  and exact duplicate lines, respects the extension/domain disabled checks, and caps the note at
  4000 characters. It does not edit a linked project's note (edit that in Studio).
- **Auto-summary and term suggestions are v2.** The session entry reserves `summary`,
  `summaryThroughJobId`, and `summaryUpdatedAt`, but v1 never generates a summary or suggestions.
- **Previous-pages ordering and fallback.** Studio project pages are ordered by `projectOrder`
  (then `completedAt ?? timestamp`, then id); live chapter pages are ordered by `chapterPageIndex`
  (then completion time and id). Only completed jobs before the current job contribute. When the
  current job's order/index is unknown, the fallback is the last N completed jobs in that order.
- **Window and note caps.** Up to 30 previous pages, 8 lines per page, 200 characters per line
  (hard caps); a project can select a smaller span via `storyContextMaxPages` (1..30) and
  `storyContextLinesPerPage` (1..8), still newest-first within the remaining budget. Manual
  note/summary capped at 4000 characters and `min(2048, floor(budget/4))` tokens; default budget
  8192 tokens (clamped 512..65536). Screen crops are excluded in v1.
- **Span is per project, not per API.** `storyContextMaxPages` and `storyContextLinesPerPage` live on
  the project row; changing the active API does not change the span.
- **Token counts are estimates.** `estimateTokenCount` is a heuristic, not the provider tokenizer, so
  the budget is a safety margin rather than an exact count. The engine still drops story layers when
  the prompt leaves less than 64 tokens for bubbles.
- **Measured small-window edge.** With `contextWindow: 2048`, `maxInputTokens` is 1008 and the
  1024-token bubble reserve leaves zero story headroom, so story context is dropped instead of
  overflowing the window. With `contextWindow: 4096`, a 512-token story budget fits a short-line
  fixture (`CustomApiEngine.test.ts` measurement test: story overhead ≤ 512 tokens, prompt +
  `max_tokens` + 16 framing ≤ 4096).
- **The WebLLM translation gate does not exercise the Custom API prompt path.** Story context is off
  for WebLLM, so the gate guards regressions in the shared engine; Custom API story context is
  covered by mocked-provider unit tests and the short-line measurement fixture, not by a live
  provider run.

## Studio layers (Phase 1)

- **Text stays in `textBlocks`.** Layer tree text nodes reference text objects by id; text content,
  styles and layout are not stored in the tree. Moving text into layers is deferred.
- **No groups, masks, or blend-mode picker.** The model, canvas renderer and PSD export carry blend
  modes, but the Layers panel exposes only select, show/hide, lock, opacity, drag reorder, rename
  and delete. Groups and layer masks are later phases.
- **StudioCanvas draws overlay layers above the stacked base canvases.** The overlay canvas paints
  image/text layers in tree order, but a text or sticker layer dragged below the raster layer still
  appears above the working background canvas in Studio; composite/thumbnail/PSD exports follow the
  tree order exactly.
- **Raster edits still target the single clean plate.** Paint/erase/inpaint mutate the working
  background canvas; non-destructive per-layer raster painting is a later phase.
- **Sticker blobs are stored per image node in `pageLayers`.** No content-hash deduplication yet;
  many large stickers increase IndexedDB usage.
- **PSD export writes editable type layers only.** Warp, gradient, stroke/shadow and per-character
  styles are still not represented in PSD text layers; hidden/locked/opacity/blend fields are
  written from the tree.

## Verification caveats

- **This machine cannot produce clean timings.** The harness and its helpers keep the GPU at
  45–100 % and a research subagent on the same machine inflates page latency by 50–80 %. Verdicts
  therefore rest on load-independent integers (requests, slot outcomes), with timings as a
  secondary signal.
- **The translation gate enforces evidence, not measurement.** GitHub-hosted runners have no
  WebGPU, so CI verifies a committed receipt (fingerprint plus per-combo band) produced on hardware
  that does. It cannot detect a dishonest receipt; review the label and the raw result file.
- **`npm run docs:api` and `docs:check` are gates, not suggestions.** A symbol-level change without
  TSDoc fails the coverage ratchet.
