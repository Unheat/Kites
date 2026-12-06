import puppeteer from 'puppeteer';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Path to the unpacked extension (where vite builds to)
const extensionPath = path.join(__dirname, '..', 'dist');
const TEST_URL = 'https://en.wikipedia.org/wiki/Manga';
const TRANSLATE_TIMEOUT_MS = 120_000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Drives the built extension the way a user does: open the page, scroll the target
 * image into the viewport, hover it with a real mouse move, click the overlay button
 * and wait for the baked image URL. Fails with a non-zero exit when any step breaks.
 */
(async () => {
  console.log('[Puppeteer] Launching Chrome with Kites extension...');
  const browser = await puppeteer.launch({
    headless: false, // Must be false to load extensions
    // The Node-side poll below keeps every CDP call short; this only needs to cover
    // one evaluate + one navigation, not the whole translation.
    protocolTimeout: TRANSLATE_TIMEOUT_MS + 60_000,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      '--no-sandbox',
    ],
  });

  const consoleLines = [];
  // Attach console listeners to ALL targets (background worker, offscreen, popup, etc.)
  browser.on('targetcreated', async (target) => {
    try {
      const type = target.type();
      if (type === 'service_worker' || type === 'background_page' || type === 'page' || type === 'other') {
        const client = await target.createCDPSession();
        await client.send('Runtime.enable');
        client.on('Runtime.consoleAPICalled', (e) => {
          const args = e.args.map((a) => (a.value !== undefined ? a.value : a.description)).join(' ');
          const line = `[${type.toUpperCase()}] ${args}`;
          consoleLines.push(line);
          console.log(line);
        });
      }
    } catch (e) {
      // Ignore errors attaching to targets we can't attach to
    }
  });

  try {
    // 1. Wait a bit for the Service Worker to boot up
    console.log('[Puppeteer] Waiting for extension to boot (5s)...');
    await wait(5000);

    // Force the extension to use the 'simple' inpaint model so it doesn't try to download LaMa
    console.log('[Puppeteer] Forcing extension to use Simple inpaint tier...');
    const workerTarget = await browser.waitForTarget(
      (target) => target.type() === 'service_worker' || target.type() === 'background_page',
      { timeout: 15_000 }
    );
    const worker = await workerTarget.worker();
    await worker.evaluate(() => {
      return chrome.storage.local.set({
        popupState: {
          activeEngineId: 'gg-translate',
          activeInpaintId: 'simple',
          sourceLang: 'auto',
          targetLang: 'en',
          concurrency: 3,
        },
      });
    });

    // 2. Open a test page that has images (e.g., Wikipedia)
    console.log('[Puppeteer] Navigating to test page...');
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });

    page.on('console', (msg) => console.log(`[Browser Console] ${msg.type().toUpperCase()} ${msg.text()}`));
    page.on('pageerror', (err) => console.error('[Browser Error]', err));

    await page.goto(TEST_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });

    // 3. Find an image and bring it into the viewport. The content script only attaches
    // its hover control to images the user can actually point at, so an image below the
    // fold would never render a button.
    // The overlay root is created before the content script registers its document
    // listeners; hovering earlier makes the pointer invisible to the extension.
    console.log('[Puppeteer] Waiting for the content script overlay...');
    await page.waitForSelector('#kites-global-overlay', { timeout: 20_000 });
    await wait(500);

    console.log('[Puppeteer] Looking for images...');
    const target = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll('img'));
      const img = imgs.find((candidate) => candidate.getBoundingClientRect().width > 150);
      if (!img) return null;
      img.dataset.kitesE2eTarget = 'true';
      img.scrollIntoView({ block: 'center' });
      const rect = img.getBoundingClientRect();
      return { src: img.src, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });

    if (!target) {
      throw new Error('Could not find a large enough image to test on this page.');
    }
    console.log(`[Puppeteer] Found target image: ${target.src}`);

    // Wait for the hover control to attach (the content script uses a MutationObserver)
    await wait(600);

    console.log('[Puppeteer] Hovering the image with a real pointer move...');
    let buttonReady = false;
    for (let attempt = 1; attempt <= 3 && !buttonReady; attempt += 1) {
      // Re-read the box each attempt: Wikipedia reflows as lazy images resolve.
      const box = await page.evaluate(() => {
        const img = document.querySelector('[data-kites-e2e-target="true"]');
        if (!img) return null;
        img.scrollIntoView({ block: 'center' });
        const rect = img.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      });
      if (!box) throw new Error('The tagged image left the document before it could be hovered.');
      await page.mouse.move(4, 4);
      await wait(150);
      await page.mouse.move(box.x, box.y, { steps: 10 });
      try {
        await page.waitForSelector('#kites-translate-btn', { visible: true, timeout: 8000 });
        buttonReady = true;
      } catch {
        console.log(`[Puppeteer] Button not visible after hover (attempt ${attempt}/3), retrying...`);
        await wait(800);
      }
    }
    if (!buttonReady) {
      throw new Error('The Kites translate button never appeared after hovering the image.');
    }

    console.log('[Puppeteer] Clicking translate...');
    await page.evaluate(() => {
      const btn = document.querySelector('#kites-translate-btn');
      if (!btn) throw new Error('Kites translate button disappeared before the click.');
      btn.click();
    });

    // 4. Poll from Node so no single CDP call outlives the protocol timeout.
    console.log(`[Puppeteer] Waiting for translation to finish (${TRANSLATE_TIMEOUT_MS / 1000}s limit)...`);
    const deadline = Date.now() + TRANSLATE_TIMEOUT_MS;
    let finalSrc = null;
    while (Date.now() < deadline) {
      const state = await page.evaluate(() => {
        const img = document.querySelector('[data-kites-e2e-target="true"]');
        const btn = document.querySelector('#kites-translate-btn');
        return {
          src: img ? img.src : null,
          failed: btn ? btn.getAttribute('data-kites-translate-failed') === 'true' : false,
        };
      });
      if (state.failed) {
        throw new Error('The extension reported a translation failure (red overlay button).');
      }
      if (
        state.src &&
        state.src !== target.src &&
        (state.src.startsWith('blob:') || state.src.startsWith('data:image/png'))
      ) {
        finalSrc = state.src.slice(0, 60) + '...';
        break;
      }
      await wait(1000);
    }

    if (!finalSrc) {
      throw new Error('Image translation timed out before the baked image appeared.');
    }
    const engineRan = consoleLines.some(
      (line) => line.includes('GoogleTranslateEngine') && /Translating \d+ text blocks/.test(line)
    );
    if (!engineRan) {
      throw new Error(
        'Translation finished but GoogleTranslate never logged a translation; the selected engine may have been ignored.'
      );
    }
    console.log(`[Puppeteer] ✅ SUCCESS! Image translated successfully. New Src: ${finalSrc}`);
  } catch (err) {
    console.error('[Puppeteer] ❌ FAILED:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    console.log('[Puppeteer] Closing browser in 2 seconds...');
    await wait(2000);
    await browser.close();
  }
})();
