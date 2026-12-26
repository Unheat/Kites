/**
 * Self-tests for the docstring shape gate.
 *
 * Each case builds a temporary project with a legacy baseline, runs `check-docstrings.mjs`
 * against it, and checks exit status and regression reporting.
 *
 * Usage: npm run docs:test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const GATE_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-docstrings.mjs');

/**
 * Creates a temporary project root for one gate test.
 *
 * @param {test.TestContext} t - Node test context used for cleanup.
 * @param {{ rules?: Record<string, string[]> }} baseline - Baseline JSON content.
 * @returns {string} Temporary project root.
 */
function createFixture(t, baseline) {
  const root = mkdtempSync(join(tmpdir(), 'kites-docstrings-'));
  mkdirSync(join(root, 'src/offscreen'), { recursive: true });
  mkdirSync(join(root, 'src/shared'), { recursive: true });
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs/docstring-shape-baseline.json'), JSON.stringify(baseline));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * Writes a TypeScript fixture file inside the temporary project.
 *
 * @param {string} root - Temporary project root.
 * @param {string} relativePath - File path relative to the project root.
 * @param {string} source - File contents.
 * @returns {void}
 */
function writeFixture(root, relativePath, source) {
  writeFileSync(join(root, relativePath), source);
}

/**
 * Runs the docstring gate with the fixture root as its working directory.
 *
 * @param {string} root - Temporary project root.
 * @returns {import('node:child_process').SpawnSyncReturns<string>} Gate process result.
 */
function runGate(root) {
  return spawnSync(process.execPath, [GATE_SCRIPT], { cwd: root, encoding: 'utf8' });
}

/** Summary-only function fixture: documented, has one parameter, no @param tag. */
const summaryOnly = (name) => `/**\n * Summary only.\n */\nexport function ${name}(value: number): number {\n  return value;\n}\n`;

test('fails for a new summary-only function even when other legacy symbols are baselined', (t) => {
  const root = createFixture(t, { rules: { 'param-tag-missing': ['src/offscreen/Legacy.ts:legacy'] } });
  writeFixture(root, 'src/offscreen/Legacy.ts', summaryOnly('legacy'));
  writeFixture(root, 'src/offscreen/New.ts', summaryOnly('added'));

  const result = runGate(root);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Documentation regression: 1 new symbol/);
  assert.match(result.stdout, /new 1/);
  assert.match(result.stdout, /src\/offscreen\/New\.ts:added/);
});

test('fails when a removed legacy function is replaced by a new summary-only function', (t) => {
  const root = createFixture(t, { rules: { 'param-tag-missing': ['src/offscreen/Legacy.ts:legacy'] } });
  writeFixture(root, 'src/offscreen/New.ts', summaryOnly('added'));

  const result = runGate(root);

  assert.equal(result.status, 1);
  assert.match(result.stdout, /new 1, removed 1/);
});

test('passes when missing @param symbols are all in the baseline', (t) => {
  const root = createFixture(t, {
    rules: { 'param-tag-missing': ['src/offscreen/Legacy.ts:legacy', 'src/offscreen/Added.ts:added'] },
  });
  writeFixture(root, 'src/offscreen/Legacy.ts', summaryOnly('legacy'));
  writeFixture(root, 'src/offscreen/Added.ts', summaryOnly('added'));

  const result = runGate(root);

  assert.equal(result.status, 0);
  assert.match(result.stdout, /new 0, removed 0/);
});

test('passes a fully documented function with @param and @returns', (t) => {
  const root = createFixture(t, { rules: { 'param-tag-missing': [] } });
  writeFixture(
    root,
    'src/offscreen/Documented.ts',
    '/**\n * Doubles a value.\n *\n * @param value - Input value.\n * @returns Doubled value.\n */\nexport function doubled(value: number): number {\n  return value * 2;\n}\n',
  );

  const result = runGate(root);

  assert.equal(result.status, 0);
  assert.match(result.stdout, /docstring shape violations: 0/);
});

test('still fails when one of several parameters has no @param tag', (t) => {
  const root = createFixture(t, { rules: { 'param-tag-missing': [] } });
  writeFixture(
    root,
    'src/offscreen/Partial.ts',
    '/**\n * Adds values.\n *\n * @param first - First value.\n * @returns Sum.\n */\nexport function add(first: number, second: number): number {\n  return first + second;\n}\n',
  );

  const result = runGate(root);

  assert.equal(result.status, 1);
  assert.match(result.stdout, /parameter second has no @param/);
});
