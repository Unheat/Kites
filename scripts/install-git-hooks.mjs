/**
 * Activates the repository's tracked Git hooks after `npm install`.
 *
 * Git does not run hooks from a versioned directory by default, so a fresh clone would otherwise
 * push without the e2e gate, and a commit would otherwise accept AI attribution trailers. This sets
 * `core.hooksPath` only when `.githooks/pre-push` exists; older checkouts that do not contain the
 * directory are left untouched. Failures are non-fatal: installing dependencies must not break
 * because Git is unavailable (for example in a tarball).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (!existsSync(new URL('../.githooks/pre-push', import.meta.url))) {
  console.log('[hooks] No .githooks/pre-push in this checkout; leaving Git hooks unchanged.');
  process.exit(0);
}

try {
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'ignore' });
  console.log('[hooks] Git hooks enabled via core.hooksPath=.githooks (pre-push, commit-msg)');
} catch {
  console.warn('[hooks] Could not enable Git hooks (not a Git clone?); continuing.');
}
