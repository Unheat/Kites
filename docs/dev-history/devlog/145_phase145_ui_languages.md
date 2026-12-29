# Devlog 145: UI languages — Japanese, Korean, Spanish, Brazilian Portuguese, Indonesian

- **Date:** 2026-12-28
- **Feature/Task:** KITE-101 on base `7bbdc326`, rebased onto `a99e6c82` (PR against `main`).
- **Status:** Completed on a PR against `main`.

## Objective

Ship five additional UI languages — Japanese (`ja`), Korean (`ko`), Spanish (`es`), Brazilian
Portuguese (`pt-BR`) and Indonesian (`id`) — with full catalog parity, manifest `_locales`,
browser-locale normalization and tests, without touching translation engines or the existing
`en`/`vi`/`zh-CN` catalog values.

## Root causes

1. **Catalog list closed at three languages.** `UI_LANGUAGES` in `src/shared/i18n/uiLanguages.ts`
   listed only `en`, `vi`, `zh-CN`; `RESOURCES` in `src/shared/i18n/index.ts` bundled only those
   three catalogs, and `src/locales/` had no other files.
2. **Locale fallback swallowed the new locales.** `normalizeUiLanguage` mapped `ja*`, `ko*`, `es*`,
   `pt*`, `id*` and legacy `in*` to `en`, so a browser in any of those languages opened the popup
   in English.
3. **Manifest strings had no folders.** `_locales/` shipped only `en`, `vi`, `zh_CN`; Chrome could
   not localize the extension name, description or command labels for the new languages.
4. **320px Settings row overlap.** `SettingsRow` (`src/popup/components/SettingsSection.tsx`) kept
   label and control on one line; the new long endonyms (`Português (Brasil)`, `Bahasa Indonesia`)
   widened the `#ui-language` select until the label column shrank below its longest word and the
   select overlapped the label text in `es` and `pt-BR`.

## Implementation

1. **Language catalog** — `src/shared/i18n/uiLanguages.ts` adds `ja` 日本語, `ko` 한국어, `es`
   Español, `pt-BR` Português (Brasil) and `id` Bahasa Indonesia after the existing `en`, `vi`,
   `zh-CN` order. `normalizeUiLanguage` maps `ja*`→`ja`, `ko*`→`ko`, `es*`→`es`, `pt*`→`pt-BR`
   (the translation target code `pt` in `LanguageRegistry` stays separate), `id*` and legacy
   `in*`→`id`; unknown locales still fall back to `en`.
2. **Runtime registration** — `src/shared/i18n/index.ts` imports the five catalogs and registers
   them in `RESOURCES`; `supportedLngs` derives from `UI_LANGUAGES`.
3. **Catalogs** — `src/locales/{ja,ko,es,pt-BR,id}.json` each carry 1323 leaf keys in `en.json`
   order with placeholder and `<Trans>` tag parity, including the story-context keys added in
   `aafd79fe` and the nine `studio.layout.*` keys added in `a99e6c82` (PR #155). Plural keys keep
   both `_one` and `_other` forms (Spanish and Portuguese use distinct
   forms; Japanese, Korean and Indonesian repeat the single form). Authored in
   `.workflow/i18n-parts/<lang>/01..06` and assembled by `.workflow/assemble-catalogs.mjs`
   (gitignored scratch), which fails on missing/extra keys or placeholder/tag drift.
4. **Manifest locales** — `_locales/{ja,ko,es,pt_BR,id}/messages.json` mirror the six keys in
   `_locales/en/messages.json`; folder names use underscores (`pt_BR`) while catalogs use BCP 47
   (`pt-BR`).
5. **Settings row wrap** — `SettingsRow` adds `flex-wrap` so the control moves to the next line
   when label and control cannot fit side by side at 320px. The language row now shows the label
   above the select in every language; the Spanish/Portuguese history row also wraps its select
   instead of squeezing the label.
6. **Tests** — `uiLanguages.test.ts` (order, labels, settings, normalization incl. `pt-PT`→`pt-BR`,
   `in`→`id`, rejection of `pt`/`ja-JP`/`in` as stored settings), `i18nCatalogs.test.ts` (catalog
   map, core strings, manifest folder parity), `i18n.test.ts` (switching, auto mapping, plurals),
   `i18nSurfaces.test.tsx` (Studio shortcuts and reader pill in each new language),
   `normalizePopupState.test.ts`, `SettingsView.test.tsx` (dropdown order and new-language
   rendering) and `popup/index.test.tsx` (auto `pt-PT`→`pt-BR`, `es-MX`→`es`).
7. **Docs** — `docs/architecture/i18n.md` (language table, normalization rules, catalog/manifest
   lists, gates), `docs/architecture/frontend.md` (UI language sentence), `docs/fullplan.md`
   (Phase 145).

## Evidence

- RED baseline `8820593d` (pre-rebase `c69bd47d`): targeted 7-file run → 7 files failed, 51 tests
  failed, 210 passed.
- GREEN targeted: same 7 files → 7 passed, 282 tests passed.
- `npm test`: 182 files, 4312 tests passed.
- `npm run lint`: 0 errors, 93 warnings.
- `npm run build`: exit 0.
- `npm run docs:check`: undocumented 794 (baseline 880, delta -86); shape violations 0; legacy
  param-tag-missing 118 on 117 symbols (new 0, removed 5).
- `npm run docs:api`: exit 0.
- `npm run e2e:check`: OK — 10 registered tests follow the e2e convention.
- `npm run e2e`: 3/3 passed (smoke-load 2.8s, gg-translate 14.0s, settings-matrix 32.9s).
- Renders: 22 PNGs at 320px in `~/.capy/artifacts/captain-kites/renders/KITE-101/` —
  `language-dropdown-{light,dark}.png` (all nine options), `settings-{ja,ko,es,pt-BR,id}-{light,dark}.png`
  and `home-{ja,ko,es,pt-BR,id}-{light,dark}.png`; all inspected. The first render pass exposed the
  label/select overlap in `es`/`pt-BR`; after the `SettingsRow` wrap fix the label sits above the
  select and no text is clipped in either theme.

## Decision

UI language codes are BCP 47 (`pt-BR`, `zh-CN`) while Chrome manifest folders use underscores
(`pt_BR`, `zh_CN`); every Portuguese browser locale maps to the Brazilian catalog, and the
translation target code `pt` stays a separate namespace. New UI languages ship as full catalogs
with exact key/placeholder/tag parity plus manifest folders, and `SettingsRow` wraps its control at
320px instead of letting a wide select overlap the label.
