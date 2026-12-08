# Kites store banner brief

**Date:** 2026-12-08  
**Scope:** Five canonical 1280×800 Chrome Web Store screenshots, plus the two promo tiles that share the same store surface. Keep the existing dark/pink Kites identity; no rebrand.

## Audience and action

Someone browsing the Chrome Web Store who already reads manga or webtoons and wants the page translated without leaving it. The job is to make the in-place result, the chapter workflow, and the built-in lettering tools legible at a glance, then send them to **Install Kites**.

## Evidence behind the copy

| Claim | Source |
| --- | --- |
| 50+ target languages | `chrome_store/CHROME_STORE_DESCRIPTION.md` → Languages |
| Optional cloud pool: 100 translations/day | Same listing, cloud bullet |
| Local AI needs no sign-up; cloud is optional | Same listing, privacy and cloud bullets |
| Fast Scan collects lazy-loaded pages, then batch translates | `README.md` chapter-reader section |
| Hover, pinned, auto-scroll, and right-click modes | `README.md` reading section |
| 4 reading modes | Same |
| Custom glossary | Same |
| Studio: editable bubbles, live reflow, 8-point handles, comic fonts, 1:1 export | `README.md` Studio section |
| PSD and PNG export | `src/studio/export/batchExport.ts`, `src/shared/constants.ts` |
| GPLv3 | `LICENSE` |

## Copy matrix

| Slot | Source file | Headline | Sentence |
| --- | --- | --- | --- |
| 1 | `chrome_store/1_translate_english.jpg` | Translated in place | Each bubble is cleaned and reset inside the artwork. |
| 2 | `chrome_store/2_translate_vietnamese.jpg` | A whole chapter at once | Fast Scan queues every page, then translates the run. |
| 3 | `chrome_store/3_hover_in_place.jpg` | Translate the panel you are on | Hover the artwork and click the badge. |
| 4 | `chrome_store/4_extension_ui_settings.jpg` | Language, mode, engine | On-device by default, with an optional cloud pool. |
| 5 | `chrome_store/5_kites_studio.jpg` | Fix the lettering yourself | Editable bubbles, live reflow, and 1:1 export. |
| Small tile | `chrome_store/small_promo_tile_440x280.jpg` | Translate the page in place. | On-device in local mode · 50+ languages |
| Marquee | `chrome_store/marquee_promo_tile_1400x560.jpg` | Translate the page in place. | On-device in local mode · optional cloud pool · chapter reader · Studio editor |

Upload copies live in `chrome_store/upload_to_chromestore/` under the same five file names, byte-identical to slots 1–5. Upload exactly those five; the retired legacy names (`1_before_after_translation.jpg` and friends) are deleted on every generator run so one picture never has two names.

## Store-review rules applied

- No manga, comic, or art site names in rendered copy or visible screenshots.
- No AI model, AI vendor, or API vendor names.
- No keyword stacks.
- No unqualified absolute privacy or no-cost claims. Local mode is described as local; the cloud pool is described as optional with a daily limit.
- Real URLs are cropped out at build time instead of masked: the reader header, the popup address row, the hover browser bar and the Studio toolbar are all above the crop line, so no site name is painted into the JPEG at all.
- `README_images/UI-feature/setting-panel.jpg` is excluded because it contains a real email address and personal name.
- Slides 1 and 2 use the credited `demo2` page (`@09ra_19ra`). The alternative page had only an uncredited source link, so it is not used in a public store asset.
- The `@09ra_19ra` credit identifies the manga artist, not a site or account.

## Critique and release status

- **Evidence pass:** manual; every headline claim traced to the listing, README, or Studio export code.
- **Copy pass:** manual; structure, line edits, and an AI-tell scan (no “it's not X, it's Y” reveals; the banner and listing copy have no “no X, no Y, no Z” stacks).
- **Visual pass:** Hallmark v2.0.0, theme Spore (cellar) with the Kites pink in place of the theme accent. `sloplint --genre atmospheric` reports 0 FAIL, 0 REFLEX, 0 WARN across the five rendered documents. Five distinct compositions: diptych, chapter plate, hard split, two plates, wide plate. Checked at 1280×800 and 640×400.
- **Type:** Young Serif over Instrument Sans, both self-hosted from `chrome_store/fonts/` so the renderer needs no network. No uppercase labels, no pills, no browser chrome drawn in CSS, no glow.
- **Release gate:** 4/6. The pipeline's installed evidence and visual/accessibility specialists are still missing, so this is a **release candidate**, not a formal campaign approval. Do not claim the two missing gates passed.

## Regenerate

```bash
node scripts/generate-store-screenshots.mjs
node scripts/generate-promo-tiles.mjs
```

The generator rejects layout overflow and banned rendered copy before writing a JPEG. The old `generate-5th-screenshot.mjs`, `generate-hover-screenshot.mjs`, and `5_open_source_privacy.jpg` are archived under `archive/` so they cannot silently overwrite the canonical set.
