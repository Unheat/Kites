# Kites Chrome Web Store screenshots

The five screenshots speak to manga and webtoon readers who want to translate a chapter while staying on the page. The first shows the same panel art and speech bubbles in Japanese and English. The next four show how the reader scans, translates, configures, and edits.

## Art direction

A manga magazine spread sets the visual language. Warm paper separates the matched pages from the figures and their lettering. Condensed Archivo headlines give the copy weight at listing size. Kites pink comes from the extension's accent in `src/content/content.css`, and the dark controls and mark come from the supplied assets.

Hallmark's editorial deal offered Ink, Almanac, and Editorial. The custom direction takes the strong type and paper from that starting point. Manga pages supply their own color and texture, so the design uses flat stock, square edges, and the existing Kites pink. Impeccable flagged the warm paper and the offset pink edge. The warm surface separates the pictured pages from their surround, and the pink edge marks the English side of the proof. The hover frame uses cool gray stock so the real pink badge stands out from the colorful artwork.

All frames use 52 px outer margins, 16 px primary gutters, the mark on the top line, and three type roles for headline, sentence, and labels. The translation's pink print edge, chapter reader aligned with its batch actions, full-bleed hover crop, staggered settings panels, and wider Studio canvas break the grid once per composition.

## Frame order and copy evidence

| Slot | File | Headline and evidence |
| --- | --- | --- |
| 1 | `1_translate_english.jpg` | **Translate manga in place.** The two `demo2` images show the same art with the dialogue replaced. The listing's Languages section supports 50+ target languages. |
| 2 | `2_translate_vietnamese.jpg` | **Translate by the chapter.** The README's Chapter Reader & Fast Scan section documents collecting lazy-loaded pages and batch translation. The real reader capture shows five pages selected, Fast Scan, Translate, Reader and Export ZIP. Only the first two thumbnail cards are visible in full in the capture. The frame shows those cards and the five-page count, with the original batch actions directly beneath them. |
| 3 | `3_hover_in_place.jpg` | **Translate this panel.** The README's Instant In-Place Translation section describes the click action. The supplied capture shows the hover badge and pointer over the artwork. |
| 4 | `4_extension_ui_settings.jpg` | **Pick how you read.** The popup screenshots show language selection, Auto-Translate, selection mode, queue capacity, history retention and the entry point for custom APIs. |
| 5 | `5_kites_studio.jpg` | **Edit the lettering in Studio.** The README and listing document editable dialogue, live reflow and original-resolution export. The editor capture shows the selected bubble, OCR, dialogue field and export controls. The canvas and controls fill the frame. |

The `demo2` artwork is credited as “Art by @09ra_19ra” on frames 1 and 5. That is the supplied artist attribution. Publication notes inside the original artwork are part of the source pages.

## Regenerate and verify

Run from a checkout with the project's Node dependencies and Puppeteer browser installed.

```bash
node scripts/generate-store-screenshots.mjs
```

The script uses checked-in source images and a self-hosted, Latin-subset Archivo font. It renders offline and prints the directory containing the HTML for inspection. It checks copy, image decoding, crop bounds and layout before replacing the five 1280×800 JPEGs at quality 95, and mirrors the same bytes into `chrome_store/upload_to_chromestore/`. It removes stale JPEGs in the upload directory. The second slot retains its historical filename for compatibility.

The crops exclude the address bars and identifying site text in the sources before they reach the HTML. The Studio composition uses the selected canvas area and two complete control regions outside the top toolbar. The main popup and advanced-settings source cover the requested controls without using the separate settings capture with personal information.

The final set was inspected at 1280×800 and 440×280. Raster OCR supplemented the visual check for identifying text and verified the requested labels and artist credit. Hallmark's rendered component sweep reported zero Floor failures, Reflex findings or warnings. The repository's API documentation build and documentation checks passed.

## Promotional tiles

The 440×280 tile compares the same panel detail in Japanese and English. The 1400×560 marquee shows the same page in Japanese and English. Both pair the existing mark and pink trim with dark ink and Archivo. The small tile includes “100% free on-device” beside the language count. The 50+ target languages claim comes from the listing's Languages section. Both tiles credit the artist.

Regenerate the two JPEGs in `chrome_store/` with `node scripts/generate-promo-tiles.mjs`. The generator uses the same checked-in art and font, renders offline at JPEG quality 95, and checks both tiles before writing either file. Both were inspected at native and half size. [Chrome Web Store promotional image guidance](https://developer.chrome.com/docs/webstore/best-listing#promotional-images-promo-tiles-and-marquee-image)

The first screenshot and marquee set “100% free on-device” in the supporting copy. The listing's on-device section supports this claim and lists the optional cloud pool separately.

The small promo tile also states “100% free on-device” below the 50+ target languages line, keeping its offer visible with the side-by-side translation proof.
