import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { db } from './db';
import { savePageRecords } from './studio/layers/persistence';
import { saveStudioPageToDb } from './studio/layers/saveStudioPage';

const harness = vi.hoisted(() => ({
  onSave: undefined as
    | ((blob: Blob, objects: unknown[], tree?: unknown) => Promise<void>)
    | undefined,
  cleanedImage: null as HTMLImageElement | null,
  onTranslatedImageBlobUpdated: undefined as ((blob: Blob) => void) | undefined,
}));

vi.mock('./studio/Studio', () => ({
  Studio: (props: {
    onSave?: typeof harness.onSave;
    cleanedImage?: HTMLImageElement | null;
    onTranslatedImageBlobUpdated?: (blob: Blob) => void;
  }) => {
    harness.onSave = props.onSave;
    harness.cleanedImage = props.cleanedImage ?? null;
    harness.onTranslatedImageBlobUpdated = props.onTranslatedImageBlobUpdated;
    return null;
  },
}));

vi.mock('./studio/layers/persistence', () => ({
  loadOrMigratePageLayerTree: vi.fn(async () => ({ version: 1, layers: [] })),
  savePageRecords: vi.fn(),
}));

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  complete = true;
  naturalWidth = 100;
  naturalHeight = 100;
  private _src = '';

  set src(value: string) {
    this._src = value;
    this.onload?.();
  }

  get src(): string {
    return this._src;
  }
}

let root: Root;
let container: HTMLDivElement;
const originalImage = globalThis.Image;

async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

async function waitForOnSave(): Promise<void> {
  for (let attempt = 0; attempt < 50 && !harness.onSave; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(harness.onSave).toBeDefined();
}

async function seedPage(): Promise<{ jobId: number; imageId: number }> {
  const jobId = (await db.translationJobs.add({ timestamp: Date.now(), status: 'completed' }))!;
  const imageId = (await db.images.add({
    jobId,
    rawImageBlob: new NodeBlob(['raw'], { type: 'image/png' }) as unknown as Blob,
    translatedImageBlob: new NodeBlob(['clean'], { type: 'image/png' }) as unknown as Blob,
  }))!;
  return { jobId, imageId };
}

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  await clearDatabase();
  harness.onSave = undefined;
  harness.cleanedImage = null;
  harness.onTranslatedImageBlobUpdated = undefined;
  vi.mocked(savePageRecords).mockReset();
  (globalThis as any).Image = FakeImage;
  (globalThis as any).chrome = {
    runtime: {
      getURL: (path: string) => `mock-url-${path}`,
      sendMessage: vi.fn(),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({}),
        set: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
      },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  globalThis.Image = originalImage;
  vi.restoreAllMocks();
  await clearDatabase();
});

describe('App Studio save bridge', () => {
  it('rethrows database save failures so Studio can report them', async () => {
    const { imageId } = await seedPage();
    await act(async () => {
      root.render(<App />);
    });
    await waitForOnSave();

    const blob = new NodeBlob(['saved'], { type: 'image/png' }) as unknown as Blob;
    vi.mocked(savePageRecords).mockRejectedValueOnce(new Error('disk full'));

    await act(async () => {
      await expect(harness.onSave!(blob, [], undefined)).rejects.toThrow('disk full');
    });
    expect(savePageRecords).toHaveBeenCalledWith(imageId, blob, [], undefined);
  });

  it('resolves and persists the page when the database write succeeds', async () => {
    const { imageId } = await seedPage();
    await act(async () => {
      root.render(<App />);
    });
    await waitForOnSave();

    const initialCleanedImage = harness.cleanedImage;
    expect(initialCleanedImage).not.toBeNull();

    const blob = new NodeBlob(['saved'], { type: 'image/png' }) as unknown as Blob;
    vi.mocked(savePageRecords).mockResolvedValueOnce(undefined);
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL');

    await act(async () => {
      await expect(harness.onSave!(blob, [], undefined)).resolves.toBeUndefined();
    });
    expect(savePageRecords).toHaveBeenCalledWith(imageId, blob, [], undefined);
    expect(createObjectUrlSpy).toHaveBeenCalledWith(blob);
    expect(harness.cleanedImage).not.toBeNull();
    expect(harness.cleanedImage).not.toBe(initialCleanedImage);
  });

  it('refreshes the rendered clean plate when Studio reports a persisted raster', async () => {
    await seedPage();
    await act(async () => {
      root.render(<App />);
    });
    await waitForOnSave();
    expect(harness.onTranslatedImageBlobUpdated).toBeDefined();
    const initialCleanedImage = harness.cleanedImage;
    expect(initialCleanedImage).not.toBeNull();

    const blob = new NodeBlob(['colorized'], { type: 'image/png' }) as unknown as Blob;
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL');

    await act(async () => {
      harness.onTranslatedImageBlobUpdated!(blob);
    });
    expect(createObjectUrlSpy).toHaveBeenCalledWith(blob);
    expect(harness.cleanedImage).not.toBeNull();
    expect(harness.cleanedImage).not.toBe(initialCleanedImage);
  });

  it('rejects a save when no page record is active', async () => {
    const blob = new NodeBlob(['saved'], { type: 'image/png' }) as unknown as Blob;
    await expect(saveStudioPageToDb(undefined, blob, [], undefined)).rejects.toThrow(
      'No active page record to save'
    );
    expect(savePageRecords).not.toHaveBeenCalled();
  });
});
