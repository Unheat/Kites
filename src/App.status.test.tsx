import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { db } from './db';

const harness = vi.hoisted(() => ({
  jobId: null as number | null,
  cleanedImageSrc: null as string | null,
  onMessageListener: null as null | ((message: any) => void),
}));

vi.mock('./studio/Studio', () => ({
  Studio: (props: { jobId?: number; cleanedImage?: HTMLImageElement | null; onBack?: () => void }) => {
    harness.jobId = props.jobId ?? null;
    harness.cleanedImageSrc = props.cleanedImage?.src ?? null;
    return (
      <button type="button" onClick={props.onBack}>
        open drawer
      </button>
    );
  },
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
 * Seeds one completed page with raw and cleaned blobs so the editor can mount it.
 *
 * @param options - Timestamp and display URL for the page.
 * @returns Created job id.
 */
async function seedPage(options: { timestamp?: number; srcUrl?: string } = {}): Promise<number> {
  const jobId = (await db.translationJobs.add({
    timestamp: options.timestamp ?? Date.now(),
    status: 'completed',
    srcUrl: options.srcUrl,
  }))!;
  await db.images.add({
    jobId,
    rawImageBlob: new NodeBlob(['raw'], { type: 'image/png' }) as unknown as Blob,
    translatedImageBlob: new NodeBlob(['clean'], { type: 'image/png' }) as unknown as Blob,
  });
  return jobId;
}

/**
 * Finds a button in the rendered app by its exact trimmed label.
 *
 * @param text - Button label to look for.
 * @returns The matching button element.
 */
function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === text
  );
  if (!button) throw new Error(`Missing button ${text}`);
  return button as HTMLButtonElement;
}

/**
 * Polls until a predicate holds or fails the assertion after the poll budget.
 *
 * @param predicate - Observable state to wait for.
 * @returns Resolves once the predicate is true.
 */
async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50 && !predicate(); attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(predicate()).toBe(true);
}

/**
 * Waits until the mocked Studio receives the expected active job id.
 *
 * @param jobId - Job id the editor should be showing.
 * @returns Resolves once the id matches or fails the assertion after the poll budget.
 */
async function waitForActiveJob(jobId: number): Promise<void> {
  for (let attempt = 0; attempt < 50 && harness.jobId !== jobId; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(harness.jobId).toBe(jobId);
}

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  await clearDatabase();
  harness.jobId = null;
  harness.cleanedImageSrc = null;
  harness.onMessageListener = null;
  (globalThis as any).Image = FakeImage;
  window.history.replaceState({}, '', '/');
  (globalThis as any).chrome = {
    runtime: {
      getURL: (path: string) => `mock-url-${path}`,
      sendMessage: vi.fn(),
      onMessage: {
        addListener: vi.fn((listener: (message: any) => void) => {
          harness.onMessageListener = listener;
        }),
        removeListener: vi.fn((listener: (message: any) => void) => {
          if (harness.onMessageListener === listener) harness.onMessageListener = null;
        }),
      },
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
  window.history.replaceState({}, '', '/');
  vi.restoreAllMocks();
  await clearDatabase();
});

describe('App background job status updates', () => {
  it('refreshes the sidebar job list when the background emits JOB_STATUS_CHANGED', async () => {
    const pageA = await seedPage({ timestamp: Date.now(), srcUrl: 'page-a' });
    await act(async () => {
      root.render(<App />);
    });
    await waitForActiveJob(pageA);
    await waitFor(() => harness.cleanedImageSrc !== null);

    await act(async () => {
      buttonByText('open drawer').click();
    });
    expect(container.textContent).toContain('page-a');
    expect(container.textContent).not.toContain('page-b');

    const pageB = (await db.translationJobs.add({
      timestamp: Date.now() - 1000,
      status: 'error',
      srcUrl: 'page-b',
    }))!;
    await act(async () => {
      harness.onMessageListener?.({ type: 'JOB_STATUS_CHANGED', payload: { jobId: pageB, status: 'error' } });
    });

    await waitFor(() => container.textContent?.includes('page-b') ?? false);
  });

  it('reloads the active page details when its background status changes', async () => {
    let urlCounter = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test-${++urlCounter}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const pageA = await seedPage({ timestamp: Date.now(), srcUrl: 'page-a' });
    await act(async () => {
      root.render(<App />);
    });
    await waitForActiveJob(pageA);
    await waitFor(() => harness.cleanedImageSrc === 'blob:test-2');

    await db.images.where({ jobId: pageA }).modify((image) => {
      image.translatedImageBlob = new NodeBlob(['clean-v2'], { type: 'image/png' }) as unknown as Blob;
    });
    await act(async () => {
      harness.onMessageListener?.({ type: 'JOB_STATUS_CHANGED', payload: { jobId: pageA, status: 'error' } });
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    await waitFor(() => harness.cleanedImageSrc !== null && harness.cleanedImageSrc !== 'blob:test-2');
    expect(urlCounter).toBeGreaterThan(2);
  });

  it('keeps the one-time ?jobId= selection when a background status change reloads jobs', async () => {
    const pageA = await seedPage({ timestamp: Date.now(), srcUrl: 'page-a' });
    const pageB = await seedPage({ timestamp: Date.now() - 1000, srcUrl: 'page-b' });
    window.history.replaceState({}, '', `/?jobId=${pageA}`);

    await act(async () => {
      root.render(<App />);
    });
    await waitForActiveJob(pageA);
    await waitFor(() => harness.cleanedImageSrc !== null);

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
    await waitForActiveJob(pageB);

    await act(async () => {
      harness.onMessageListener?.({ type: 'JOB_STATUS_CHANGED', payload: { jobId: pageA, status: 'error' } });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(harness.jobId).toBe(pageB);
  });
});
