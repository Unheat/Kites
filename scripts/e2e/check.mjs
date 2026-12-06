/**
 * Convention checker for Kites browser end-to-end tests.
 *
 * Rules (see docs/development/e2e-testing.md):
 *  1. Every script in `scripts/e2e/` (except this policy infrastructure) is registered in
 *     `scripts/e2e/manifest.mjs`, and every manifest entry points at a file that exists.
 *  2. Every registered script fails with a non-zero exit code when its flow fails
 *     (`runE2E(...)`, `process.exitCode = 1`, or `process.exit(1)`).
 *  3. No registered script waits on `networkidle0`; it hangs on pages that keep a connection open.
 *  4. No silent click: `if (x) x.click()` degrades a missing control into a passing test.
 *
 * Run with `npm run e2e:check`; CI and the pre-push hook run it before any browser test.
 *
 * @e2e
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { E2E_TESTS, SUITES } from './manifest.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const E2E_DIR = path.join(REPO_ROOT, 'scripts', 'e2e');
const POLICY_FILES = new Set(['harness.mjs', 'manifest.mjs', 'run.mjs', 'check.mjs']);

/** Read a file relative to the repository root. */
function read(relativePath) {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
}

const violations = [];

// 1. Manifest integrity.
const ids = new Set();
for (const test of E2E_TESTS) {
  if (!test.id) violations.push('manifest: entry without an id');
  if (ids.has(test.id)) violations.push(`manifest: duplicate id "${test.id}"`);
  ids.add(test.id);
  if (!SUITES.includes(test.suite)) violations.push(`manifest: ${test.id} has unknown suite "${test.suite}"`);
  if (!fs.existsSync(path.join(REPO_ROOT, test.script))) {
    violations.push(`manifest: ${test.id} points at missing script ${test.script}`);
  }
  if (!test.title) violations.push(`manifest: ${test.id} has no title`);
  if (!Number.isFinite(test.timeoutMs) || test.timeoutMs <= 0) {
    violations.push(`manifest: ${test.id} has no positive timeoutMs`);
  }
}

// 2. Every e2e-owned script is registered (except policy/infrastructure files).
const registered = new Set(E2E_TESTS.map((test) => test.script));
for (const name of fs.readdirSync(E2E_DIR)) {
  if (!name.endsWith('.mjs') || POLICY_FILES.has(name)) continue;
  const relative = `scripts/e2e/${name}`;
  if (!registered.has(relative)) violations.push(`${relative}: not registered in scripts/e2e/manifest.mjs`);
}

// 3–5. Per-script rules.
for (const test of E2E_TESTS) {
  const absolute = path.join(REPO_ROOT, test.script);
  if (!fs.existsSync(absolute)) continue;
  const source = read(test.script);
  const label = test.script;

  if (!/runE2E\s*\(|process\.exitCode\s*=|process\.exit\s*\(/.test(source)) {
    violations.push(`${label}: sets no non-zero exit path (use runE2E from scripts/e2e/harness.mjs)`);
  }
  if (source.includes('networkidle0')) {
    violations.push(`${label}: uses networkidle0, which hangs on pages that keep a connection open`);
  }
  const clickable = source
    .split('\n')
    .filter((line) => !line.includes('e2e:allow-silent-click'))
    .join('\n');
  if (/if\s*\([^)]*\)\s*[^{;]*\.click\s*\(/.test(clickable)) {
    violations.push(`${label}: has a silent "if (x) x.click()" — a missing control must fail the test`);
  }
  if (/console\.log\(\s*['"`][^'"`]*✅\s*SUCCESS/.test(source) && !/runE2E\s*\(/.test(source)) {
    violations.push(`${label}: prints SUCCESS without a shared failure path; use runE2E`);
  }
}

if (violations.length > 0) {
  console.error(`[e2e:check] ${violations.length} violation(s):`);
  for (const violation of violations) console.error(`  - ${violation}`);
  console.error('\nSee docs/development/e2e-testing.md for the convention.');
  process.exitCode = 1;
} else {
  console.log(`[e2e:check] OK — ${E2E_TESTS.length} registered tests follow the e2e convention.`);
}
