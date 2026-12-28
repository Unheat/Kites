/// <reference types="vitest" />
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { crx } from '@crxjs/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import manifest from './manifest.json' with { type: 'json' }

import { resolve } from 'path'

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
