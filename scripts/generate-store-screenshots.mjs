// Render the five Chrome Web Store screenshots. Run with Node from any directory.
// e2e:not-a-test — this generates publication assets.
import puppeteer from 'puppeteer';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCleanCopy, createAssetReader, ON_DEVICE_PRICE } from './store-banner-kit.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'chrome_store');
const upload = path.join(output, 'upload_to_chromestore');
const width = 1280;
const height = 800;
const quality = 95;
const credit = 'Art by @09ra_19ra';
const readAsset = createAssetReader(root);
const font = fs.readFileSync(path.join(output, 'fonts/archivo-latin.woff2')).toString('base64');

/**
 * Decode and crop a genuine capture before it can enter the HTML.
 * @param {string} source Repository-relative path.
 * @param {number[]} bounds Source rectangle in pixels, as x, y, width, height.
 * @returns {Promise<string>} Lossless data URL for the cropped pixels.
 */
async function crop(source, bounds) {
  const image = await loadImage(path.join(root, source));
  const [x, y, w, h] = bounds;
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > image.width || y + h > image.height) {
    throw new Error(`Crop outside source: ${source} (${bounds.join(', ')})`);
  }
  const canvas = createCanvas(w, h);
  canvas.getContext('2d').drawImage(image, x, y, w, h, 0, 0, w, h);
  return canvas.toDataURL('image/png');
}

const ui = 'README_images/UI-feature/';
const reader = ui + 'reader-panel.jpg';
const studio = ui + 'kite_studio_editing.jpg';

// The reader source clips its lower thumbnail row. Extract the complete first row
// and the action strip on either side of it to keep every shown control intact.
const crops = {
  scan: [reader, [34, 195, 592, 180]],
  batch: [reader, [34, 991, 592, 150]],
  firstPages: [reader, [34, 380, 558, 322]],
  hover: [ui + 'hover-inplace-preview.png', [148, 183, 1056, 845]],
  quick: [ui + 'main-panel.jpg', [24, 193, 610, 630]],
  advanced: [ui + 'setting-panel-advanced.jpg', [24, 132, 610, 783]],
  canvas: [studio, [830, 177, 1530, 847]],
  dialogue: [studio, [25, 419, 622, 677]],
  export: [studio, [6, 1238, 705, 337]],
};

const assets = {
  mark: readAsset('public/icons/icon128.png'),
  japanese: readAsset('README_images/input/demo2.jpeg'),
  english: readAsset('README_images/result/demo2_result.png'),
  ...Object.fromEntries(await Promise.all(Object.entries(crops).map(async ([name, [source, bounds]]) =>
    [name, await crop(source, bounds)]))),
};

/**
 * Embed a validated local image without browser-side cropping.
 * @param {string} key Asset identifier.
 * @param {string} alt Description of the visible pixels.
 * @returns {string} Image markup.
 */
function image(key, alt) {
  return `<img src="${assets[key]}" alt="${alt}">`;
}

/**
 * Set the visual and its caption together on the print grid.
 * @param {string} key Asset identifier.
 * @param {string} caption Figure label.
 * @param {string} alt Description of the visible pixels.
 * @returns {string} Figure markup.
 */
function print(key, caption, alt) {
  return `<figure class="${key}"><figcaption>${caption}</figcaption>${image(key, alt)}</figure>`;
}

const css = `/* Hallmark · shape: manga magazine spread · genre: editorial · theme: custom · job: try · idea: "Print-size visual proof that the dialogue changes on the page." · vibe: "ink, paper, page turns, pink"
 * paper: oklch(95% 0.029 83) · accent: oklch(65% 0.245 10) · display: Archivo · body: Archivo · hero: matched pages lead · nav: none · footer: artist byline where needed · imagery: supplied art and product · signature: the same speech bubbles in two languages
 * axes: light/grotesk-heavy/chromatic-pink · posture: committed · contrast: pass · fold: pass · redesign: full · v2.0.0 */
/* Hallmark · pre-emit critique: P4 H4 E4 S4 R4 V4 · weakest: hierarchy, detached examples competed for attention. Grouped each slide around one piece of visual evidence. */
/* Hallmark · hero-review: fix · 1 finding resolved by putting in-place translation in the headline. */
/* Hallmark · finish-review: subagent · rejoined chapter actions with the queue and named panel translation in the hover headline. */
@font-face {
  font-family: Archivo;
  src: url("data:font/woff2;base64,${font}") format("woff2");
  font-weight: 100 900;
  font-stretch: 62% 125%;
  font-display: block;
}
:root {
  --font: Archivo, Arial, sans-serif;
  --paper: #faefd9;
  --ink: #201b27;
  --pink: #ff2d75;
  --blush: #f8cdcc;
  --cool-paper: #d8dce9;
  --panel: #141414;
  --studio: #101118;
  --margin: 52px;
  --gutter: 16px;
}
* { box-sizing: border-box; }
html, body { overflow-x: clip; }
body { container-type: inline-size; margin: 0; font: 500 26px/1.2 var(--font); background: var(--paper); color: var(--ink); }
::selection { background: var(--pink); color: var(--ink); }
main {
  position: relative;
  width: ${width}px;
  height: ${height}px;
  margin-inline: auto;
  zoom: min(1, calc(100cqw / ${width}px));
  background: var(--paper);
}
h1, p, figure { margin: 0; }
h1 {
  min-width: 0;
  overflow-wrap: break-word;
  text-wrap: balance;
  font-size: 86px;
  font-weight: 900;
  font-stretch: 83%;
  letter-spacing: -.035em;
  line-height: .94;
}
p { text-wrap: pretty; }
img { display: block; width: 100%; height: auto; }
.wordmark {
  position: absolute;
  inset: var(--margin) auto auto var(--margin);
  display: flex;
  gap: 12px;
  align-items: center;
  font-size: 30px;
  font-weight: 850;
  line-height: 1;
}
.wordmark img { width: 40px; }
.copy { position: absolute; display: grid; gap: 24px; }
.copy p { max-width: 33ch; line-height: 1.33; }
figcaption, .credit { font-size: 26px; font-weight: 680; }
figcaption { margin-bottom: 8px; }
.copy::before { content: ""; display: block; width: 60px; height: 7px; background: var(--pink); }

.translation .copy { top: 242px; left: var(--margin); width: 340px; }
.translation h1 { font-size: 81px; text-wrap: wrap; }
.translation .copy strong { font-size: 32px; }
.spread {
  position: absolute;
  top: 64px;
  right: var(--margin);
  width: 800px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: var(--gutter);
}
.spread .english img { box-shadow: 9px 9px var(--pink); }
.spread .credit { grid-column: 1 / -1; margin-top: 20px; }

.chapter { background: var(--ink); color: var(--paper); }
.chapter .wordmark { left: 744px; }
.chapter .copy { top: 237px; left: 744px; width: 484px; }
.chapter h1 { font-size: 96px; }
.chapter .copy p { max-width: 29ch; }
.reader {
  position: absolute;
  inset: var(--margin) auto auto var(--margin);
  width: 640px;
  background: var(--panel);
  padding: 12px 24px 16px;
  border-block: 5px solid var(--pink);
}
.reader .first-pages { width: calc(100% * 558 / 592); margin-inline: auto; }
.reader .batch { margin-top: 12px; }

.hover-frame { background: var(--cool-paper); }
.hover-frame .wordmark { left: 866px; }
.hover-frame .copy { top: 296px; left: 866px; width: 362px; }
.hover-frame h1 { font-size: 79px; }
.hover-shot {
  position: absolute;
  inset: auto auto 0 0;
  width: 816px;
  outline: 8px solid var(--ink);
}

.settings-frame { background: var(--blush); }
.settings-frame .copy { top: 248px; left: var(--margin); width: 265px; }
.settings-frame h1 { font-size: 70px; }
.settings-frame .quick { position: absolute; width: 421px; top: 204px; left: 344px; }
.settings-frame .advanced { position: absolute; width: 444px; top: 106px; right: var(--margin); }
.settings-frame figure img { border: 4px solid var(--ink); }

.studio-frame { background: var(--studio); color: var(--paper); }
.studio-frame .wordmark { left: auto; right: var(--margin); }
.studio-frame .copy { top: 49px; left: var(--margin); width: 982px; gap: 12px; }
.studio-frame .copy::before { display: none; }
.studio-frame h1 { text-wrap: wrap; font-size: 70px; }
.studio-frame .copy p { max-width: none; }
.editing {
  position: absolute;
  inset: 192px var(--margin) auto var(--margin);
  display: grid;
  grid-template-columns: minmax(0, 340fr) minmax(0, 820fr);
  gap: var(--gutter);
}
.editing .tools img + img { margin-top: 12px; }
.editing .canvas { margin-top: 20px; }
.editing .credit { margin-top: 12px; }
`;

const frames = [
  {
    file: '1_translate_english.jpg',
    className: 'translation',
    heading: 'Translate manga in place.',
    headline: 'Translate<br>manga<br>in place.',
    description: '50+ target languages',
    price: ON_DEVICE_PRICE,
    visual: `<section class="spread" aria-label="The same manga page in two languages">
      ${print('japanese', 'Japanese original', 'Full manga page with Japanese lettering')}
      ${print('english', 'English translation', 'The same full page with English lettering')}
      <p class="credit">${credit}</p>
    </section>`,
  },
  {
    file: '2_translate_vietnamese.jpg',
    className: 'chapter',
    heading: 'Translate by the chapter.',
    description: 'Fast Scan queues pages so you can translate them together.',
    visual: `<section class="reader" aria-label="Pages in the chapter queue">
      ${image('scan', 'Current page tab, five pages selected and the Fast Scan action')}
      <div class="first-pages">${image('firstPages', 'The first two complete cards in the scanned chapter queue')}</div>
      <figure class="batch">${image('batch', 'Translate five selected pages, Reader and Export ZIP')}</figure>
    </section>`,
  },
  {
    file: '3_hover_in_place.jpg',
    className: 'hover-frame',
    heading: 'Translate this panel.',
    description: 'Hover over the artwork, then click the pink badge.',
    visual: `<figure class="hover-shot">${image('hover', 'The Kites translate badge and pointer over the comic panel')}</figure>`,
  },
  {
    file: '4_extension_ui_settings.jpg',
    className: 'settings-frame',
    heading: 'Pick how you read.',
    description: 'Set your languages, reading mode and auto-translate.',
    visual: `${print('quick', 'Quick controls', 'Source, target, and the Auto-Translate switch')}
      ${print('advanced', 'Reading settings', 'Hover and persistent selection, queue capacity, history retention and custom APIs')}`,
  },
  {
    file: '5_kites_studio.jpg',
    className: 'studio-frame',
    heading: 'Edit the lettering in Studio.',
    description: 'Change the dialogue, see it reflow, and export at 1:1.',
    visual: `<section class="editing" aria-label="Studio editing and export">
      <figure class="tools">
        <figcaption>OCR and dialogue</figcaption>
        ${image('dialogue', 'OCR source image, recognized Japanese text and editable dialogue')}
        ${image('export', 'Studio actions include Export Texts and Save Image')}
      </figure>
      <figure class="canvas">
        <figcaption>Selected bubble</figcaption>
        ${image('canvas', 'An English speech bubble selected on the real Studio canvas with pink handles')}
        <p class="credit">${credit}</p>
      </figure>
    </section>`,
  },
];

/**
 * Build a standalone HTML document for an individual screenshot.
 * @param {object} frame Frame copy, layout class and raster evidence.
 * @returns {string} Offline HTML document.
 */
function documentFor(frame) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${frame.heading} | Kites</title>
  <meta name="description" content="${frame.description}">
  <style>${css}</style>
</head>
<body>
  <main class="${frame.className}">
    <div class="wordmark">${image('mark', '')}<span>Kites</span></div>
    <div class="copy"><h1>${frame.headline ?? frame.heading}</h1><p>${frame.price ? `<strong>${frame.price}</strong><br>` : ''}${frame.description}</p></div>
    ${frame.visual}
  </main>
</body>
</html>`;
}

/**
 * Render every frame and validate the whole set before replacing upload files.
 * @returns {Promise<void>}
 */
async function run() {
  const dump = fs.mkdtempSync(path.join(os.tmpdir(), 'kites-store-banners-'));
  const browser = await puppeteer.launch({ headless: true });
  const renders = new Map();

  try {
    const page = await browser.newPage();
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.setOfflineMode(true);

    for (const frame of frames) {
      const html = documentFor(frame);
      fs.writeFileSync(path.join(dump, frame.file.replace('.jpg', '.html')), html);
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);

      const { copy, broken, overflow, fontLoaded } = await page.evaluate(({ width, height }) => ({
        copy: document.body.innerText,
        broken: [...document.images].filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.alt),
        overflow: [...document.querySelectorAll('main, main *')].filter((element) => {
          const box = element.getBoundingClientRect();
          return box.left < 0 || box.top < 0 || box.right > width || box.bottom > height ||
            element.scrollWidth > element.clientWidth + 1 ||
            (element.tagName === 'MAIN' && element.scrollHeight > height);
        }).map((element) => element.className || element.tagName),
        fontLoaded: [...document.fonts].every((face) => face.status === 'loaded'),
      }), { width, height });

      if (broken.length) throw new Error(`Broken image in ${frame.file}: ${broken.join(', ')}`);
      if (overflow.length) throw new Error(`Layout overflow in ${frame.file}: ${overflow.join(', ')}`);
      if (!fontLoaded) throw new Error(`Archivo did not load in ${frame.file}`);
      const textWithoutCredit = copy.replaceAll(credit, '');
      const textToCheck = frame.price ? textWithoutCredit.replace(frame.price, '') : textWithoutCredit;
      assertCleanCopy(textToCheck, frame.file);
      if (/https?:|www\.|\b[\w-]+\.(?:com|net|org|io|ai|app)\b|@|\b(?:private|free)\b/i.test(textToCheck)) {
        throw new Error(`Disallowed link, handle or claim in ${frame.file}`);
      }
      renders.set(frame.file, await page.screenshot({ type: 'jpeg', quality }));
    }
  } finally {
    await browser.close();
  }

  fs.mkdirSync(upload, { recursive: true });
  for (const [name, bytes] of renders) {
    fs.writeFileSync(path.join(output, name), bytes);
    fs.writeFileSync(path.join(upload, name), bytes);
    console.log(`Generated ${name}`);
  }
  for (const name of fs.readdirSync(upload)) {
    if (/\.jpe?g$/i.test(name) && !renders.has(name)) fs.unlinkSync(path.join(upload, name));
  }
  console.log(`HTML for linting: ${dump}`);
}

await run();
