# Devlog 136: Reader resume — remember the last page read

- **Date:** 2026-12-27
- **Feature/Task:** KITE-69 (KITE-67 audit item #13): persist and restore the chapter reader's last read page per canonical chapter scope.
- **Status:** Completed on `workflow/20261228-reader-resume/reader-resume`.

## Objective

Reopening the distraction-free chapter reader on a chapter should land on the page the reader last viewed, survive a changed page count without pointing past the end, and keep the stored progress bounded.

## Root causes

1. **Page position lived only in React state.** `ChapterReaderModal` held `currentIndex` and `activeScrollPage` in component state (`src/content/ChapterReaderModal.tsx`), so closing the modal discarded the position and reopening always started at page 1.
2. **Canonical chapter scope had no production caller.** `getChapterScopeId` (`src/shared/siteRules.ts`) normalized paginated gallery and page-suffixed URLs, but only tests called it; there was no storage key or schema for reader progress.
3. **View-mode switches could desynchronize the two position states.** Webtoon scroll tracked `activeScrollPage` while single/double modes tracked `currentIndex`; switching modes left the other state stale, which would have saved the wrong page.

## Implementation

1. **Storage key and helper** — `src/shared/constants.ts` adds `STORAGE_KEYS.READER_PROGRESS` (`kites_reader_progress`). `src/shared/readerProgress.ts` defines `ReaderProgressEntry { scopeId, pageIndex, updatedAt }`, a map keyed by canonical scope id, boundary normalization (`normalizeReaderProgress`), pruning (`pruneReaderProgress`: drop entries older than 30 days, keep the newest 50), clamping (`clampReaderPageIndex`, `getReaderProgressPageIndex`), and storage wrappers (`loadReaderProgress`, `saveReaderProgress`) that log and degrade gracefully on storage failure.
2. **Modal restore and save** — `ChapterReaderModal` accepts an optional `scopeId` prop and defaults to `getChapterScopeId(window.location.href)`. On open, once pages exist, it loads progress, clamps the saved zero-based index to `pages.length - 1`, sets `currentIndex`/`activeScrollPage`, and scrolls the webtoon viewport to the matching `[data-reader-page]` element. Page changes persist after a 400 ms debounce; closing flushes immediately. Saves are skipped until restore settles, when the chapter has no pages, or when the scope id is empty.
3. **Mode-switch sync** — switching to webtoon copies `currentIndex` into `activeScrollPage` and scrolls to that page; switching from webtoon copies `activeScrollPage - 1` into `currentIndex`, so the saved page stays coherent across modes.
4. **Tests** — `src/shared/readerProgress.test.ts` covers normalization, pruning boundaries, clamping, storage merge/prune, empty scope, corrupt payloads, and read/write failure degradation. `src/content/ChapterReaderModal.test.tsx` adds restore+scroll, clamp, close save, page-change save, scroll save, and no-pages negative tests.
5. **Docs** — `docs/architecture/content-script-and-media.md` (reader resume section and mermaid edge), `docs/architecture/overview.md`, `docs/development/known-limitations.md` (scope-id limits), and this devlog.

## Evidence

**Before/after (2026-12-27, base ac3b6cc9, lane branch `workflow/20261228-reader-resume/reader-resume`):**

| Check | Before | After |
| --- | --- | --- |
| `npx vitest run src/shared/readerProgress.test.ts src/content/ChapterReaderModal.test.tsx` | RED at 1bf009df: 2 files failed (missing `./readerProgress` module; 5 new modal tests failed, 7 existing passed) | 2 files, 37 tests passed |
| `npm test` | — | 158 files, 1874 tests passed |
| `npm run lint` | — | 0 errors, 80 warnings (no warnings in touched files) |
| `npm run build` | — | exit 0 |
| `npm run e2e` | — | 3/3 core passed (smoke-load 1.5s, gg-translate 14.1s, settings-matrix 36.1s) |
| `npm run docs:check` | — | exit 0; undocumented symbols 860 (baseline 880, delta -20); docstring shape violations 0 |

**Decision:** store one progress entry per canonical chapter scope under a single `chrome.storage.local` key, bounded to the newest 50 chapters and 30 days, and key it with `getChapterScopeId(window.location.href)` as the brief specified. Do not redesign `getChapterScopeId` here: hash-paginated readers share one scope and `/chapter/1/2` paths are not normalized; per-site URL rules remain a separate later item. Only the page index is persisted; view mode, width, direction, and original/translated toggle stay session state.

**Roadblocks:** none. The modal keeps the existing component-level `scopeId` fallback so `src/content/index.tsx` needs no change; custom reader pages opened from the Batch Scan hub are keyed by the active tab URL, recorded in `docs/development/known-limitations.md`.
