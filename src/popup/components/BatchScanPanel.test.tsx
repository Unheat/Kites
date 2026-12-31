// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import BatchScanPanel from './BatchScanPanel';
import { db } from '../../db';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('BatchScanPanel UI & Controls', () => {
  let container: HTMLDivElement;
  let closeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});
  });

  afterEach(() => {
    closeSpy.mockRestore();
  });

  it('renders scanned chapter pages, allows selection, and dispatches batch queue', async () => {
    const mockPages = [
      { id: '1', url: 'https://example.com/1.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
      { id: '2', url: 'https://example.com/2.jpg', width: 800, height: 1200, top: 1200, left: 0, isTranslated: false },
      { id: '3', url: 'https://example.com/3.jpg', width: 800, height: 1200, top: 2400, left: 0, isTranslated: true, translatedUrl: 'blob:3' },
    ];

    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages: mockPages });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      if (msg.type === 'BATCH_QUEUE_TRANSLATIONS') {
        return Promise.resolve({ status: 'success', queuedCount: msg.payload?.urls?.length || 0 });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: {
        sendMessage: sendMessageMock,
      },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    // Allow state transitions
    await act(async () => {
      await Promise.resolve();
    });

    // Expect 3 total pages detected
    expect(container.textContent).toContain('3 pages');
    // Pre-select untranslated (pages 1 and 2 = 2 pages)
    expect(container.textContent).toContain('Translate 2 Selected Pages');

    // Click Translate button
    const translateBtn = container.querySelector('button.bg-\\[var\\(--color-accent-fill\\)\\]') as HTMLButtonElement;
    expect(translateBtn).not.toBeNull();
    await act(async () => {
      translateBtn.click();
    });

    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'BATCH_QUEUE_TRANSLATIONS',
        payload: { urls: ['https://example.com/1.jpg', 'https://example.com/2.jpg'] },
      })
    );

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('triggers FAST_SCROLL_PRELOAD when Fast Scan button is clicked', async () => {
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages: [] });
      }
      if (msg.type === 'FAST_SCROLL_PRELOAD') {
        return Promise.resolve({
          status: 'success',
          pages: [
            { id: '1', url: 'https://example.com/lazy1.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
          ],
        });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: {
        sendMessage: sendMessageMock,
      },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    const fastScanBtn = container.querySelector('button[title*="Auto-scroll reader page"]') as HTMLButtonElement;
    expect(fastScanBtn).not.toBeNull();

    await act(async () => {
      fastScanBtn.click();
    });

    expect(sendMessageMock).toHaveBeenCalledWith(
      101,
      expect.objectContaining({ type: 'FAST_SCROLL_PRELOAD' }),
      { frameId: 0 }
    );

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('smartly skips already-translated pages and dispatches custom pages to chapter reader', async () => {
    const mockPages = [
      { id: '1', url: 'https://example.com/1.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
      { id: '2', url: 'https://example.com/2.jpg', width: 800, height: 1200, top: 1200, left: 0, isTranslated: true, translatedUrl: 'blob:2' },
    ];

    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages: mockPages });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      if (msg.type === 'BATCH_QUEUE_TRANSLATIONS') {
        return Promise.resolve({ status: 'success', queuedCount: msg.payload?.urls?.length || 0 });
      }
      if (msg.type === 'OPEN_CHAPTER_READER') {
        return Promise.resolve({ status: 'success' });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: {
        sendMessage: sendMessageMock,
      },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    // Select all items (both page 1 and page 2)
    const selectAllCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      selectAllCheckbox.click();
    });

    // Should indicate 1 page to translate, 1 already done
    expect(container.textContent).toContain('Translate 1 Pages (1 already done)');

    // Open reader for selected button should exist
    const readerBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Reader') && b.textContent?.includes('2')
    );
    expect(readerBtn).toBeDefined();

    await act(async () => {
      readerBtn?.click();
    });

    expect(sendMessageMock).toHaveBeenCalledWith(
      101,
      expect.objectContaining({
        type: 'OPEN_CHAPTER_READER',
        payload: expect.objectContaining({
          pages: expect.arrayContaining([
            expect.objectContaining({ url: 'https://example.com/1.jpg' }),
            expect.objectContaining({ url: 'https://example.com/2.jpg' }),
          ]),
        }),
      }),
      { frameId: 0 }
    );

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('marks rejected pages as error and reports the shared rejection reason', async () => {
    const pages = [
      { id: '1', url: 'https://example.com/1.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
      { id: '2', url: 'https://example.com/2.jpg', width: 800, height: 1200, top: 1200, left: 0, isTranslated: false },
    ];
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      if (msg.type === 'BATCH_QUEUE_TRANSLATIONS') {
        return Promise.resolve({
          status: 'success',
          queuedCount: 1,
          queuedUrls: ['https://example.com/1.jpg'],
          rejected: [{ url: 'https://example.com/2.jpg', error: 'Queue is full' }],
        });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const translateBtn = container.querySelector('button.bg-\\[var\\(--color-accent-fill\\)\\]') as HTMLButtonElement;
    await act(async () => {
      translateBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain('Queued 1 of 2 pages. 1 could not be queued: Queue is full');
    expect(container.textContent).toContain('queued');
    expect(container.textContent).toContain('Failed');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it.each([
    {
      caseName: 'a failure response',
      queueResponse: () => Promise.resolve({ status: 'error', error: 'Background unavailable' }),
      expectedMessage: 'Background unavailable',
    },
    {
      caseName: 'a thrown error',
      queueResponse: () => Promise.reject(new Error('boom')),
      expectedMessage: 'Error sending translations to background queue.',
    },
  ])('shows a status message when queueing fails with $caseName', async ({ queueResponse, expectedMessage }) => {
    const pages = [
      { id: '1', url: 'https://example.com/1.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
    ];
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      if (msg.type === 'BATCH_QUEUE_TRANSLATIONS') {
        return queueResponse();
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const translateBtn = container.querySelector('button.bg-\\[var\\(--color-accent-fill\\)\\]') as HTMLButtonElement;
    await act(async () => {
      translateBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain(expectedMessage);

    await act(async () => {
      root.unmount();
    });
    container.remove();
    warnSpy.mockRestore();
  });

  it('shows an error message when fast scan fails', async () => {
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages: [] });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      if (msg.type === 'FAST_SCROLL_PRELOAD') {
        return Promise.reject(new Error('fast failed'));
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const fastScanBtn = container.querySelector('button[title*="Auto-scroll reader page"]') as HTMLButtonElement;
    await act(async () => {
      fastScanBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain('Fast-scan encountered an error.');

    await act(async () => {
      root.unmount();
    });
    container.remove();
    warnSpy.mockRestore();
  });

  it('shows a scan-failed message when the chapter scan cannot reach the page', async () => {
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain('Could not scan this page. Reload the tab and try again.');

    await act(async () => {
      root.unmount();
    });
    container.remove();
    warnSpy.mockRestore();
  });

  it('shows the empty state when no pages are detected', async () => {
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages: [] });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain('No Comic Panels Detected');
    expect(container.textContent).toContain('Try running Fast Scan');
    expect(container.textContent).not.toContain('Could not scan this page');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('loads saved translation history from Dexie and renders completed history items', async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    (URL as any).createObjectURL = vi.fn(() => 'blob:history-translated');
    (URL as any).revokeObjectURL = vi.fn();

    const jobId = (await db.translationJobs.add({
      timestamp: 1700000000000,
      status: 'completed',
      srcUrl: 'https://example.com/history-page.jpg',
    }))!;
    await db.images.add({
      jobId,
      rawImageBlob: new Blob(['raw'], { type: 'image/jpeg' }),
      translatedImageBlob: new Blob(['translated'], { type: 'image/jpeg' }),
    });

    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages: [] });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const historyTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('History')
    ) as HTMLButtonElement;
    await act(async () => {
      historyTab.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain('History(1)');
    expect(container.textContent).toContain('history');
    expect(container.textContent).toContain('Translated');
    const image = container.querySelector('img[alt="Page 1"]') as HTMLImageElement;
    expect(image.getAttribute('src')).toBe('blob:history-translated');

    await act(async () => {
      root.unmount();
    });
    container.remove();
    await db.images.clear();
    await db.translationJobs.clear();
    if (originalCreateObjectURL) (URL as any).createObjectURL = originalCreateObjectURL;
    else delete (URL as any).createObjectURL;
    if (originalRevokeObjectURL) (URL as any).revokeObjectURL = originalRevokeObjectURL;
    else delete (URL as any).revokeObjectURL;
  });

  it('prefers the baked page for history thumbnails and sends jobId when exporting history pages', async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    let urlCounter = 0;
    const createObjectURL = vi.fn((_blob: Blob) => `blob:history-${++urlCounter}`);
    (URL as any).createObjectURL = createObjectURL;
    (URL as any).revokeObjectURL = vi.fn();
    const root = createRoot(container);

    try {
      const jobId = (await db.translationJobs.add({
        timestamp: 1700000000000,
        status: 'completed',
        srcUrl: 'https://example.com/history-baked.jpg',
      }))!;
      await db.images.add({
        jobId,
        rawImageBlob: new NodeBlob(['raw'], { type: 'image/jpeg' }) as unknown as Blob,
        translatedImageBlob: new NodeBlob(['plate'], { type: 'image/jpeg' }) as unknown as Blob,
        bakedImageBlob: new NodeBlob(['baked-page'], { type: 'image/jpeg' }) as unknown as Blob,
      });

      const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
        const msg = maybeMsg || tabIdOrMsg;
        if (msg.type === 'SCAN_CHAPTER_PAGES') {
          return Promise.resolve({ status: 'success', pages: [] });
        }
        if (msg.type === 'GET_QUEUE_STATUS') {
          return Promise.resolve({ status: 'success', jobs: [] });
        }
        if (msg.type === 'EXPORT_CHAPTER_ZIP') {
          return Promise.resolve({ phase: 'success' });
        }
        return Promise.resolve({ status: 'success' });
      });

      (globalThis as any).chrome = {
        tabs: {
          query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
          sendMessage: sendMessageMock,
        },
        runtime: { sendMessage: sendMessageMock },
      };

      await act(async () => {
        root.render(<BatchScanPanel />);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      const historyTab = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('History')
      ) as HTMLButtonElement;
      await act(async () => {
        historyTab.click();
      });
      // The History tab click reloads history items; wait for that second load's URL to render.
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (
          createObjectURL.mock.calls.length >= 4 &&
          container.querySelector('img[alt="Page 1"]')?.getAttribute('src') === 'blob:history-3'
        ) {
          break;
        }
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
      }

      expect(container.querySelector('img[alt="Page 1"]')?.getAttribute('src')).toBe('blob:history-3');
      expect(await (createObjectURL.mock.calls[2][0] as Blob).text()).toBe('baked-page');

      const exportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Export ZIP')
      ) as HTMLButtonElement;
      await act(async () => {
        exportBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(sendMessageMock).toHaveBeenCalledWith(
        101,
        expect.objectContaining({
          type: 'EXPORT_CHAPTER_ZIP',
          payload: {
            records: [
              expect.objectContaining({
                originalUrl: 'https://example.com/history-baked.jpg',
                translatedUrl: 'blob:history-3',
                jobId,
                sourcePage: 'history',
                sequence: 1,
              }),
            ],
          },
        }),
        { frameId: 0 }
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      await db.images.clear();
      await db.translationJobs.clear();
      if (originalCreateObjectURL) (URL as any).createObjectURL = originalCreateObjectURL;
      else delete (URL as any).createObjectURL;
      if (originalRevokeObjectURL) (URL as any).revokeObjectURL = originalRevokeObjectURL;
      else delete (URL as any).revokeObjectURL;
    }
  });

  it('revokes previous history object URLs when refreshing and on unmount', async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    let urlCounter = 0;
    const createObjectURL = vi.fn(() => `blob:history-${++urlCounter}`);
    const revokeObjectURL = vi.fn();
    (URL as any).createObjectURL = createObjectURL;
    (URL as any).revokeObjectURL = revokeObjectURL;

    const jobId = (await db.translationJobs.add({
      timestamp: 1700000000000,
      status: 'completed',
      srcUrl: 'https://example.com/history-page.jpg',
    }))!;
    await db.images.add({
      jobId,
      rawImageBlob: new Blob(['raw'], { type: 'image/jpeg' }),
      translatedImageBlob: new Blob(['translated'], { type: 'image/jpeg' }),
    });

    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages: [] });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    for (let attempt = 0; attempt < 50 && createObjectURL.mock.calls.length < 2; attempt += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    const historyTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('History')
    ) as HTMLButtonElement;
    await act(async () => {
      historyTab.click();
    });
    for (let attempt = 0; attempt < 50 && createObjectURL.mock.calls.length < 4; attempt += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
    }
    expect(createObjectURL).toHaveBeenCalledTimes(4);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:history-1');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:history-2');

    await act(async () => {
      root.unmount();
    });
    container.remove();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:history-3');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:history-4');
    await db.images.clear();
    await db.translationJobs.clear();
    if (originalCreateObjectURL) (URL as any).createObjectURL = originalCreateObjectURL;
    else delete (URL as any).createObjectURL;
    if (originalRevokeObjectURL) (URL as any).revokeObjectURL = originalRevokeObjectURL;
    else delete (URL as any).revokeObjectURL;
  });

  it('polls queue status and shows active job status on matching pages', async () => {
    const pages = [
      { id: '1', url: 'https://example.com/1.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
    ];
    let queueJobs: Array<{ srcUrl: string; status: string }> = [];
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: queueJobs });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(container.textContent).toContain('Ready');

    queueJobs = [{ srcUrl: 'https://example.com/1.jpg', status: 'processing' }];
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2100));
    });
    expect(container.textContent).toContain('processing');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('deselects all pages and opens the reader with all items when none are selected', async () => {
    const pages = [
      { id: '1', url: 'https://example.com/1.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
      { id: '2', url: 'https://example.com/2.jpg', width: 800, height: 1200, top: 1200, left: 0, isTranslated: false },
    ];
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      if (msg.type === 'OPEN_CHAPTER_READER') {
        return Promise.resolve({ status: 'success' });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(container.textContent).toContain('2 / 2 pages');

    const selectAllCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      selectAllCheckbox.click();
    });
    expect(container.textContent).toContain('0 / 2 pages');
    expect(container.textContent).toContain('Open Reader (2)');

    const readerBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Open Reader')
    ) as HTMLButtonElement;
    await act(async () => {
      readerBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(sendMessageMock).toHaveBeenCalledWith(
      101,
      expect.objectContaining({
        type: 'OPEN_CHAPTER_READER',
        payload: expect.objectContaining({
          pages: expect.arrayContaining([
            expect.objectContaining({ url: 'https://example.com/1.jpg' }),
            expect.objectContaining({ url: 'https://example.com/2.jpg' }),
          ]),
        }),
      }),
      { frameId: 0 }
    );

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('exports selected translated pages as a ZIP archive', async () => {
    const pages = [
      { id: '1', url: 'https://example.com/1.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: true, translatedUrl: 'blob:1' },
      { id: '2', url: 'https://example.com/2.jpg', width: 800, height: 1200, top: 1200, left: 0, isTranslated: true, translatedUrl: 'blob:2' },
    ];
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      if (msg.type === 'EXPORT_CHAPTER_ZIP') {
        return Promise.resolve({ phase: 'done' });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(container.textContent).toContain('Export ZIP (2)');

    const exportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Export ZIP')
    ) as HTMLButtonElement;
    await act(async () => {
      exportBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(sendMessageMock).toHaveBeenCalledWith(
      101,
      expect.objectContaining({
        type: 'EXPORT_CHAPTER_ZIP',
        payload: {
          records: [
            {
              originalUrl: 'https://example.com/1.jpg',
              translatedUrl: 'blob:1',
              sourcePage: 'https://mangadex.org/chapter/1',
              documentPath: null,
              documentY: 0,
              sequence: 1,
            },
            {
              originalUrl: 'https://example.com/2.jpg',
              translatedUrl: 'blob:2',
              sourcePage: 'https://mangadex.org/chapter/1',
              documentPath: null,
              documentY: 1000,
              sequence: 2,
            },
          ],
        },
      }),
      { frameId: 0 }
    );
    expect(container.textContent).toContain('ZIP Download started (2 pages).');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('prunes stale page selections on rescan and queues only the new scan', async () => {
    let pages = [
      { id: '1', url: 'https://example.com/old.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
    ];
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      if (msg.type === 'BATCH_QUEUE_TRANSLATIONS') {
        return Promise.resolve({ status: 'success', queuedUrls: msg.payload?.urls ?? [] });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(container.textContent).toContain('Translate 1 Selected Pages');

    pages = [
      { id: '2', url: 'https://example.com/new.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
    ];
    const rescanBtn = container.querySelector<HTMLButtonElement>('button[title="Rescan current page DOM"]')!;
    await act(async () => {
      rescanBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain('1 / 1 pages');
    expect(container.textContent).not.toContain('2 total selected');
    expect(container.textContent).toContain('Translate 1 Selected Pages');

    const translateBtn = container.querySelector<HTMLButtonElement>('button.bg-\\[var\\(--color-accent-fill\\)\\]')!;
    await act(async () => {
      translateBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const queueCall = sendMessageMock.mock.calls.find((args) => {
      const msg = (args[1] ?? args[0]) as { type?: string } | undefined;
      return msg?.type === 'BATCH_QUEUE_TRANSLATIONS';
    });
    const queueMessage = (queueCall?.[1] ?? queueCall?.[0]) as { payload: { urls: string[] } };
    expect(queueMessage.payload.urls).toEqual(['https://example.com/new.jpg']);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('refreshes a selected page object when a rescan reports it translated', async () => {
    let pages: Array<{
      id: string;
      url: string;
      width: number;
      height: number;
      top: number;
      left: number;
      isTranslated: boolean;
      translatedUrl?: string;
    }> = [
      { id: '1', url: 'https://example.com/page.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
    ];
    const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
      const msg = maybeMsg || tabIdOrMsg;
      if (msg.type === 'SCAN_CHAPTER_PAGES') {
        return Promise.resolve({ status: 'success', pages });
      }
      if (msg.type === 'GET_QUEUE_STATUS') {
        return Promise.resolve({ status: 'success', jobs: [] });
      }
      return Promise.resolve({ status: 'success' });
    });

    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
        sendMessage: sendMessageMock,
      },
      runtime: { sendMessage: sendMessageMock },
    };

    const root = createRoot(container);
    await act(async () => {
      root.render(<BatchScanPanel />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(container.textContent).toContain('Translate 1 Selected Pages');

    pages = [
      {
        id: '1',
        url: 'https://example.com/page.jpg',
        width: 800,
        height: 1200,
        top: 0,
        left: 0,
        isTranslated: true,
        translatedUrl: 'blob:refreshed',
      },
    ];
    const rescanBtn = container.querySelector<HTMLButtonElement>('button[title="Rescan current page DOM"]')!;
    await act(async () => {
      rescanBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain('All 1 Selected Pages Done');
    expect(container.textContent).toContain('Export ZIP (1)');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('refreshes selected history items with the new blob URLs after a history reload', async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    let urlCounter = 0;
    const createObjectURL = vi.fn((_blob: Blob) => `blob:history-${++urlCounter}`);
    (URL as any).createObjectURL = createObjectURL;
    (URL as any).revokeObjectURL = vi.fn();
    const root = createRoot(container);

    try {
      const jobId = (await db.translationJobs.add({
        timestamp: 1700000000000,
        status: 'completed',
        srcUrl: 'https://example.com/history-selected.jpg',
      }))!;
      await db.images.add({
        jobId,
        rawImageBlob: new NodeBlob(['raw'], { type: 'image/jpeg' }) as unknown as Blob,
        translatedImageBlob: new NodeBlob(['translated'], { type: 'image/jpeg' }) as unknown as Blob,
      });

      const sendMessageMock = vi.fn().mockImplementation((tabIdOrMsg: any, maybeMsg?: any) => {
        const msg = maybeMsg || tabIdOrMsg;
        if (msg.type === 'SCAN_CHAPTER_PAGES') {
          return Promise.resolve({ status: 'success', pages: [] });
        }
        if (msg.type === 'GET_QUEUE_STATUS') {
          return Promise.resolve({ status: 'success', jobs: [] });
        }
        if (msg.type === 'EXPORT_CHAPTER_ZIP') {
          return Promise.resolve({ phase: 'success' });
        }
        return Promise.resolve({ status: 'success' });
      });

      (globalThis as any).chrome = {
        tabs: {
          query: vi.fn().mockResolvedValue([{ id: 101, url: 'https://mangadex.org/chapter/1' }]),
          sendMessage: sendMessageMock,
        },
        runtime: { sendMessage: sendMessageMock },
      };

      await act(async () => {
        root.render(<BatchScanPanel />);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      const historyTab = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('History')
      ) as HTMLButtonElement;
      await act(async () => {
        historyTab.click();
      });
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (
          createObjectURL.mock.calls.length >= 4 &&
          container.querySelector('img[alt="Page 1"]')?.getAttribute('src') === 'blob:history-3'
        ) {
          break;
        }
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
      }

      await act(async () => {
        (container.querySelector('img[alt="Page 1"]') as HTMLImageElement).click();
      });
      expect(container.textContent).toContain('Export ZIP (1)');

      const refreshBtn = container.querySelector<HTMLButtonElement>(
        'button[title="Refresh saved translation history"]'
      )!;
      await act(async () => {
        refreshBtn.click();
      });
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (
          createObjectURL.mock.calls.length >= 6 &&
          container.querySelector('img[alt="Page 1"]')?.getAttribute('src') === 'blob:history-5'
        ) {
          break;
        }
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
      }
      expect(container.querySelector('img[alt="Page 1"]')?.getAttribute('src')).toBe('blob:history-5');

      const exportBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Export ZIP')
      ) as HTMLButtonElement;
      await act(async () => {
        exportBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(sendMessageMock).toHaveBeenCalledWith(
        101,
        expect.objectContaining({
          type: 'EXPORT_CHAPTER_ZIP',
          payload: {
            records: [
              expect.objectContaining({
                originalUrl: 'https://example.com/history-selected.jpg',
                translatedUrl: 'blob:history-5',
                jobId,
                sourcePage: 'history',
              }),
            ],
          },
        }),
        { frameId: 0 }
      );
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      await db.images.clear();
      await db.translationJobs.clear();
      if (originalCreateObjectURL) (URL as any).createObjectURL = originalCreateObjectURL;
      else delete (URL as any).createObjectURL;
      if (originalRevokeObjectURL) (URL as any).revokeObjectURL = originalRevokeObjectURL;
      else delete (URL as any).revokeObjectURL;
    }
  });
});
