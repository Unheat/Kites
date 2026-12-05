# Translation Lifecycle & By-Design Registry 🧭

Durable contracts for the translation request lifecycle, the Studio page rail, dynamic Referer
rules, and user-facing failure copy — plus the audited list of behaviors that look like bugs but are
intentional. Read this before filing a defect against any of these areas, and before changing one of
the documented decisions.

Related: [Devlog 092](../dev-history/devlog/092_phase92_translation_lifecycle_and_design_registry.md),
[Workarounds & Upstream Mitigations](workarounds.md), [Testing & Verification](testing.md).

---

## 1. Queue admission contract

**Source:** `src/background/queueAdmission.ts`, `src/background/index.ts`,
`src/popup/components/BatchScanPanel.tsx`.

`queueTranslation` returns a discriminated admission result:

| Result | Meaning | Caller behavior |
| --- | --- | --- |
| `{ status: 'queued' }` | A new `queued` job row was inserted and the queue loop was kicked. | Show pending state. |
| `{ status: 'duplicate' }` | An in-flight job for the same URL was touched within the last 15 seconds. No row was added. | Treat as pending; the existing job owns completion. |
| `{ status: 'rejected', reason }` | The queue is at capacity. No row was added; the tab receives `TRANSLATION_ERROR` (or `CAPTURE_TRANSLATION_ERROR` for crops). | Surface the reason and allow retry. Never show a spinner. |

Rules:

* `DUPLICATE_IN_FLIGHT_STALE_MS = 15_000`. A job older than that is considered abandoned and may be
  queued again; the stale row is reclaimed by the 2-minute recovery path.
* Interactive capacity: `min(10, max(1, concurrency || 3))`. Batch capacity: `100`.
* `TRANSLATE_IMAGE` acks `{status:'queued'}` only for `queued` / `duplicate`; a rejection becomes
  `{status:'error', error: reason}`. `TRANSLATE_CAPTURED_IMAGE` follows the same rule: a crop
  rejected at capacity returns an error ack in addition to sending `CAPTURE_TRANSLATION_ERROR`.
* `BATCH_QUEUE_TRANSLATIONS` returns `queuedUrls` and `rejected: [{url,error}]`. The panel paints
  only admitted URLs as queued and rejected cards as retryable errors.
* The crop path uses the same `resolveQueueCapacity` and `QUEUE_FULL_REASON`; do not reintroduce a
  private capacity formula.

**Regression signal:** a caller that marks a URL busy without a corresponding job row, or a batch
response whose `queuedCount` disagrees with `queuedUrls.length`.

---

## 2. Auto-translate lifecycle

**Source:** `src/content/autoTranslateState.ts`, the auto effect in `src/content/index.tsx`.

* **Translated markers are authoritative.** A target whose `sourceElement`, `surfaceElement`, or
  `imgElement` carries `data-kites-translated="true"` is never queued by auto mode, regardless of
  whether this effect observed the translation. The same applies to elements already tracked as
  translated, URLs already queued by this effect, and URLs with a pending retry.
* **Retry only queue-full.** A `TRANSLATE_IMAGE` response that matches `isQueueFullError` is retried
  after 5s, 10s, then 20s (three attempts). One pending timer per URL. A successful acknowledgement
  resets the attempt budget.
* **Disposal is owned by the scheduler.** `createAutoTranslateRetryScheduler` clears all timers and
  refuses new schedules after `dispose()`, which the effect calls on cleanup. A late messaging
  callback therefore cannot resurrect a retry after auto mode is turned off.
* **Other failures are not retried automatically.** Pipeline errors surface through the hover
  control's visible failure state and the page's error handling; silent retries would duplicate
  inference after an accepted request that later times out.

**Regression signal:** re-OCR of an image that is visibly already translated, retry storms while the
batch queue is full, or a translation queued after Auto is disabled.

---

## 3. Thumbnail & page-rail freshness

**Source:** `src/studio/canvas/thumbnailRenderer.ts`, `src/studio/projects/PageRail.tsx`,
`src/studio/Studio.tsx`, `src/App.tsx`.

* `compositedThumbnailCache` is keyed by job ID. `invalidateJobThumbnail(jobId)` must run **before**
  the rail reload that is expected to show the new preview.
* Studio invalidates and bumps its local rail revision after: saving the page, retranslating the
  page, and persisting a colorization.
* App bumps a page revision after: uploads that queued at least one page, deleting a job, adding
  pages from the library, and terminal job events (`JOB_COMPLETED`, `IMAGE_TRANSLATED`,
  `JOB_ERROR`). The bump is trailing-debounced at 300ms so bursts collapse into one reload; job
  completions are normally spaced by pipeline duration and still refresh once each, which is what
  keeps status icons current. This is not a whole-batch coalescer.
* Terminal job events also call `invalidateJobThumbnail(jobId)` before the bump. A queued page's
  rail preview can be cached from the raw blob before the pipeline writes `translatedImageBlob`;
  without invalidation the raw preview would stay cached indefinitely.
* The same revision is passed through `ProjectsDashboard` to every `ProjectCard` and to
  `ProjectDetailsPane`, so dashboard previews also re-read after terminal writes without remounting.
  `invalidateJobThumbnail` drops the cache entry immediately but defers `URL.revokeObjectURL` by 2s so
  a mounted consumer can swap its `<img>` before the old URL is released.
* `PageRail` reloads when `refreshToken` changes. It is intentionally **not** remounted: collapse
  state and the export menu survive a refresh.
* Old blob URLs are revoked immediately on invalidation. The rail keeps the previous list rendered
  until the new list is ready, and Chromium keeps an already-decoded image rendered after its blob
  URL is revoked; deferring revocation would leak URLs without a visible benefit.

**Regression signal:** editing a page and seeing the old thumbnail, a completed page still showing
its raw preview, a deleted page still in the rail, or a newly added page missing from the rail.

---

## 4. Dynamic Referer rules

**Source:** `src/background/dnrRefererRule.ts`, `fetchImageWithReferer` in
`src/background/index.ts`.

* The temporary anti-hotlinking rule sets `Referer` for the image host and uses
  `condition.requestDomains: [hostname]`. **Never use `urlFilter` with a hostname**: it is a
  substring match over the whole URL, so lookalike origins and query strings could receive the
  reader page URL.
* An unparseable request URL returns `null` and is fetched without a rule. Do not fall back to `*`.
* Priority, header operation, resource types, and the add/remove session-rule lifecycle are
  unchanged. The duplicate-ID cleanup guard exists because the service worker can restart between
  add and remove.

**Regression signal:** any rule for this feature that contains `urlFilter`, or a catch-all
`requestDomains` entry.

---

## 5. Failure surfaces

**Source:** `src/shared/translationErrors.ts`, crop handler in `src/content/index.tsx`,
`src/studio/projects/ProjectsDashboard.tsx`.

* `formatCropTranslationError` maps raw failures to: queue full (wait, then retry), extension
  unreachable (reload the page), or generic failure with a retry hint. Raw text stays in
  `console.error`; it is never rendered in the crop overlay.
* The "move the crop fully into view" validation message is set directly and is already actionable.
* The dashboard reports export failures with an inline `role="alert"` banner. Do not reintroduce
  `alert()`; it blocks the page and bypasses the app's error styling.

**Regression signal:** an overlay showing `Error:`, a stack frame, `Receiving end does not exist`, or
a native browser dialog.

---

## 6. Non-defects (audited by-design registry)

These were reported as bugs and verified as intentional. **Do not "fix" them as part of an unrelated
change.** If a change is genuinely needed, get an explicit decision, update this table and the
referenced devlog in the same PR, and add a test for the behavior the design protects.

| # | Reported as | Actual status | Evidence |
| --- | --- | --- | --- |
| 1 | 60s per-job timeout too short | **By design.** Bounded job budget; timeout releases the queue slot. | [Devlog 057](../dev-history/devlog/057_phase57_audit_followups_incremental_autotranslate_and_registry_hygiene.md) — "Deliberately Skipped"; `SINGLE_JOB_TIMEOUT_MS` = 60s. |
| 2 | 2-minute stale reclaimer races live jobs | **By design.** Recovery for dead slots. A tracked `processing` job errors at 60s before the 2-minute window; only the untimed image fetch can outlive it. Inference is not cancelled — accepted risk. | [Workarounds §8](workarounds.md), [Devlog 040](../dev-history/devlog/040_phase40_codebase_audit_hotkey_closures_and_inpaint_masking.md), `queueResilience.test.ts`. |
| 8 | Same-language translation is pointless / should be blocked | **By design.** A same-language run executes the real pipeline with effectively unchanged text to test typesetting and placement without a translation factor. | Project-owner decision recorded in [Devlog 092](../dev-history/devlog/092_phase92_translation_lifecycle_and_design_registry.md) (2026-12-05); no source/target guard in `src/`. |
| 10 | Home tab exposes too few controls | **By design.** Home is a status/entry surface; controls live with the state they own. | Reader/Studio runtime plan §5.1; [Devlog 048](../dev-history/devlog/048_phase48_reader_studio_runtime_improvements.md). |
| 13 | Dashboard thumbnails serial / lazy | **Known debt,** deferred optimization (Optimization 7), not a correctness bug. | [Reader/Studio runtime plan](reader-studio-runtime-improvement-plan.md), Optimization 7. |
| 14 | Boundary workaround is unclean | **Designed workaround** for an MV3 boundary with no direct API. | [Devlog 015](../dev-history/devlog/015_phase15_offscreen_webgpu_detection_and_lama_recovery.md), [Workarounds](workarounds.md). |
| 11 | Missing batching / lazy work | **Optimization,** no incorrect behavior demonstrated. | Re-audit; no failing reproducer. |
| 4 | Unspecified behavior is wrong | **Unclassified.** No documentation or reproducer establishes intent or failure. Needs evidence before work. | — |

### Why findings 1 and 2 are not one bug

The 60s timeout and the 2-minute reclaim are two layers, not a race:

1. A job that reaches 60s while tracked is marked `error`, notified to its tab, and releases the slot.
2. The 2-minute reclaim exists for a slot whose owner died without marking anything terminal —
   most plausibly during the untimed image download. It is sized at twice the job budget on purpose.
3. Cancelling the underlying inference is not implemented. If a timed-out job later completes, the
   result may be discarded; that is the accepted trade-off for never wedging the queue. Do not
   describe this as a data-corruption bug without evidence.

### Why finding 8 is not a missing guard

Same-language is used as a typesetting/placement harness: the OCR text is emitted and laid out with
essentially no translation change, which isolates geometry, font fitting, and rendering from
translation quality. A source/target guard or a "same language" hint would remove that capability.
The correct surface for language-pair guidance is documentation and the selector UI, not a pipeline
filter.

---

## 7. Verification map

| Contract | Tests |
| --- | --- |
| Queue admission, batch outcomes, honest acks | `src/background/queueAdmission.test.ts`, `src/background/queueResilience.test.ts` |
| Auto-translate skip, backoff, teardown | `src/content/autoTranslateState.test.ts` |
| Rail refresh token | `src/studio/projects/PageRail.test.tsx` |
| Thumbnail invalidation | `src/studio/canvas/thumbnailRenderer.test.ts` |
| DNR Referer scope | `src/background/dnrRefererRule.test.ts` |
| Friendly failure copy | `src/shared/translationErrors.test.ts` |

Gate: `npm test`, `npm run lint`, `npm run build`. On 2026-12-05 the suite reported 1,361 tests / 122
files with 3 pre-existing failures: `cotransDefaultRenderer.test.ts` (2) and
`studioTypeset.test.ts` (1). Those predate the lifecycle work and are unrelated; do not use them to
judge these contracts.

In-browser behavior (crop overlay, batch panel, rail refresh, DNR fetch) was **not** exercised in the
environment that produced these changes. Unit coverage and the production build are green; a manual
Chrome pass remains part of review.
