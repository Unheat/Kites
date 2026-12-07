/**
 * Browser e2e: WebLLM translation engine + Simple Fill inpainting + PaddleOCR, with GPU
 * Acceleration fully enabled.
 *
 * Drives the built extension exactly the way a person would: launch Chrome with the unpacked
 * build, configure the engine/inpaint/OCR tiers, visit a page with a manga image, hover it,
 * click translate, and wait for the baked image. Then it proves the selected model actually
 * initialized and ran the job, so a silent fallback to another engine cannot pass.
 *
 * The WebLLM weights are downloaded from Hugging Face on first run, like a real user, and cached
 * in the persistent profile under `test/model/.chrome-profile` (about 1.4 GB after a run). Later
 * runs reuse that cache. Pass `--engine=gg-translate` to run the same flow on the network engine.
 *
 * Usage: npm run e2e -- --only=webllm-translate [-- --engine=gg-translate]
 *
 * @e2e
 */
import path from 'node:path';
import {
  assertEngineRan,
  assertHardwareWebGpu,
  attachExtensionConsole,
  clickTranslate,
  closeBrowserPages,
  hoverTranslateButton,
  launchExtension,
  readPopupState,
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

/** Persistent profile so the downloaded model and OCR weights survive between runs. */
const USER_DATA_DIR = path.join(REPO_ROOT, 'test', 'model', '.chrome-profile');
const TEST_IMAGE = path.join(REPO_ROOT, 'src', 'test', 'test-img', 'image6.jpg');

/** Smallest curated WebLLM model, which also validates the registry record on download. */
const WEBLLM_MODEL_ID = 'LFM2.5-1.2B-Instruct-q4f16_1-MLC';

const engineArgument = process.argv.find((argument) => argument.startsWith('--engine='));
const ACTIVE_ENGINE_ID = engineArgument ? engineArgument.split('=')[1] : WEBLLM_MODEL_ID;

/**
 * First-run downloads (WebLLM weights + PaddleOCR assets) can take many minutes on a throttled
 * network, and the extension reports no download progress, so the budget is deliberately wide.
 * The browser cache makes subsequent runs fast.
 */
const MODEL_INIT_TIMEOUT_MS = 15 * 60 * 1000;
const TRANSLATE_TIMEOUT_MS = 5 * 60 * 1000;

runE2E('webllm-translate', async () => {
  const { server, url } = await startLocalImageServer(TEST_IMAGE);
  console.log(`[webllm] Local test-image page: ${url}`);

  releaseProfileLock(USER_DATA_DIR);
  const browser = await launchExtension({
    userDataDir: USER_DATA_DIR,
    protocolTimeout: MODEL_INIT_TIMEOUT_MS + 60_000,
    extraArgs: [
      '--enable-unsafe-webgpu',
      '--ignore-gpu-blocklist',
      '--disable-software-rasterizer',
      '--force_high_performance_gpu',
    ],
  });
  const logs = attachExtensionConsole(browser);

  try {
    const { target, extensionId } = await waitForServiceWorker(browser);
    console.log(`[webllm] Extension ID: ${extensionId}`);

    // Apply settings through an extension page (where chrome.storage/indexedDB are available),
    // close it, and only then write popupState: a live popup re-normalizes and clobbers it.
    const settingsPage = await browser.newPage();
    await settingsPage.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'load' });
    await resetKitesDatabase(settingsPage);
    await settingsPage.close();

    const worker = await target.worker();
    const applied = await seedPopupState(worker, {
      isExtensionEnabled: true,
      isAuto: false,
      manualMode: 'hover',
      concurrency: 1,
      isDark: true,
      sourceLang: 'ja',
      targetLang: 'en',
      activeEngineId: ACTIVE_ENGINE_ID,
      activeInpaintId: 'simple',
      activeOcrId: 'paddle-dbnet',
      fallbackChain: [],
      customApis: [],
      webgpuSupported: true,
      webgpuMaster: true,
      webgpuOverrides: { llm: true, inpaint: true, ocr: true, bubble: true, color: true },
    });
    console.log('[webllm] Settings applied:', JSON.stringify(applied));
    if (applied.activeEngineId !== ACTIVE_ENGINE_ID) {
      throw new Error(`Engine selection did not stick: expected ${ACTIVE_ENGINE_ID}, got ${applied.activeEngineId}.`);
    }
    if ((await readPopupState(worker))?.activeEngineId !== ACTIVE_ENGINE_ID) {
      throw new Error('popupState changed after it was verified.');
    }

    if (ACTIVE_ENGINE_ID !== 'gg-translate') {
      console.log('[webllm] Verifying real hardware WebGPU in the offscreen document...');
      await assertHardwareWebGpu(browser);
    }

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    page.on('pageerror', (error) => console.error('[webllm pageerror]', error));
    await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
    await waitForContentOverlay(page);

    const originalSrc = await tagLargestImage(page);
    console.log(`[webllm] Target image: ${originalSrc}`);

    await hoverTranslateButton(page);
    await clickTranslate(page);

    const bakedSrc = await waitForBakedImage(page, {
      originalSrc,
      timeoutMs: MODEL_INIT_TIMEOUT_MS + TRANSLATE_TIMEOUT_MS,
    });
    assertEngineRan(logs, ACTIVE_ENGINE_ID);
    console.log(`[webllm] Translated image rendered: ${bakedSrc.slice(0, 60)}...`);

    console.log('[webllm] ===== TIMING =====');
    logs.filter((line) => /complete in|finished in|took |tok\/s|branch finished/.test(line)).forEach((line) => console.log(`  ${line}`));
  } finally {
    await wait(2_000);
    await closeBrowserPages(browser);
    server.closeAllConnections?.();
    server.close();
  }
});
