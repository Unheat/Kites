/**
 * Manifest-driven runner for the Kites browser end-to-end suite.
 *
 * Usage:
 *   npm run e2e                 # core suite (smoke + Google Translate flow + settings matrix)
 *   npm run e2e:all             # core + extended (local fixtures, no live sites)
 *   npm run e2e -- --suite=extended
 *   npm run e2e -- --only=gg-translate
 *   npm run e2e -- --list
 *   npm run e2e -- --no-build   # never rebuild dist/, even if it looks stale
 *   KITES_E2E_HEADED=1 npm run e2e   # watch the run in a visible Chrome window
 *
 * The runner refuses to test a stale `dist/`: a browser e2e against yesterday's build proves
 * nothing about today's source. `npm run build` is invoked once when the build output is older
 * than `src/`, `vite.config.ts`, `manifest.json` or `package.json`.
 *
 * @e2e
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { E2E_TESTS, REQUIREMENTS, SUITES } from './manifest.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST_MANIFEST = path.join(REPO_ROOT, 'dist', 'manifest.json');
export const BUILD_INPUTS = ['src', 'vite.config.ts', 'manifest.json', 'package.json'];

const args = process.argv.slice(2);
const valueOf = (name) => {
  const match = args.find((argument) => argument.startsWith(`--${name}=`));
  return match ? match.slice(name.length + 3) : null;
};
const hasFlag = (name) => args.includes(`--${name}`);

/** Newest modification time under a file or directory, ignoring build output. */
function newestMtime(target, repoRoot = REPO_ROOT) {
  const stats = fs.statSync(target, { throwIfNoEntry: false });
  if (!stats) return 0;
  if (stats.isFile()) return stats.mtimeMs;
  let newest = 0;
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const child = path.join(target, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'dist', '.git'].includes(entry.name)) continue;
      // Generated test output and downloaded model weights live under src/ but are not build
      // inputs; counting them made every run after a visual test rebuild dist/.
      const relative = path.relative(repoRoot, child).split(path.sep).join('/');
      if (relative === 'src/test/result' || relative === 'src/test/models') continue;
      newest = Math.max(newest, newestMtime(child, repoRoot));
    } else {
      newest = Math.max(newest, fs.statSync(child, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    }
  }
  return newest;
}

/**
 * True when dist/ is missing or predates any build input.
 *
 * @param repoRoot Repository root to inspect; tests pass a temporary fixture.
 * @returns True when `dist/manifest.json` is missing or older than a build input.
 */
export function buildIsStale(repoRoot = REPO_ROOT) {
  const distManifest = path.join(repoRoot, 'dist', 'manifest.json');
  if (!fs.existsSync(distManifest)) return true;
  const builtAt = fs.statSync(distManifest).mtimeMs;
  return BUILD_INPUTS.some((input) => newestMtime(path.join(repoRoot, input), repoRoot) > builtAt);
}

/** Run a command with inherited output and resolve its exit code. */
function runCommand(command, commandArgs) {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, { cwd: REPO_ROOT, stdio: 'inherit' });
    child.on('exit', (code, signal) => resolve(signal ? 1 : code ?? 1));
    child.on('error', (error) => {
      console.error(`[e2e] Failed to start ${command}: ${error.message}`);
      resolve(1);
    });
  });
}

/** Build once when needed, honouring --no-build. */
async function ensureBuild() {
  if (hasFlag('no-build')) {
    if (!fs.existsSync(DIST_MANIFEST)) {
      throw new Error('dist/manifest.json is missing and --no-build was passed.');
    }
    return;
  }
  if (!buildIsStale()) {
    console.log('[e2e] dist/ is current.');
    return;
  }
  console.log('[e2e] dist/ is missing or older than src/ — building once...');
  const code = await runCommand(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build']);
  if (code !== 0) throw new Error(`npm run build failed with exit code ${code}.`);
}

/** Check a test's declared requirements; returns a skip reason or null. */
function skipReason(test) {
  for (const requirement of test.requires ?? []) {
    const definition = REQUIREMENTS[requirement];
    if (!definition) return `unknown requirement "${requirement}"`;
    if (!definition.check(fs, path)) return `missing ${definition.description}`;
  }
  return null;
}

/** Print the registry. */
function list() {
  console.log('id\t\tsuite\t\tscript');
  for (const test of E2E_TESTS) {
    const skip = skipReason(test);
    console.log(`${test.id.padEnd(18)}${test.suite.padEnd(10)}${test.script}${skip ? `  [skip: ${skip}]` : ''}`);
  }
}

/** Run one test as a child process with a hard timeout. */
function runTest(test) {
  return new Promise((resolve) => {
    console.log(`\n══════════ ${test.id} — ${test.title}`);
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(REPO_ROOT, test.script)], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
      detached: process.platform !== 'win32',
      env: { ...process.env, KITES_E2E: test.id },
    });
    // A timed-out test can leave its Chromium child running. Kill the whole process group so the
    // next suite does not inherit a browser full of tabs; fall back to the direct child on Windows.
    const terminate = (signal) => {
      if (process.platform !== 'win32' && child.pid) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
          // The process group is already gone; try the direct child below.
        }
      }
      child.kill(signal);
    };
    let killTimer;
    const timer = setTimeout(() => {
      console.error(`[e2e] ${test.id} exceeded ${Math.round(test.timeoutMs / 1000)}s — terminating.`);
      terminate('SIGTERM');
      // A browser that ignores SIGTERM would leave its profile locked for the next run.
      killTimer = setTimeout(() => terminate('SIGKILL'), 5_000);
    }, test.timeoutMs);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      resolve({ test, code: signal ? 1 : code ?? 1, seconds, signal });
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ test, code: 1, seconds: '0.0', error: error.message });
    });
  });
}

async function main() {
  if (hasFlag('list')) {
    list();
    return;
  }

  const only = valueOf('only');
  const suite = valueOf('suite') ?? 'core';
  if (suite !== 'all' && !SUITES.includes(suite)) {
    throw new Error(`Unknown suite "${suite}". Use ${[...SUITES, 'all'].join(', ')}.`);
  }

  let selected = only ? E2E_TESTS.filter((test) => test.id === only) : E2E_TESTS;
  if (only && selected.length === 0) throw new Error(`No registered e2e test with id "${only}".`);
  if (!only && suite !== 'all') selected = selected.filter((test) => test.suite === suite);

  console.log(`[e2e] Suite: ${only ? `only ${only}` : suite} — ${selected.length} test(s)`);
  await ensureBuild();

  const results = [];
  for (const test of selected) {
    const reason = skipReason(test);
    if (reason) {
      console.log(`\n────────── SKIP ${test.id}: ${reason}`);
      results.push({ test, skipped: reason });
      continue;
    }
    results.push(await runTest(test));
  }

  console.log('\n══════════ e2e summary');
  let failed = 0;
  for (const result of results) {
    if (result.skipped) {
      console.log(`  SKIP  ${result.test.id.padEnd(18)} ${result.skipped}`);
    } else if (result.code === 0) {
      console.log(`  PASS  ${result.test.id.padEnd(18)} ${result.seconds}s`);
    } else {
      failed += 1;
      console.log(`  FAIL  ${result.test.id.padEnd(18)} ${result.seconds}s (exit ${result.code})`);
    }
  }
  const ran = results.filter((result) => !result.skipped).length;
  console.log(`\n[e2e] ${ran - failed}/${ran} passed, ${results.length - ran} skipped.`);
  if (failed > 0) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(`[e2e] Runner failed: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}
