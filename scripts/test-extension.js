/**
 * Browser e2e: Google Translate engine, end to end through the content script.
 *
 * Opens the built extension, configures Simple Fill + Google Translate, visits a real page,
 * scrolls an image into view, hovers it with a real pointer, clicks the overlay button, and
 * waits for the baked image. Asserts the Google Translate engine actually ran the job.
 *
 * Usage: npm run e2e -- --only=gg-translate
 *
 * @e2e
 */
import {
  assertEngineRan,
  attachExtensionConsole,
  clickTranslate,
  hoverTranslateButton,
  launchExtension,
  runE2E,
  seedPopupState,
  tagLargestImage,
  wait,
  waitForBakedImage,
  waitForContentOverlay,
  waitForServiceWorker,
} from './e2e/harness.mjs';

/** A stable, image-rich page; the largest image is scrolled into view before hovering. */
const TEST_URL = 'https://en.wikipedia.org/wiki/Manga';

/** Translation budget for the network engine. */
const TRANSLATE_TIMEOUT_MS = 120_000;

runE2E('gg-translate', async () => {
  console.log('[gg] Launching Chrome with the Kites extension...');
  const browser = await launchExtension({ protocolTimeout: TRANSLATE_TIMEOUT_MS + 60_000 });
  const logs = attachExtensionConsole(browser);

  try {
    // The MV3 worker target exists before its execution context; evaluating chrome.storage
    // immediately detaches it, so let the worker settle first.
    console.log('[gg] Waiting for the extension to boot (5s)...');
    await wait(5_000);

    const { target } = await waitForServiceWorker(browser);
    const worker = await target.worker();
    await seedPopupState(worker, {
      activeEngineId: 'gg-translate',
      activeInpaintId: 'simple',
      sourceLang: 'auto',
      targetLang: 'en',
      concurrency: 3,
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    page.on('pageerror', (error) => console.error('[gg pageerror]', error));

    console.log('[gg] Navigating to the test page...');
    await page.goto(TEST_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await waitForContentOverlay(page);

    const originalSrc = await tagLargestImage(page);
    console.log(`[gg] Target image: ${originalSrc}`);
    await wait(600);

    await hoverTranslateButton(page);
    await clickTranslate(page);
    const bakedSrc = await waitForBakedImage(page, { originalSrc, timeoutMs: TRANSLATE_TIMEOUT_MS });
    assertEngineRan(logs, 'gg-translate');
    console.log(`[gg] Image translated: ${bakedSrc.slice(0, 60)}...`);
  } finally {
    await wait(1_000);
    await browser.close();
  }
});
