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

## Summary

A test release.

## What changed

### Added

- One entry.

## Verification

- Tests pass.

## Install

- Load the extension.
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
  const result = check(VALID.replace('## Summary', '## Summary\n\nAnother summary.\n\n## Summary'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /duplicate "## Summary"/);
});

test('rejects duplicate change categories', () => {
  const result = check(VALID.replace('### Added\n\n- One entry.', '### Added\n\n- One entry.\n\n### Added\n\n- Another.'));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /duplicate "### Added"/);
});

test('rejects a missing required section', () => {
  const result = check(VALID.replace(/## Install[\s\S]*$/, ''));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing "## Install"/);
});

test('rejects placeholder copy', () => {
  const result = check(VALID.replace('A test release.', 'TODO'));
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
