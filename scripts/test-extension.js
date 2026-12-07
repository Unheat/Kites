/**
 * Browser e2e: Google Translate engine, end to end through the content script.
 *
 * Opens the built extension, configures Simple Fill + Google Translate, serves a local manga
 * page over http, hovers the image with a real pointer, clicks the overlay button, and waits for the
 * baked image. Asserts the Google Translate engine actually ran the job. No live page is used, so a
 * third-party outage cannot block the core/pre-push suite.
 *
 * Usage: npm run e2e -- --only=gg-translate
 *
 * @e2e
 */
import path from 'node:path';
import {
  assertEngineRan,
  attachExtensionConsole,
  clickTranslate,
  closeBrowserPages,
  hoverTranslateButton,
  launchExtension,
  MODEL_PROFILE_DIR,
  releaseProfileLock,
  REPO_ROOT,
  resetKitesDatabase,
  runE2E,
  seedPopupState,
  startLocalImageServer,
  tagLargestImage,
  wait,
  waitForBakedImage,
  waitForContentOverlay,
  waitForServiceWorker,
} from './e2e/harness.mjs';

/** Local artwork with real dialogue lines; served over http so the content script attaches. */
const TEST_IMAGE = path.join(REPO_ROOT, 'src', 'test', 'test-img', 'image6.jpg');

/** Translation budget for the network engine. */
const TRANSLATE_TIMEOUT_MS = 120_000;

runE2E('gg-translate', async () => {
  const { server, url } = await startLocalImageServer(TEST_IMAGE);
  console.log('[gg] Launching Chrome with the Kites extension...');
  releaseProfileLock(MODEL_PROFILE_DIR);
  const browser = await launchExtension({
    userDataDir: MODEL_PROFILE_DIR,
    protocolTimeout: TRANSLATE_TIMEOUT_MS + 60_000,
  });
  const logs = attachExtensionConsole(browser);

  try {
    // The MV3 worker target exists before its execution context; evaluating chrome.storage
    // immediately detaches it, so let the worker settle first.
    console.log('[gg] Waiting for the extension to boot (5s)...');
    await wait(5_000);

    const { target, extensionId } = await waitForServiceWorker(browser);
    // Start from an empty job queue; the persistent profile otherwise keeps a crashed job in
    // 'processing' and occupies the only concurrency slot.
    const settingsPage = await browser.newPage();
    await settingsPage.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'load' });
    await resetKitesDatabase(settingsPage);
    await settingsPage.close();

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

    console.log(`[gg] Navigating to ${url}...`);
    await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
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
    await closeBrowserPages(browser);
    server.closeAllConnections?.();
    server.close();
  }
});
