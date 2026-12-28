# Devlog 142: UI i18n surfaces — Studio, content script/reader and shared UI in en/vi/zh-CN

- **Date:** 2026-12-28
- **Feature/Task:** KITE-93 i18n Studio + content script/reader + shared UI on base `fd228b95`.
- **Status:** Completed on `workflow/20261228-i18n-surfaces/i18n-surfaces`.

## Objective

Extend the UI i18n foundation from the popup to Studio (`src/studio/**` and host `src/App.tsx`),
the content script and chapter reader (`src/content/**`), and shared UI (`src/shared/ui/**`),
translating every user-facing string to Vietnamese and Simplified Chinese while keeping the English
catalog byte-identical to the existing UI, and widen the AST gates so new hardcoded strings or
missing keys fail CI.

## Root causes

1. **Foundation scope stopped at the popup.** `src/locales/i18nCatalogs.test.ts` walked only
   `src/popup/**/*.tsx` and `FontPickerDropdown.tsx`; Studio, content script/reader and shared UI
   rendered literal English JSX, attributes, toasts, undo descriptions and error sentences.
2. **Engine label helpers lived in the popup and covered names only.** `src/popup/services/engineLabels.ts`
   translated engine names, tier names, bubble modes and download statuses, but Studio also renders
   tier badge tags and `PageInfoSettings` builds labels from raw database ids.
3. **Shared helpers returned English sentences.** `src/shared/translationErrors.ts` exported a
   hardcoded `CROP_RETRY_HINT` and English crop errors; `chapterZip.ts` built status/error strings
   inline; `chapterReaderContextStyles.ts` exported `READER_CONTEXT_PRIVACY_NOTE`; default layer
   names, default project titles and undo descriptions were English literals created at runtime.
4. **No language application outside the popup.** Studio and the content script never read
   `PopupState.uiLanguage`, so switching language in Settings did not reach those surfaces.

## Implementation

1. **Catalogs** — `src/locales/{en,vi,zh-CN}.json` grew from 511 to 1312 leaf keys each: 511
   existing English values unchanged, 801 added under `studio.*` (shell, tools, layers, modals,
   projects, canvas feedback, export/bridge errors, undo descriptions, shortcut key labels),
   `content.*` (translate button, snipper, crop overlay, chapter ZIP, context panel, floating pill,
   model-init labels), `reader.*` (chapter reader controls, counters, badges, toasts) and
   `catalog.*Tiers.*.tag`. Plural keys (`_one`/`_other`) and `<Trans>` tags (`<strong>`) keep parity.
2. **Shared label helpers** — moved `src/popup/services/engineLabels.ts` to
   `src/shared/i18n/engineLabels.ts` (popup imports updated) and added
   `translateInpaintTierTag`, `translateColorTierTag`, `translateOcrTierTag`; `src/shared/translationErrors.ts`
   now translates crop failures through `content.crop.*` instead of exporting `CROP_RETRY_HINT`.
3. **Studio host and shell** — `src/App.tsx` uses `useStoredUiLanguage()`
   (`src/shared/i18n/useStoredUiLanguage.ts`), which loads `STORAGE_KEYS.POPUP_STATE`, listens to
   `chrome.storage.onChanged`, applies the setting and mirrors `documentElement.lang`. `Studio.tsx`
   derives tool labels from `labelKey`, falls back to `studio.shell.defaultJobTitle`, and translates
   toasts, confirm dialogs and undo descriptions.
4. **Studio components** — canvas (`StudioCanvas.tsx`, `CanvasFurniture.ts`), layers
   (`LayersPanel.tsx`), modals (`AddFromLibraryModal`, `AppearanceSettingsModal`,
   `ExportTranscriptModal`, `FindReplaceModal`, `FontManagerModal`, `ShortcutsModal`), projects
   (`LibrarySidebar`, `PageRail`, `ProjectCard`, `ProjectDetailsPane`, `ProjectsDashboard`,
   `ProjectsGrid`) and tools (`Erase`, `Paint`, `Inpaint`, `Ocr`, `Color`, `Warp`, `ImageLayer`,
   `PageInfo`, `StudioEngineSelector`, `Typography`) use `useI18n`/`t`/`<Trans>`.
   `PageInfoSettings` resolvers accept `t` and cover the `downloading` status; `StudioEngineSelector`
   resolves tier name/tag and download status; `formatTimeAgo(timestamp, t)` accepts a translator;
   `createProject` defaults to `t('studio.projects.untitledManga')`; default layer names resolve
   through `t` with `defaultValue`; `chapterZip.ts` uses a `ZipLimitError` sentinel so abort behavior
   stays language-independent; `CanvasFurniture.drawSelectionFurniture` accepts `t` so the skipped
   label repaints on language change.
5. **Content script and reader** — `src/content/index.tsx` calls `applyUiLanguageSetting` inside
   `applyState` and does not touch the host page's `documentElement.lang`; translate button, screen
   snipper, crop overlay and model-initialization labels use `content.*`. `ChapterReaderModal`,
   `ChapterReaderFloatingPill` and `ChapterReaderContextPanel` use `reader.*`/`content.*`; the
   privacy note moved from `chapterReaderContextStyles.ts` into `content.contextPanel.privacyNote`.
6. **Gates** — `src/locales/i18nCatalogs.test.ts` scans `.ts`/`.tsx` files in `src/popup`,
   `src/studio`, `src/content`, `src/shared/ui` and `src/App.tsx` for hardcoded user-facing strings,
   including conditional/logical branches, JSX child expressions and `key` props, with technical
   tokens filtered and canonical `src/studio/layers/catalog.ts` excluded. The key-usage gate checks
   literal and conditional keys, validates dynamic template key families, and covers
   `src/shared/i18n/engineLabels.ts` and `src/shared/translationErrors.ts`.
7. **Tests and docs** — added `src/shared/i18n/i18nSurfaces.test.tsx` (vi/zh rendering, live
   switching, stored-language application); updated `docs/architecture/i18n.md` and
   `docs/architecture/frontend.md`; this devlog.

## Evidence

**Run 2026-12-28 on `workflow/20261228-i18n-surfaces/i18n-surfaces` (Node v22.23.5, macOS arm64):**

| Check | Result |
| --- | --- |
| RED gate (`ae49faf6`) | `npx vitest run src/locales/i18nCatalogs.test.ts` exit 1: 3 failed (missing `catalog.inpaintTiers.none.tag`, 506 hardcoded UI findings, ENOENT `src/shared/i18n/engineLabels.ts`) |
| GREEN gate | `npx vitest run src/locales/i18nCatalogs.test.ts` 9/9 passed; `i18nSurfaces.test.tsx` 3/3 passed |
| `npm test` | 184 files, 2347 tests passed |
| `npm run lint` | 0 errors, 87 warnings (no new warnings in touched files) |
| `npm run build` | exit 0; `dist/_locales/{en,vi,zh_CN}/messages.json` emitted |
| `npm run e2e` | 3/3 passed (smoke-load 42.3s, gg-translate 30.1s, settings-matrix 54.2s; host under heavy load) |
| `npm run docs:check` / `docs:api` | exit 0; undocumented symbols 862 (baseline 880, delta -18); shape violations 0; legacy `param-tag-missing` 122 on 121 symbols (new 0); API HTML generated |
| Translation gate | `scripts/translation-gate.mjs`: no pipeline files changed, nothing to prove |
| Catalog parity | 1312 keys per catalog; 0 changed/removed English values, 801 added; vi/zh-CN missing 0, extra 0 |

**Judge-pr round:** the first independent review rejected the change for untranslated undo
descriptions in `StudioCanvas.tsx`, gesture labels in `ShortcutsModal.tsx`, an English OCR fallback
in `offscreenStudioBridge.ts`, a missing `downloading` status key, a stale skipped-label repaint,
and gate gaps (`.ts` helpers, conditional literals, `key` props, dynamic key families, no vi/zh
rendering tests). All findings were fixed and the checks above were rerun; the follow-up review accepted the change.

## Decision

Every user-facing surface — popup, Studio, content script/reader and shared UI — translates through
the single `src/shared/i18n` runtime and `src/locales/*.json` catalogs. Shared catalogs in
`src/shared/` keep English canonical labels and translate through derived `catalog.*` keys with
`defaultValue` fallback; only technical tokens belong in the gate allowlist; the content script
applies the UI language without overriding the host page's `documentElement.lang`; and English
catalog values stay byte-identical to the previous UI so existing copy and tests remain stable.
