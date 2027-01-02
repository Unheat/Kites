/**
 * Executable checks for the built-bundle remote-code gate.
 *
 * Usage: node --test scripts/check-bundle-remote-code.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'check-bundle-remote-code.mjs');

/** Run the gate against a temporary bundle directory containing the given files. */
function runGate(files) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kites-bundle-gate-'));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(directory, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  const result = spawnSync(process.execPath, [SCRIPT, directory], { encoding: 'utf8' });
  fs.rmSync(directory, { recursive: true, force: true });
  return result;
}

const CLEAN_FILES = {
  'manifest.json': JSON.stringify({
    manifest_version: 3,
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
  }),
  'service-worker-loader.js': "import './assets/index-abc.js';\n",
  'offscreen.html': '<!doctype html><script type="module" src="./assets/offscreen.js"></script>\n',
  'assets/web-abc.js': [
    "const wasmPaths = '/ort-wasm/';",
    "const model = 'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/b703cc4d/detection/PP-OCRv6_small_det.onnx';",
    "const font = 'https://fonts.gstatic.com/s/comicneue/v9/4UaHrEJDsxBrF37olUeD96rp5w.woff2';",
    "const docs = 'https://vercel.com/docs/ai-gateway/capabilities/video-generation#extending-timeouts-for-node.js';",
    "const data = 'https://example.com/api/models.json';",
  ].join('\n'),
};

test('accepts a clean bundle whose remote URLs are data only', () => {
  const result = runGate(CLEAN_FILES);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\[bundle-gate\] OK: scanned 4 files/);
});

test('flags the exact rejected ppu-paddle-ocr jsdelivr wasmPaths snippet', () => {
  const rejected =
    "... && !e.wasm.wasmPaths && (e.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@${e.versions.web??e.versions.common}/dist/')";
  const result = runGate({ ...CLEAN_FILES, 'assets/web-CKkRnqb1.js': rejected });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /web-CKkRnqb1\.js:1:.*remote-code-host/);
  assert.match(result.stderr, /https:\/\/cdn\.jsdelivr\.net\/npm\/onnxruntime-web@/);
});

test('flags every remote code host in the blocklist', () => {
  for (const url of [
    'https://cdn.jsdelivr.net/npm/pkg/dist/mod.js',
    'https://unpkg.com/pkg/dist/mod.js',
    'https://cdnjs.cloudflare.com/ajax/libs/pkg/1.0/mod.js',
    'https://esm.sh/pkg',
    'https://cdn.skypack.dev/pkg',
    'https://jspm.io/pkg',
  ]) {
    const result = runGate({ 'assets/chunk.js': `fetch('${url}');\n` });
    assert.equal(result.status, 1, `expected ${url} to fail`);
    assert.match(result.stderr, /remote-code-host/);
    assert.ok(result.stderr.includes(url), `snippet for ${url} missing from stderr`);
  }
});

test('flags remote .js, .mjs and .wasm URLs on any host', () => {
  for (const url of [
    'https://example.com/runtime.wasm',
    'https://example.com/library.mjs',
    'https://example.com/app.js?v=1',
  ]) {
    const result = runGate({ 'assets/chunk.js': `const url = '${url}';\n` });
    assert.equal(result.status, 1, `expected ${url} to fail`);
    assert.match(result.stderr, /remote-code-url/);
    assert.ok(result.stderr.includes(url), `snippet for ${url} missing from stderr`);
  }
});

test('flags remote importScripts and dynamic import calls', () => {
  const importScripts = runGate({ 'assets/sw.js': "importScripts('https://example.com/worker.js');\n" });
  assert.equal(importScripts.status, 1);
  assert.match(importScripts.stderr, /remote-import-script/);

  const dynamicImport = runGate({ 'assets/chunk.js': "await import('https://example.com/module.mjs');\n" });
  assert.equal(dynamicImport.status, 1);
  assert.match(dynamicImport.stderr, /remote-dynamic-import/);
});

test('rejects a missing bundle directory', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kites-bundle-gate-missing-'));
  const missing = path.join(directory, 'dist');
  const result = spawnSync(process.execPath, [SCRIPT, missing], { encoding: 'utf8' });
  fs.rmSync(directory, { recursive: true, force: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /bundle directory not found/);
});
