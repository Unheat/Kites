import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface WebGpuProbeModule {
  assertWebGpuProbe: (gpu: unknown) => void;
}

interface RunModule {
  BUILD_INPUTS: string[];
  buildIsStale: (repoRoot?: string) => boolean;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const probe = (await import(
  /* @vite-ignore */ pathToFileURL(path.join(repoRoot, 'scripts/e2e/webgpuProbe.mjs')).href
)) as WebGpuProbeModule;
const runScript = (await import(
  /* @vite-ignore */ pathToFileURL(path.join(repoRoot, 'scripts/e2e/run.mjs')).href
)) as RunModule;

const fixtures: string[] = [];

afterEach(() => {
  while (fixtures.length > 0) rmSync(fixtures.pop()!, { recursive: true, force: true });
});

describe('e2e WebGPU hardware probe', () => {
  it('rejects a missing navigator.gpu, a null adapter, and a fallback adapter', () => {
    expect(() => probe.assertWebGpuProbe({ supported: false })).toThrow('navigator.gpu is not available');
    expect(() => probe.assertWebGpuProbe({ supported: true, adapterAvailable: false })).toThrow(
      'No high-performance WebGPU adapter is available'
    );
    expect(() =>
      probe.assertWebGpuProbe({ supported: true, adapterAvailable: true, isFallbackAdapter: true })
    ).toThrow('software fallback adapter');
    expect(() =>
      probe.assertWebGpuProbe({ supported: true, adapterAvailable: true, isFallbackAdapter: false })
    ).not.toThrow();
  });
});

describe('e2e build staleness', () => {
  it('treats manifest.json as a build input', () => {
    expect(runScript.BUILD_INPUTS).toContain('manifest.json');
  });

  it('rebuilds when only manifest.json is newer than dist/', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'kites-e2e-stale-'));
    fixtures.push(dir);
    mkdirSync(path.join(dir, 'dist'), { recursive: true });
    mkdirSync(path.join(dir, 'src'), { recursive: true });

    const old = new Date('2026-01-01T00:00:00Z');
    const newer = new Date('2026-01-02T00:00:00Z');
    const write = (relative: string, content: string, mtime: Date) => {
      const filePath = path.join(dir, relative);
      writeFileSync(filePath, content);
      utimesSync(filePath, mtime, mtime);
    };
    write('dist/manifest.json', '{}', old);
    write('src/index.ts', 'export {};', old);
    write('vite.config.ts', 'export default {};', old);
    write('package.json', '{}', old);
    write('manifest.json', '{}', old);
    expect(runScript.buildIsStale(dir)).toBe(false);

    write('manifest.json', '{"version":"9.9.9"}', newer);
    expect(runScript.buildIsStale(dir)).toBe(true);
  });

  it('still runs the CLI entry point with --list', () => {
    const result = spawnSync(process.execPath, ['scripts/e2e/run.mjs', '--list'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('gg-translate');
  });
});
