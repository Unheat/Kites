# ADR-017: Expand the On-Demand Font Catalog and Prioritize Selected CJK Faces

## Status

Accepted and implemented on 2026-12-28 (KITE-97, implementing the KITE-88 research).

## Context

ADR-009 established a curated 12-face Latin-only OFL catalog with pinned SHA-256 hashes and a shared picker. KITE-88 measured 92 additional Google Fonts candidates against the repository's real fitting code in Chrome 160 and shortlisted 7 Latin top picks, 34 unflagged Latin alternates, and 3 CJK top picks (Klee One, ZCOOL KuaiLe, Nanum Pen Script). The research also found two blockers for CJK: Google Fonts serves CJK as 93–124 unicode-range slices (no single gstatic woff2), and `fontSpec()` prepended the system `CJK_FONT_STACK` before the selected family for CJK text while `wrapTextContour()` measured the selected family directly, so fit and paint used different faces. All 12 existing entries are latin-only subsets with 0 Vietnamese coverage.

## Decision

1. Expand `FONT_CATALOG` to 56 on-demand entries: the original 12 plus 41 Latin faces (7 top picks + 34 alternates with none of the KITE-88 metric flags `ink>1.2`, `lh>1.6`, `fbox>1.5`, `ov>0.25`, `contOv`, `overflow`, `wide`, `lh<1`, `os2`) and 3 CJK faces. Exclude flagged candidates (Grandstander, Delius, Anton) and the report's Avoid/flag list.
2. Extend `FontCatalogEntry.license` to `'OFL' | 'Apache-2.0'` (Chewy and Special Elite are Apache-2.0) and add `script: 'latin' | 'cjk'`. Attribution and pinned license URLs live in `THIRD_PARTY_NOTICES.md`.
3. Deliver CJK as a single pinned full TTF from `google/fonts` commit `d50d12f162efc7bde4ce60f64b03949c56c9f317` (1.44–8.32 MiB) rather than unicode-range slices or curated subsets. The picker shows the real download size. Do not subset Nanum Pen Script (OFL RFN).
4. Keep the single-URL latin-subset schema for Latin entries. Do not claim Vietnamese coverage; a `vietnamese` subset URL/unicode-range model is a separate schema change.
5. Keep one 400-weight face per entry. `fontSpec()` uses the `bold` keyword, so bold is browser-synthesized for every catalog entry; do not claim real-bold fidelity. Upstream real-bold availability is documented in `docs/architecture/font-library.md`.
6. When the selected family is a CJK catalog entry (`isCjkCatalogFamily()`), `fontSpec()` places it before `CJK_FONT_STACK` and `wrapTextContour()` appends the same fallback stack. Non-CJK families and Latin text keep their previous ordering.

## Alternatives Considered

### Unicode-range slices for CJK

Matches Google Fonts' delivery and reduces per-request bytes, but requires a multi-URL/multi-range catalog schema, multiple fetches, and a registration model for 93–124 faces per family. Deferred until the single-file download cost is measured as a problem.

### Curated CJK subsets

Smaller downloads, but changes coverage and metrics and triggers OFL RFN obligations for Nanum Pen Script. Rejected.

### Bundle the new fonts

Would add 0.6–2.7 MiB per CJK face and package-size/licensing review for Latin faces. The user explicitly asked for on-demand entries; bundled presets stay unchanged.

### Add bold files now

Would require a second URL/SHA/size per entry and picker size changes. The single 400 face keeps fit and paint consistent (both synthesize bold); real-bold fidelity is deferred and not claimed.

## Consequences

- The catalog grows from 12 to 56 entries; CJK downloads are 1.44–8.32 MiB and the picker displays the real size.
- CJK text with a CJK catalog family now measures and paints the same face in Auto Balloon, contour, and legacy paths; non-CJK/Latin behavior is unchanged.
- Latin entries remain latin-only with 0 Vietnamese coverage; Vietnamese dialogue still falls back to system glyphs.
- Bold is synthetic for every catalog entry; real-700 upstream files are not downloaded.
- Served bytes for all 44 new entries were verified against the pinned SHA-256 and byte size, and Chrome 160 re-measurement matched KITE-88 (deltas 0).
