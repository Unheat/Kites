# Devlog 171: Baked history pages, reader batch spinner, queued restart recovery, one-time deep link and history ZIP export

- **Date:** 2026-12-31
- **Feature/Task:** KITE-163 — audit 2026-12-31 fixes for the content script, background worker, App shell and history export (KITE-155 #1, #2, #5, #8; KITE-156 #2).
- **Status:** Completed on a PR against `main` (`915b9a98`).

## Objective

Reader history and history ZIP exports must show the translated page the user saw (not the erased inpaint plate), the reader's "Translate all" spinner must clear when a batch page fails, orphaned queued jobs must not survive a restart as permanent capacity/duplicate blockers, the dashboard `?jobId=` deep link must apply once, and History Export ZIP must resolve popup-owned history pages into readable content URLs.

## Root causes

1. `GET_JOB_IMAGE` in `src/background/index.ts` chose `translatedImageBlob || rawImageBlob`. `translatedImageBlob` is the clean inpainted plate (text removed, no lettering); the delivered page is `bakedImageBlob` (`src/db.ts`, `PipelinePersistence.ts`). `BatchScanPanel` history items also built their thumbnail/translated URL from `translatedImageBlob`.
2. The content `IMAGE_TRANSLATED`/`TRANSLATION_ERROR` handler in `src/content/index.tsx` set the failed chapter page to `status: 'error'` and returned without the all-terminal `setIsTranslatingChapter(false)` check that the success and limit branches run. `handleTranslateChapter` also ignored the per-URL `rejected` list returned by `BATCH_QUEUE_TRANSLATIONS`.
3. `resetOrphanedInFlightJobs` only failed `processing`/`downloading` rows; `queued` rows survived browser restart and extension reload forever, occupying capacity. `queueTranslation`'s duplicate and capacity-rejection branches returned without kicking `processQueue()`, so an orphaned queued row made same-URL requests a permanent silent duplicate and rejected new work forever.
4. `App.tsx` `loadJobs` re-read `?jobId=` from `window.location.search` on every reload and re-applied it, overriding the user's selected page after job events, uploads and deletes.
5. `BatchScanPanel.handleExportZipForSelected` dropped `jobId` and passed popup-owned `blob:chrome-extension:` URLs to the content exporter. Content `readImage` cannot fetch those URLs (different origin, revoked when the popup closes), so history pages failed while the reader path already resolved them through `GET_JOB_IMAGE`.

## Implementation

1. `src/background/index.ts`: `GET_JOB_IMAGE` serves `bakedImageBlob || translatedImageBlob || rawImageBlob` (plate/raw only for rows that predate baking). `src/popup/components/BatchScanPanel.tsx`: history item URLs use `bakedImageBlob || translatedImageBlob`.
2. `src/content/index.tsx`: the error branch runs the all-terminal `setIsTranslatingChapter(false)` check; `handleTranslateChapter` marks per-URL `rejected` pages `error` and clears the spinner when every page is translated or errored.
3. `src/background/index.ts`: `resetOrphanedInFlightJobs({ includeQueued })` fails `queued` rows with the existing interrupted copy/notification/announcement. `onStartup` (browser restart) and `onInstalled` (extension reload/update) pass `includeQueued: true`; the top-level worker boot keeps the default so a queued Studio upload row inserted before the wake message is not failed. Duplicate and rejection admission paths kick `processQueue()` so any remaining queued row without an active owner drains.
4. `src/App.tsx`: a ref consumes `?jobId=` on the first non-empty `loadJobs`; later reloads only fall back when `activeJobId` is null.
5. `src/content/chapterZip.ts`: `ChapterImageRecord.jobId` is optional; `createChapterExporter` accepts `resolveJobImage`, caches one resolution per job id, and resolves records whose `translatedUrl` is missing or `blob:chrome-extension:` before `readImage` (the non-history path stays synchronous). `src/content/index.tsx` shares `resolveHistoryPageUrl` (`GET_JOB_IMAGE` → `createSafeBlobUrlFromData`) for reader open and export; reader and `BatchScanPanel` export records carry `jobId`.
6. Docs updated: `docs/architecture/content-script-and-media.md`, `docs/architecture/frontend.md`, `docs/development/translation-lifecycle-and-design-registry.md`. The existing BatchScanPanel history-revoke test uses bounded polling instead of fixed 20 ms sleeps (assertions unchanged) because fixed sleeps flaked on the loaded shared device.

## Rejected alternative

Failing `queued` rows in the unconditional top-level service-worker boot reset was rejected: the dashboard inserts a queued Studio upload row before sending `ENQUEUE_STUDIO_JOB`, which wakes an idle worker, so a boot-time queued reset would race and fail fresh uploads. Restart recovery is tied to the `onStartup`/`onInstalled` events instead; worker crashes still drain on the next admission kick.

## Evidence

- RED before the fixes (base `915b9a98`, reproducer commit `fb79a997`): `npx vitest run` on the six touched suites failed with the exact symptoms — `jobImageHandler.test.ts` 1 failed (`'PLATE'` vs `'BAKED'`), `queueResilience.test.ts` 3 failed (queued reset stays `queued`, capacity rejected, rejected path no drain) plus the isolated duplicate test 1 failed (`'queued'` vs `'completed'`), `readingIntegration.test.tsx` 2 failed (`Translating 0/3` stayed visible), `App.deepLink.test.tsx` 1 failed (selection reverted to 1), `chapterZip.test.ts` 3 failed (phase `error`, resolver uncalled), `BatchScanPanel.test.tsx` 1 failed (`'plate'` vs `'baked-page'`).
- GREEN targeted after the fixes: the same six suites -> 6 files / 172 tests passed.
- Full suite: `npm test` -> 193 files / 4470 tests passed, 1 file (`src/studio/Studio.persistence.test.tsx`, untouched) had 2 timing failures under parallel lane load; rerunning that file alone passed 18/18.
- Gates: `npm run lint` -> 0 errors (94 pre-existing warnings); `npm run docs:check` -> exit 0 (798 undocumented, 0 shape violations); `npm run docs:api` -> exit 0; `npm run build` -> exit 0; `npm run e2e:check` -> exit 0; `npm run e2e` -> 3/3 passed (`smoke-load`, `gg-translate`, `settings-matrix`).
- Unit tests prove the blob choice, startup recovery, queue drain, spinner reset, one-time deep link and history export resolution; no browser screenshot was captured for these fixes.

## Decision

`GET_JOB_IMAGE` and history thumbnails serve the baked delivered page, never the clean plate. Popup-owned history URLs are transport hints only: content resolves them by `jobId` through `GET_JOB_IMAGE`. Queued jobs are orphaned only by a genuine browser restart or extension reload/update, so those events fail them; worker wakes preserve queued rows, and duplicate/rejection admissions always kick the queue so no queued row can block capacity or hang silently. `?jobId=` is a one-time entry deep link.
