# Devlog 125: Translation lifecycle hardening and the page-rail refresh contract

- Date: 2026-12-06
- Feature/Task: translation queue admission, auto-translate targeting, Studio page rail, Referer
  scope, failure surfaces, lifecycle registry
- Status: `fix/queue-admission-contract-v2`, `fix/auto-translate-target-state-v2`,
  `fix/studio-rail-thumbnail-freshness-v2`, `fix/dnr-referer-domain-scope-v2`,
  `fix/translation-error-surfaces-v2`, `docs/translation-lifecycle-registry-v2` — stacked on
  `03d992e`

## Objective

Make the translation lifecycle tell callers the truth about admission, stop auto mode from paying
for images that are already translated, keep the page rail's previews and status icons current after
Studio edits and background completions, scope the temporary anti-hotlinking Referer rule to the
image's own host, and replace raw pipeline errors in user-facing surfaces. Record the audited
non-defects so they are not re-filed.

## Re-audit against the current tree

The original audit ran on `12f87ef` (v1.3.2, 2026-11-02). That snapshot is not an ancestor of the
current main tip `03d992e` (v1.5.4 + 13 project-invalidation commits, 2026-12-05), so every fix was
re-read against the current code instead of being rebased mechanically:

* **Five findings still reproduced** and were ported: queue admission, auto-translate targeting,
  rail freshness, Referer scope, and failure copy.
* **The page-rail finding had partly been fixed upstream.** Main already bumps a shared
  `libraryRevision` after project-record and membership writes, and `PageRail`,
  `ProjectsDashboard`, `ProjectCard`, and `ProjectDetailsPane` re-read on it. The remaining gap is
  narrower: page *content* and terminal *status* writes are not library writes, so the rail keeps a
  cached thumbnail after a save/retranslate and a stale icon after a background completion.
* **The old "60s job timeout" finding no longer describes the code.** 1.5.4 replaced a fixed job cap
  with `JOB_STALL_TIMEOUT_MS` (60s of silence) under `MAX_JOB_WAIT_MS` (15 minutes), refreshed by
  progress events. The behavior the finding complained about is gone; the registry now documents the
  stall window instead of repeating "raise the timeout".

## Root causes

1. **Queue admission was invisible.** `queueTranslation` returned `void` and `TRANSLATE_IMAGE` /
   `TRANSLATE_CAPTURED_IMAGE` acked `{status:'queued'}` for every request, including duplicates and
   capacity rejections. The batch handler counted its own loop iterations, so `queuedCount` included
   URLs that were never inserted, and the panel painted them as queued.
2. **Auto mode trusted only its own memory.** The visible-image effect queued any target that its
   local `WeakSet` had not seen translated. Images translated by hover, the chapter reader, a
   previous pass, or restored markup carry `data-kites-translated` but were re-queued for a second
   OCR/inference run. A queue-full rejection was dropped on the floor.
3. **The thumbnail cache outlived the page content.** `compositedThumbnailCache` is keyed by job ID
   and nothing invalidated it when Studio saved or retranslated, so the rail (which re-reads only on
   `libraryRevision`) showed the preview from before the edit until the project was reopened.
4. **The Referer rule used a substring filter.** The rule set `condition.urlFilter` to the image
   hostname; DNR matches that against the whole URL, so a lookalike origin or a hostname embedded in
   a path/query could receive the reader page URL as `Referer` while the rule was active. An
   unparseable URL also produced a `*` catch-all, and a rejected rule aborted the image fetch.
5. **Raw failures reached the UI.** The crop overlay rendered `error.message` verbatim (stacks,
   `Receiving end does not exist`), and the dashboard reported export failures with a blocking
   `alert()`.

## Implementation

1. **Queue admission module** — `src/background/queueAdmission.ts` owns `classifyQueueAdmission`,
   `resolveQueueCapacity`, `runBatchQueue`, and `QUEUE_FULL_REASON`. The background supplies the
   in-flight/stale decision (status plus the same no-progress window `reclaimStaleJobs` uses), so the
   module never re-derives staleness from a fixed duplicate timeout. Message handlers ack rejections
   as errors, and `BATCH_QUEUE_TRANSLATIONS` returns `queuedUrls` + `rejected`; `BatchScanPanel`
   paints only admitted URLs and marks the rest retryable.
2. **Auto-translate module** — `src/content/autoTranslateState.ts` decides from the DOM marker,
   queued set, and pending retry; `createAutoTranslateRetryScheduler` retries only queue-full
   failures (5s/10s/20s), keeps the URL locked through the backoff, and is disposed with the effect.
   `src/shared/translationErrors.ts` is introduced here because the retry policy needs the shared
   queue-full classifier.
3. **Rail freshness** — `invalidateJobThumbnail` drops the cache entry immediately but defers
   `URL.revokeObjectURL` by 2s so a mounted tile can swap. `Studio` bumps a local `refreshToken`
   after save/retranslate and on `IMAGE_TRANSLATED` / `TRANSLATION_ERROR`, and passes it to
   `PageRail` without remounting it.
4. **Referer rule builder** — `src/background/dnrRefererRule.ts` builds a `requestDomains` rule from
   the parsed URL and returns `null` when there is no host; `fetchImageWithReferer` then fetches
   without a rule, and a failed `addRules` also falls back to a plain fetch.
5. **Failure surfaces** — the crop catch and `CAPTURE_TRANSLATION_ERROR` use
   `formatCropTranslationError`; the dashboard uses a dismissible `role="alert"` banner instead of
   `alert()`.
6. **Docs** — [Translation Lifecycle & By-Design Registry](../../development/translation-lifecycle-and-design-registry.md)
   with the five contracts, the audited non-defect table, and the verification map; `docs/README.md`
   and `docs/development/testing.md` point at it.

7. **Terminal broadcast and ack mapping (audit follow-up)** — `toTranslationAck` centralizes the
   handler ack and is unit-tested. The background broadcasts `JOB_STATUS_CHANGED` after its own
   terminal writes (restart reset, stale reclamation, failed response, completed delivery) and
   relays the offscreen pipeline's `JOB_COMPLETED` / `JOB_ERROR` into the same event, deduplicated
   per job. Studio listens only to `JOB_STATUS_CHANGED`. The batch panel shows the per-URL
   rejection reason instead of assuming "queue full", and background crop notifications carry raw
   text so the content script is the only formatter.

8. **Reclaim liveness (audit follow-up)** — `reclaimStaleJobs` treats a current activity heartbeat
   as liveness evidence through the same map the wait uses: the offscreen `JOB_PROGRESS` interval
   once the pipeline runs, and a background interval while the source image is still being fetched.
   Before this, a healthy job older than the 2-minute window was marked error by the next enqueue,
   and `processQueue` then dispatched a second pipeline while the first still ran offscreen.

Not copied from the old patch: the 15-second duplicate window (the current background already owns a
2-minute no-progress rule), a dashboard-wide terminal refresh, and the old `App.tsx` revision
plumbing that now duplicates `libraryRevision`.

## Evidence

- Focused suites: `queueAdmission` (including the handler ack mapping), `queueResilience`,
  `autoTranslateState`, `PageRail`, `thumbnailRenderer`, `dnrRefererRule`, `translationErrors` —
  all green.
- `npm test` on the final branch: **1,721 tests / 151 files, 1,717 passed, 4 failed**. The four
  failures are `cotransDefaultRenderer` (2) and `studioTypeset` (2); a worktree at the base commit
  `03d992e` fails the same four tests (68 passed / 4 failed in those two files), so they predate this
  work.
- `npm run lint`: 0 errors, 54 pre-existing warnings, none in a touched file.
- `npm run build` (`tsc -b` + `vite build`): exit 0.
- `npm run docs:check`: 880 undocumented symbols (baseline 880, delta +0), 0 docstring-shape
  violations.
- Not exercised: a real Chrome tab. Crop overlay, batch panel, rail repaint, DNR fetch, and the
  auto-translate retry path are unit-covered only; a manual pass remains part of review.

## Decision

Queue admission is a return value, not a convention: every caller must be able to distinguish
`queued`, `duplicate`, and `rejected`, and staleness stays owned by the background. Auto mode treats
the DOM's translated marker as authoritative and retries only transient capacity rejections. The
page rail has two refresh channels — `libraryRevision` for project records/membership, `refreshToken`
for page content/status — and a preview cache entry is invalidated before the refresh that should
show it. Referer rules are scoped by `requestDomains`, never by a hostname `urlFilter`. These rules
and the audited non-defects are recorded in the registry so a future audit cites them instead of
re-discovering them.

## Roadblocks

- **The pushed branches could not be rebased in place.** They were built on the unrelated `12f87ef`
  snapshot; rewriting them would need a force push, which this repository forbids. The fixes were
  ported onto `03d992e` as new `*-v2` branches, and the old PRs are superseded rather than updated.
- **A test run must not share the worktree with branch surgery.** The first full-suite run reported
  two phantom suite failures (`dnrRefererRule`, `translationErrors`) because a `git checkout` removed
  those untracked files while Vitest was still collecting. The clean rerun is the number above.
