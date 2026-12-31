import { afterEach, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const gateScript = path.join(repoRoot, 'scripts/translation-gate.mjs');
const fixtures: string[] = [];

afterEach(() => {
  while (fixtures.length > 0) rmSync(fixtures.pop()!, { recursive: true, force: true });
});

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
}

function runGate(cwd: string, args: string[]) {
  return spawnSync(process.execPath, ['scripts/translation-gate.mjs', ...args], { cwd, encoding: 'utf8' });
}

/** Builds a tiny git repo with a changed pipeline file and a regressed receipt (12/36 vs 0/36). */
function createGateFixture(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kites-translation-gate-'));
  fixtures.push(dir);
  mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  copyFileSync(gateScript, path.join(dir, 'scripts/translation-gate.mjs'));
  mkdirSync(path.join(dir, 'src/shared/translation'), { recursive: true });
  mkdirSync(path.join(dir, 'docs/dev-history/receipts/translation-gate'), { recursive: true });
  writeFileSync(path.join(dir, 'src/shared/translation/sample.ts'), 'export const sample = 1;\n');
  writeFileSync(
    path.join(dir, 'docs/dev-history/receipts/translation-gate/baseline.json'),
    JSON.stringify({ combos: { 'combo-a': { slots: 36, failed: 0, failedMin: 0, failedMax: 0 } } }, null, 2)
  );
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  git(dir, ['add', '.']);
  git(dir, ['commit', '-q', '-m', 'baseline']);

  writeFileSync(path.join(dir, 'src/shared/translation/sample.ts'), 'export const sample = 2;\n');
  writeFileSync(
    path.join(dir, 'result.json'),
    JSON.stringify({
      model: 'test-model',
      seed: 1,
      runs: [{ combo: 'combo-a', pages: [{ slots: 36, failed: 12 }] }],
    })
  );
  const recorded = runGate(dir, ['--record', '--from', 'result.json', '--repeats', '2']);
  if (recorded.status !== 0) {
    throw new Error(`record failed: ${recorded.stdout}\n${recorded.stderr}`);
  }
  return dir;
}

describe('translation-gate CLI tolerance', () => {
  it('fails a regression by default and when tolerance is 0', () => {
    const dir = createGateFixture();

    const defaultRun = runGate(dir, ['--base', 'HEAD']);
    expect(defaultRun.status).toBe(1);
    expect(defaultRun.stdout).toContain('REGRESSED');
    expect(defaultRun.stderr).toContain('tolerance +0 slot(s)');

    const zeroRun = runGate(dir, ['--base', 'HEAD', '--tolerance', '0']);
    expect(zeroRun.status).toBe(1);
    expect(zeroRun.stdout).toContain('REGRESSED');
    expect(zeroRun.stderr).toContain('tolerance +0 slot(s)');
  });

  it('accepts a regression within the requested tolerance', () => {
    const dir = createGateFixture();

    const atTolerance = runGate(dir, ['--base', 'HEAD', '--tolerance', '12']);
    expect(atTolerance.status).toBe(0);
    expect(atTolerance.stdout).toContain('tolerance +12 slot(s)');

    const aboveTolerance = runGate(dir, ['--base', 'HEAD', '--tolerance', '20']);
    expect(aboveTolerance.status).toBe(0);
    expect(aboveTolerance.stdout).toContain('tolerance +20 slot(s)');
  });

  it('rejects an invalid tolerance value', () => {
    const dir = createGateFixture();

    const invalid = runGate(dir, ['--base', 'HEAD', '--tolerance', 'many']);
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('--tolerance must be a non-negative number');

    const negative = runGate(dir, ['--base', 'HEAD', '--tolerance', '-1']);
    expect(negative.status).toBe(1);
    expect(negative.stderr).toContain('--tolerance must be a non-negative number');
  });
});
