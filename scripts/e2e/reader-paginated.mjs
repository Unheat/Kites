/**
 * Reader regression (paginated layout): translation replaces the page image immediately and the
 * finished controls work.
 *
 * Runs against a local fixture with the same DOM shape as a paginated manga reader
 * (`#image-container > img`). Asserts, on the first pass and without clicking anything first:
 *   1. `src` becomes a `blob:` URL and `data-kites-translated="true"` is set.
 *   2. The finished action row exposes Eye, Download and Edit buttons.
 *   3. The Eye toggle restores the original URL, and restores the blob when toggled back.
 *
 * The live site is deliberately not contacted; see `fixtures/reader-pages.mjs`.
 *
 * @e2e
 */
import {
  assertEngineRan,
  attachExtensionConsole,
  clickTranslate,
  closeBrowserPages,
  hoverTranslateButton,
  launchExtension,
  MODEL_PROFILE_DIR,
  releaseProfileLock,
  resetExtensionDatabase,
  runE2E,
  seedPopupState,
  tagLargestImage,
  wait,
  waitForBakedImage,
  waitForContentOverlay,
  waitForServiceWorker,
} from './harness.mjs';
import { startReaderServer } from './fixtures/reader-pages.mjs';

runE2E('reader-paginated', async () => {
  const { server, paginatedUrl } = await startReaderServer();
  releaseProfileLock(MODEL_PROFILE_DIR);
  const browser = await launchExtension({ userDataDir: MODEL_PROFILE_DIR });
  const logs = attachExtensionConsole(browser);

  try {
    await wait(5_000);
    const { target, extensionId } = await waitForServiceWorker(browser);
    await resetExtensionDatabase(browser, extensionId);
    const worker = await target.worker();
    await seedPopupState(worker, {
      activeEngineId: 'gg-translate',
      activeInpaintId: 'simple',
      sourceLang: 'auto',
      targetLang: 'en',
      concurrency: 3,
    });

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    page.on('pageerror', (error) => console.error('[reader pageerror]', error));
    await page.goto(paginatedUrl, { waitUntil: 'load', timeout: 30_000 });
    await waitForContentOverlay(page);

    const originalSrc = await tagLargestImage(page, { minWidth: 300 });
    await hoverTranslateButton(page);
    await clickTranslate(page);
    await waitForBakedImage(page, { originalSrc, timeoutMs: 90_000 });
    assertEngineRan(logs, 'gg-translate');

    const state = await page.evaluate(() => {
      const image = document.querySelector('#image-container img');
      return { src: image?.src ?? '', translated: image?.getAttribute('data-kites-translated') };
    });
    console.log(`[reader-paginated] src=${state.src.slice(0, 50)} translated=${state.translated}`);
    if (!state.src.startsWith('blob:')) throw new Error(`Image src was not replaced with a blob URL: ${state.src}`);
    if (state.translated !== 'true') throw new Error(`data-kites-translated is "${state.translated}", expected "true".`);

    await page.waitForSelector('[data-kites-finished-actions="true"]', { visible: true, timeout: 8_000 });
    for (const [name, selector] of [
      ['Eye', '[data-kites-toggle-btn="true"]'],
      ['Download', '[data-kites-download-btn="true"]'],
      ['Edit', '[data-kites-edit-btn="true"]'],
    ]) {
      await page.waitForSelector(selector, { visible: true, timeout: 5_000 });
      console.log(`[reader-paginated] ${name} button visible.`);
    }

    console.log('[reader-paginated] Toggling back to the original artwork...');
    await page.click('[data-kites-toggle-btn="true"]');
    await wait(400);
    const restored = await page.evaluate(() => document.querySelector('#image-container img')?.src ?? '');
    if (restored !== originalSrc) {
      throw new Error(`Eye toggle did not restore the original src.\nexpected: ${originalSrc}\nactual:   ${restored}`);
    }

    console.log('[reader-paginated] Toggling back to the translation...');
    await page.click('[data-kites-toggle-btn="true"]');
    await wait(400);
    const reapplied = await page.evaluate(() => document.querySelector('#image-container img')?.src ?? '');
    if (!reapplied.startsWith('blob:')) {
      throw new Error(`Eye toggle did not restore the blob src: ${reapplied}`);
    }

    // The Edit button opens the Studio tab with this job selected; a visible button alone does
    // not prove the handoff works.
    console.log('[reader-paginated] Opening Studio from the Edit button...');
    const studioTarget = browser.waitForTarget(
      (target) => target.type() === 'page' && /index\.html\?jobId=\d+/.test(target.url()),
      { timeout: 20_000 }
    );
    await page.click('[data-kites-edit-btn="true"]');
    const opened = await studioTarget;
    console.log(`[reader-paginated] Studio opened: ${opened.url()}`);
  } finally {
    await wait(500);
    await closeBrowserPages(browser);
    server.closeAllConnections?.();
    server.close();
  }
});
