# Devlog 144: KITE-88 On-Demand Font Catalog Expansion and CJK Fit/Paint Priority

## 1. Metadata

- **Date:** 2026-12-28
- **Feature/Task:** KITE-97 (implements the KITE-88 font research)
- **Status:** branch `feat/kite-88-on-demand-fonts`; PR to `main`.

## 2. Objective

Add the KITE-88 Latin and CJK picks to the on-demand catalog without touching bundled presets, and make a selected CJK catalog family measure and paint the same face.

## 3. Root causes

- `fontSpec()` (`src/offscreen/utils/typesetLayout.ts`) prepended `CJK_FONT_STACK` before the selected family whenever `CJK_REGEX` matched. `measureDefaultLayout()` (Auto Balloon) and `renderRegionDefault()` (paint) passed `customCjk=undefined`, so CJK text used the system stack. `wrapTextContour()` (`src/offscreen/utils/contour/layout.ts`) measured the selected family directly, so contour fit and paint disagreed.
- Chrome 160 probe before the fix: Klee One Auto JP 35/3 painted with `"Microsoft YaHei Bold"` first (ink 105.2/0) instead of Klee One (110.14/1.22); ZCOOL KuaiLe Auto ZH 35/3 vs candidate-first 35/2; Nanum Pen Script Auto KO 39/2 vs 42/2.
- The catalog had 12 Latin-only OFL entries and no Apache-2.0 or CJK support.

## 4. Implementation

1. `src/shared/fontCatalog.ts`: 56 entries (12 existing + 41 Latin + 3 CJK), `license: 'OFL' | 'Apache-2.0'`, `script: 'latin' | 'cjk'`, `isCjkCatalogFamily()`. Latin entries are gstatic woff2 400-weight latin subsets; CJK entries pin full TTFs from `google/fonts` commit `d50d12f162efc7bde4ce60f64b03949c56c9f317`. Excluded flagged candidates (Grandstander `lh<1`, Delius `os2`, Anton `fbox>1.5`) and the report's Avoid/flag list.
2. `src/offscreen/utils/typesetLayout.ts`: `fontSpec()` places a selected CJK catalog family before `CJK_FONT_STACK` for CJK text; non-CJK families and Latin text keep their previous ordering.
3. `src/offscreen/utils/contour/layout.ts`: `wrapTextContour()` appends `CJK_FONT_STACK` after a CJK catalog family so fit and paint stacks match.
4. Tests: catalog metadata/collisions/CSS shorthand/CJK helper, library download/list, picker size/license/download, CJK fit/paint consistency. RED commit `b8ec2ad3` failed 5 new tests; GREEN passes 113 in the two typesetting suites.
5. Docs: `docs/architecture/font-library.md`, `THIRD_PARTY_NOTICES.md` (OFL/Apache attribution + OFL 1.1 text), `docs/decisions/ADR-017-on-demand-font-catalog-expansion-and-cjk-priority.md`.

## 5. Evidence

- **Served bytes:** 44/44 pinned URLs returned HTTP 200 with matching SHA-256 and byte length; `Access-Control-Allow-Origin: *` on gstatic and `raw.githubusercontent.com`. Local KITE-88 probe files matched the same hashes.
- **Chrome 160 re-measurement of served bytes:** all 44 entries' `autoLong180` and `contourLongFill` matched KITE-88 (delta 0); paint overlap/ink delta 0. CJK real path matched candidate-first fits and own-face paint: Klee One Auto JP 35/3, ink 110.14/1.22, contour 23.65/3, ink 75.85/0; ZCOOL KuaiLe Auto ZH 35/2, contour 26.16/3; Nanum Pen Script Auto KO 42/2, contour 29.35/3. Real `renderRegionDefault` paint fonts started with the selected family for all 44 entries.
- **Synthetic bold:** the catalog registers only the 400 face, so bold is browser-synthesized for every entry. Single-weight fonts matched KITE-88's synthetic-bold numbers; real-bold upstream fonts differ from KITE-88's 700-file measurements (e.g. Nunito autoBold 18/5 vs 17/5), so real-bold fidelity is not claimed.
- **Extension path (Puppeteer, built `dist/`):** picker showed `12 KB · OFL` for Comic Relief and `1479 KB · OFL` for ZCOOL KuaiLe; download persisted exact pinned bytes/SHA-256 to IndexedDB `fonts`; popup `document.fonts` loaded both faces; the offscreen bake document registered both persisted faces at boot (`document.fonts.check` true) and measured Comic Relief Latin 1011.13px vs sans-serif 983.94px and ZCOOL KuaiLe CJK 920px vs system 1000px.
- **Gates:** `npm test` 180 files / 4201 tests passed; `npm run lint` 0 errors (93 warnings); `npm run build` passed; `npm run docs:check` passed (784 undocumented vs baseline 880, delta -96; 0 shape violations); `npm run docs:api` generated; `npm run e2e` 3/3 passed; `npm run gate:translation` reported no pipeline files changed.

## 6. Decision

Pin the exact measured file per entry; a hash identifies bytes, not layout quality. CJK catalog families lead `fontSpec()`/`wrapTextContour()` for CJK text so fit and paint use the same face. Keep the single-URL latin-only schema and single 400 face; document Vietnamese and synthetic-bold limits instead of claiming coverage.
