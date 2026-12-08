// e2e:not-a-test — visual-generation tool; it is not part of the gating browser suite.
// Claims: language count and the optional cloud pool are from
// chrome_store/CHROME_STORE_DESCRIPTION.md; feature names are from README.md.
// Keep site names, vendor names, model names, and account details out of the rendered copy
// and visible screenshots. Store review rejected earlier submissions for those.
//
// Hallmark run (v2.0.0): theme Spore, dealt 3/3 for genre atmospheric. The theme's accent is
// replaced by Kites' own pink because the approved identity outranks a dealt theme.
import puppeteer from 'puppeteer';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { assertCleanCopy, createAssetReader } from './store-banner-kit.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.resolve(rootDir, 'chrome_store');
const uploadDir = path.join(outDir, 'upload_to_chromestore');
const fontDir = path.join(outDir, 'fonts');
const dumpDir = path.join(os.tmpdir(), 'kites-store-banners');
const WIDTH = 1280;
const HEIGHT = 800;
const JPEG_QUALITY = 95;

const getBase64 = createAssetReader(rootDir);

/**
 * Cut a screenshot down to the region that carries the feature. Product screenshots
 * bring their own browser chrome and address row, and a store asset may not show a
 * real site name, so every capture is cropped above or below that row here rather
 * than patched with a cover-up in the layout.
 * @param {string} dataUrl Source image as a data URL.
 * @param {{x: number, y: number, width: number, height: number}} box Crop box in source pixels.
 * @returns {Promise<string>} Cropped image as a data URL.
 */
async function cropAsset(dataUrl, { x, y, width, height }) {
  const image = await loadImage(Buffer.from(dataUrl.split(',')[1], 'base64'));
  const canvas = createCanvas(width, height);
  canvas.getContext('2d').drawImage(image, x, y, width, height, 0, 0, width, height);
  return `data:image/jpeg;base64,${canvas.toBuffer('image/jpeg', 92).toString('base64')}`;
}

const assets = {
  heroIcon: getBase64('public/icons/icon128.png'),
  before: getBase64('README_images/input/demo2.jpeg'),
  after: getBase64('README_images/result/demo2_result.png'),
  // Chapter reader: header and address row cut, page list kept for the Fast Scan proof.
  reader: await cropAsset(getBase64('README_images/UI-feature/reader-panel.jpg'), { x: 0, y: 280, width: 682, height: 870 }),
  // Hover demo: browser bar and the demo's caption strip cut, the badge and artwork kept.
  hover: await cropAsset(getBase64('README_images/UI-feature/hover-inplace-preview.png'), { x: 0, y: 100, width: 1240, height: 950 }),
  // Quick controls: address row cut, language and mode controls kept.
  quick: await cropAsset(getBase64('README_images/UI-feature/main-panel.jpg'), { x: 0, y: 196, width: 660, height: 654 }),
  advanced: getBase64('README_images/UI-feature/setting-panel-advanced.jpg'),
  // Studio: address bar cut.
  studio: await cropAsset(getBase64('README_images/UI-feature/kite_studio_editing.jpg'), { x: 0, y: 92, width: 2700, height: 1490 }),
};

/**
 * Inline a local WOFF2 file as a CSS data URI so the renderer needs no network.
 * @param {string} file Absolute font path.
 * @returns {string} `@font-face` source value.
 */
function fontSource(file) {
  return `url("data:font/woff2;base64,${fs.readFileSync(file).toString('base64')}") format("woff2")`;
}

const fontCss = `
  @font-face {
    font-family: "Young Serif";
    font-style: normal;
    font-weight: 400;
    font-display: block;
    src: ${fontSource(path.join(fontDir, 'ys-latin.woff2'))};
  }
  @font-face {
    font-family: "Instrument Sans";
    font-style: normal;
    font-weight: 400 600;
    font-display: block;
    src: ${fontSource(path.join(fontDir, 'is-latin.woff2'))};
  }
`;

// The stamp is the first thing in the stylesheet, as Hallmark's Floor requires.
const tokensCss = `
  /* Hallmark · theme: spore (cellar) · genre: atmospheric · accent: Kites pink oklch(64% 0.235 8) · canvas 1280x800 · store screenshot set */
  /* Hallmark · pre-emit critique: P4 H4 E4 S3 R4 V4 · weakest: S, a hero band over cards could be any dark launch; led with the product's own plates, a roman serif and a hard split instead */
  /* Hallmark · waive 66 · the credit line is legal attribution for demo2 · third-party artwork must stay credited on a public store asset */
  :root {
    --color-paper: oklch(15% 0.012 60);
    --color-paper-2: oklch(19% 0.014 58);
    --color-paper-3: oklch(24% 0.02 50);
    --color-ink: oklch(93% 0.022 85);
    --color-ink-2: oklch(84% 0.022 78);
    --color-muted: oklch(67% 0.02 70);
    --color-rule: oklch(31% 0.016 60);
    --color-accent: oklch(64% 0.235 8);
    --color-accent-ink: oklch(15% 0.012 60);

    --font-display: "Young Serif", Georgia, serif;
    --font-body: "Instrument Sans", ui-sans-serif, system-ui, sans-serif;

    --space-1: 8px;
    --space-2: 12px;
    --space-3: 16px;
    --space-4: 24px;
    --space-5: 32px;
    --space-6: 48px;
    --space-7: 64px;
    --space-8: 96px;

    --text-display: 62px;
    --text-body: 18px;
    --text-label: 13px;

    --radius-plate: 10px;
    --tracking-display: -0.012em;
    --shadow-plate: 0 18px 44px oklch(8% 0.01 60 / 0.45);
    --hair-ink: oklch(93% 0.022 85 / 0.08);
    --grain: 0.13;
  }
`;

const baseCss = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${WIDTH}px; height: ${HEIGHT}px; overflow: clip; }
  ::selection { background-color: var(--color-accent); color: var(--color-accent-ink); }
  html { scrollbar-color: var(--color-paper-3) var(--color-paper); }
  body {
    position: relative;
    background-color: var(--color-paper);
    color: var(--color-ink);
    font-family: var(--font-body);
    font-size: var(--text-body);
    line-height: 1.55;
    overflow-x: clip;
  }
  body::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 40;
    opacity: var(--grain);
    mix-blend-mode: screen;
    pointer-events: none;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2'/%3E%3CfeColorMatrix values='0 0 0 0 0.6 0 0 0 0 0.55 0 0 0 0 0.45 0 0 0 0.35'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url(%23n)'/%3E%3C/svg%3E");
  }
  .canvas { position: relative; width: ${WIDTH}px; height: ${HEIGHT}px; }

  .wordmark {
    position: absolute;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    top: var(--space-6);
    left: var(--space-7);
  }
  .wordmark img { width: 28px; height: 28px; border-radius: 8px; }
  .wordmark span {
    font-family: var(--font-display);
    font-weight: 400;
    font-size: 22px;
    line-height: 1;
    letter-spacing: var(--tracking-display);
    color: var(--color-ink);
  }

  h1 {
    position: absolute;
    z-index: 20;
    top: 116px;
    left: var(--space-7);
    font-family: var(--font-display);
    font-weight: 400;
    font-size: var(--text-display);
    line-height: 1.04;
    letter-spacing: var(--tracking-display);
    color: var(--color-ink);
    overflow-wrap: break-word;
    min-width: 0;
    text-wrap: balance;
  }

  .lede {
    position: absolute;
    z-index: 20;
    left: var(--space-7);
    color: var(--color-ink-2);
    font-size: var(--text-body);
    line-height: 1.55;
    max-width: 34ch;
  }

  .credit {
    position: absolute;
    z-index: 20;
    left: var(--space-7);
    color: var(--color-muted);
    font-size: var(--text-label);
    line-height: 1.4;
  }

  .plate {
    position: absolute;
    overflow: hidden;
    border-radius: var(--radius-plate);
    background-color: var(--color-paper-3);
    box-shadow: inset 0 0 0 1px var(--hair-ink);
  }
  .plate img { display: block; width: 100%; height: 100%; object-fit: cover; }
  .plate--key { box-shadow: 0 0 0 2px var(--color-accent), var(--shadow-plate), inset 0 0 0 1px var(--hair-ink); }
  .plate--soft { opacity: 0.86; }

  .split-ground {
    position: absolute;
    z-index: 10;
    inset: 0 auto 0 0;
    width: 512px;
    background-color: var(--color-paper);
  }
  .split-shot {
    position: absolute;
    inset: 0 0 0 512px;
    overflow: hidden;
  }
  .split-shot img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    filter: saturate(0.82) contrast(1.04) sepia(0.06);
  }
`;

const slideCss = {
  s1: `
    .s1 h1 { width: 560px; }
    .s1 .lede { top: 288px; width: 350px; }
    .s1 .credit { top: 372px; }
    .s1 .plate-a { left: var(--space-7); top: 404px; width: 252px; height: 356px; }
    .s1 .plate-a img { object-position: 50% 16%; }
    .s1 .plate-b { left: 700px; top: 88px; width: 468px; height: 662px; }
    .s1 .plate-b img { object-position: 50% 0; }
  `,
  s2: `
    .s2 h1 { width: 430px; }
    .s2 .lede { top: 340px; width: 340px; }
    .s2 .plate { left: 676px; top: 40px; width: 480px; height: 720px; }
    .s2 .plate img { object-position: 50% 46%; }
  `,
  s3: `
    .s3 h1 { top: 168px; width: 392px; font-size: 56px; }
    .s3 .lede { top: 436px; width: 330px; }
    .s3 .wordmark { top: var(--space-6); }
    .s3 .split-shot img { object-position: 30% 50%; }
  `,
  s4: `
    .s4 h1 { width: 420px; }
    .s4 .lede { top: 304px; width: 340px; }
    .s4 .plate-a { left: 604px; top: 148px; width: 390px; height: 386px; }
    .s4 .plate-a img { object-position: 50% 0; }
    .s4 .plate-b { left: 856px; top: 356px; width: 372px; height: 360px; }
    .s4 .plate-b img { object-position: 50% 0; }
  `,
  s5: `
    .s5 h1 { width: 600px; }
    .s5 .lede { top: 300px; width: 360px; }
    .s5 .plate { left: var(--space-7); top: 384px; width: 1136px; height: 620px; }
    .s5 .plate img { object-position: 0 0; }
  `,
};

/**
 * Compose one 1280x800 store screenshot document.
 * @param {string} name Output file name.
 * @param {string} slug Class name carrying the slide's composition CSS.
 * @param {string} body Markup for the composition.
 * @returns {string} Complete HTML document.
 */
function renderSlide(name, slug, body) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Kites store screenshot ${name}</title>
  <meta name="description" content="Kites Chrome Web Store screenshot: ${name}" />
  <style>${tokensCss}${fontCss}${baseCss}${slideCss[slug]}</style>
</head>
<body>
  <div class="canvas ${slug}">
    <div class="wordmark"><img src="${assets.heroIcon}" alt="" /><span>Kites</span></div>
    ${body}
  </div>
</body>
</html>`;
}

const slides = [
  {
    name: '1_translate_english.jpg',
    slug: 's1',
    html: renderSlide('in-place translation', 's1', `
      <h1>Translated in place</h1>
      <p class="lede">Each bubble is cleaned and reset inside the artwork.</p>
      <p class="credit">Art by @09ra_19ra</p>
      <div class="plate plate-a plate--soft"><img src="${assets.before}" alt="Original Japanese manga page" /></div>
      <div class="plate plate-b plate--key"><img src="${assets.after}" alt="The same page with the bubbles translated into English" /></div>`),
  },
  {
    name: '2_translate_vietnamese.jpg',
    slug: 's2',
    html: renderSlide('whole chapter', 's2', `
      <h1>A whole chapter at once</h1>
      <p class="lede">Fast Scan queues every page, then translates the run.</p>
      <div class="plate plate--key"><img src="${assets.reader}" alt="Kites chapter reader listing five scanned pages with Fast Scan and Translate selected pages" /></div>`),
  },
  {
    name: '3_hover_in_place.jpg',
    slug: 's3',
    html: renderSlide('hover translation', 's3', `
      <div class="split-ground"></div>
      <div class="split-shot"><img src="${assets.hover}" alt="A Kites translate badge floating over a panel on a web page" /></div>
      <h1>Translate the panel you are on</h1>
      <p class="lede">Hover the artwork and click the badge.</p>`),
  },
  {
    name: '4_extension_ui_settings.jpg',
    slug: 's4',
    html: renderSlide('reading controls', 's4', `
      <h1>Language, mode, engine</h1>
      <p class="lede">On-device by default, with an optional cloud pool.</p>
      <div class="plate plate-a"><img src="${assets.quick}" alt="Kites popup with source and target language, auto-translate and the studio action" /></div>
      <div class="plate plate-b plate--key"><img src="${assets.advanced}" alt="Kites advanced settings for selection method, queue, history and custom APIs" /></div>`),
  },
  {
    name: '5_kites_studio.jpg',
    slug: 's5',
    html: renderSlide('studio editor', 's5', `
      <h1>Fix the lettering yourself</h1>
      <p class="lede">Editable bubbles, live reflow, and 1:1 export.</p>
      <div class="plate plate--key"><img src="${assets.studio}" alt="Kites Studio with an editable speech bubble on a translated page" /></div>`),
  },
];

/**
 * Render all five slides, write the JPEGs, and mirror them to the upload folder.
 * The upload folder is cleared of stale JPGs first so one picture never has two names.
 * @returns {Promise<void>}
 */
async function run() {
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(uploadDir, { recursive: true });
  fs.mkdirSync(dumpDir, { recursive: true });

  for (const stale of fs.readdirSync(uploadDir)) {
    if (stale.endsWith('.jpg')) {
      fs.unlinkSync(path.join(uploadDir, stale));
    }
  }

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });

  try {
    for (const slide of slides) {
      fs.writeFileSync(path.join(dumpDir, `${slide.slug}.html`), slide.html);
      await page.setContent(slide.html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);

      const layout = await page.evaluate(() => {
        const clipped = [...document.querySelectorAll('h1, .lede, .credit, .wordmark')]
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.left < 0 || rect.top < 0 || rect.right > 1280 || rect.bottom > 800;
          })
          .map((element) => `${element.className || element.tagName}:${Math.round(element.getBoundingClientRect().top)}`);
        return {
          scrollWidth: document.documentElement.scrollWidth,
          scrollHeight: document.documentElement.scrollHeight,
          clipped,
        };
      });

      if (layout.scrollWidth > WIDTH || layout.scrollHeight > HEIGHT || layout.clipped.length > 0) {
        throw new Error(`Layout overflow in ${slide.name}: ${JSON.stringify(layout)}`);
      }

      const visibleCopy = await page.evaluate(() => document.body.innerText);
      assertCleanCopy(visibleCopy, slide.name);

      const targetFile = path.join(outDir, slide.name);
      await page.screenshot({ path: targetFile, type: 'jpeg', quality: JPEG_QUALITY });
      fs.copyFileSync(targetFile, path.join(uploadDir, slide.name));
      console.log(`Generated: ${slide.name}`);
    }
  } finally {
    await page.close();
    await browser.close();
  }

  console.log(`All 5 store banners written to chrome_store/ and mirrored to chrome_store/upload_to_chromestore/.`);
  console.log(`HTML for linting: ${dumpDir}`);
}

run().catch((error) => {
  console.error('Error generating store banners:', error);
  process.exit(1);
});
