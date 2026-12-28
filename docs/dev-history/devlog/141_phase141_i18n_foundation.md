# Devlog 141: UI i18n foundation — i18next runtime, en/vi/zh-CN catalogs, Settings language dropdown and manifest locales

- **Date:** 2026-12-28
- **Feature/Task:** KITE-90 i18n foundation on base `39070cc8`, rebased onto `70feb41c` (draft PR against `main`).
- **Status:** Completed on `workflow/20261228-i18n-foundation/i18n-foundation`.

## Objective

Ship the UI internationalization foundation: auto-detect the browser/Chrome UI language with
English fallback, let the user override it from a Settings dropdown, extract every popup UI string
into English, Vietnamese and Simplified Chinese catalogs, localize the manifest through `_locales`,
and add CI gates that fail on catalog drift or new hardcoded popup strings.

## Root causes

1. **No runtime or catalogs.** Every popup component rendered literal English JSX, attributes and
   helper sentences; there was no translator, no language state and no way to switch languages.
2. **Manifest strings were literal English.** `manifest.json` hardcoded `name`, `description` and
   four command descriptions, so Chrome could not localize the extension entry points.
3. **Shared catalogs and helpers were English-only.** `BUBBLE_MODE_CATALOG`, the inpaint/color/OCR
   tier catalogs, `SFX_POLICIES`, `STRUCTURED_OUTPUT_MODES`, floating controls and opacity states
   hold English labels as canonical data; popup rendered them directly. `validateCompatibleBaseUrl`
   returned only English error strings, and helpers (`formatGlossaryImportSummary`,
   `formatStoryContextScopeLabel`, `formatCloudQuota`, `getPlatformShortcuts`) built English
   sentences internally.
4. **No gate.** Nothing prevented a new hardcoded string or a missing translation key from landing.

## Implementation

1. **Runtime and language catalog** — `src/shared/i18n/uiLanguages.ts` is the single source of truth
   (`UI_LANGUAGES`: `en` English, `vi` Tiếng Việt, `zh-CN` 简体中文; `auto` + ids; default `auto`;
   fallback `en`). `normalizeUiLanguage` maps `vi*` → `vi`, every `zh*` → `zh-CN` (Traditional
   `zh-TW`/`zh-HK`/`zh-Hant` included because Simplified is the only Chinese catalog shipped and is
   closer than English), `en*` → `en`, unsupported → `en`. `detectBrowserLanguage` prefers
   `chrome.i18n.getUILanguage()`, then `navigator.language`, then `en`.
   `src/shared/i18n/index.ts` initializes one bundled `i18next` + `react-i18next` instance
   synchronously (`initAsync: false`, `fallbackLng: 'en'`, `interpolation.escapeValue: false`,
   `supportedLngs` from `UI_LANGUAGES`, `react.useSuspense: false`) and exports `useI18n`, `t`,
   `applyUiLanguageSetting`, `getActiveUiLanguage`.
2. **State and Settings control** — `PopupState.uiLanguage` (`UiLanguageSetting`, default `auto`) in
   `src/shared/types.ts`; `normalizePopupState` in `src/background/index.ts` maps missing/invalid
   values to `auto`. `SettingsView.tsx` opens the Engines pane with a Language section: `#ui-language`
   select (Auto + endonyms) and `#ui-language-detected` (`Detected: <endonym>`) while auto.
   `src/popup/index.tsx` applies the setting on load, on storage change and in a `state.uiLanguage`
   effect, and mirrors the resolved code onto `document.documentElement.lang`.
3. **Catalogs** — `src/locales/{en,vi,zh-CN}.json` with 511 leaf keys each in `common`, `popup.*`,
   `settings.*`, `catalog.*` and `fontPicker.*`; plural keys (`_one`/`_other`) in all three;
   `{{name}}` interpolation; `<Trans>` tags (`<cpu>`, `<webgpu>`, `<above>`, `<mono>`, `<strong>`).
4. **Popup extraction** — all popup components, `src/popup/index.tsx` and
   `src/shared/ui/FontPickerDropdown.tsx` use `useI18n`/`t`/`<Trans>`. Shared catalogs stay English
   canonical; popup translates through derived `catalog.*` keys with `defaultValue` fallback and
   `src/popup/services/engineLabels.ts` (engine, tier, bubble mode, download status).
   `formatCloudQuota` accepts `t`; `validateCompatibleBaseUrl` adds `errorCode` (`invalid-url` |
   `insecure-url`). `LanguageSelector.tsx` is untouched (translation languages, not UI language).
5. **Manifest locales** — `manifest.json` sets `default_locale: "en"` and `__MSG_*__` placeholders
   for `name`, `description` and the four command descriptions; `_locales/{en,vi,zh_CN}/messages.json`
   carry the six messages (underscore folder names per Chrome; catalogs keep `zh-CN.json`). CRXJS
   copies `_locales/**/messages.json` into `dist/_locales/` and leaves placeholders in the built
   manifest.
6. **Gates and tests** — `uiLanguages.test.ts` (51), `i18n.test.ts` (8), `i18nCatalogs.test.ts` (8:
   key/placeholder/tag parity, shared catalog coverage, literal `t()`/`<Trans i18nKey>` key
   resolution, manifest locale parity + `__MSG_*__` resolution, AST hardcoded-string scan of
   `src/popup/**/*.tsx` + `FontPickerDropdown.tsx` excluding `LanguageSelector.tsx`). Added cases to
   `SettingsView.test.tsx` (+2), `src/popup/index.test.tsx` (+3), `normalizePopupState.test.ts`
   (+12) and `manifest.test.ts` (+1).
7. **Docs** — new `docs/architecture/i18n.md`; linked from `docs/README.md` and
   `docs/architecture/frontend.md`; this devlog.

## Evidence

**Run 2026-12-28 on `workflow/20261228-i18n-foundation/i18n-foundation` (Node v26.13.1, macOS arm64):**

| Check | Result |
| --- | --- |
| `npm test` | 183 files, 2343 tests passed (85 new tests over the 2258 baseline after rebase onto `70feb41c`) |
| `npm run lint` | 0 errors, 87 warnings (no new warnings in touched files) |
| `npm run build` | exit 0; `dist/_locales/{en,vi,zh_CN}/messages.json` emitted; built manifest keeps `default_locale: "en"` and all `__MSG_*__` placeholders |
| `npm run e2e` / `e2e:check` | 3/3 passed (smoke-load 1.8s, gg-translate 13.9s, settings-matrix 32.5s); 10 registered tests OK |
| `npm run docs:check` / `docs:api` | exit 0; undocumented symbols 862 (baseline 880, delta -18); shape violations 0; legacy `param-tag-missing` 122 on 121 symbols (baseline 122, new 0, removed 1); API HTML generated |
| `npm --prefix worker exec -- tsc --project worker/tsconfig.json --noEmit` | exit 0 |
| `npm run gate:translation` | passed; fresh receipt recorded for fingerprint `6e38fdbc87bf` (37 pipeline files) after rebase onto `70feb41c`, from a 2-repeat WebLLM matrix; `auto-vi-zh` 9/36 vs 2-11 band and `ja-en-ja` 7/52 vs 4-5 band (within the 25% rate floor), all other combos equal or improved |

The unit tests prove catalog parity, locale resolution, synchronous switching, English fallback,
interpolation/plurals, the Settings dropdown, popup language application and the hardcoded-string
gate. The core e2e suite ran in the default English locale and proves the popup, Google Translate
flow and settings matrix still work; it does not screenshot the Vietnamese or Chinese UI.

## Decision

One bundled `i18next` + `react-i18next` instance in `src/shared/i18n/` is the UI translation runtime
for every extension surface (MV3-CSP safe, no `eval`). `uiLanguage` stores `auto` verbatim and
resolves at apply time so later Chrome language changes are picked up; explicit supported languages
win, unsupported locales fall back to English, and Traditional Chinese locales map to `zh-CN` until
a Traditional catalog ships. Shared catalogs stay English canonical and popup derives translated
labels from `catalog.*` keys. Every new popup UI string must be added to all three catalogs; the AST
gate and parity tests enforce it.

## Roadblocks

- **Glossary import summary keys.** The helper called `importSummary.merge` / `.replace` while the
  catalogs defined `imported_*` / `replaced_*`; existing `GlossaryPanel` tests caught the raw keys.
  Fixed by mapping the mode to the catalog prefix in `glossaryPanelHelpers.ts`.
- **Hook `t` inside a mount effect.** `EngineSelectionPanel`'s download listener used the hook `t`
  inside a `[]` effect, adding an `exhaustive-deps` warning; it now uses the shared `t` export.
- **Worker tsconfig has no Chrome types.** `detectBrowserLanguage` read the `chrome` global directly,
  failing the worker typecheck (`TS2304`); it now reads `chrome` off `globalThis` with a local type.
- **`src/shared/types.ts` is in the translation-gate path list.** Adding the UI-only `uiLanguage`
  field invalidated the pipeline fingerprint, so the gate required a fresh 2-repeat WebLLM matrix
  and receipt (`docs/dev-history/receipts/translation-gate/latest.json`).
