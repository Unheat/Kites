/**
 * Executable checks for the release-note validator itself.
 *
 * The validator is the release contract; these fixtures keep its failure modes honest, especially
 * duplicate headings/categories that a first-match parser would silently accept.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-notes.mjs');
const TITLE = 'Kites v9.9.9 — Test release';
const VALID = `<!-- release-title: ${TITLE} -->

## Highlights

- One highlight.

## What changed

### Added

- One entry. ([#1](https://github.com/Unheat/Kites/pull/1))

### Changed

- One change. ([#2](https://github.com/Unheat/Kites/pull/2))

### Fixed

- One fix. ([#3](https://github.com/Unheat/Kites/pull/3))

### Removed

- One removal. ([#4](https://github.com/Unheat/Kites/pull/4))

### Security

- One hardening. ([#5](https://github.com/Unheat/Kites/pull/5))

## Upgrade notes

- Remove the old key.

## Full changelog

https://github.com/Unheat/Kites/compare/v9.9.8...v9.9.9
`;

/** Run the validator against a temporary note file. */
function check(body, args = []) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kites-release-'));
  const file = path.join(directory, 'v9.9.9.md');
  fs.writeFileSync(file, body);
  const result = spawnSync(process.execPath, [SCRIPT, file, ...args], { encoding: 'utf8' });
  fs.rmSync(directory, { recursive: true, force: true });
  return result;
}

test('accepts a valid note', () => {
  const result = check(VALID);
  assert.equal(result.status, 0, result.stderr);
});

test('rejects duplicate required sections', () => {
  const result = check(VALID.replace('## Highlights', '## Highlights\n\nAnother highlight.\n\n## Highlights'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /duplicate "## Highlights"/);
});

test('rejects duplicate change categories', () => {
  const result = check(VALID.replace('### Fixed\n\n- One fix.', '### Fixed\n\n- One fix.\n\n### Fixed\n\n- Another fix.'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /duplicate "### Fixed"/);
});

test('rejects a missing required section', () => {
  const result = check(VALID.replace(/## Full changelog[\s\S]*$/, ''));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing "## Full changelog"/);
});

test('rejects placeholder copy', () => {
  const result = check(VALID.replace('One highlight.', 'TODO'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /placeholder/);
});

test('rejects an H1 title in the body', () => {
  const result = check(`# Kites\n\n${VALID}`);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /title in GitHub's title field/);
});

test('requires release-title metadata', () => {
  const result = check(VALID.replace(/<!-- release-title:.*-->\n\n/, ''));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing "<!-- release-title/);
});

test('rejects a title that differs from metadata', () => {
  const result = check(VALID, ['--title', 'Kites v9.9.9 — Other']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not match the release-title metadata/);
});

test('requires a Highlights bullet', () => {
  const result = check(VALID.replace('- One highlight.', 'A paragraph instead.'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /"## Highlights" needs at least one bullet/);
});

test('requires a compare link in the full changelog', () => {
  const result = check(VALID.replace('https://github.com/Unheat/Kites/compare/v9.9.8...v9.9.9', 'See git history.'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /needs a GitHub compare link/);
});

test('rejects a full changelog for another version', () => {
  const result = check(VALID.replace('...v9.9.9', '...v9.9.8'), ['--version', '9.9.9']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /must end at v9\.9\.9/);
});
test('rejects Install and Verification sections', () => {
  const install = check(`${VALID}\n## Install\n\n- Load it.\n`);
  assert.equal(install.status, 1);
  assert.match(install.stderr, /remove "## Install"/);

  const verification = check(`${VALID}\n## Verification\n\n- Tests pass.\n`);
  assert.equal(verification.status, 1);
  assert.match(verification.stderr, /remove "## Verification"/);
});

test('requires all five change categories', () => {
  const result = check(VALID.replace(/\n### Security[\s\S]*?(?=\n## Upgrade notes)/, '\n'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing "### Security" category/);
});

test('requires a PR link in every category and a link on every entry', () => {
  const noCategoryLink = check(VALID.replace('([#5](https://github.com/Unheat/Kites/pull/5))', 'without a link'));
  assert.equal(noCategoryLink.status, 1);
  assert.match(noCategoryLink.stderr, /"### Security" needs at least one PR link/);

  const noEntryLink = check(VALID.replace('([#1](https://github.com/Unheat/Kites/pull/1))', 'without a link'));
  assert.equal(noEntryLink.status, 1);
  assert.match(noEntryLink.stderr, /entry without a PR or commit link/);
});
