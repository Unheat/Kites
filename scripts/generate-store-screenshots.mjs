// e2e:not-a-test — research, visual-generation or diagnostic tool; it is not part of the gating browser suite.
// Claims: 50+ target languages and the 100/day optional cloud pool are from
// chrome_store/CHROME_STORE_DESCRIPTION.md; feature names are from README.md.
// Keep site names, vendor names, model names, and account details out of the rendered copy
// and visible screenshots. Store review rejected earlier submissions for those.
import puppeteer from 'puppeteer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.resolve(rootDir, 'chrome_store');
const uploadDir = path.join(outDir, 'upload_to_chromestore');
const WIDTH = 1280;
const HEIGHT = 800;
const JPEG_QUALITY = 95;

/**
 * Read an image from the repository and return it as a data URL.
 * @param {string} relPath Repository-relative image path.
 * @returns {string} Base64 data URL suitable for an HTML img src.
 */
function getBase64(relPath) {
  const absPath = path.resolve(rootDir, relPath);
  const data = fs.readFileSync(absPath);
  const ext = path.extname(relPath).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
  return `data:${mime};base64,${data.toString('base64')}`;
}

const assets = {
  heroIcon: getBase64('public/icons/icon128.png'),
  before: getBase64('README_images/input/demo2.jpeg'),
  after: getBase64('README_images/result/demo2_result.png'),
  chapterPanel: getBase64('README_images/UI-feature/reader-panel.jpg'),
  hoverShot: getBase64('README_images/UI-feature/hover-inplace-preview.png'),
  quickPanel: getBase64('README_images/UI-feature/main-panel.jpg'),
  advancedPanel: getBase64('README_images/UI-feature/setting-panel-advanced.jpg'),
  studioShot: getBase64('README_images/UI-feature/kite_studio_editing.jpg'),
};

const baseCss = `
  :root {
    --accent: #ff2a6d;
    --accent-soft: #ff9bb5;
    --accent-2: #ff8fb1;
    --ink: #f8fafc;
    --muted: #a7b4c8;
    --line: rgba(255, 255, 255, 0.11);
    --panel: rgba(15, 23, 42, 0.78);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; }
  body {
    position: relative;
    display: flex;
    flex-direction: column;
    padding: 20px 44px 16px;
    color: var(--ink);
    background:
      radial-gradient(ellipse at 50% -15%, var(--glow, rgba(255, 42, 109, 0.22)) 0%, rgba(5, 9, 20, 0) 58%),
      #050914;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  }
  body::before {
    content: "";
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(255, 255, 255, 0.025) 1px, transparent 1px),
      linear-gradient(90deg, rgba(255, 255, 255, 0.025) 1px, transparent 1px);
    background-size: 52px 52px;
    mask-image: linear-gradient(180deg, rgba(0, 0, 0, 0.55), transparent 72%);
    -webkit-mask-image: linear-gradient(180deg, rgba(0, 0, 0, 0.55), transparent 72%);
    pointer-events: none;
  }
  .topbar {
    position: relative;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 34px;
    flex-shrink: 0;
  }
  .brand { display: flex; align-items: center; gap: 9px; font-size: 18px; font-weight: 800; letter-spacing: -0.3px; }
  .brand img { width: 26px; height: 26px; border-radius: 7px; box-shadow: 0 8px 22px rgba(255, 42, 109, 0.22); }
  .context {
    color: #64748b;
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.13em;
    text-transform: uppercase;
  }
  .header {
    position: relative;
    z-index: 2;
    flex-shrink: 0;
    margin: 4px 0 12px;
    text-align: center;
  }
  .kicker {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin-bottom: 9px;
    padding: 4px 11px;
    border: 1px solid rgba(255, 42, 109, 0.32);
    border-radius: 999px;
    background: rgba(255, 42, 109, 0.11);
    color: var(--accent-soft);
    font-size: 10.5px;
    font-weight: 800;
    letter-spacing: 0.13em;
    text-transform: uppercase;
  }
  .kicker::before {
    content: "";
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 10px rgba(255, 42, 109, 0.8);
  }
  h1 {
    max-width: 1040px;
    margin: 0 auto;
    color: #ffffff;
    font-size: 38px;
    font-weight: 900;
    letter-spacing: -1.2px;
    line-height: 1.05;
    text-wrap: balance;
  }
  h1 span { color: var(--accent-2); }
  .sub {
    max-width: 900px;
    margin: 9px auto 0;
    color: var(--muted);
    font-size: 16.5px;
    font-weight: 400;
    line-height: 1.42;
  }
  .proof {
    display: flex;
    justify-content: center;
    gap: 7px;
    margin-top: 11px;
  }
  .proof span {
    padding: 4px 10px;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.035);
    color: #cbd5e1;
    font-size: 11.5px;
    font-weight: 600;
  }
  .main { position: relative; z-index: 2; flex: 1; min-height: 0; }
  .footer {
    position: relative;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    margin-top: 9px;
    padding-top: 9px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    color: #64748b;
    font-size: 11px;
    letter-spacing: 0.02em;
  }
  .footer strong { color: #cbd5e1; font-weight: 650; }
  .cta {
    padding: 4px 11px;
    border: 1px solid rgba(255, 42, 109, 0.4);
    border-radius: 999px;
    background: rgba(255, 42, 109, 0.1);
    color: #ffb3c6;
    font-size: 10.5px;
    font-weight: 800;
    letter-spacing: 0.04em;
  }
  .window-bar {
    display: flex;
    align-items: center;
    gap: 7px;
    flex-shrink: 0;
    height: 36px;
    padding: 0 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.09);
    background: #111827;
  }
  .dot { width: 8px; height: 8px; border-radius: 50%; }
  .dot-red { background: #ef4444; }
  .dot-yellow { background: #f59e0b; }
  .dot-green { background: #10b981; }
  .window-title { margin-left: 5px; color: #94a3b8; font-size: 11px; font-weight: 550; }
  .window-pills { display: flex; gap: 5px; margin-left: auto; }
  .window-pill {
    padding: 2px 7px;
    border: 1px solid rgba(255, 42, 109, 0.3);
    border-radius: 4px;
    background: rgba(255, 42, 109, 0.12);
    color: #ff9bb5;
    font-size: 9px;
    font-weight: 700;
  }
  .url-mask {
    position: absolute;
    z-index: 10;
    display: flex;
    align-items: center;
    overflow: hidden;
    padding-left: 7px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 5px;
    background: #141b2a;
    color: #cbd5e1;
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.02em;
    white-space: nowrap;
    pointer-events: none;
  }
  .feature {
    padding: 9px 11px;
    border: 1px solid var(--line);
    border-radius: 11px;
    background: rgba(15, 23, 42, 0.72);
  }
  .feature h3 { margin-bottom: 2px; color: #f1f5f9; font-size: 13px; font-weight: 750; }
  .feature p { color: #94a3b8; font-size: 11.5px; line-height: 1.35; }
  .feature .accent { color: var(--accent-soft); }
`;

const compareCss = `
  .compare {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 42px minmax(0, 1fr);
    gap: 18px;
    align-items: center;
    height: 100%;
  }
  .compare-card {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    height: 500px;
    padding: 10px;
    border: 1px solid var(--line);
    border-radius: 16px;
    background: linear-gradient(180deg, rgba(15, 23, 42, 0.9), rgba(2, 6, 23, 0.96));
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
  }
  .compare-card.after {
    border-color: rgba(255, 42, 109, 0.45);
    box-shadow: 0 24px 70px rgba(255, 42, 109, 0.16);
  }
  .compare-card img {
    display: block;
    width: auto;
    max-width: 100%;
    height: 476px;
    border-radius: 8px;
    object-fit: contain;
  }
  .tag {
    position: absolute;
    top: -11px;
    left: 50%;
    transform: translateX(-50%);
    padding: 3px 10px;
    border-radius: 999px;
    font-size: 9.5px;
    font-weight: 800;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    white-space: nowrap;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
  }
  .tag.before { border: 1px solid #475569; background: #334155; color: #cbd5e1; }
  .tag.after { border: 1px solid rgba(255, 255, 255, 0.22); background: linear-gradient(135deg, #e11d48, #ff2a6d); color: #ffffff; }
  .arrow {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 7px;
    color: var(--accent-soft);
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }
  .arrow .circle {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    border: 1px solid rgba(255, 42, 109, 0.45);
    border-radius: 50%;
    background: rgba(255, 42, 109, 0.12);
    color: #ff9bb5;
    font-size: 16px;
  }
  .artist {
    position: absolute;
    right: 16px;
    bottom: -10px;
    padding: 2px 8px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.96);
    color: #cbd5e1;
    font-size: 9px;
    font-weight: 600;
  }
`;

const chapterCss = `
  .chapter {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 300px;
    gap: 22px;
    align-items: center;
    height: 100%;
  }
  .reader {
    display: flex;
    flex-direction: column;
    height: 520px;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: #0b1120;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
  }
  .reader-body {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    background: #020617;
  }
  .reader-body img { display: block; width: 100%; height: 100%; object-fit: contain; }
  .side { display: flex; flex-direction: column; gap: 9px; justify-content: center; }
  .panel-shot {
    position: relative;
    height: 300px;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 11px;
    background: #0b1120;
    box-shadow: 0 16px 36px rgba(0, 0, 0, 0.5);
  }
  .panel-shot img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; }
  .panel-shot .url-mask { top: 14.5%; left: 6%; width: 50%; height: 9.5%; font-size: 8.5px; }
  .caption { color: #64748b; font-size: 9.5px; text-align: center; }
`;

const hoverCss = `
  .hover {
    display: grid;
    grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
    gap: 34px;
    align-items: center;
    height: 100%;
  }
  .browser {
    display: flex;
    flex-direction: column;
    height: 520px;
    padding: 12px;
    border: 1px solid rgba(255, 42, 109, 0.28);
    border-radius: 18px;
    background: rgba(15, 23, 42, 0.82);
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5), 0 0 32px rgba(255, 42, 109, 0.1);
  }
  .browser-bar { display: flex; align-items: center; gap: 7px; height: 30px; padding: 0 4px; }
  .url-box {
    flex: 1;
    margin-left: 7px;
    padding: 3px 10px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    border-radius: 5px;
    background: rgba(2, 6, 23, 0.7);
    color: #94a3b8;
    font-size: 10px;
  }
  .shot {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 10px;
    background: #020617;
  }
  .shot img { display: block; width: 100%; margin-top: -84px; }
  .features { display: flex; flex-direction: column; gap: 9px; }
  .feature { display: flex; gap: 10px; align-items: flex-start; }
  .feature .num {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    border: 1px solid rgba(255, 42, 109, 0.35);
    border-radius: 8px;
    background: rgba(255, 42, 109, 0.12);
    color: #ff9bb5;
    font-size: 10px;
    font-weight: 800;
  }
  .feature h3 { font-size: 13px; }
`;

const controlsCss = `
  .controls {
    display: grid;
    grid-template-columns: 404px 250px 296px;
    gap: 28px;
    align-items: center;
    justify-content: center;
    height: 100%;
  }
  .device { display: flex; flex-direction: column; align-items: center; gap: 7px; }
  .device-frame {
    position: relative;
    padding: 8px;
    border: 1px solid var(--line);
    border-radius: 16px;
    background: rgba(15, 23, 42, 0.88);
    box-shadow: 0 24px 56px rgba(0, 0, 0, 0.55);
  }
  .device-frame img { display: block; width: auto; height: 500px; border-radius: 10px; }
  .device-caption { color: #94a3b8; font-size: 10.5px; text-align: center; }
  .device-caption strong { display: block; margin-bottom: 1px; color: #e2e8f0; font-size: 11.5px; font-weight: 700; }
  .controls .main-url { top: 13%; left: 7%; width: 55%; height: 8%; font-size: 9px; }
  .mid { display: flex; flex-direction: column; gap: 9px; }
`;

const studioCss = `
  .studio {
    display: flex;
    flex-direction: column;
    height: 536px;
    overflow: hidden;
    border: 1px solid var(--line);
    border-radius: 14px;
    background: #0b1120;
    box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5), 0 0 30px rgba(255, 42, 109, 0.1);
  }
  .studio-body { position: relative; flex: 1; min-height: 0; overflow: hidden; background: #020617; }
  .studio-body img { display: block; width: 100%; height: 100%; object-fit: cover; object-position: top; }
  .studio-url { top: 16px; left: 30%; width: 56%; height: 32px; font-size: 10px; }
`;

/**
 * Build a complete 1280x800 slide with shared branding and a per-slide accent.
 * @param {object} slide Slide copy and layout.
 * @param {string} slide.kicker Small uppercase label above the headline.
 * @param {string} slide.headline Main headline; may contain a span for the accent.
 * @param {string} slide.subhead Supporting sentence.
 * @param {string[]} [slide.proof] Optional proof chips.
 * @param {string} slide.body HTML for the main visual area.
 * @param {string} slide.styles Slide-specific CSS.
 * @param {string} [slide.glow] CSS color for the top background glow.
 * @param {string} [slide.accent] CSS color for the headline accent.
 * @returns {string} Complete HTML document for Puppeteer.
 */
function renderSlide({ kicker, headline, subhead, proof = [], body, styles, glow, accent }) {
  const proofMarkup = proof.length
    ? `<div class="proof">${proof.map((item) => `<span>${item}</span>`).join('')}</div>`
    : '';

  return `<!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <title>Kites store banner</title>
      <style>${baseCss}${styles}</style>
    </head>
    <body style="--glow: ${glow || 'rgba(255, 42, 109, 0.22)'}; --accent-2: ${accent || '#ff8fb1'};">
      <header class="topbar">
        <div class="brand"><img src="${assets.heroIcon}" alt="" />Kites</div>
        <div class="context">Manga &amp; webtoon translator</div>
      </header>
      <div class="header">
        <div class="kicker">${kicker}</div>
        <h1>${headline}</h1>
        <p class="sub">${subhead}</p>
        ${proofMarkup}
      </div>
      <main class="main">${body}</main>
      <footer class="footer">
        <span><strong>Kites</strong> · Free and open source (GPLv3)</span>
        <span class="cta">Install Kites</span>
      </footer>
    </body>
    </html>`;
}

const slides = [
  {
    name: '1_translate_english.jpg',
    uploadName: '1_before_after_translation.jpg',
    html: renderSlide({
      kicker: 'In-place translation',
      headline: 'Translate the page <span>in place</span>',
      subhead: 'Kites detects each speech bubble, cleans the original text, and fits the translation back into the artwork.',
      proof: ['Japanese to English', 'Bubble-aware OCR', '50+ target languages'],
      styles: compareCss,
      glow: 'rgba(255, 42, 109, 0.24)',
      accent: '#ff9bb5',
      body: `
        <div class="compare">
          <div class="compare-card">
            <div class="tag before">Original raw scan</div>
            <img src="${assets.before}" alt="Original Japanese manga page" />
            <div class="artist">@09ra_19ra</div>
          </div>
          <div class="arrow">
            <div class="circle">→</div>
            <span>Kites</span>
          </div>
          <div class="compare-card after">
            <div class="tag after">Translated in-page</div>
            <img src="${assets.after}" alt="The same manga page translated into English in place" />
          </div>
        </div>`,
    }),
  },
  {
    name: '2_translate_vietnamese.jpg',
    uploadName: '2_chapter_reader_fast_scan.jpg',
    html: renderSlide({
      kicker: 'Chapter reader',
      headline: 'Translate a whole chapter <span>at once</span>',
      subhead: 'Fast Scan collects lazy-loaded pages, then batch translation handles the chapter in Webtoon, single-page, or spread view.',
      styles: chapterCss,
      glow: 'rgba(168, 85, 247, 0.26)',
      accent: '#d8b4fe',
      body: `
        <div class="chapter">
          <div class="reader">
            <div class="window-bar">
              <div class="dot dot-red"></div><div class="dot dot-yellow"></div><div class="dot dot-green"></div>
              <span class="window-title">Kites Chapter Reader</span>
              <div class="window-pills">
                <span class="window-pill">Webtoon</span>
                <span class="window-pill">Single</span>
                <span class="window-pill">Spread</span>
                <span class="window-pill">Translate chapter</span>
              </div>
            </div>
            <div class="reader-body">
              <img src="${assets.after}" alt="Translated manga page inside the Kites chapter reader" />
            </div>
          </div>
          <div class="side">
            <div class="panel-shot">
              <img src="${assets.chapterPanel}" alt="Kites page list with Fast Scan and batch translation controls" />
              <div class="url-mask">example.com</div>
            </div>
            <div class="feature">
              <h3 class="accent">Fast Scan</h3>
              <p>Auto-scrolls the page to collect lazy-loaded images.</p>
            </div>
            <div class="feature">
              <h3>Batch translate</h3>
              <p>Queue the whole chapter, then read or export it.</p>
            </div>
            <div class="feature">
              <h3>ZIP export</h3>
              <p>Numbered pages, ready for offline reading.</p>
            </div>
          </div>
        </div>`,
    }),
  },
  {
    name: 'inplace_hover_translate.jpg',
    uploadName: '3_hover_in_place_reading.jpg',
    html: renderSlide({
      kicker: 'Hover translation',
      headline: "Translate the panel <span>you're reading</span>",
      subhead: 'Hover a comic image and click the Kites badge. The translation appears in the artwork.',
      styles: hoverCss,
      glow: 'rgba(244, 63, 94, 0.24)',
      accent: '#fda4af',
      body: `
        <div class="hover">
          <div class="browser">
            <div class="browser-bar">
              <div class="dot dot-red"></div><div class="dot dot-yellow"></div><div class="dot dot-green"></div>
              <div class="url-box">example.com/chapter/12</div>
            </div>
            <div class="shot">
              <img src="${assets.hoverShot}" alt="A Kites translate badge floating over a comic panel" />
            </div>
          </div>
          <div class="features">
            <div class="feature">
              <div class="num">01</div>
              <div><h3>Hover button</h3><p>A small badge appears over the image without shifting the page.</p></div>
            </div>
            <div class="feature">
              <div class="num">02</div>
              <div><h3>Pinned actions</h3><p>Keep a translate button on panels you revisit.</p></div>
            </div>
            <div class="feature">
              <div class="num">03</div>
              <div><h3>Auto-translate on scroll</h3><p>New panels enter the queue as you read.</p></div>
            </div>
            <div class="feature">
              <div class="num">04</div>
              <div><h3>Right-click menu</h3><p>Translate a comic image from the context menu.</p></div>
            </div>
          </div>
        </div>`,
    }),
  },
  {
    name: '4_extension_ui_settings.jpg',
    uploadName: '4_popup_and_engine_presets.jpg',
    html: renderSlide({
      kicker: 'Reading controls',
      headline: 'Choose the language, <span>mode, and engine</span>',
      subhead: 'One popup for source and target, hover or auto-translate, and on-device, cloud, or custom API.',
      styles: controlsCss,
      glow: 'rgba(56, 189, 248, 0.18)',
      accent: '#7dd3fc',
      body: `
        <div class="controls">
          <div class="device">
            <div class="device-frame">
              <img src="${assets.quickPanel}" alt="Kites popup showing source and target language, Auto-Translate, and reading actions" />
              <div class="url-mask main-url">example.com</div>
            </div>
            <div class="device-caption"><strong>Quick controls</strong>Language and reading mode</div>
          </div>
          <div class="mid">
            <div class="feature">
              <h3>4 reading modes</h3>
              <p>Hover, pinned, auto-scroll, or right-click.</p>
            </div>
            <div class="feature">
              <h3>On-device or cloud</h3>
              <p>Local AI needs no sign-up; the optional cloud pool has a daily limit.</p>
            </div>
            <div class="feature">
              <h3>Custom glossary</h3>
              <p>Keep names and honorifics consistent across a series.</p>
            </div>
          </div>
          <div class="device">
            <div class="device-frame">
              <img src="${assets.advancedPanel}" alt="Kites advanced settings for selection method, queue, history, custom APIs, and site rules" />
            </div>
            <div class="device-caption"><strong>Advanced controls</strong>Queue, history, and APIs</div>
          </div>
        </div>`,
    }),
  },
  {
    name: '3_kites_studio.jpg',
    uploadName: '5_kites_studio_canvas_editor.jpg',
    html: renderSlide({
      kicker: 'Built-in Studio',
      headline: 'Fix the lettering <span>in the same tab</span>',
      subhead: 'Kites Studio opens the translated page with editable bubbles, live reflow, and 1:1 export.',
      styles: studioCss,
      glow: 'rgba(217, 70, 239, 0.22)',
      accent: '#f0abfc',
      body: `
        <div class="studio">
          <div class="window-bar">
            <div class="dot dot-red"></div><div class="dot dot-yellow"></div><div class="dot dot-green"></div>
            <span class="window-title">Kites Studio</span>
            <div class="window-pills">
              <span class="window-pill">8-point handles</span>
              <span class="window-pill">Comic fonts</span>
              <span class="window-pill">PSD + PNG</span>
            </div>
          </div>
          <div class="studio-body">
            <img src="${assets.studioShot}" alt="Kites Studio showing an editable speech bubble on a translated manga page" />
            <div class="url-mask studio-url">example.com</div>
          </div>
        </div>`,
    }),
  },
];

/**
 * Render all five slides, write the JPEGs, and sync the store-upload copies.
 * @returns {Promise<void>}
 */
async function run() {
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(uploadDir, { recursive: true });

  console.log('Launching headless browser to generate all 5 store banners...');
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });

  try {
    for (const slide of slides) {
      await page.setContent(slide.html, { waitUntil: 'load' });

      const layout = await page.evaluate(() => {
        const width = 1280;
        const height = 800;
        const clipped = [...document.querySelectorAll('h1, .sub, .proof, .footer, .feature, .device-caption, .tag')]
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.left < -1 || rect.top < -1 || rect.right > width + 1 || rect.bottom > height + 1;
          })
          .map((element) => element.className || element.tagName);
        return {
          scrollWidth: document.documentElement.scrollWidth,
          scrollHeight: document.documentElement.scrollHeight,
          clipped,
        };
      });

      if (layout.scrollWidth > WIDTH + 2 || layout.scrollHeight > HEIGHT + 2 || layout.clipped.length > 0) {
        throw new Error(`Layout overflow in ${slide.name}: ${JSON.stringify(layout)}`);
      }

      const targetFile = path.join(outDir, slide.name);
      await page.screenshot({ path: targetFile, type: 'jpeg', quality: JPEG_QUALITY });
      fs.copyFileSync(targetFile, path.join(uploadDir, slide.uploadName));
      console.log(`Generated: ${targetFile}`);
      console.log(`Synced:    ${path.join(uploadDir, slide.uploadName)}`);
    }
  } finally {
    await page.close();
    await browser.close();
  }

  console.log('All 5 store banners created in chrome_store/ and upload_to_chromestore/.');
}

run().catch((error) => {
  console.error('Error generating store banners:', error);
  process.exit(1);
});
