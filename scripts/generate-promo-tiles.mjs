// e2e:not-a-test — research, visual-generation or diagnostic tool; it is not part of the gating browser suite.
// Claims: on-device local mode, the optional daily cloud pool, and 50+ languages are from
// chrome_store/CHROME_STORE_DESCRIPTION.md. Keep site, vendor, model, and account names out.
import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { assertCleanCopy, createAssetReader } from './store-banner-kit.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.resolve(rootDir, 'chrome_store');
const JPEG_QUALITY = 95;

const getBase64 = createAssetReader(rootDir);

const assets = {
  hero: getBase64('README_images/Gemini_Generated_Image_f7lh52f7lh52f7lh.jpeg'),
  icon: getBase64('public/icons/icon128.png'),
};

const baseCss = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { overflow: hidden; }
  body {
    position: relative;
    color: #f8fafc;
    background: #050914;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  }
  .bg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    filter: brightness(0.62) saturate(1.08);
  }
  .shade {
    position: absolute;
    inset: 0;
    background: linear-gradient(180deg, rgba(5, 9, 20, 0.18) 0%, rgba(5, 9, 20, 0.7) 48%, rgba(5, 9, 20, 0.98) 100%);
  }
  .brand { display: flex; align-items: center; gap: 8px; font-weight: 800; letter-spacing: -0.4px; }
  .brand img { border-radius: 7px; box-shadow: 0 8px 22px rgba(255, 42, 109, 0.28); }
  .kicker {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    width: fit-content;
    border: 1px solid rgba(255, 42, 109, 0.34);
    border-radius: 999px;
    background: rgba(255, 42, 109, 0.13);
    color: #ffb3c6;
    font-weight: 800;
    letter-spacing: 0.11em;
    text-transform: uppercase;
  }
  .kicker::before {
    content: "";
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: #ff2a6d;
    box-shadow: 0 0 8px rgba(255, 42, 109, 0.9);
  }
  h1 { font-weight: 900; letter-spacing: -1.4px; line-height: 1.02; }
  h1 span { color: #ff9bb5; }
  .sub { color: #cbd5e1; }
  .footer { color: #94a3b8; }
  .footer strong { color: #e2e8f0; font-weight: 650; }
  .cta {
    padding: 4px 10px;
    border: 1px solid rgba(255, 42, 109, 0.42);
    border-radius: 999px;
    background: rgba(255, 42, 109, 0.12);
    color: #ffb3c6;
    font-weight: 800;
    letter-spacing: 0.04em;
  }
`;

const smallHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  ${baseCss}
  html, body { width: 440px; height: 280px; }
  body { display: flex; flex-direction: column; justify-content: space-between; padding: 18px 20px; }
  .content { position: relative; z-index: 2; }
  .brand { font-size: 21px; }
  .brand img { width: 25px; height: 25px; }
  .kicker { margin-top: 18px; padding: 4px 9px; font-size: 8.5px; }
  h1 { max-width: 330px; margin-top: 8px; font-size: 29px; }
  .sub { margin-top: 7px; max-width: 340px; font-size: 10.5px; line-height: 1.4; }
  .footer { position: relative; z-index: 2; display: flex; align-items: center; justify-content: space-between; font-size: 9px; }
  .cta { font-size: 9px; }
</style>
</head>
<body>
  <img class="bg" src="${assets.hero}" alt="" />
  <div class="shade"></div>
  <div class="content">
    <div class="brand"><img src="${assets.icon}" alt="" /><span>Kites</span></div>
    <div class="kicker">Manga translator for Chrome</div>
    <h1>Translate the page<br /><span>in place.</span></h1>
    <p class="sub">On-device in local mode · 50+ languages</p>
  </div>
  <div class="footer">
    <span><strong>Kites</strong> · Free and open source (GPLv3)</span>
    <span class="cta">Install Kites</span>
  </div>
</body>
</html>`;

const marqueeHtml = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  ${baseCss}
  html, body { width: 1400px; height: 560px; }
  .bg { left: auto; right: 0; width: 66%; object-position: center right; filter: brightness(0.8) saturate(1.08); }
  .shade {
    background: linear-gradient(90deg, #050914 0%, rgba(5, 9, 20, 0.97) 38%, rgba(5, 9, 20, 0.62) 60%, rgba(5, 9, 20, 0.06) 100%);
  }
  .topbar {
    position: absolute;
    z-index: 2;
    top: 30px;
    left: 70px;
    right: 56px;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .brand { font-size: 22px; }
  .brand img { width: 30px; height: 30px; }
  .context { color: #64748b; font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; }
  .content { position: absolute; z-index: 2; top: 122px; left: 70px; width: 620px; }
  .kicker { padding: 5px 12px; font-size: 10px; }
  h1 { margin-top: 12px; font-size: 58px; }
  .sub { margin-top: 13px; max-width: 570px; font-size: 17px; line-height: 1.45; }
  .proof { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 20px; }
  .proof span {
    padding: 5px 11px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.04);
    color: #cbd5e1;
    font-size: 12px;
    font-weight: 600;
  }
  .footer {
    position: absolute;
    z-index: 2;
    left: 70px;
    right: 56px;
    bottom: 28px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-top: 12px;
    border-top: 1px solid rgba(255, 255, 255, 0.09);
    font-size: 11px;
  }
  .cta { font-size: 10px; }
</style>
</head>
<body>
  <img class="bg" src="${assets.hero}" alt="" />
  <div class="shade"></div>
  <div class="topbar">
    <div class="brand"><img src="${assets.icon}" alt="" /><span>Kites</span></div>
    <div class="context">Manga &amp; webtoon translator</div>
  </div>
  <div class="content">
    <div class="kicker">In-place translation</div>
    <h1>Translate the page<br /><span>in place.</span></h1>
    <p class="sub">Bubble-aware OCR, clean background, and lettering that fits the artwork.</p>
    <div class="proof">
      <span>On-device in local mode</span>
      <span>Optional cloud pool</span>
      <span>Chapter reader</span>
      <span>Studio editor</span>
    </div>
  </div>
  <div class="footer">
    <span><strong>Kites</strong> · Free and open source (GPLv3)</span>
    <span class="cta">Install Kites</span>
  </div>
</body>
</html>`;

/**
 * Render one tile and verify it did not overflow.
 * @param {import('puppeteer').Page} page Reused page.
 * @param {object} tile Tile definition.
 * @param {string} tile.name Output filename.
 * @param {string} tile.html Full document HTML.
 * @param {number} tile.width Expected viewport width.
 * @param {number} tile.height Expected viewport height.
 * @returns {Promise<void>}
 */
async function renderTile(page, tile) {
  await page.setViewport({ width: tile.width, height: tile.height, deviceScaleFactor: 1 });
  await page.setContent(tile.html, { waitUntil: 'load' });

  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    text: document.body.innerText,
  }));

  if (layout.scrollWidth > tile.width + 1 || layout.scrollHeight > tile.height + 1) {
    throw new Error(`Layout overflow in ${tile.name}: ${layout.scrollWidth}x${layout.scrollHeight}`);
  }
  assertCleanCopy(layout.text, tile.name);

  const targetFile = path.join(outDir, tile.name);
  await page.screenshot({ path: targetFile, type: 'jpeg', quality: JPEG_QUALITY });
  console.log(`Generated: ${targetFile}`);
}

/**
 * Render the small and marquee promo tiles.
 * @returns {Promise<void>}
 */
async function run() {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();

  try {
    await renderTile(page, {
      name: 'small_promo_tile_440x280.jpg',
      html: smallHtml,
      width: 440,
      height: 280,
    });
    await renderTile(page, {
      name: 'marquee_promo_tile_1400x560.jpg',
      html: marqueeHtml,
      width: 1400,
      height: 560,
    });
  } finally {
    await page.close();
    await browser.close();
  }
}

run().catch((error) => {
  console.error('Error generating promo tiles:', error);
  process.exit(1);
});
