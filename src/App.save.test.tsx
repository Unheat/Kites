import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { db } from './db';
import { savePageRecords } from './studio/layers/persistence';
import { saveStudioPageToDb } from './studio/layers/saveStudioPage';
import type { TextObject } from './studio/types';
import type { PageLayerTree } from './studio/layers/types';

const harness = vi.hoisted(() => ({
  jobId: null as number | null,
  onSave: undefined as
    | ((blob: Blob, objects: unknown[], tree?: unknown) => Promise<void>)
    | undefined,
  cleanedImage: null as HTMLImageElement | null,
  onTranslatedImageBlobUpdated: undefined as
    | ((jobId: number | undefined, blob: Blob) => void)
    | undefined,
  onBack: undefined as (() => void) | undefined,
}));

const persistenceHarness = vi.hoisted(() => ({
  realSavePageRecords: undefined as
    | ((
        imageId: number,
        blob: Blob,
        objects: TextObject[],
        tree?: PageLayerTree
      ) => Promise<void>)
    | undefined,
}));

vi.mock('./studio/Studio', () => ({
  Studio: (props: {
    jobId?: number;
    onSave?: typeof harness.onSave;
    cleanedImage?: HTMLImageElement | null;
    onTranslatedImageBlobUpdated?: (jobId: number | undefined, blob: Blob) => void;
    onBack?: () => void;
  }) => {
    harness.jobId = props.jobId ?? null;
    harness.onSave = props.onSave;
    harness.cleanedImage = props.cleanedImage ?? null;
    harness.onTranslatedImageBlobUpdated = props.onTranslatedImageBlobUpdated;
    harness.onBack = props.onBack;
    return (
      <button type="button" onClick={props.onBack}>
        open drawer
      </button>
    );
  },
}));

vi.mock('./studio/layers/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./studio/layers/persistence')>();
  persistenceHarness.realSavePageRecords = actual.savePageRecords;
  return {
    ...actual,
    savePageRecords: vi.fn((...args: Parameters<typeof actual.savePageRecords>) =>
      actual.savePageRecords(...args)
    ),
  };
});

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

async function waitForActiveJob(jobId: number, previousCleanedSrc?: string): Promise<void> {
  for (
    let attempt = 0;
    attempt < 50 &&
    (harness.jobId !== jobId ||
      !harness.onSave ||
      !harness.cleanedImage ||
      (previousCleanedSrc !== undefined && harness.cleanedImage.src === previousCleanedSrc));
    attempt += 1
  ) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(harness.jobId).toBe(jobId);
  expect(harness.onSave).toBeDefined();
  expect(harness.cleanedImage).not.toBeNull();
}

async function seedPage(
  options: { timestamp?: number; srcUrl?: string; cleanText?: string } = {}
): Promise<{ jobId: number; imageId: number }> {
  const jobId = (await db.translationJobs.add({
    timestamp: options.timestamp ?? Date.now(),
    status: 'completed',
    srcUrl: options.srcUrl,
  }))!;
  const imageId = (await db.images.add({
    jobId,
    rawImageBlob: new NodeBlob(['raw'], { type: 'image/png' }) as unknown as Blob,
    translatedImageBlob: new NodeBlob([options.cleanText ?? 'clean'], {
      type: 'image/png',
    }) as unknown as Blob,
  }))!;
  return { jobId, imageId };
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === text
  );
  if (!button) throw new Error(`Missing button ${text}`);
  return button as HTMLButtonElement;
}

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  await clearDatabase();
  harness.jobId = null;
  harness.onSave = undefined;
  harness.cleanedImage = null;
  harness.onTranslatedImageBlobUpdated = undefined;
  harness.onBack = undefined;
  vi.mocked(savePageRecords).mockReset();
  vi.mocked(savePageRecords).mockImplementation((...args) =>
    persistenceHarness.realSavePageRecords!(...args)
  );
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
    const { jobId, imageId } = await seedPage();
    await act(async () => {
      root.render(<App />);
    });
    await waitForActiveJob(jobId);

    const blob = new NodeBlob(['saved'], { type: 'image/png' }) as unknown as Blob;
    vi.mocked(savePageRecords).mockRejectedValueOnce(new Error('disk full'));

    await act(async () => {
      await expect(harness.onSave!(blob, [], undefined)).rejects.toThrow('disk full');
    });
    expect(savePageRecords).toHaveBeenCalledWith(imageId, blob, [], undefined);
  });

  it('resolves and persists the page when the database write succeeds', async () => {
    const { jobId, imageId } = await seedPage();
    await act(async () => {
      root.render(<App />);
    });
    await waitForActiveJob(jobId);

    const initialCleanedImage = harness.cleanedImage;
    expect(initialCleanedImage).not.toBeNull();

    const blob = new NodeBlob(['saved'], { type: 'image/png' }) as unknown as Blob;
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL');

    await act(async () => {
      await expect(harness.onSave!(blob, [], undefined)).resolves.toBeUndefined();
    });
    expect(savePageRecords).toHaveBeenCalledWith(imageId, blob, [], undefined);
    expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('saved');
    expect(createObjectUrlSpy).toHaveBeenCalledWith(blob);
    expect(harness.cleanedImage).not.toBeNull();
    expect(harness.cleanedImage).not.toBe(initialCleanedImage);
  });

  it('refreshes the rendered clean plate when Studio reports a persisted raster', async () => {
    const { jobId } = await seedPage();
    await act(async () => {
      root.render(<App />);
    });
    await waitForActiveJob(jobId);
    expect(harness.onTranslatedImageBlobUpdated).toBeDefined();
    const initialCleanedImage = harness.cleanedImage;
    expect(initialCleanedImage).not.toBeNull();

    const blob = new NodeBlob(['colorized'], { type: 'image/png' }) as unknown as Blob;
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL');

    await act(async () => {
      harness.onTranslatedImageBlobUpdated!(jobId, blob);
    });
    expect(createObjectUrlSpy).toHaveBeenCalledWith(blob);
    expect(harness.cleanedImage).not.toBeNull();
    expect(harness.cleanedImage).not.toBe(initialCleanedImage);
  });

  it('ignores raster updates reported for another page', async () => {
    const { jobId } = await seedPage();
    await act(async () => {
      root.render(<App />);
    });
    await waitForActiveJob(jobId);
    const initialCleanedImage = harness.cleanedImage;
    const blob = new NodeBlob(['stale'], { type: 'image/png' }) as unknown as Blob;
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL');

    await act(async () => {
      harness.onTranslatedImageBlobUpdated!(jobId + 999, blob);
    });
    expect(createObjectUrlSpy).not.toHaveBeenCalledWith(blob);
    expect(harness.cleanedImage).toBe(initialCleanedImage);
  });

  it('does not let an in-flight save from page A overwrite page B state or record', async () => {
    const pageA = await seedPage({ timestamp: Date.now(), srcUrl: 'page-a', cleanText: 'clean-a' });
    const pageB = await seedPage({
      timestamp: Date.now() - 1000,
      srcUrl: 'page-b',
      cleanText: 'clean-b',
    });
    await act(async () => {
      root.render(<App />);
    });
    await waitForActiveJob(pageA.jobId);
    const cleanedSrcA = harness.cleanedImage!.src;
    const saveFromA = harness.onSave!;

    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    vi.mocked(savePageRecords).mockImplementationOnce(async (...args) => {
      await saveGate;
      return persistenceHarness.realSavePageRecords!(...args);
    });
    const blobA = new NodeBlob(['saved-a'], { type: 'image/png' }) as unknown as Blob;
    let savePromise!: Promise<void>;
    await act(async () => {
      savePromise = saveFromA(blobA, [], undefined);
    });

    await act(async () => {
      buttonByText('open drawer').click();
    });
    const pageBLabel = Array.from(container.querySelectorAll('span')).find(
      (span) => span.textContent?.trim() === 'page-b'
    );
    expect(pageBLabel).toBeDefined();
    await act(async () => {
      (pageBLabel as HTMLElement).click();
    });
    await waitForActiveJob(pageB.jobId, cleanedSrcA);
    const cleanedImageB = harness.cleanedImage;
    const createObjectUrlSpy = vi.spyOn(URL, 'createObjectURL');

    await act(async () => {
      releaseSave();
      await savePromise;
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(harness.jobId).toBe(pageB.jobId);
    expect(harness.cleanedImage).toBe(cleanedImageB);
    expect(createObjectUrlSpy).not.toHaveBeenCalledWith(blobA);
    expect(await (await db.images.get(pageA.imageId))?.translatedImageBlob?.text()).toBe('saved-a');
    expect(await (await db.images.get(pageB.imageId))?.translatedImageBlob?.text()).toBe('clean-b');
  });

  it('rejects a save when no page record is active', async () => {
    const blob = new NodeBlob(['saved'], { type: 'image/png' }) as unknown as Blob;
    await expect(saveStudioPageToDb(undefined, blob, [], undefined)).rejects.toThrow(
      'No active page record to save'
    );
    expect(savePageRecords).not.toHaveBeenCalled();
  });
});
