/**
 * Convention checker for Kites browser end-to-end tests.
 *
 * Rules (see docs/development/e2e-testing.md):
 *  1. Every script under `scripts/e2e/` (except fixtures and this policy infrastructure) is
 *     registered in `scripts/e2e/manifest.mjs`, and every entry points at an existing file.
 *  2. Every registered script has a real failure exit (`runE2E(...)`, a non-zero
 *     `process.exitCode`, or `process.exit(1)`).
 *  3. No registered script waits on `networkidle0`; it hangs on pages that keep a connection open.
 *  4. No silent click: `if (x) x.click()`, `if (x) { ...click() }`, and `x?.click()` all turn a
 *     missing control into a pass. The only escape hatch is an inline annotation.
 *  5. Any browser-launching script under `scripts/` is registered or annotated
 *     `// e2e:not-a-test` so new tests cannot hide outside the manifest.
 *  6. No browser-launching script (registered tests, `e2e:not-a-test` diagnostics under
 *     `scripts/`, or browser runners under `src/test/`) hardcodes `headless: false`; every launch
 *     uses `HEADLESS` from the harness (or `launchExtension`) so normal runs never open a visible
 *     window.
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
const POLICY_FILES = new Set(['harness.mjs', 'manifest.mjs', 'run.mjs', 'check.mjs', 'webgpuProbe.mjs']);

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

// 2. Any script that launches a browser is either registered or explicitly marked as a
// research/visual tool. This is what catches a new e2e test left in scripts/.
const BROWSER_IMPORT = /from ['"](?:puppeteer|playwright-core|playwright)['"]/;
const registeredPaths = new Set(E2E_TESTS.map((test) => test.script));
/** Every browser-launching script, registered or diagnostic, checked by rule 6. */
const browserScripts = new Set();
function walk(dir, extensions, { requireRegistration = false } = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      walk(full, extensions, { requireRegistration });
      continue;
    }
    if (!extensions.test(entry.name)) continue;
    const relative = path.relative(REPO_ROOT, full).split(path.sep).join('/');
    const text = read(relative);
    if (!BROWSER_IMPORT.test(text)) continue;
    browserScripts.add(relative);
    if (!requireRegistration) continue;
    if (relative.startsWith('scripts/e2e/') || registeredPaths.has(relative)) continue;
    if (text.includes('e2e:not-a-test')) continue;
    violations.push(`${relative}: launches a browser but is not registered in the e2e manifest (add it, or mark it "// e2e:not-a-test — reason")`);
  }
}
walk(path.join(REPO_ROOT, 'scripts'), /\.(?:m?js)$/, { requireRegistration: true });
walk(path.join(REPO_ROOT, 'src', 'test'), /\.(?:[cm]?[jt]sx?)$/);

// 3. Every e2e-owned script is registered (except policy/infrastructure files and fixtures).
const registered = new Set(E2E_TESTS.map((test) => test.script));
function walkE2E(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'fixtures') walkE2E(full);
      continue;
    }
    if (!entry.name.endsWith('.mjs') || POLICY_FILES.has(entry.name)) continue;
    const relative = path.relative(REPO_ROOT, full).split(path.sep).join('/');
    if (!registered.has(relative)) violations.push(`${relative}: not registered in scripts/e2e/manifest.mjs`);
  }
}
walkE2E(E2E_DIR);

// 4–5. Per-script rules.
for (const test of E2E_TESTS) {
  const absolute = path.join(REPO_ROOT, test.script);
  if (!fs.existsSync(absolute)) continue;
  const source = read(test.script);
  const label = test.script;

  if (!/runE2E\s*\(|process\.exitCode\s*=\s*(?!0\b)|process\.exit\s*\(\s*(?!0\s*\))/.test(source)) {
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
    if (/\.\?\.\s*click\s*\(/.test(lines[index])) {
      violations.push(`${label}:${index + 1}: optional-chained click — assert the control exists instead`);
      break;
    }
    if (!/\bif\s*\(/.test(lines[index])) continue;
    // Only the guard's own body counts: an unrelated click later in the file must not be blamed.
    let guarded = lines[index];
    if (lines[index].includes('{')) {
      let depth = 0;
      let opened = false;
      for (let cursor = index; cursor < Math.min(lines.length, index + 25); cursor += 1) {
        if (cursor > index) guarded += `\n${lines[cursor]}`;
        for (const character of lines[cursor]) {
          if (character === '{') { depth += 1; opened = true; }
          if (character === '}') depth -= 1;
        }
        if (opened && depth === 0) break;
      }
    } else {
      guarded += `\n${lines[index + 1] ?? ''}`;
    }
    if (/\.click\s*\(/.test(guarded)) {
      violations.push(`${label}:${index + 1}: silent click guarded by "if" — a missing control must fail the test`);
      break;
    }
  }
}

// 6. No browser-launching script hardcodes `headless: false`. Registered tests, `e2e:not-a-test`
// diagnostics under scripts/ and src/test visual runners all share the rule so normal runs never
// open a visible window.
const headlessChecked = new Set([...E2E_TESTS.map((test) => test.script), ...browserScripts]);
for (const script of headlessChecked) {
  if (!fs.existsSync(path.join(REPO_ROOT, script))) continue;
  if (/\bheadless\s*:\s*false\b/.test(read(script))) {
    violations.push(`${script}: hardcodes headless: false — use HEADLESS (KITES_E2E_HEADED=1 opt-in) so normal runs stay headless`);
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
