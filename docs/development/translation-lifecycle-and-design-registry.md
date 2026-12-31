# Translation Lifecycle & By-Design Registry 🧭

Durable contracts for the translation request lifecycle, the Studio page rail, dynamic Referer
rules, and user-facing failure copy — plus the audited list of behaviors that look like bugs but are
intentional. Read this before filing a defect against any of these areas, and before changing one of
the documented decisions.

The contracts were re-verified against the 1.5.4 tree (`03d992e`, 2026-12-05); a previous revision of
the audit work was written against the 1.3.2 tree (`12f87ef`, 2026-11-02) and did not survive the
merge unchanged. Where behavior moved, this page describes the current code, not the old patch.

Related: [Devlog 125](../dev-history/devlog/125_phase125_translation_lifecycle_and_rail_freshness.md),
[Workarounds & Upstream Mitigations](workarounds.md), [Testing & Verification](testing.md).

---

## 1. Queue admission contract

**Source:** `src/background/queueAdmission.ts`, `src/background/index.ts`,
`src/popup/components/BatchScanPanel.tsx`.

`queueTranslation` returns a discriminated admission result instead of `void`:

| Result | Meaning | Caller behavior |
| --- | --- | --- |
| `{ status: 'queued' }` | A new `queued` job row was inserted and the queue loop was kicked. | Show pending state. |
| `{ status: 'duplicate' }` | An in-flight job for the same URL is still considered alive. No row was added. | Treat as pending; the existing job owns completion. |
| `{ status: 'rejected', reason }` | The queue is at capacity. No row was added; the tab receives `TRANSLATION_ERROR` (or `CAPTURE_TRANSLATION_ERROR` for crops). | Surface the reason and allow retry. Never show a spinner. |

Rules:

* **Staleness is owned by the background, not by a fixed duplicate timeout.** A job in
  `downloading`/`processing` whose last activity (`max(row timestamp, in-memory progress
  heartbeat)`) is older than `STALE_JOB_TIMEOUT_MS` (2 minutes) is treated as abandoned and may be
  queued again; a heartbeating job is never stale regardless of its row age. A job that is merely
  `queued` is never stale, however long it waits behind an active job (a first-run model download
  can hold the slot for minutes). `classifyQueueAdmission` takes `inFlight` + `inFlightIsStale` and
  never re-derives the rule.
* **Restart recovery owns orphaned `queued` rows.** `onStartup` (browser restart) and `onInstalled`
  (extension reload/update) call `resetOrphanedInFlightJobs({ includeQueued: true })`, which fails
  `queued`, `processing` and `downloading` rows with the same "interrupted because the extension
  restarted" notification. A plain service-worker wake resets only `processing`/`downloading`,
  because the dashboard inserts a queued Studio upload row before the message that wakes an idle
  worker. Duplicate and capacity-rejected admissions also kick `processQueue()` so a queued row left
  without an active owner drains instead of blocking capacity or hanging a same-URL request.
* Interactive capacity: `min(10, max(1, concurrency || 3))`. Batch capacity: `100`. Both come from
  `resolveQueueCapacity`; do not reintroduce a private formula.
* `TRANSLATE_IMAGE` acks `{status:'queued'}` only for `queued` / `duplicate`; a rejection becomes
  `{status:'error', error: reason}`. `TRANSLATE_CAPTURED_IMAGE` follows the same rule: a crop
  rejected at capacity returns an error ack in addition to sending `CAPTURE_TRANSLATION_ERROR`.
* `BATCH_QUEUE_TRANSLATIONS` returns `queuedUrls` and `rejected: [{url,error}]`. The panel paints
  only admitted URLs as queued, rejected cards as retryable errors, and reports both counts.

**Regression signal:** a caller that marks a URL busy without a corresponding job row, a batch
response whose `queuedCount` disagrees with `queuedUrls.length`, or a full queue acked as `queued`.

---

## 2. Auto-translate lifecycle

**Source:** `src/content/autoTranslateState.ts`, the auto effect in `src/content/index.tsx`,
`src/shared/translationErrors.ts`.

* **Translated markers are authoritative.** A target whose `sourceElement`, `surfaceElement`, or
  `imgElement` carries `data-kites-translated="true"` is never queued by auto mode, regardless of
  whether this effect observed the translation. Images translated by hover, the chapter reader, an
  earlier auto pass, or restored markup therefore cost no second OCR/inference run.
* **Retry only queue-full.** A `TRANSLATE_IMAGE` response matching `isQueueFullError` is retried
  after 5s, 10s, then 20s (three attempts). One pending timer per URL; the URL stays locked for the
  whole backoff so a scroll event cannot start a second request.
* **Disposal is owned by the scheduler.** `createAutoTranslateRetryScheduler` clears all timers and
  refuses new schedules after `dispose()`, which the effect calls on cleanup. A late messaging
  callback cannot resurrect a retry after auto mode is turned off.
* **Other failures are not retried automatically.** Pipeline errors release the URL and surface
  through the hover control's visible failure state; silent retries would duplicate inference after
  an accepted request that later times out.

**Regression signal:** re-OCR of an image that is visibly already translated, retry storms while the
queue is full, or a translation queued after Auto is disabled.

---

## 3. Thumbnail & page-rail freshness

**Source:** `src/studio/canvas/thumbnailRenderer.ts`, `src/studio/projects/PageRail.tsx`,
`src/studio/Studio.tsx`, `src/shared/libraryRevision.ts`, `src/App.tsx`.

Two different revisions cover two different kinds of write; do not collapse them:

* **`libraryRevision` (project records + page membership).** `notifyProjectLibraryChanged()` is
  bumped by the project store and by the upload/delete transaction paths (`src/shared/studioUpload.ts`,
  `src/db.ts`), after the write commits. `PageRail`, `ProjectsDashboard`, `ProjectCard`, and
  `ProjectDetailsPane` re-read on it. Page *status* updates are intentionally not part of this
  contract.
* **`refreshToken` (a page's preview and terminal status).** Studio bumps it after a save, after a
  retranslate, and when the background announces a terminal job state as `JOB_STATUS_CHANGED`.
  The background owns that event: it relays the offscreen pipeline's `JOB_COMPLETED` / `JOB_ERROR`
  and emits it directly for the terminal rows it writes itself (restart reset, stale reclamation,
  failed pipeline response, completed delivery), deduplicating a back-to-back report into one
  refresh. Those writes are not library writes, so without the token the rail would keep its cached
  thumbnail. The tab-scoped `IMAGE_TRANSLATED` / `TRANSLATION_ERROR` messages never reach the editor
  page; do not listen for them there. The App shell also reloads its job list (and the active
  page's details) on `JOB_STATUS_CHANGED` alongside `JOB_COMPLETED` / `JOB_ERROR`, so background-only
  terminal writes refresh the drawer without waiting for the next job event.
* `invalidateJobThumbnail(jobId)` must run **before** the token bump that is expected to show the
  new preview. The cache entry is dropped immediately; `URL.revokeObjectURL` is deferred by 2s so a
  mounted rail tile or card can swap its `<img>` first.
* `PageRail` is intentionally **not** remounted on refresh: collapse state and the export menu
  survive a refresh.

**Regression signal:** editing a page and seeing the old thumbnail, a completed page still showing
its raw preview, a deleted page still in the rail, or a newly added page missing from the rail.

**Known limit:** a dashboard card whose page completes while the dashboard is open still refreshes
only when its project membership changes or the dashboard remounts; terminal events are consumed by
the editor surface. Treat that as a follow-up, not a regression of this contract.

---

## 4. Dynamic Referer rules

**Source:** `src/background/dnrRefererRule.ts`, `fetchImageWithReferer` in
`src/background/index.ts`.

* The temporary anti-hotlinking rule sets `Referer` for the image host and uses
  `condition.requestDomains: [hostname]`. **Never use `urlFilter` with a hostname**: it is a
  substring match over the whole URL, so lookalike origins and query strings could receive the
  reader page URL.
* An unparseable request URL returns `null` and is fetched without a rule. Do not fall back to `*`.
* If registering the session rule fails, the fetch proceeds without the override instead of failing
  the image job.
* Priority, header operation, resource types, and the add/remove session-rule lifecycle are
  unchanged. The duplicate-ID cleanup guard exists because the service worker can restart between
  add and remove.

**Regression signal:** any rule for this feature that contains `urlFilter`, a catch-all
`requestDomains` entry, or an image failure caused solely by a rejected rule.

---

## 5. Failure surfaces

**Source:** `src/shared/translationErrors.ts`, crop handler in `src/content/index.tsx`,
`src/studio/projects/ProjectsDashboard.tsx`.

* `formatCropTranslationError` maps raw failures to: queue full (wait, then retry), extension
  unreachable (reload the page), or generic failure with a retry hint. Raw text stays in
  `console.error`; it is never rendered in the crop overlay.
* The content script owns display copy. Background notifications carry the raw `error` text and the
  overlay formats it once; formatting at both ends would turn the specific copy back into the
  generic fallback.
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
| 1 | A 60s per-job timeout is too short | **By design, and no longer a hard budget.** 1.5.4 replaced the fixed 60s job cap with a 60s *silence* window (`JOB_STALL_TIMEOUT_MS`) that extends while the job reports progress, under a 15-minute absolute ceiling (`MAX_JOB_WAIT_MS`). A quiet job fails after a minute; a job that keeps heartbeating is bounded by the ceiling instead. | `src/background/index.ts`, `src/background/jobWaitBudget.ts`; [Devlog 125](../dev-history/devlog/125_phase125_translation_lifecycle_and_rail_freshness.md). |
| 2 | 2-minute stale reclaimer races live jobs | **By design.** Recovery for dead slots, sized at twice the stall window. Reclaim reads `max(row timestamp, in-memory progress activity)`, so a dispatched job whose 20s heartbeat is current is not reclaimed even after two minutes; a dispatched job with no progress signal for two minutes is dead. The heartbeat is the offscreen `JOB_PROGRESS` interval once the pipeline runs, and a background interval during the source-image fetch before that. Inference is not cancelled — accepted risk. | [Workarounds §8](workarounds.md), [Devlog 040](../dev-history/devlog/040_phase40_codebase_audit_hotkey_closures_and_inpaint_masking.md), `queueResilience.test.ts`. |
| 8 | Same-language translation is pointless / should be blocked | **By design.** A same-language run executes the real pipeline with effectively unchanged text to test typesetting and placement without a translation factor. | Project-owner decision recorded in [Devlog 125](../dev-history/devlog/125_phase125_translation_lifecycle_and_rail_freshness.md) (2026-12-06); no source/target guard in `src/`. |
| 10 | Home tab exposes too few controls | **By design.** Home is a status/entry surface; controls live with the state they own. | Reader/Studio runtime plan §5.1; [Devlog 048](../dev-history/devlog/048_phase48_reader_studio_runtime_improvements.md). |
| 13 | Dashboard thumbnails serial / lazy | **Known debt,** deferred optimization (Optimization 7), not a correctness bug. | [Reader/Studio runtime plan](reader-studio-runtime-improvement-plan.md), Optimization 7. |
| 14 | Boundary workaround is unclean | **Designed workaround** for an MV3 boundary with no direct API. | [Devlog 015](../dev-history/devlog/015_phase15_offscreen_webgpu_detection_and_lama_recovery.md), [Workarounds](workarounds.md). |
| 11 | Missing batching / lazy work | **Optimization,** no incorrect behavior demonstrated. | Re-audit; no failing reproducer. |
| 4 | Unspecified behavior is wrong | **Unclassified.** No documentation or reproducer establishes intent or failure. Needs evidence before work. | — |

### Why finding 1 changed shape in 1.5.4

The 60s figure is now a *stall detector*, not a job budget: the wait loop refreshes a per-job
progress clock on every progress event, allows up to 15 minutes in total, and fails only after 60s of
silence. The offscreen document emits `JOB_PROGRESS` every 20s while a pipeline runs, so the normal
failure path is the 60s silence check; the 15-minute ceiling only matters for a job that keeps
heartbeating without finishing (a wedged download or pipeline) and exists so such a job cannot hold
the single GPU slot forever. The same heartbeat is liveness evidence for the 2-minute stale
reclaimer, which reads `max(row timestamp, in-memory activity)`; the background emits its own
20s activity signal while the source image is still being fetched, before the offscreen pipeline
starts its heartbeat. Configuring a larger constant would
not make first-run downloads safer — it would only delay detecting a dead slot. Do not "raise the
timeout" without a measurement showing a live job being misjudged silent.

### Why finding 2 is not a race

1. A job whose owner is alive keeps refreshing its progress clock and is never reclaimed.
2. The 2-minute reclaim exists for a slot whose owner died without marking anything terminal — most
   plausibly during the untimed image download. It is sized at twice the stall window on purpose.
3. Cancelling the underlying inference is not implemented. If a timed-out job later completes, the
   result may be discarded; that is the accepted trade-off for never wedging the queue.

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
| Queue admission, batch outcomes, honest acks, heartbeat staleness | `src/background/queueAdmission.test.ts`, `src/background/queueResilience.test.ts` |
| Baked page delivery for history reader/export | `src/background/jobImageHandler.test.ts`, `src/content/chapterZip.test.ts`, `src/popup/components/BatchScanPanel.test.tsx` |
| Reader batch spinner clears on errors/rejections/limit | `src/content/readingIntegration.test.tsx` |
| Reader ZIP status toast contract | `src/content/ChapterReaderModal.test.tsx` |
| Canvas excluded from media targets | `src/content/mediaTargets.test.ts` |
| App drawer refresh on background terminal events | `src/App.status.test.tsx` |
| Auto-translate skip, backoff, teardown | `src/content/autoTranslateState.test.ts` |
| Rail refresh token | `src/studio/projects/PageRail.test.tsx` |
| Thumbnail invalidation + deferred revoke | `src/studio/canvas/thumbnailRenderer.test.ts` |
| DNR Referer scope | `src/background/dnrRefererRule.test.ts` |
| Friendly failure copy | `src/shared/translationErrors.test.ts` |

Gate: `npm test`, `npm run lint`, `npm run build`. Record the counts from the run that shipped the
change in the devlog; do not copy an older suite total forward.

In-browser behavior (crop overlay, batch panel, rail refresh, DNR fetch) is unit-covered only in the
environment that produced these changes. A manual Chrome pass remains part of review.
