# Devlog 175: Strip ppu-paddle-ocr CDN wasmPaths fallback and add built-bundle remote-code gate

- **Date:** 2027-01-02
- **Feature/Task:** KITE-186 (brief filed as KITE-183) — Chrome Web Store MV3 rejection: remotely-hosted code
- **Status:** PR pending on `fix/kite-183-strip-remote-code-wasm-paths`

## Objective

Remove the remotely-hosted jsdelivr URL from the shipped Kites bundle and add a build gate that fails any future bundle containing remotely-hosted code URLs, without changing PaddleOCR runtime behavior or blocking remote model/font data URLs.

## Root causes

- Chrome Web Store rejected the Kites 1.6.x submission ("Blue Argon — Including remotely-hosted code in a Manifest V3 item"), citing `assets/web-CKkRnqb1.js` with `e.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@${e.versions.web??e.versions.common}/dist/'`.
- `node_modules/ppu-paddle-ocr/web/platform.web.js` (ppu-paddle-ocr 6.12.0) defines `defaultWasmPaths()` returning that jsdelivr template literal and calls `applyDefaultWasmPaths()` at module load when `ort.env.wasm.wasmPaths` is unset.
- `src/offscreen/engines/ocr/PaddleOcrEngine.ts` sets `ort.env.wasm.wasmPaths = chrome.runtime.getURL('/ort-wasm/')` before `await import('ppu-paddle-ocr/web')`, so the CDN was never fetched at runtime; only the literal string shipped in the chunk. Manifest CSP (`script-src 'self' 'wasm-unsafe-eval'`) would block remote code anyway, but store review scans bundle text.
- v1.5.6 imported ppu-paddle-ocr 6.1.0, whose `platform.web.js` hardcoded the same jsdelivr fallback at `onnxruntime-web@1.26.0`; review did not flag that submission. 6.12.0 rewrote it as a template literal, and runtime behavior is identical (Kites' explicit `wasmPaths` wins).
- `ppu-paddle-ocr/pdf/index.js` also contains a jsdelivr `@embedpdf/pdfium` wasm URL, but no `src/` module imports `ppu-paddle-ocr/pdf`, so it is not emitted. `onnxruntime-web` 1.31.1 has no CDN default (only local `new URL(..., import.meta.url)` resolution).

## Implementation

1. `vite.config.ts` — `stripPaddleOcrCdnWasmFallback()` Vite plugin (`enforce: 'pre'`, `transform` on `node_modules/ppu-paddle-ocr/web/platform.web.js`, query stripped) replaces the jsdelivr template literal with the local `` `/ort-wasm/` `` path copied into `dist/ort-wasm/` by `scripts/copy-wasm.mjs`. The plugin throws if the module matches but the expected fallback is gone, so a dependency bump cannot silently reintroduce the URL. Works in dev (package is excluded from `optimizeDeps`) and production builds; `applyDefaultWasmPaths()` still sets a local extension-root path when unset, and `PaddleOcrEngine`'s explicit `chrome.runtime.getURL('/ort-wasm/')` still wins.
2. `scripts/check-bundle-remote-code.mjs` — scans built `dist/` (or an argv directory) text files for blocklisted CDN hosts (jsdelivr.net, unpkg.com, cdnjs.cloudflare.com, esm.sh, skypack.dev, jspm.io, including protocol-relative forms), remote `.js`/`.mjs`/`.cjs`/`.wasm` URLs (query/hash stripped from the pathname), remote `importScripts()` and dynamic `import()`. Prints `file:line: [rule] snippet` to stderr and exits non-zero on hits or a missing directory; remote `.onnx`/`.woff2`/`.json` data URLs and documentation links pass.
3. `scripts/check-bundle-remote-code.test.mjs` — `node --test` self-tests: clean data-only bundle, exact rejected jsdelivr snippet, every blocklisted host, remote `.js/.mjs/.wasm` URLs, remote `importScripts`/dynamic `import`, missing directory.
4. `package.json` — `bundle:check` and `bundle:test` scripts; `package` now runs `build` → `bundle:check` → zip. `.github/workflows/ci.yml` runs both after `Build Extension`; `.githooks/pre-push` always rebuilds the production bundle then runs the gate (a leftover CRXJS dev-mode `dist/` contains `vendor/react-refresh.js`, whose GitHub source-link comments end in `.js` and trip the gate).
5. Docs — `WORKAROUND` comment on the Vite plugin, `docs/development/workarounds.md` §20, CI/CONTRIBUTING command listings.

## Evidence

All commands ran on the device worktree with Node v22.23.5 (2027-01-02):

- RED self-test: `node --test scripts/check-bundle-remote-code.test.mjs` before the gate script existed → 6 failed (`MODULE_NOT_FOUND`), exit 1.
- RED baseline build: `npm run build` on unpatched source emitted `dist/assets/web-CKkRnqb1.js` (matching the rejected filename) with the jsdelivr template; the gate against that dist exited 1 with `assets/web-CKkRnqb1.js:18: [remote-code-host] ...cdn.jsdelivr.net/npm/onnxruntime-web@...`.
- GREEN build: `npm run build` emitted `dist/assets/web-DNbfx1xH.js` with `(e.versions.web??e.versions.common,`/ort-wasm/`)`; `rg -n "jsdelivr|unpkg|cdnjs|esm\.sh|skypack|jspm\.io" dist/` → no hits; `npm run bundle:check` → `OK: scanned 119 files ... no remotely-hosted code found`, exit 0; `dist/ort-wasm/` holds 26 `.wasm`/`.mjs` files.
- Gate self-test: `npm run bundle:test` → 6 passed, 0 failed.
- Dev server: `npx vite --port 5199`, `curl /node_modules/ppu-paddle-ocr/web/platform.web.js` → HTTP 200, served `return\`/ort-wasm/\`` with no jsdelivr.
- PaddleOCR-related unit tests: `npx vitest run src/offscreen/engines/ocr/PaddleOcrEngine.test.ts src/offscreen/services/InpaintManager.test.ts src/offscreen/services/OcrManager.test.ts src/offscreen/services/OcrCacheManager.test.ts` → 4 files, 148 tests passed.
- Regression: `npm test` → 208 files, 4758 tests passed. `npm run lint` → 0 errors, 95 pre-existing React ref warnings.
- Docs: `npm run docs:check` → undocumented 798 (baseline 880, delta −82), shape violations 0, legacy param-tag-missing 118 occurrences on 117 symbols (new 0); `npm run docs:api` → HTML generated, exit 0.
- Package: `npm run package` → zip built; `unzip -p kites-v*.zip 'assets/web-*.js' | grep -c jsdelivr` → `0`; extracting the zip and running the gate → `OK: scanned 119 files`; extracted `ort-wasm/` has 26 `.wasm`/`.mjs` files.
- Not verified: Chrome Web Store resubmission itself (Captain/user handles version bump, release and store upload).

## Decision

Manifest V3 bundles must not contain remotely-hosted code URL literals even when runtime configuration overrides them. Patch third-party fallbacks at build time with a plugin that throws on upstream drift, and enforce the invariant on the exact directory `npm run package` zips in `package`, CI, and pre-push. Remote model/font/data URLs remain allowed.
