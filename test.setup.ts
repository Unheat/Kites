import { vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { Blob as NodeBlob } from 'node:buffer';
import { createRequire } from 'node:module';
import { HyphenationService } from './src/offscreen/utils/hyphenation/HyphenationService';

// WORKAROUND: [Vitest 4.1 jsdom compat reads jsdom 29 Blob._buffer] -> jsdom 31 stores Blob bytes in
// `_bytes` behind a private impl field, so Vitest's makeCompatBlob throws on URL.createObjectURL.
// Resolve the impl through jsdom's own implForWrapper and hand Node a real Blob instead.
const requireFromSetup = createRequire(import.meta.url);
const jsdomImplForWrapper = (() => {
  for (const modulePath of [
    'jsdom/lib/generated/idl/webidl2js-api.js',
    'jsdom/lib/generated/idl/utils.js',
    'jsdom/lib/jsdom/living/generated/utils.js',
  ]) {
    try {
      const { implForWrapper } = requireFromSetup(modulePath);
      if (typeof implForWrapper === 'function') return implForWrapper;
    } catch {}
  }
  return null;
})();
const nativeCreateObjectURL = URL.createObjectURL.bind(URL);
URL.createObjectURL = (blob: Blob | MediaSource): string => {
  if (blob instanceof Blob && jsdomImplForWrapper) {
    const impl = jsdomImplForWrapper(blob);
    const bytes = impl?._bytes ?? impl?._buffer;
    if (bytes) return nativeCreateObjectURL(new NodeBlob([bytes], { type: blob.type }));
  }
  return nativeCreateObjectURL(blob);
};

// Provide filesystem dictionary loader for Vitest Node runner without polluting browser bundle
HyphenationService.setCustomLoader(async (dictName: string) => {
  const candidatePaths = [
    path.resolve(process.cwd(), 'public/assets/hyphenation', `${dictName}.txt`),
    path.resolve(process.cwd(), 'dist/assets/hyphenation', `${dictName}.txt`),
  ];
  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      return fs.readFileSync(p, 'utf-8');
    }
  }
  return null;
});

vi.stubGlobal('chrome', {
  runtime: {
    getURL: vi.fn((path) => `mock-url-${path}`),
    sendMessage: vi.fn().mockImplementation((msg, callback) => {
      if (callback) callback({ popupState: {} });
      return Promise.resolve();
    }),
  },
  storage: {
    local: {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
    }
  },
  offscreen: {
    hasDocument: vi.fn().mockResolvedValue(false),
    createDocument: vi.fn().mockResolvedValue(undefined),
    closeDocument: vi.fn().mockResolvedValue(undefined),
    Reason: { WORKERS: 'WORKERS' }
  }
});
