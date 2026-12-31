import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const handlerState = vi.hoisted(() => {
  const state = {
    onMessageHandler: null as
      | null
      | ((message: any, sender: any, sendResponse: (response: any) => void) => any),
  };
  const stubListener = { addListener: vi.fn() };
  (globalThis as any).chrome = {
    ...((globalThis as any).chrome || {}),
    contextMenus: {
      removeAll: vi.fn((cb?: () => void) => cb?.()),
      create: vi.fn(),
      onClicked: stubListener,
    },
    storage: {
      local: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => undefined),
      },
    },
    tabs: {
      sendMessage: vi.fn(() => Promise.resolve()),
    },
    offscreen: {
      Reason: { WORKERS: 'WORKERS' },
      hasDocument: vi.fn(async () => false),
      createDocument: vi.fn(async () => undefined),
      closeDocument: vi.fn(async () => undefined),
    },
    runtime: {
      ...((globalThis as any).chrome?.runtime ?? {}),
      onMessage: {
        addListener: vi.fn((handler: any) => {
          state.onMessageHandler = handler;
        }),
      },
      onStartup: stubListener,
      onInstalled: stubListener,
      sendMessage: vi.fn(async () => undefined),
    },
  };
  return state;
});

import { db } from '../db';
import './index';

/**
 * Clears every Kites table so each test starts from an empty database.
 *
 * @returns Resolves once all tables are cleared.
 */
async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

/**
 * Sends a GET_JOB_IMAGE message to the background listener and resolves with its response.
 *
 * @param jobId - Stored job whose page bytes should be requested.
 * @returns The response passed to sendResponse.
 */
function requestJobImage(jobId: number): Promise<any> {
  return new Promise((resolve) => {
    const handler = handlerState.onMessageHandler;
    if (!handler) throw new Error('background message handler was not registered');
    handler(
      {
        type: 'GET_JOB_IMAGE',
        target: 'background',
        source: 'content',
        request: true,
        payload: { jobId },
      },
      {},
      resolve,
    );
  });
}

/**
 * Decodes the base64 payload of a data URL as UTF-8 text.
 *
 * @param dataUrl - Data URL returned by the handler.
 * @returns Decoded payload text.
 */
function decodeDataUrl(dataUrl: string): string {
  return Buffer.from(dataUrl.split(',')[1] ?? '', 'base64').toString('utf8');
}

/**
 * Creates a small image-typed Blob whose bytes spell the given marker.
 *
 * Uses Node's Blob because fake-indexeddb's structured clone turns jsdom Blobs into
 * plain objects; the FileReader shim below reads these bytes the way Chrome's does.
 *
 * @param text - Marker text stored as the blob body.
 * @returns Image Blob carrying the marker.
 */
function pngBlob(text: string): Blob {
  return new NodeBlob([text], { type: 'image/png' }) as unknown as Blob;
}

/** Minimal FileReader that encodes any Blob implementation from its real bytes. */
class BlobFileReader {
  result: string | null = null;
  error: unknown = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  /**
   * Reads a Blob and emits a base64 data URL on load.
   *
   * @param blob - Blob to encode.
   * @returns Nothing; completion is reported through onload/onerror.
   */
  readAsDataURL(blob: Blob): void {
    void blob
      .arrayBuffer()
      .then((buffer) => {
        const mime = blob.type || 'application/octet-stream';
        this.result = `data:${mime};base64,${Buffer.from(buffer).toString('base64')}`;
        this.onload?.();
      })
      .catch((error) => {
        this.error = error;
        this.onerror?.();
      });
  }
}

beforeEach(async () => {
  vi.stubGlobal('FileReader', BlobFileReader);
  await clearDatabase();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await clearDatabase();
});

describe('GET_JOB_IMAGE delivery page choice', () => {
  it('returns the baked translated page when baked, plate and raw blobs all exist', async () => {
    const jobId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'completed',
      srcUrl: 'https://example.com/page.png',
    });
    await db.images.add({
      jobId: jobId!,
      rawImageBlob: pngBlob('RAW'),
      translatedImageBlob: pngBlob('PLATE'),
      bakedImageBlob: pngBlob('BAKED'),
    });

    const response = await requestJobImage(jobId!);

    expect(response.status).toBe('success');
    expect(decodeDataUrl(response.dataUrl)).toBe('BAKED');
  });

  it('falls back to the inpainted plate when no baked page was stored', async () => {
    const jobId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'completed',
      srcUrl: 'https://example.com/legacy.png',
    });
    await db.images.add({
      jobId: jobId!,
      rawImageBlob: pngBlob('RAW'),
      translatedImageBlob: pngBlob('PLATE'),
    });

    const response = await requestJobImage(jobId!);

    expect(response.status).toBe('success');
    expect(decodeDataUrl(response.dataUrl)).toBe('PLATE');
  });

  it('falls back to the raw image when the job has neither baked nor plate bytes', async () => {
    const jobId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'completed',
      srcUrl: 'https://example.com/raw.png',
    });
    await db.images.add({ jobId: jobId!, rawImageBlob: pngBlob('RAW') });

    const response = await requestJobImage(jobId!);

    expect(response.status).toBe('success');
    expect(decodeDataUrl(response.dataUrl)).toBe('RAW');
  });

  it('reports a missing row and a row without image bytes as errors', async () => {
    await expect(requestJobImage(999)).resolves.toEqual({ status: 'error', error: 'Image not found' });

    const jobId = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'completed',
      srcUrl: 'https://example.com/empty.png',
    });
    await db.images.add({ jobId: jobId!, rawImageBlob: undefined as unknown as Blob });

    await expect(requestJobImage(jobId!)).resolves.toEqual({
      status: 'error',
      error: 'No image data available',
    });
  });
});
