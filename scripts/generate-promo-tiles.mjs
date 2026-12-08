// Render the two Chrome Web Store promotional tiles. Run with Node from any directory.
// e2e:not-a-test — this generates publication assets.
import puppeteer from 'puppeteer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { assertCleanCopy, createAssetReader, ON_DEVICE_PRICE } from './store-banner-kit.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'chrome_store');
const quality = 95;
const credit = 'Art by @09ra_19ra';
const readAsset = createAssetReader(root);
const font = fs.readFileSync(path.join(output, 'fonts/archivo-latin.woff2')).toString('base64');
const originalPage = 'README_images/input/demo2.jpeg';
const translatedPage = 'README_images/result/demo2_result.png';

/**
 * Crop the same panel detail from either edition at the source image scale.
 * @param {string} source Repository-relative manga page path.
 * @returns {Promise<string>} Lossless data URL of the manga detail.
 */
async function readDetail(source) {
  const page = await loadImage(path.join(root, source));
  const left = Math.round(132 * page.width / 852);
  const top = Math.round(623 * page.height / 1205);
  const canvas = createCanvas(page.width - left, page.height - top);
  canvas.getContext('2d').drawImage(page, -left, -top);
  return canvas.toDataURL('image/png');
}

const assets = {
  icon: readAsset('public/icons/icon128.png'),
  original: readAsset(originalPage),
  translation: readAsset(translatedPage),
  originalDetail: await readDetail(originalPage),
  translatedDetail: await readDetail(translatedPage),
};

const css = `/* Hallmark · shape: manga cover and spread · genre: editorial · theme: custom · job: try · idea: "Put the translated lettering on the cover." · vibe: "dark ink, manga, pink trim"
 * paper: oklch(23% 0.025 307) · accent: oklch(65% 0.245 10) · display: Archivo · body: Archivo · hero: the artwork and its dialogue · nav: none · footer: artist credit · imagery: supplied manga · signature: the same speech bubbles in two languages
 * axes: dark/grotesk-heavy/chromatic-pink · posture: committed · contrast: pass · fold: pass · v2.0.0 */
/* Hallmark · pre-emit critique: P4 H4 E4 S4 R4 V4 · weakest: hierarchy at half size. Paired the same panel detail in Japanese and English at listing size. */
@font-face {
  font-family: Archivo;
  src: url("data:font/woff2;base64,${font}") format("woff2");
  font-weight: 100 900;
  font-stretch: 62% 125%;
  font-display: block;
}
:root {
  --ink: #201b27;
  --paper: #faefd9;
  --pink: #ff2d75;
  --font: Archivo, Arial, sans-serif;
}
* { box-sizing: border-box; }
html, body { overflow-x: clip; }
body { margin: 0; container-type: inline-size; background: var(--ink); color: var(--paper); font: 500 16px/1.33 var(--font); }
::selection { background: var(--pink); color: var(--ink); }
main {
  position: relative;
  width: var(--width);
  height: var(--height);
  margin-inline: auto;
  zoom: min(1, calc(100cqw / var(--width)));
}
h1, p, figure { margin: 0; }
h1 { min-width: 0; overflow-wrap: break-word; text-wrap: balance; font-weight: 900; font-stretch: 83%; line-height: .94; letter-spacing: -.03em; }
img { display: block; width: 100%; height: auto; }
.wordmark { display: flex; align-items: center; gap: 8px; font-weight: 850; line-height: 1; }
.copy { position: absolute; }
.copy h1::before { content: ""; display: block; background: var(--pink); }
.credit { font-weight: 640; }

.small .copy { left: 16px; right: 16px; top: 15px; display: flex; align-items: center; gap: 16px; }
.small .wordmark { font-size: 19px; }
.small .wordmark img { width: 24px; }
.small h1 { font-size: 28px; }
.small h1::before { display: none; }
.small .art {
  position: absolute;
  inset: 50px 16px auto;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 12px;
}
.small figcaption { margin-bottom: 4px; font-size: 13px; font-weight: 680; }
.small .translated img { box-shadow: 3px 3px var(--pink); }
.small .credit, .small .languages, .small .price { font-size: 12px; }
.small .credit { grid-column: 1; grid-row: 2; }
.small .languages { grid-column: 2; grid-row: 2; justify-self: end; font-weight: 680; }
.small .price { grid-column: 2; grid-row: 3; justify-self: end; margin-top: -4px; font-weight: 800; color: var(--paper); }

.marquee .copy { left: 64px; top: 44px; width: 576px; }
.marquee .wordmark { font-size: 33px; gap: 12px; }
.marquee .wordmark img { width: 44px; }
.marquee h1 { margin-top: 88px; font-size: 79px; }
.marquee h1::before { width: 64px; height: 8px; margin-bottom: 20px; }
.marquee .copy p { margin-top: 24px; font-size: 27px; }
.marquee .copy strong { font-size: 34px; }
.spread {
  position: absolute;
  top: 26px;
  right: 56px;
  width: 648px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 16px;
}
.spread figcaption { margin-bottom: 8px; font-size: 22px; font-weight: 680; }
.spread .translated img { box-shadow: 8px 8px var(--pink); }
.spread .credit { grid-column: 1 / -1; margin-top: 12px; font-size: 20px; }
`;

const tiles = [
  {
    name: 'small_promo_tile_440x280.jpg',
    layout: 'small',
    width: 440,
    height: 280,
    copy: '<h1>Translate manga in place.</h1>',
    visual: `<section class="art" aria-label="The same manga panel in two languages">
      <figure>
        <figcaption>Japanese original</figcaption>
        <img src="${assets.originalDetail}" alt="Manga panel detail with the original Japanese dialogue">
      </figure>
      <figure class="translated">
        <figcaption>English translation</figcaption>
        <img src="${assets.translatedDetail}" alt="The same panel detail with English dialogue">
      </figure>
      <p class="credit">${credit}</p>
      <p class="languages">50+ target languages</p>
      <p class="price">${ON_DEVICE_PRICE}</p>
    </section>`,
  },
  {
    name: 'marquee_promo_tile_1400x560.jpg',
    layout: 'marquee',
    width: 1400,
    height: 560,
    copy: `<h1>Translate manga<br>in place.</h1><p><strong>${ON_DEVICE_PRICE}</strong><br>50+ target languages</p>`,
    visual: `<section class="spread" aria-label="The same manga page in two languages">
      <figure>
        <figcaption>Japanese original</figcaption>
        <img src="${assets.original}" alt="Full manga page with its original dialogue">
      </figure>
      <figure class="translated">
        <figcaption>English translation</figcaption>
        <img src="${assets.translation}" alt="The same manga page translated into English">
      </figure>
      <p class="credit">${credit}</p>
    </section>`,
  },
];

/**
 * Assemble offline HTML for one tile.
 * @param {object} tile Tile artwork, dimensions and copy.
 * @returns {string} Standalone HTML.
 */
function documentFor(tile) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Kites translates manga in place.">
  <title>Kites manga translation</title>
  <style>${css}</style>
</head>
<body>
  <main class="${tile.layout}" style="--width: ${tile.width}px; --height: ${tile.height}px">
    <div class="copy">
      <div class="wordmark"><img src="${assets.icon}" alt=""><span>Kites</span></div>
      ${tile.copy}
    </div>
    ${tile.visual}
  </main>
</body>
</html>`;
}

/**
 * Render both tiles offline and publish only after both pass the checks.
 * @returns {Promise<void>}
 */
async function run() {
  const dump = fs.mkdtempSync(path.join(os.tmpdir(), 'kites-promo-tiles-'));
  const browser = await puppeteer.launch({ headless: true });
  const renders = new Map();

  try {
    const page = await browser.newPage();
    await page.setOfflineMode(true);
    for (const tile of tiles) {
      const { width, height, name } = tile;
      const html = documentFor(tile);
      fs.writeFileSync(path.join(dump, name.replace('.jpg', '.html')), html);
      await page.setViewport({ width, height, deviceScaleFactor: 1 });
      await page.setContent(html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);

      const { copy, broken, overflow, fontLoaded } = await page.evaluate(({ width, height }) => ({
        copy: document.body.innerText,
        broken: [...document.images].some((img) => !img.complete || img.naturalWidth === 0),
        overflow: [...document.querySelectorAll('main, main *')].some((element) => {
          const box = element.getBoundingClientRect();
          return box.left < 0 || box.top < 0 || box.right > width || box.bottom > height ||
            element.scrollWidth > element.clientWidth + 1;
        }),
        fontLoaded: [...document.fonts].every((face) => face.status === 'loaded'),
      }), { width, height });

      if (broken) throw new Error(`Broken image in ${name}`);
      if (overflow) throw new Error(`Layout overflow in ${name}`);
      if (!fontLoaded) throw new Error(`Archivo did not load in ${name}`);
      const textWithoutCredit = copy.replaceAll(credit, '');
      const approvedPrice = copy.includes(ON_DEVICE_PRICE) ? ON_DEVICE_PRICE : '';
      assertCleanCopy(approvedPrice ? textWithoutCredit.replace(approvedPrice, '') : textWithoutCredit, name);
      renders.set(name, await page.screenshot({ type: 'jpeg', quality }));
    }
  } finally {
    await browser.close();
  }

  for (const [name, bytes] of renders) {
    fs.writeFileSync(path.join(output, name), bytes);
    console.log(`Generated ${name}`);
  }
  console.log(`HTML for linting: ${dump}`);
}

await run();
