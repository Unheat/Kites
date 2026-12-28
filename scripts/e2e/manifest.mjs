/**
 * The single registry of Kites browser end-to-end tests.
 *
 * A browser e2e script that is not listed here is not runnable from `npm run e2e`, and
 * `npm run e2e:check` fails on it. This is deliberate: the repository accumulated a dozen
 * overlapping scripts, several of which silently "passed" because they never asserted anything.
 *
 * Suites:
 * - `core`: fast, local, no credentials. Runs on every `npm run e2e` and before every push.
 * - `extended`: heavier local flows (WebLLM, colorization, visual captures, stall recovery and the
 *   two reader-layout regressions, which run against local fixtures rather than a live site).
 *
 * @e2e
 */

/** Selectable suite names, in run order. */
export const SUITES = ['core', 'extended'];

/** Requirements the runner can verify before starting a test. */
export const REQUIREMENTS = {
  'color-model': {
    description: 'colorization ONNX weights under src/test/models/color/',
    check: (fs, path) => fs.existsSync(path.join(process.cwd(), 'src/test/models/color/manga-colorize-fp16.onnx')),
  },
  'kilo-gateway': {
    description: 'KITES_RUN_LIVE_GATEWAY=1 and network access to api.kilo.ai',
    check: () => process.env.KITES_RUN_LIVE_GATEWAY === '1',
  },
};

/**
 * Registered tests.
 *
 * `script` is relative to the repository root. `timeoutMs` bounds the whole child process.
 */
export const E2E_TESTS = [
  {
    id: 'smoke-load',
    title: 'Extension loads and its service worker stays clean',
    script: 'scripts/smoke-extension-load.mjs',
    suite: 'core',
    timeoutMs: 180_000,
  },
  {
    id: 'gg-translate',
    title: 'Hover → click → baked image with the Google Translate engine',
    script: 'scripts/test-extension.js',
    suite: 'core',
    timeoutMs: 300_000,
  },
  {
    id: 'settings-matrix',
    title: 'Translation completes across bubble/inpaint settings combinations',
    script: 'scripts/e2e/settings-matrix.mjs',
    suite: 'core',
    timeoutMs: 600_000,
  },
  {
    id: 'webllm-translate',
    title: 'WebLLM model translates a manga page on real hardware WebGPU',
    script: 'scripts/test-webllm-user-flow.js',
    suite: 'extended',
    timeoutMs: 1_200_000,
  },
  {
    id: 'colorize',
    title: 'Colorization tier bakes a translated page',
    script: 'scripts/test-color-e2e.js',
    suite: 'extended',
    requires: ['color-model'],
    timeoutMs: 600_000,
  },
  {
    id: 'stall-recovery',
    title: 'Two jobs separated by an idle gap both finish',
    script: 'scripts/stall-e2e.mjs',
    suite: 'extended',
    timeoutMs: 600_000,
  },
  {
    id: 'bake-visual',
    title: 'Real-browser bake harness produces a translated canvas',
    script: 'scripts/e2eChromeBakeVisualTest.mjs',
    suite: 'extended',
    timeoutMs: 600_000,
  },
  {
    id: 'reader-paginated',
    title: 'Paginated reader: immediate replacement, finished controls, eye toggle',
    script: 'scripts/e2e/reader-paginated.mjs',
    suite: 'extended',
    timeoutMs: 300_000,
  },
  {
    id: 'reader-lazy',
    title: 'Lazy reader: data-src pages are queued, never the SVG placeholder',
    script: 'scripts/e2e/reader-lazy.mjs',
    suite: 'extended',
    timeoutMs: 600_000,
  },
  {
    id: 'custom-api-story-context',
    title: 'Custom API (Kilo free gateway) sends story context and translates two Studio pages',
    script: 'scripts/e2e/custom-api-story-context.mjs',
    suite: 'extended',
    requires: ['kilo-gateway'],
    timeoutMs: 600_000,
  },
];

/**
 * Find a registered test by id.
 *
 * @param id Test id.
 * @returns The entry, or undefined.
 */
export function findTest(id) {
  return E2E_TESTS.find((test) => test.id === id);
}
