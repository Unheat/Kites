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

| Slot | Source file | Headline | Proof |
| --- | --- | --- | --- |
| 1 | `chrome_store/1_translate_english.jpg` | Translate the page in place | Japanese to English · Bubble-aware OCR · 50+ target languages |
| 2 | `chrome_store/2_translate_vietnamese.jpg` | Translate a whole chapter at once | Fast Scan · batch translate · ZIP export |
| 3 | `chrome_store/3_hover_in_place.jpg` | Translate the panel you're reading | Hover button · pinned actions · auto-translate · right-click |
| 4 | `chrome_store/4_extension_ui_settings.jpg` | Choose the language, mode, and engine | 4 modes · on-device or cloud · custom glossary |
| 5 | `chrome_store/5_kites_studio.jpg` | Fix the lettering in the same tab | 8-point handles · comic fonts · PSD + PNG |
| Small tile | `chrome_store/small_promo_tile_440x280.jpg` | Translate the page in place. | On-device in local mode · 50+ languages |
| Marquee | `chrome_store/marquee_promo_tile_1400x560.jpg` | Translate the page in place. | On-device in local mode · optional cloud pool · chapter reader · Studio editor |

Upload copies live in `chrome_store/upload_to_chromestore/` under the same five file names, byte-identical to slots 1–5. Upload exactly those five; the retired legacy names (`1_before_after_translation.jpg` and friends) are deleted on every generator run so one picture never has two names.

## Store-review rules applied

- No manga, comic, or art site names in rendered copy or visible screenshots.
- No AI model, AI vendor, or API vendor names.
- No keyword stacks.
- No unqualified absolute privacy or no-cost claims. Local mode is described as local; the cloud pool is described as optional with a daily limit.
- Real URLs in product screenshots are covered with neutral `example.com` masks.
- `README_images/UI-feature/setting-panel.jpg` is excluded because it contains a real email address and personal name.
- Slides 1 and 2 use the credited `demo2` page (`@09ra_19ra`). The alternative page had only an uncredited source link, so it is not used in a public store asset.
- The `@09ra_19ra` credit identifies the manga artist, not a site or account.

## Critique and release status

- **Evidence pass:** manual; every headline claim traced to the listing, README, or Studio export code.
- **Copy pass:** manual; structure, line edits, and an AI-tell scan (no “it's not X, it's Y” reveals; the banner and listing copy have no “no X, no Y, no Z” stacks).
- **Visual pass:** manual: five banners at 1280×800 and 640×400; promo tiles at their native 440×280 and 1400×560. Headline hierarchy survives; body copy is intended for the 1280 lightbox rather than the thumbnail.
- **Release gate:** 4/6. The pipeline's installed evidence and visual/accessibility specialists are still missing, so this is a **release candidate**, not a formal campaign approval. Do not claim the two missing gates passed.

## Regenerate

```bash
node scripts/generate-store-screenshots.mjs
node scripts/generate-promo-tiles.mjs
```

The generator rejects layout overflow and banned rendered copy before writing a JPEG. The old `generate-5th-screenshot.mjs`, `generate-hover-screenshot.mjs`, and `5_open_source_privacy.jpg` are archived under `archive/` so they cannot silently overwrite the canonical set.
