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
import { E2E_TESTS, REQUIREMENTS, SUITES } from './manifest.mjs';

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
  for (const requirement of test.requires ?? []) {
    if (!(requirement in REQUIREMENTS)) {
      violations.push(`manifest: ${test.id} has unknown requirement "${requirement}" (the runner would silently skip it)`);
    }
  }
}

// 2b. Any script that launches a browser is either registered or explicitly marked as a
// research/visual tool. This is what catches a new e2e test left in scripts/.
const BROWSER_IMPORT = /from ['"](?:puppeteer|playwright-core|playwright)['"]/;
const registeredPaths = new Set(E2E_TESTS.map((test) => test.script));
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'fixtures' || entry.name === 'node_modules') continue;
      walk(full);
      continue;
    }
    if (!/\.(?:m?js)$/.test(entry.name)) continue;
    const relative = path.relative(REPO_ROOT, full).split(path.sep).join('/');
    if (relative.startsWith('scripts/e2e/') || registeredPaths.has(relative)) continue;
    const text = read(relative);
    if (!BROWSER_IMPORT.test(text)) continue;
    if (text.includes('e2e:not-a-test')) continue;
    violations.push(`${relative}: launches a browser but is not registered in the e2e manifest (add it, or mark it "// e2e:not-a-test — reason")`);
  }
}
walk(path.join(REPO_ROOT, 'scripts'));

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
  // A click guarded by `if` is a silent no-op when the control is missing. Scan the lines after
  // each guard (including a `{ ... }` block) and honour the documented escape hatch.
  const lines = source.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].includes('e2e:allow-silent-click')) continue;
    if (!/\bif\s*\(/.test(lines[index])) continue;
    const guarded = lines.slice(index, index + 3).join('\n');
    if (/\.click\s*\(/.test(guarded)) {
      violations.push(`${label}:${index + 1}: silent click guarded by "if" — a missing control must fail the test`);
      break;
    }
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
