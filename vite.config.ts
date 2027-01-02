/// <reference types="vitest" />
import { defineConfig } from 'vitest/config'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { crx } from '@crxjs/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import manifest from './manifest.json' with { type: 'json' }

import { resolve } from 'path'

// WORKAROUND: ppu-paddle-ocr 6.12's web platform module falls back to the jsdelivr CDN for
// onnxruntime-web wasmPaths at module load (defaultWasmPaths/applyDefaultWasmPaths) when
// `ort.env.wasm.wasmPaths` is unset. PaddleOcrEngine sets wasmPaths to the bundled /ort-wasm/
// before importing ppu-paddle-ocr/web, so the CDN is never fetched at runtime, but Chrome Web
// Store MV3 review rejects the remotely-hosted code URL literal in the emitted chunk
// (assets/web-*.js). Rewrite the fallback to the extension-local /ort-wasm/ directory copied by
// scripts/copy-wasm.mjs; see docs/development/workarounds.md §20.
const PPU_WEB_PLATFORM_ID = /node_modules[\\/]ppu-paddle-ocr[\\/]web[\\/]platform\.web\.js$/;
const PPU_CDN_WASM_PATHS = /`https:\/\/cdn\.jsdelivr\.net\/npm\/onnxruntime-web@\$\{[^}]+\}\/dist\/`/;
const LOCAL_ORT_WASM_PATHS = '`/ort-wasm/`';

function stripPaddleOcrCdnWasmFallback(): Plugin {
  return {
    name: 'kites:strip-paddle-ocr-cdn-wasm-fallback',
    enforce: 'pre',
    transform(code, id) {
      const [modulePath] = id.split('?');
      if (!PPU_WEB_PLATFORM_ID.test(modulePath)) return null;
      if (!PPU_CDN_WASM_PATHS.test(code)) {
        throw new Error(
          `[kites] Expected the ppu-paddle-ocr jsdelivr wasmPaths fallback in ${id}; ` +
            'update or remove the build-time CDN patch in vite.config.ts.'
        );
      }
      return { code: code.replace(PPU_CDN_WASM_PATHS, LOCAL_ORT_WASM_PATHS), map: null };
    },
  };
}

export default defineConfig(({ mode }) => {
  const isProd = mode === 'production'
  return {
    define: {
      'import.meta.env.DEV': JSON.stringify(!isProd)
    },
    server: {
      port: 5173,
      strictPort: true
    },
    plugins: [
      react(),
      tailwindcss(),
      crx({ manifest }),
      stripPaddleOcrCdnWasmFallback(),
    ],
    optimizeDeps: {
      // Native Node dependencies must stay excluded so Vite never pre-bundles
      // .node binaries or ppu-paddle-ocr's desktop/OpenCV fallback.
      exclude: [
        '@napi-rs/canvas',
        '@napi-rs/canvas-darwin-arm64',
        'canvas',
        'ppu-paddle-ocr',
        'onnxruntime-node'
      ]
    },
    build: {
      minify: isProd,
      modulePreload: false,
      // Native Node dependencies must stay external so Rolldown never parses .node
      // binaries or bundles ppu-paddle-ocr's desktop/OpenCV fallback.
      rolldownOptions: {
        external: [
          'ppu-paddle-ocr',
          'ppu-paddle-ocr/node',
          '@napi-rs/canvas',
          '@napi-rs/canvas-darwin-arm64',
          'canvas',
          'onnxruntime-node'
        ],
        input: {
          offscreen: resolve(__dirname, 'src/offscreen/offscreen.html'),
          popup: resolve(__dirname, 'popup.html'),
          sidepanel: resolve(__dirname, 'sidepanel.html'),
          dashboard: resolve(__dirname, 'index.html'),
        },
      },
    },
    test: {
      environment: 'jsdom',
      testTimeout: 15000,
      exclude: [
        '**/node_modules/**', 
        '**/dist/**', 
        '**/docs/reference/**',
        '**/scratches/**'
      ],
      setupFiles: ['./test.setup.ts']
    }
  }
})
