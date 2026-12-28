/**
 * Shared harness for Kites browser end-to-end tests.
 *
 * Every browser e2e script imports this module instead of re-implementing Chromium launch
 * arguments, console capture, content-script readiness, real-pointer hover, and result polling.
 * Keeping one implementation is what stops the scripts from drifting into the silent no-op
 * failure mode the old `test-extension.js` had (a below-the-fold image and `if (btn) btn.click()`).
 *
 * @e2e
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

/** Repository root, resolved from this file (`scripts/e2e/harness.mjs`). */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Unpacked extension directory produced by `npm run build`. */
export const DIST_PATH = path.join(REPO_ROOT, 'dist');

/**
 * Persistent profile holding downloaded model weights (WebLLM, PaddleOCR, bubble YOLO). Tests that
 * need those caches share it; `releaseProfileLock` and `resetKitesDatabase` keep runs independent.
 */
export const MODEL_PROFILE_DIR = path.join(REPO_ROOT, 'test', 'model', '.chrome-profile');

/**
 * Whether e2e browsers run headless. Chrome 112+ loads unpacked extensions in new headless mode
 * (Puppeteer's `headless: true` launches the full Chrome binary, not chrome-headless-shell), so the
 * suite runs without opening a visible window or stealing focus. Set `KITES_E2E_HEADED=1` to watch
 * a run in a real window while debugging.
 */
export const HEADLESS = process.env.KITES_E2E_HEADED !== '1';

/** Default viewport for page-level assertions; tall enough to centre an 800px image. */
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 };

/** CSS selectors owned by the content script that every flow waits on. */
export const SELECTORS = {
  overlay: '#kites-global-overlay',
  translateButton: '#kites-translate-btn',
  taggedImage: '[data-kites-e2e-target="true"]',
};

/** Sleep helper; named so scripts read as prose instead of bare `setTimeout` promises. */
export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Chromium arguments every extension e2e needs: load only this unpacked build, and skip
 * first-run UI that would otherwise steal focus.
 *
 * @param extraArgs Additional Chromium switches for a specific flow (for example WebGPU flags).
 * @returns The full argument list.
 */
export function extensionArgs(extraArgs = []) {
  return [
    `--disable-extensions-except=${DIST_PATH}`,
    `--load-extension=${DIST_PATH}`,
    '--no-sandbox',
    '--no-first-run',
    ...extraArgs,
  ];
}

/**
 * Launch Chrome with the built extension loaded, headless unless `KITES_E2E_HEADED=1` is set.
 *
 * @param options.userDataDir Persistent profile directory; omit it for a throwaway profile.
 * @param options.extraArgs Additional Chromium switches.
 * @param options.protocolTimeout CDP timeout; keep it above the longest single CDP call, not the
 *   whole test (the polling loops run in Node).
 * @returns The Puppeteer browser.
 */
export async function launchExtension({ userDataDir, extraArgs = [], protocolTimeout = 180_000 } = {}) {
  if (!fs.existsSync(path.join(DIST_PATH, 'manifest.json'))) {
    throw new Error(`No built extension at ${DIST_PATH}. Run "npm run build" first.`);
  }
  return puppeteer.launch({
    headless: HEADLESS,
    ...(userDataDir ? { userDataDir } : {}),
    protocolTimeout,
    args: extensionArgs(extraArgs),
  });
}

/**
 * Attach CDP console/exception capture to every new target (service worker, offscreen, pages).
 *
 * The service worker target exists before it has an execution context, so callers should wait a
 * few seconds after launch before evaluating on it; this listener only reads events.
 *
 * @param browser Puppeteer browser.
 * @returns A live array of formatted log lines, in arrival order.
 */
export function attachExtensionConsole(browser) {
  const lines = [];
  browser.on('targetcreated', async (target) => {
    try {
      const type = target.type();
      if (!['service_worker', 'background_page', 'page', 'other'].includes(type)) return;
      const client = await target.createCDPSession();
      await client.send('Runtime.enable');
      client.on('Runtime.consoleAPICalled', (event) => {
        const text = event.args.map((arg) => (arg.value !== undefined ? arg.value : arg.description)).join(' ');
        const line = `[${type.toUpperCase()}] ${text}`;
        lines.push(line);
        console.log(line);
      });
      client.on('Runtime.exceptionThrown', (event) => {
        const detail = `${event.exceptionDetails.text} ${event.exceptionDetails.exception?.description ?? ''}`.trim();
        const line = `[${type.toUpperCase()} EXCEPTION] ${detail}`;
        lines.push(line);
        console.error(line);
      });
    } catch {
      // Some targets (for example DevTools) refuse CDP attach; that is not a test failure.
    }
  });
  return lines;
}

/**
 * Wait for the extension service worker target and derive the extension id from its URL.
 *
 * @param browser Puppeteer browser.
 * @param timeoutMs How long to wait for the worker target.
 * @returns The service-worker target and its extension id.
 */
export async function waitForServiceWorker(browser, timeoutMs = 20_000) {
  const target = await browser.waitForTarget(
    (candidate) => candidate.type() === 'service_worker' && candidate.url().includes('chrome-extension://'),
    { timeout: timeoutMs }
  );
  return { target, extensionId: target.url().split('/')[2] };
}

/**
 * Write `popupState` from the service worker, then read it back to prove it stuck.
 *
 * A live popup re-normalizes and rewrites state on mount, so callers must close their settings
 * page before calling this.
 *
 * @param worker The service worker.
 * @param state Popup state fields to persist (merged over the current value by the extension).
 * @returns The state the extension actually stored.
 */
export async function seedPopupState(worker, state) {
  await worker.evaluate(
    (next) => new Promise((resolve) => chrome.storage.local.set({ popupState: next }, resolve)),
    state
  );
  const applied = await readPopupState(worker);
  if (!applied) throw new Error('popupState disappeared immediately after it was written.');
  return applied;
}

/**
 * Read the persisted `popupState` from the extension service worker.
 *
 * @param worker The service worker.
 * @returns The stored state, or undefined when nothing was written yet.
 */
export async function readPopupState(worker) {
  return worker.evaluate(
    () => new Promise((resolve) => chrome.storage.local.get('popupState', (data) => resolve(data.popupState)))
  );
}

/**
 * Wait until the content script has created its overlay root and registered document listeners.
 *
 * @param page Puppeteer page.
 * @param timeoutMs How long to wait for the overlay.
 */
export async function waitForContentOverlay(page, timeoutMs = 20_000) {
  await page.waitForSelector(SELECTORS.overlay, { timeout: timeoutMs });
  // The root is inserted before the hover listeners attach; this settles that gap without
  // guessing at the extension's internal init timing.
  await wait(500);
}

/**
 * Tag the first image wide enough to translate and bring it into the viewport.
 *
 * @param page Puppeteer page.
 * @param options.minWidth Minimum rendered width in CSS pixels.
 * @returns The original image `src`.
 */
export async function tagLargestImage(page, { minWidth = 150 } = {}) {
  const target = await page.evaluate((width) => {
    const images = Array.from(document.querySelectorAll('img'));
    const image = images.find((candidate) => candidate.getBoundingClientRect().width > width);
    if (!image) return null;
    image.dataset.kitesE2eTarget = 'true';
    image.scrollIntoView({ block: 'center' });
    return image.src;
  }, minWidth);
  if (!target) throw new Error(`No image wider than ${minWidth}px exists on the test page.`);
  return target;
}

/**
 * Hover the tagged image with a real pointer until the translate button is visible.
 *
 * The old harness dispatched a synthetic `mouseover`, which the content script does not treat as
 * a user pointing at the image. Re-reading the box each attempt matters on Wikipedia, which
 * reflows while lazy images resolve.
 *
 * @param page Puppeteer page.
 * @param options.attempts Maximum hover attempts.
 * @returns The tagged image's centre in CSS pixels.
 */
export async function hoverTranslateButton(page, { attempts = 3 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const box = await page.evaluate(() => {
      const image = document.querySelector('[data-kites-e2e-target="true"]');
      if (!image) return null;
      image.scrollIntoView({ block: 'center' });
      const rect = image.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    if (!box) throw new Error('The tagged image left the document before it could be hovered.');

    // Park the pointer in a corner that a full-bleed reader image cannot cover; starting at
    // (4, 4) left it already inside the artwork, so entering it again fired no mouseover and
    // the content script never revealed its control.
    const corner = await page.evaluate(() => ({ x: window.innerWidth - 5, y: window.innerHeight - 5 }));
    await page.mouse.move(corner.x, corner.y);
    await wait(150);
    await page.mouse.move(box.x, box.y, { steps: 10 });
    try {
      await page.waitForSelector(SELECTORS.translateButton, { visible: true, timeout: 8_000 });
      return box;
    } catch {
      console.log(`[e2e] Translate button not visible after hover (attempt ${attempt}/${attempts}), retrying...`);
      await wait(800);
    }
  }
  throw new Error('The Kites translate button never appeared after hovering the image.');
}

/**
 * Click the translate button, failing loudly when it is missing.
 *
 * @param page Puppeteer page.
 */
export async function clickTranslate(page) {
  await page.evaluate(() => {
    const button = document.querySelector('#kites-translate-btn');
    if (!button) throw new Error('Kites translate button disappeared before the click.');
    button.click();
  });
}

/**
 * Poll from Node until the tagged image is replaced by a baked blob/data URL.
 *
 * Polling here (instead of an in-page wait) keeps every CDP call short, so a slow pipeline cannot
 * hit the protocol timeout. A red failure state aborts immediately with the real reason.
 *
 * @param page Puppeteer page.
 * @param options.originalSrc The image `src` captured before the click.
 * @param options.timeoutMs Translation budget.
 * @param options.pollMs Poll interval.
 * @returns The baked image `src`.
 */
export async function waitForBakedImage(page, { originalSrc, timeoutMs, pollMs = 1_000 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let state;
    try {
      state = await page.evaluate((source) => {
        const image = document.querySelector('[data-kites-e2e-target="true"]');
        const button = document.querySelector('#kites-translate-btn');
        return {
          src: image?.src ?? null,
          failed: button?.getAttribute('data-kites-translate-failed') === 'true',
          unchanged: image?.src === source,
        };
      }, originalSrc);
    } catch (error) {
      // A navigation in flight is transient; treat it as "not ready yet".
      if (!/Execution context|detached|Target closed/i.test(String(error))) throw error;
      await wait(pollMs);
      continue;
    }

    if (state.failed) {
      throw new Error('The extension reported a translation failure (red overlay button).');
    }
    if (
      state.src &&
      !state.unchanged &&
      (state.src.startsWith('blob:') || state.src.startsWith('data:image/png'))
    ) {
      return state.src;
    }
    await wait(pollMs);
  }
  throw new Error(`Image translation timed out after ${Math.round(timeoutMs / 1000)}s.`);
}

/**
 * Assert the selected translation engine actually ran the job, not merely that an image appeared.
 *
 * @param logLines Captured console lines.
 * @param engineId Engine or WebLLM model id used for the run.
 */
export function assertEngineRan(logLines, engineId) {
  if (engineId === 'gg-translate') {
    if (!logLines.some((line) => line.includes('GoogleTranslateEngine') && /Translating \d+ text blocks/.test(line))) {
      throw new Error('GoogleTranslate never logged a translation; the selected engine may have been ignored.');
    }
    return;
  }
  if (!logLines.some((line) => /\[BaseLlmTranslationEngine\] Translating/.test(line))) {
    throw new Error(`Translation rendered but ${engineId} never ran the job (no BaseLlmTranslationEngine marker).`);
  }
  if (!logLines.some((line) => line.includes(`Successfully initialized model: ${engineId}`))) {
    throw new Error(`The ${engineId} model was never initialized; the job may have fallen back.`);
  }
}

/**
 * Refuse to run the WebGPU flow on a software adapter.
 *
 * @param browser Puppeteer browser.
 */
export async function assertHardwareWebGpu(browser) {
  const offscreen = await browser.waitForTarget((target) => target.url().includes('offscreen.html'), {
    timeout: 15_000,
  });
  const client = await offscreen.createCDPSession();
  const { result } = await client.send('Runtime.evaluate', {
    expression: `(async () => {
      if (!navigator.gpu) return { supported: false };
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return { supported: true, adapter: null };
      const info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : null);
      return {
        supported: true,
        isFallbackAdapter: adapter.isFallbackAdapter === true,
        vendor: info?.vendor,
        architecture: info?.architecture,
        description: info?.description,
      };
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  const gpu = result.value;
  console.log('[e2e] WebGPU adapter (offscreen):', JSON.stringify(gpu));
  if (!gpu.supported) throw new Error('navigator.gpu is not available in the offscreen document.');
  if (gpu.isFallbackAdapter) {
    throw new Error('WebGPU is using a software fallback adapter (SwiftShader); real hardware is required.');
  }
}

/**
 * Remove the singleton files a killed Chrome leaves behind in a persistent profile.
 *
 * @param userDataDir Persistent profile directory.
 */
export function releaseProfileLock(userDataDir) {
  const lockPath = path.join(userDataDir, 'SingletonLock');
  const stat = fs.lstatSync(lockPath, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) {
    try {
      // Chromium's macOS singleton is a symlink to "<hostname>-<pid>". Never delete a lock whose
      // process is alive: two concurrent suites would corrupt the shared profile.
      const owner = Number(fs.readlinkSync(lockPath).split('-').pop());
      if (Number.isInteger(owner) && owner > 0) {
        try {
          process.kill(owner, 0);
          throw new Error(`profile ${userDataDir} is in use by live PID ${owner}; run suites sequentially`);
        } catch (error) {
          if (error?.code !== 'ESRCH') throw error;
        }
      }
    } catch (error) {
      if (error?.code !== 'EINVAL') throw error;
    }
  }
  for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    const stale = path.join(userDataDir, name);
    try {
      if (fs.lstatSync(stale, { throwIfNoEntry: false })) {
        fs.rmSync(stale, { force: true, recursive: true });
        console.log(`[e2e] Removed stale profile lock: ${name}`);
      }
    } catch {
      // A live browser may hold it; launch will report that clearly.
    }
  }
  clearRestoredSession(userDataDir);
}

/**
 * Removes Chromium's saved tab/session state from a persistent test profile.
 *
 * A timed-out or killed test can leave its tabs behind; Chrome restores them on the next launch,
 * so tabs accumulate across runs. Model caches, IndexedDB and extension storage are untouched.
 *
 * @param userDataDir Persistent profile directory.
 */
export function clearRestoredSession(userDataDir) {
  for (const base of [userDataDir, path.join(userDataDir, 'Default')]) {
    for (const name of ['Sessions', 'Current Session', 'Current Tabs', 'Last Session', 'Last Tabs']) {
      fs.rmSync(path.join(base, name), { recursive: true, force: true });
    }
  }
}

/**
 * Closes every page before closing a Puppeteer browser.
 *
 * Closing the browser alone is not enough when a test leaves pages open: the persistent profile can
 * save them and restore them on the next launch. Safe when the browser has already crashed.
 *
 * @param browser Puppeteer browser or null.
 */
export async function closeBrowserPages(browser) {
  if (!browser) return;
  try {
    for (const page of await browser.pages()) {
      await page.close().catch(() => {});
    }
  } catch {
    // The browser may already be gone.
  }
  await browser.close().catch(() => {});
}

/**
 * Closes every page before closing a Playwright persistent context.
 *
 * @param context Playwright browser context or null.
 */
export async function closeContextPages(context) {
  if (!context) return;
  try {
    for (const page of context.pages()) {
      await page.close().catch(() => {});
    }
  } catch {
    // The context may already be gone.
  }
  await context.close().catch(() => {});
}

/**
 * Start every persistent-profile run from an empty KitesDatabase.
 *
 * @param extensionPage A page on the extension origin (for example popup.html).
 */
export async function resetKitesDatabase(extensionPage) {
  const result = await extensionPage.evaluate(() => {
    return new Promise((resolve) => {
      const request = indexedDB.deleteDatabase('KitesDatabase');
      request.onsuccess = () => resolve('deleted');
      request.onerror = () => resolve('error');
      // A service worker can hold the connection open indefinitely. Report that instead of
      // pretending the queue was cleared; the caller can still proceed with completed jobs.
      request.onblocked = () => setTimeout(() => resolve('blocked'), 2_000);
    });
  });
  if (result !== 'deleted') {
    console.warn(`[e2e] KitesDatabase reset reported "${result}"; an extension worker still holds it.`);
  }
  await wait(250);
}

/**
 * Clears the extension database without leaving an extension page attached to it.
 *
 * Deleting IndexedDB is blocked while the service worker or another extension page holds a
 * connection; opening and closing a popup page leaves the delete queued and the next job sees an
 * occupied concurrency slot. Callers should seed settings only after this resolves.
 *
 * @param browser - Playwright browser context with the extension loaded.
 * @param extensionId - Extension id from `waitForServiceWorker`.
 */
export async function resetExtensionDatabase(browser, extensionId) {
  const page = await browser.newPage();
  try {
    await page.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'load' });
    await resetKitesDatabase(page);
  } finally {
    await page.close();
  }
}

/** Registry URL of the neural speech-bubble detector. */
export const BUBBLE_MODEL_URL =
  'https://huggingface.co/mednasserallah/manga109-segmentation-bubble-onnx/resolve/main/manga109_segmentation_bubble_1024.onnx';

/** Cache API bucket the extension reads bubble weights from. */
export const BUBBLE_CACHE = 'kites-bubble-models-v1';

/**
 * Caches the bubble detector weights in the extension origin.
 *
 * `NeuralBubbleDetector` never downloads on its own: without this it logs "Model not cached on
 * disk. Skipping neural detection." The weights persist in the cached profile, so only the first
 * run needs the network. Must run on an extension-origin page (popup or offscreen).
 *
 * @param extensionPage Page on the extension origin.
 */
export async function ensureBubbleModel(extensionPage) {
  const cached = await extensionPage.evaluate(
    async ({ url, cacheName }) => Boolean(await (await caches.open(cacheName)).match(url)),
    { url: BUBBLE_MODEL_URL, cacheName: BUBBLE_CACHE }
  );
  if (cached) return;

  console.log('[e2e] Caching the neural bubble model (first run only)...');
  const result = await extensionPage.evaluate(
    async ({ url, cacheName }) => {
      const response = await fetch(url);
      if (!response.ok) return `HTTP ${response.status}`;
      const buffer = await response.arrayBuffer();
      await (await caches.open(cacheName)).put(url, new Response(buffer));
      return `ok:${buffer.byteLength}`;
    },
    { url: BUBBLE_MODEL_URL, cacheName: BUBBLE_CACHE }
  );
  if (!result.startsWith('ok:')) {
    throw new Error(`Could not cache the bubble model (${result}); the neural combo needs one successful download.`);
  }
  console.log(`[e2e] Bubble model cached (${result.slice(3)} bytes).`);
}

/**
 * Serve one local image over http so the content script (http/https only) attaches normally.
 *
 * @param imagePath Absolute path to the image to serve at `/image.jpg`.
 * @returns The listening server and its page URL.
 */
export async function startLocalImageServer(imagePath) {
  const imageBytes = fs.readFileSync(imagePath);
  const server = http.createServer((request, response) => {
    if (request.url?.startsWith('/image.jpg')) {
      response.writeHead(200, { 'Content-Type': 'image/jpeg' });
      response.end(imageBytes);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(`<!DOCTYPE html><html><body style="margin:0">
      <img id="manga-target" src="/image.jpg" style="max-width:800px;" />
    </body></html>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}/` };
}

/**
 * Run one e2e flow, turning any thrown error into a non-zero exit code and a readable summary.
 *
 * @param name Short human-readable test name for the log.
 * @param flow The test body.
 */
export async function runE2E(name, flow) {
  const started = Date.now();
  try {
    await flow();
    console.log(`[e2e] PASS ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  } catch (error) {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error(`[e2e] FAIL ${name}: ${message}`);
    process.exitCode = 1;
  }
}
