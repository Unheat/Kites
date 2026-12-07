/**
 * Reader regression (lazy-loading layout): the real page URL is queued, never the SVG placeholder.
 *
 * The fixture ships each page with a long inline-SVG `src` and the real URL in `data-src`, the shape
 * that made the original bug queue `data:` placeholders and fail every page after the first. Each
 * page must end up translated (`data-kites-translated="true"` + `blob:` src), every queued URL must
 * be the fixture's http page URL, and no `data:` URL may ever be sent to the background worker.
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
  wait,
  waitForBakedImage,
  waitForContentOverlay,
  waitForServiceWorker,
} from './harness.mjs';
import { startReaderServer } from './fixtures/reader-pages.mjs';

/** Both pages must translate, matching the minimal issue reproduction. */
const PAGE_COUNT = 2;

runE2E('reader-lazy', async () => {
  const { server, lazyUrl } = await startReaderServer();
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
    page.on('pageerror', (error) => console.error('[reader-lazy pageerror]', error));
    await page.goto(lazyUrl, { waitUntil: 'load', timeout: 30_000 });
    await waitForContentOverlay(page);

    for (let index = 0; index < PAGE_COUNT; index += 1) {
      const label = `page ${index + 1}`;
      const originalSrc = await page.evaluate((pageIndex) => {
        // Only one image may carry the e2e tag: waitForBakedImage resolves the first match, and a
        // stale tag on the previous page would make the next page's wait pass against its blob.
        for (const tagged of document.querySelectorAll('[data-kites-e2e-target="true"]')) {
          tagged.removeAttribute('data-kites-e2e-target');
        }
        const image = document.querySelectorAll('img.comic-image')[pageIndex];
        if (!image) return null;
        image.dataset.kitesE2eTarget = 'true';
        image.scrollIntoView({ block: 'center' });
        return image.getAttribute('data-src');
      }, index);
      if (!originalSrc) throw new Error(`${label}: img.comic-image[${index}] is missing.`);

      await wait(300);
      await hoverTranslateButton(page);
      await clickTranslate(page);
      await waitForBakedImage(page, { originalSrc, timeoutMs: 120_000 });
      console.log(`[reader-lazy] ${label}: translated.`);
    }

    assertEngineRan(logs, 'gg-translate');

    const queued = logs
      .map((line) => line.match(/Sending TRANSLATE_IMAGE to background: (\S+)/)?.[1])
      .filter(Boolean);
    console.log('[reader-lazy] Queued URLs:', JSON.stringify(queued, null, 2));
    if (queued.length < PAGE_COUNT) {
      throw new Error(`Only ${queued.length} image URL(s) were queued; expected at least ${PAGE_COUNT}.`);
    }
    if (queued.some((url) => url.startsWith('data:'))) {
      throw new Error('A data: placeholder URL was queued instead of the real page URL.');
    }
    for (let pageNumber = 1; pageNumber <= PAGE_COUNT; pageNumber += 1) {
      if (!queued.some((url) => url.includes(`/image.jpg?page=${pageNumber}`))) {
        throw new Error(`Page ${pageNumber} was never queued; the lazy resolver missed a data-src URL.`);
      }
    }

    const states = await page.evaluate(() =>
      Array.from(document.querySelectorAll('img.comic-image')).map((image) => ({
        translated: image.getAttribute('data-kites-translated'),
        src: image.src,
      }))
    );
    for (const [index, state] of states.entries()) {
      if (state.translated !== 'true' || !state.src.startsWith('blob:')) {
        throw new Error(`page ${index + 1}: translated=${state.translated} src=${state.src}`);
      }
    }
  } finally {
    await wait(500);
    await closeBrowserPages(browser);
    server.closeAllConnections?.();
    server.close();
  }
});
