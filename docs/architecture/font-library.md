# Font Selection, Library Storage, and Canvas Readiness

Reviewed 2026-12-28 through `7bbdc326` plus the KITE-97 catalog expansion. See [ADR-009](../decisions/ADR-009-on-demand-font-catalog-and-koharu-2d-contour-invariants.md) and [ADR-017](../decisions/ADR-017-on-demand-font-catalog-expansion-and-cjk-priority.md) for rationale, and [Devlog 079](../dev-history/devlog/079_phase79_on_demand_font_catalog_and_picker.md) / [Devlog 144](../dev-history/devlog/144_phase144_on_demand_font_catalog_kite88.md) for implementation history.

## 1. Sources and identifiers

`src/shared/renderFontPresets.ts` owns the preset registry and identifiers. Presets include Standard, Wild Words, Anime Ace, Comic Hand, Serif, and Monospace. The default remains `standard`. `resolveRenderFontFamily()` converts preset identifiers into CSS family stacks. Library selections use `font:<family>`; those names are sanitized before interpolation. Identifier types are currently extensible strings, not an exhaustive compile-time list of catalog fonts.

`src/shared/fontCatalog.ts` owns **56 downloadable on-demand entries**: 41 Latin-subset faces added from the KITE-88 research plus the original 12, and 3 CJK full-TTF faces. Each entry records `id`, `family`, `label`, `category` (`dialogue` | `handwriting` | `display`), `license` (`OFL` for SIL OFL 1.1, or `Apache-2.0`), `script` (`latin` | `cjk`), versioned URL, byte count, and pinned SHA-256.

- **Latin (41 new + 12 existing):** gstatic woff2 400-weight latin subsets. The 7 KITE-88 top picks are Comic Relief, Balsamiq Sans, Patrick Hand, Pangolin, Nunito, Fredoka, and Chewy. The 34 alternates are Itim, Mali, Varela Round, Quicksand, Sniglet, Amatic SC, Handlee, Covered By Your Grace, Neucha, Lilita One, Titan One, Passion One, Righteous, Gabarito, Caprasimo, Special Elite, Creepster, Metal Mania, Pirata One, Londrina Solid, Pixelify Sans, VT323, Share Tech Mono, Orbitron, Audiowide, Oxanium, Tektur, Goldman, Unica One, Staatliches, Bebas Neue, Oswald, Archivo Black, and Comfortaa. KITE-88 flagged candidates are excluded: Grandstander (`lh<1`), Delius (`os2`), Anton (`fbox>1.5`), and the report's Avoid/flag list (Gloria Hallelujah, Shadows Into Light, Annie Use Your Telescope, Eater, Sriracha, Rammetto One, Bowlby One, Knewave, Press Start 2P, Chango, Bungee, Playpen Sans).
- **CJK (3):** Klee One (Japanese), ZCOOL KuaiLe (Simplified Chinese), and Nanum Pen Script (Korean). Google Fonts serves CJK as 93–124 `unicode-range` slices, so these entries pin the full TTF from `google/fonts` commit `d50d12f162efc7bde4ce60f64b03949c56c9f317` (1.44–8.32 MiB) instead of a single gstatic woff2. The picker shows the real byte size before download.
- **Licenses:** 54 entries are OFL-1.1 (`license: 'OFL'`): the 12 pre-existing entries plus 42 of the new entries. Chewy and Special Elite are Apache-2.0 (`license: 'Apache-2.0'`). Copyright notices and pinned license URLs for the 44 new entries are in [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md); the 12 pre-existing entries were added before this expansion and are not yet listed there. Nanum Pen Script carries OFL Reserved Font Names (`Nanum`, `NanumPen`, and related names); the catalog downloads the unmodified file and does not subset or rename it.

This is a curated Kites catalog, not a mirror of Koharu's font collection. Koharu's inspected `fonts.rs` resolves a pinned `mayocream/fonts` dataset index and also supports system/fallback discovery. Matching its download architecture does not mean matching every font file, license, shaping result, or layout.

## 2. Bundled presets

`src/index.css` declares local assets for CC Wild Words aliases (`CC Wild Words`, `CCWildWords`, `WildWords`, `Kites Comic`), Anime Ace, the legacy MTO families, and Patrick Hand SC. Reference CC Wild Words and Anime Ace binaries were copied into `public/fonts/` in `cf6dadf`; Patrick Hand SC was bundled in `a5e7f9b`. The KITE-88 catalog expansion did **not** add or change bundled presets, `public/fonts/`, or `src/index.css`.

The Wild Words preset now prioritizes bundled aliases rather than depending on an installed local face or an MTO substitution. This makes the intended resource available, but syntax and load readiness still matter. `font-display: block` is not an awaited canvas-readiness API.

**Distribution boundary:** asset provenance is not a redistribution license. The catalog's OFL/Apache policy and checksum verification do not establish licensing for bundled reference binaries. Confirm redistribution terms before publishing a package. Noncommercial use does not automatically waive font licensing.

## 3. IndexedDB and registration

Dexie schema version 6 adds `fonts: 'id, family'` without deleting existing stores. `FontRecord` holds `id`, `family`, `label`, source (`catalog` or `import`), raw `ArrayBuffer`, and `addedAt`. Selection remains in popup state or text-object metadata; font bytes reside in IndexedDB.

`downloadCatalogFont()` fetches the pinned URL, checks HTTP status and SHA-256, writes the record, then calls `registerFontFace()`. A hash verifies downloaded bytes against the catalog; it is not a visual quality, glyph coverage, or typesetting safety certificate. Both gstatic and the pinned `raw.githubusercontent.com` CJK URLs serve `Access-Control-Allow-Origin: *`; the extension also holds `<all_urls>` host permission.

`importFontFile()` derives a family from the filename and requires `new FontFace(family, data).load()` to succeed before persistence. This is browser font-decoding validation, not a full font-security audit or a guarantee that all scripts fit. Filename-derived family collisions remain possible.

Registration is document-local. `registerFontFace()` loads the face, adds it to `document.fonts`, and remembers the family and `FontFace` in per-document collections. Re-registering the same family is skipped. `deleteFont()` removes the persisted record, calls `document.fonts.delete(face)` for the registered face, and clears both collections so the family can register again. `ensureFontsRegistered()` reads stored fonts once through a cached promise; subsequent calls do not automatically rescan new records. Existing open documents are not guaranteed to see a font imported by another document until registration/reload occurs. The offscreen bake document calls `ensureFontsRegistered()` at boot (`src/offscreen/index.ts`).

## 4. Shared picker

`src/shared/ui/FontPickerDropdown.tsx` supplies popup and Studio choices from the same preset/catalog/library data. It supports search, catalog download, installed-face selection, and custom file import. Catalog rows show `sizeBytes` (rounded to KB) and the license label (`OFL` or `Apache-2.0`), so CJK entries display their real 1.4–8.3 MiB download size.

The initial implementation mutated a MiniSearch index while asynchronous library hydration changed items. Duplicate keys threw and blanked the popup subtree. `4368dbd` rebuilds the search index in `useMemo` for changed items and wraps the picker in an error boundary. The regression fixes search-index ownership; it does not test every font's geometry.

## 5. Measurement contract

```mermaid
flowchart LR
  Selection[Preset ID or font family selection] --> Resolve[Resolve CSS stack]
  Catalog[Catalog download] --> Hash[Verify SHA-256]
  Import[Local file import] --> Decode[FontFace load check]
  Hash --> DB[IndexedDB fonts]
  Decode --> DB
  DB --> Register[Register in this document]
  Resolve --> Preload[Explicit pipeline face load]
  Register --> Preload
  Preload --> Measure[Canvas font setter and measureText]
  Measure --> Fit[Layout size and positionedLines]
  Fit --> Paint[Canvas stroke then fill]
```

Preserve valid family stacks: `16px "CC Wild Words", sans-serif` is valid; `16px ""CC Wild Words", sans-serif"` is not. An invalid assignment retains the previous canvas font, potentially from an earlier block. A syntactically valid but unavailable family can still fall back. Always distinguish the two failures.

**CJK catalog family priority.** `fontSpec()` normally prepends `CJK_FONT_STACK` before the selected family when `CJK_REGEX` matches, so CJK text uses the system CJK stack for non-CJK selections. When the selected family is a CJK catalog entry (`isCjkCatalogFamily()`), `fontSpec()` instead places the selected family first and keeps `CJK_FONT_STACK` as fallback. `wrapTextContour()` shares `fontSpec()`'s resolved stack (generic keywords unquoted, comma stacks preserved, same CJK ordering for the actual text), so Auto Balloon fit (`fitFontSizeWithLines`), contour fit (`wrapTextContour`), and paint (`renderRegionDefault`) measure and paint the same face for CJK and Latin text. Studio simple-mode wrapping and caption fitting call `resolveFontFamilyStack()` directly, so their probes use the same stack instead of quoting generic keywords. Before this fix, `measureDefaultLayout()`/`renderRegionDefault()` passed `customCjk=undefined`, so CJK text was measured and painted with the system stack while the contour solver measured the selected family; KITE-88 measured the resulting mismatch (Klee One Auto JP 35/3, painter ink 105.2/0 vs own 110.1/1.2; contour 78.1 vs 75.9).

The live pipeline preloads individual non-generic families and awaits `document.fonts.ready`. Individual failures are currently swallowed; the preload loop does not prove the chosen face loaded. Studio registers library faces asynchronously at boot, while synchronous reflow may occur separately. The standalone Studio OCR service still hardcodes a comic-family stack for initial precomputation instead of consuming the popup-selected font. These are remaining readiness/integration limits.

## 6. Catalog content limits

- **Vietnamese:** every Latin catalog entry is a `latin`-subset file with 0/13 Vietnamese probe characters; `latin-ext` alone covers only 17/21 extended-Latin probe characters and misses tone-marked Vietnamese. With a latin-only file, missing Vietnamese glyphs fall back to a system font, so the fit is computed on fallback glyphs. KITE-88 measured contour differences up to +2.25px and line-count changes between latin-only and `vietnamese` subsets (Patrick Hand 26/3 vs 26/4). The catalog does not claim Vietnamese coverage and does not mix a Vietnamese URL without unicode-range registration; adding a `vietnamese` subset URL (or combined subset) is a separate schema change.
- **Bold:** the catalog registers one 400-weight face per entry. `fontSpec()` uses the `bold` keyword, so the browser synthesizes bold from the 400 face for every catalog entry. KITE-88 measured real-700 upstream files for 18 of the 44 new faces (Comic Relief, Balsamiq Sans, Nunito, Fredoka, Mali, Quicksand, Sniglet [800], Amatic SC, Passion One, Gabarito, Londrina Solid [900], Pixelify Sans, Orbitron, Oxanium, Tektur, Goldman, Oswald, Comfortaa) and single-weight faces for 26 (Patrick Hand, Pangolin, Chewy, Itim, Varela Round, Handlee, Covered By Your Grace, Neucha, Lilita One, Titan One, Righteous, Caprasimo, Special Elite, Creepster, Metal Mania, Pirata One, VT323, Share Tech Mono, Audiowide, Unica One, Staatliches, Bebas Neue, Archivo Black, Klee One, ZCOOL KuaiLe, Nanum Pen Script). Real bold changes Auto fit by up to −2px and contour fit by up to −1.36px (Sniglet 800 −2.13px); synthetic bold leaves Auto fit unchanged and shifts contour fit by −0.04 to −0.27px. Because the catalog does not download bold files, real-bold fidelity is **not** claimed for any catalog entry; the KITE-88 real-bold numbers do not describe the current single-file catalog.
- **Same family, different file:** weight, subset, version, hinting, and glyph variant change metrics and fits (Patrick Hand vs Patrick Hand SC contour 15.10 vs 15.97; `comic-dialogue.woff` is Patrick Hand SC v2.001 while bundled `patrick-hand-sc.woff2` is v1.003). Each catalog entry pins the exact measured file by URL, SHA-256, and byte size; re-measuring the served bytes in Chrome 160 matched KITE-88 for all 44 new entries (Auto long and contour long deltas 0).
- **CJK language coverage:** each CJK entry covers its own font cmap (Klee One Japanese, ZCOOL KuaiLe Simplified Chinese, Nanum Pen Script Korean); the catalog does not slice or subset them. Full files are 1.44–8.32 MiB; the picker shows the real size before download.

## 7. Verification boundary

Unit suites cover catalog metadata, license/script values, family collisions, CSS font shorthand validity, selection normalization, hash rejection, imports, picker behavior, and CJK fit/paint face consistency. Real-Chrome probes reproduced invalid font-setter behavior and measured selected words with matching Node/Chrome advances when the same face/style was explicitly loaded. The KITE-97 Chrome 160 probe re-measured the served bytes of all 44 new entries against KITE-88 (regular fits and paint deltas 0; CJK real path matches candidate-first fits and own-face paint). Neither fact proves whole-page equivalence.

Acceptance must hold text, geometry, face bytes, casing, weight/style, loaded context, and layout options constant, then compare chosen sizes, line strings, positions, and inspected images. Include Standard, Wild Words, Anime Ace, a downloadable font, and an imported font; exercise cold start and repeated switching as separate cases.
