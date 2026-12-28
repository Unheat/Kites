# Devlog 135: Studio folder upload

- **Date:** 2026-12-27
- **Feature/Task:** Add whole-folder upload to Studio (KITE-70; KITE-67 audit item #14, folder-upload half).
- **Status:** Completed on `workflow/20261228-folder-upload/folder-upload`.

## Objective

A user must be able to pick a chapter folder once and have its supported images queued in natural path order with the folder-relative path preserved, while the existing multi-file upload keeps its selection order and behavior.

## Root causes

1. **No directory picker** — Studio only exposed `<input type="file" multiple>` in `src/studio/tools/ImageLayerSettings.tsx` and the hidden `fileInputRef` input in `src/App.tsx`; neither used `webkitdirectory`, so a folder could only be added by selecting its files manually.
2. **Selection order was the only order** — `uploadStudioPagesBatch` (`src/shared/studioUpload.ts`) assigned `projectOrder = baseOrder + i` in input order and stored `srcUrl: file.name`. A browser directory picker returns files in an unspecified order, so passing its `FileList` straight through would scramble page order and lose the folder structure.
3. **No folder filtering** — a directory selection includes non-image files (`.txt`, `.DS_Store`, SVG/GIF covers); the batch validator throws on the first unsupported file before persisting anything, so unfiltered folder input would fail the whole upload.

## Implementation

1. **Folder selection helper** — `src/shared/studioUpload.ts` adds `getUploadDisplayName(file)` (`webkitRelativePath || name`), `compareNaturalPaths(a, b)` (numeric segments compare by value, text case-insensitively, raw path tie-break), and `collectFolderUploadFiles(files)` which filters with `isSupportedStudioImage` and returns `{ files, skippedCount }` sorted by natural relative path.
2. **Relative path preserved** — `uploadSinglePage` stores `srcUrl: getUploadDisplayName(file)`; `uploadStudioPagesBatch` uses the same label for progress `currentFileName`, unsupported-format errors, and partial-failure messages. Normal multi-file selections have an empty `webkitRelativePath`, so their labels and order are unchanged.
3. **Folder pickers** — `ImageLayerSettings` adds an "Upload & translate folder" `<input type="file" webkitdirectory="">` beside the existing multi-file input; `App.tsx` adds a hidden folder input plus "Upload Folder" buttons in the library drawer and empty state. Both handlers call `collectFolderUploadFiles`, report "No supported images found in the selected folder." when nothing supported remains, and pass the ordered files to the existing `uploadStudioPagesBatch` path.
4. **Error plumbing** — `StudioProps` and `ImageLayerSettingsProps` gain `onUploadError`, wired from `App.tsx` to `setUploadError`, so an empty folder selection shows the existing alert banner.
5. **Large folders** — the existing sequential loop persists and queues one page at a time with per-page progress and `BatchUploadError` partial-failure reporting; folder selection passes lazy `File` references rather than file contents, so memory stays bounded.
6. **Tests** — `src/shared/studioUpload.test.ts` covers natural ordering (numeric, nested, case, zero-padding), filtering/skipped count, empty selection, fallback to file name, and relative-path `srcUrl`/progress/`projectOrder`; `src/studio/tools/ImageLayerSettings.test.tsx` covers both inputs, folder ordering, empty-folder error, unchanged multi-file order, and disabled state.

## Evidence

**Before/after (2026-12-27, base `ac3b6cc9`):**

| Check | Before (RED `05a1a865`) | After |
| --- | --- | --- |
| `npx vitest run src/shared/studioUpload.test.ts src/studio/tools/ImageLayerSettings.test.tsx` | 18 failed, 27 passed (45) | 45 passed (2 files) |
| `npm test` | — | 158 files, 1862 tests passed (24.43s) |
| `npm run lint` | — | 0 errors, 80 warnings (pre-existing; touched files add none) |
| `npm run build` | — | exit 0 |
| `npm run docs:check` | — | undocumented 860 (baseline 880, delta -20); shape violations 0; legacy param-tag-missing 122 symbols (new 0) |
| `npm run e2e` | — | 3/3 passed, 0 skipped (smoke-load 1.9s, gg-translate 13.8s, settings-matrix 32.7s) |
| `npm run e2e:check` | — | OK — 9 registered tests follow the e2e convention |

**Decision:** folder upload is a Studio-side selection concern, not a new upload pipeline. `collectFolderUploadFiles` owns filtering and natural ordering in `src/shared/studioUpload.ts`; the existing sequential `uploadStudioPagesBatch` remains the single persistence/queue path, and `srcUrl` carries the folder-relative path so page labels and `projectOrder` match the folder. Bulk renumber and drag-and-drop reorder stay out of scope.

**Roadblocks:** none. `webkitdirectory` is Chromium-only, which matches the extension's Chrome target; non-image files are skipped rather than failing the batch.
