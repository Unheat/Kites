/**
 * Loads the built extension in a real browser and checks it still boots cleanly.
 *
 * The matrix runner proves the translation pipeline works, but it opens the offscreen document
 * directly. This one loads the packed extension the way a user does, so it catches the class of
 * breakage a manifest or startup change causes: a permission the browser rejects, a service worker
 * that throws, an offscreen document that never appears.
 *
 * Runs headless by default; set `KITES_E2E_HEADED=1` to watch it in a real window.
 *
 * Usage: node scripts/smoke-extension-load.mjs
 */
import { chromium } from 'playwright-core';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeContextPages, HEADLESS } from './e2e/harness.mjs';

/** Console patterns that mean the extension is broken rather than merely noisy. */
const FATAL_PATTERNS = [/Uncaught/, /GrammarMatcherInitError/, /ContextWindowSizeExceededError/, /Manifest is not valid/i];

/** Wall-clock budget for the service worker to register. */
const SERVICE_WORKER_TIMEOUT_MS = 30_000;

const extensionPath = join(process.cwd(), 'dist');
const userDataDir = mkdtempSync(join(tmpdir(), 'kites-smoke-'));

const context = await chromium.launchPersistentContext(userDataDir, {
  // `channel: 'chromium'` selects Playwright's full Chromium build in new headless mode; the
  // default headless build (chrome-headless-shell) cannot load extensions.
  channel: 'chromium',
  headless: HEADLESS,
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    '--no-sandbox',
    '--enable-unsafe-webgpu',
  ],
});

const consoleLines = [];
context.on('console', (message) => consoleLines.push(`${message.type()}: ${message.text()}`));
context.on('pageerror', (error) => consoleLines.push(`pageerror: ${error.message}`));

let failures = 0;

/**
 * Records one check.
 *
 * @param label - What was asserted.
 * @param ok - Whether it held.
 * @param detail - Extra context printed either way.
 */
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

try {
  const worker = context.serviceWorkers()[0]
    ?? await context.waitForEvent('serviceworker', { timeout: SERVICE_WORKER_TIMEOUT_MS });
  const extensionId = new URL(worker.url()).host;
  check('service worker registers', Boolean(extensionId), extensionId);

  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/offscreen/offscreen.html`, {
    waitUntil: 'domcontentloaded',
    timeout: 30_000,
  });

  const granted = await page.evaluate(async () => ({
    unlimitedStorage: await chrome.permissions.contains({ permissions: ['unlimitedStorage'] }),
    orchestrator: Boolean(window.__pipelineOrchestrator?.getTranslationManager),
    webgpu: Boolean(navigator.gpu),
  }));
  check('unlimitedStorage is granted', granted.unlimitedStorage);
  check('offscreen document boots the orchestrator', granted.orchestrator);
  check('WebGPU is exposed to the offscreen document', granted.webgpu);

  // The permission only matters if a write past the 10 MB default quota succeeds. Model caches and
  // Studio pages both exceed it, and a rejected write surfaces much later as a failed translation,
  // so this is asserted here rather than assumed from the permission being listed.
  const overQuota = await page.evaluate(async () => {
    const KEY = 'smoke:over-quota';
    const payload = 'x'.repeat(1024 * 1024);
    try {
      for (let index = 0; index < 12; index += 1) {
        await chrome.storage.local.set({ [`${KEY}:${index}`]: payload });
      }
      const written = await chrome.storage.local.getBytesInUse(null);
      for (let index = 0; index < 12; index += 1) {
        await chrome.storage.local.remove(`${KEY}:${index}`);
      }
      return { ok: true, bytes: written };
    } catch (error) {
      return { ok: false, bytes: 0, error: String(error) };
    }
  });
  check(
    'storage accepts a write past the 10 MB default quota',
    overQuota.ok && overQuota.bytes > 10 * 1024 * 1024,
    overQuota.error ?? `wrote ${overQuota.bytes} bytes`
  );

  const fatal = consoleLines.filter((line) => FATAL_PATTERNS.some((pattern) => pattern.test(line)));
  check('no fatal console output', fatal.length === 0, fatal.join(' | ').slice(0, 400));
} finally {
  await closeContextPages(context);
  rmSync(userDataDir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nsmoke: OK' : `\nsmoke: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
