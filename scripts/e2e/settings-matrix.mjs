/**
 * Settings-matrix e2e: the same translation flow under different pipeline settings.
 *
 * The repository has many settings combinations (bubble detection off/heuristic/neural, inpaint
 * tiers, OCR tiers) and no browser test proved the pipeline still completes when they change.
 * This script runs one local manga page through:
 *
 *   bubble off        + Simple Fill
 *   bubble heuristic  + Simple Fill
 *   bubble neural     + Simple Fill   (YOLO11 speech-bubble detector)
 *   bubble off        + Telea inpaint
 *
 * Each combo asserts a baked image appeared, the pipeline logged the selected bubble mode and
 * inpaint tier, the Google Translate engine ran, and the neural detector only ran when selected.
 * The cached model profile keeps the bubble weights between runs; the first run downloads them.
 *
 * Usage: npm run e2e -- --only=settings-matrix
 *
 * @e2e
 */
import path from 'node:path';
import {
  assertEngineRan,
  attachExtensionConsole,
  clickTranslate,
  DEFAULT_VIEWPORT,
  hoverTranslateButton,
  launchExtension,
  MODEL_PROFILE_DIR,
  releaseProfileLock,
  resetExtensionDatabase,
  resetKitesDatabase,
  REPO_ROOT,
  runE2E,
  seedPopupState,
  startLocalImageServer,
  tagLargestImage,
  wait,
  waitForBakedImage,
  waitForContentOverlay,
  waitForServiceWorker,
} from './harness.mjs';

const TEST_IMAGE = path.join(REPO_ROOT, 'src', 'test', 'test-img', 'image6.jpg');
const TRANSLATE_TIMEOUT_MS = 180_000;

/** Registry URL and cache name the extension uses for the neural bubble detector. */
const BUBBLE_MODEL_URL =
  'https://huggingface.co/mednasserallah/manga109-segmentation-bubble-onnx/resolve/main/manga109_segmentation_bubble_1024.onnx';
const BUBBLE_CACHE = 'kites-bubble-models-v1';

/**
 * Caches the YOLO bubble weights in the extension origin before the neural combo runs.
 *
 * `NeuralBubbleDetector` never downloads on its own; without this it logs "Model not cached on
 * disk. Skipping neural detection." and the combo used to pass anyway. The model persists in the
 * cached profile, so only the first run needs the network.
 */
async function ensureBubbleModel(extensionPage) {
  const cached = await extensionPage.evaluate(
    async ({ url, cacheName }) => Boolean(await (await caches.open(cacheName)).match(url)),
    { url: BUBBLE_MODEL_URL, cacheName: BUBBLE_CACHE }
  );
  if (cached) return;

  console.log('[matrix] Caching the neural bubble model (first run only)...');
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
    throw new Error(
      `Could not cache the bubble model (${result}). The neural combo needs one successful download; ` +
        `check the network or pre-seed ${BUBBLE_CACHE} in ${MODEL_PROFILE_DIR}.`
    );
  }
  console.log(`[matrix] Bubble model cached (${result.slice(3)} bytes).`);
}

/**
 * Settings under test. `expectNeural` ties each row to the log evidence that the tier was used,
 * so a silently ignored setting fails instead of passing as "translation worked".
 */
const COMBOS = [
  { id: 'bubble-off__inpaint-simple', bubbleMode: 'off', activeInpaintId: 'simple', expectNeural: false },
  { id: 'bubble-heuristic__inpaint-simple', bubbleMode: 'heuristic', activeInpaintId: 'simple', expectNeural: false },
  { id: 'bubble-neural__inpaint-simple', bubbleMode: 'neural', activeInpaintId: 'simple', expectNeural: true },
  { id: 'bubble-off__inpaint-telea', bubbleMode: 'off', activeInpaintId: 'telea', expectNeural: false },
];

runE2E('settings-matrix', async () => {
  const { server, url } = await startLocalImageServer(TEST_IMAGE);
  releaseProfileLock(MODEL_PROFILE_DIR);
  const browser = await launchExtension({ userDataDir: MODEL_PROFILE_DIR });
  const logs = attachExtensionConsole(browser);

  try {
    await wait(5_000);
    const { target, extensionId } = await waitForServiceWorker(browser);
    const settingsPage = await browser.newPage();
    await settingsPage.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'load' });
    await resetKitesDatabase(settingsPage);
    await ensureBubbleModel(settingsPage);
    await settingsPage.close();
    const worker = await target.worker();

    const page = await browser.newPage();
    await page.setViewport(DEFAULT_VIEWPORT);
    page.on('pageerror', (error) => console.error('[matrix pageerror]', error));

    for (const combo of COMBOS) {
      console.log(`\n[matrix] ── ${combo.id}`);
      const applied = await seedPopupState(worker, {
        isExtensionEnabled: true,
        isAuto: false,
        manualMode: 'hover',
        concurrency: 1,
        sourceLang: 'ja',
        targetLang: 'en',
        activeEngineId: 'gg-translate',
        activeInpaintId: combo.activeInpaintId,
        activeOcrId: 'v6-small',
        bubbleMode: combo.bubbleMode,
        fallbackChain: [],
        customApis: [],
        webgpuMaster: true,
      });
      if (applied.bubbleMode !== combo.bubbleMode) {
        throw new Error(`bubbleMode did not stick: expected ${combo.bubbleMode}, got ${applied.bubbleMode}.`);
      }
      if (applied.activeInpaintId !== combo.activeInpaintId) {
        throw new Error(`activeInpaintId did not stick: expected ${combo.activeInpaintId}, got ${applied.activeInpaintId}.`);
      }

      const logStart = logs.length;
      // A distinct query string forces a fresh document and a fresh content-script init.
      await page.goto(`${url}?combo=${combo.id}`, { waitUntil: 'load', timeout: 60_000 });
      await waitForContentOverlay(page);
      const originalSrc = await tagLargestImage(page);
      await hoverTranslateButton(page);
      await clickTranslate(page);
      await waitForBakedImage(page, { originalSrc, timeoutMs: TRANSLATE_TIMEOUT_MS });

      const comboLogs = logs.slice(logStart);
      assertEngineRan(comboLogs, 'gg-translate');

      const bubbleCheck = comboLogs.find((line) => line.includes('Bubble check: mode='));
      if (!bubbleCheck || !bubbleCheck.includes(`mode=${combo.bubbleMode},`)) {
        throw new Error(`The pipeline never logged bubble mode ${combo.bubbleMode}: ${bubbleCheck ?? 'no bubble check line'}`);
      }
      if (!comboLogs.some((line) => line.includes(`Executing inpainting using tier: ${combo.activeInpaintId}`))) {
        throw new Error(`The pipeline never used the ${combo.activeInpaintId} inpaint tier.`);
      }

      const neuralRan = comboLogs.some(
        (line) => line.includes('[NeuralBubbleDetector] Detected') || line.includes('Loading model session')
      );
      if (combo.expectNeural && !neuralRan) {
        throw new Error(
          'The neural bubble tier was selected but the detector never loaded; the setting was ignored or the model was unavailable.'
        );
      }
      if (!combo.expectNeural && neuralRan) {
        throw new Error(`The neural bubble detector ran even though bubbleMode was "${combo.bubbleMode}".`);
      }
      console.log(`[matrix] PASS ${combo.id}`);
    }
  } finally {
    await wait(1_000);
    await browser.close();
    server.closeAllConnections?.();
    server.close();
  }
});
