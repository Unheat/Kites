// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import ChapterReaderModal, { type ChapterReaderPage } from './ChapterReaderModal';
import { createChapterExporter, type ChapterImageRecord, type ChapterZipStatus } from './chapterZip';
import { STORAGE_KEYS } from '../shared/constants';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/** Longer than the reader's save debounce so a scheduled save has fired. */
const SAVE_DEBOUNCE_WAIT_MS = 1_000;

describe('ChapterReaderModal UI & Controls', () => {
  let roots: Array<ReturnType<typeof createRoot>> = [];
  let storedProgress: Record<string, unknown>;
  let storageGet: ReturnType<typeof vi.fn>;
  let storageSet: ReturnType<typeof vi.fn>;
  let storageRemove: ReturnType<typeof vi.fn>;

  const mockPages: ChapterReaderPage[] = [
    {
      id: '1',
      url: 'https://example.com/p1.jpg',
      translatedUrl: 'blob:https://example.com/translated-p1',
      width: 800,
      height: 1200,
      top: 100,
      isTranslated: true,
      status: 'completed',
    },
    {
      id: '2',
      url: 'https://example.com/p2.jpg',
      translatedUrl: 'blob:https://example.com/translated-p2',
      width: 800,
      height: 1200,
      top: 600,
      isTranslated: true,
      status: 'completed',
    },
  ];

  beforeEach(() => {
    document.body.innerHTML = '';
    document.body.style.overflow = 'auto';
    roots.forEach((root) => {
      try {
        root.unmount();
      } catch {}
    });
    roots = [];
    storedProgress = {};
    storageGet = vi.fn(async (keys?: string | string[] | null) => {
      if (keys == null) return structuredClone(storedProgress);
      const keyList = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of keyList) {
        if (key in storedProgress) result[key] = structuredClone(storedProgress[key]);
      }
      return result;
    });
    storageSet = vi.fn(async (patch: Record<string, unknown>) => {
      Object.assign(storedProgress, structuredClone(patch));
    });
    storageRemove = vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete storedProgress[key];
    });
    vi.stubGlobal('chrome', {
      storage: { local: { get: storageGet, set: storageSet, remove: storageRemove } },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Flushes pending storage promises scheduled by reader effects. */
  const flushStorage = async () => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  /** Renders the modal into a fresh container and returns the container and root. */
  const renderReader = async (props: Partial<ComponentProps<typeof ChapterReaderModal>> = {}) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => {
      root.render(
        <ChapterReaderModal
          isOpen={true}
          onClose={vi.fn()}
          pages={mockPages}
          {...props}
        />
      );
    });
    return { container, root };
  };

  /** Gives reader pages deterministic 1200px-tall stacked geometry in jsdom. */
  const installPageGeometry = () => {
    const originalOffsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop');
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        const page = this.getAttribute('data-reader-page');
        return page ? (Number(page) - 1) * 1200 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute('data-reader-page') ? 1200 : 0;
      },
    });
    return () => {
      if (originalOffsetTop) Object.defineProperty(HTMLElement.prototype, 'offsetTop', originalOffsetTop);
      else delete (HTMLElement.prototype as { offsetTop?: unknown }).offsetTop;
      if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight);
      else delete (HTMLElement.prototype as { offsetHeight?: unknown }).offsetHeight;
    };
  };

  it('renders nothing when isOpen is false', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => {
      root.render(
        <ChapterReaderModal
          isOpen={false}
          onClose={vi.fn()}
          pages={mockPages}
        />
      );
    });

    expect(container.innerHTML).toBe('');
    expect(document.body.style.overflow).toBe('auto');
  });

  it('renders pages in continuous webtoon mode and locks body scroll when isOpen is true', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <ChapterReaderModal
          isOpen={true}
          onClose={onClose}
          pages={mockPages}
          title="Chapter 1"
        />
      );
    });

    expect(document.body.style.overflow).toBe('hidden');
    expect(container.textContent).toContain('Chapter 1');
    expect(container.textContent).toContain('Page 1 / 2');

    // Images rendered with translatedUrl by default
    const images = container.querySelectorAll('img');
    expect(images.length).toBe(2);
    expect(images[0].src).toContain('translated-p1');
    expect(images[1].src).toContain('translated-p2');

    // Close on Escape key
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('renders raw pages immediately when untranslated and calls onTranslateAll on click', async () => {
    const rawPages: ChapterReaderPage[] = [
      { id: '1', url: 'https://example.com/raw1.jpg', width: 800, height: 1200, top: 0, isTranslated: false, status: 'idle' },
      { id: '2', url: 'https://example.com/raw2.jpg', width: 800, height: 1200, top: 1200, isTranslated: false, status: 'idle' },
    ];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const onTranslateAll = vi.fn();

    await act(async () => {
      root.render(
        <ChapterReaderModal
          isOpen={true}
          onClose={vi.fn()}
          pages={rawPages}
          onTranslateAll={onTranslateAll}
        />
      );
    });

    // Images display raw url immediately without waiting
    const images = container.querySelectorAll('img');
    expect(images[0].src).toBe('https://example.com/raw1.jpg');
    expect(images[1].src).toBe('https://example.com/raw2.jpg');

    // Prominent Translate Chapter button exists
    const translateBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Translate Chapter')
    );
    expect(translateBtn).toBeDefined();

    await act(async () => {
      translateBtn?.click();
    });

    expect(onTranslateAll).toHaveBeenCalledWith([
      'https://example.com/raw1.jpg',
      'https://example.com/raw2.jpg',
    ]);
  });

  it('toggles between translated and original artwork on F key press', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => {
      root.render(
        <ChapterReaderModal
          isOpen={true}
          onClose={vi.fn()}
          pages={mockPages}
        />
      );
    });

    let images = container.querySelectorAll('img');
    expect(images[0].src).toContain('translated-p1');

    // Press F to toggle to original
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
    });

    images = container.querySelectorAll('img');
    expect(images[0].src).toBe('https://example.com/p1.jpg');

    // Press F again to toggle back
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
    });

    images = container.querySelectorAll('img');
    expect(images[0].src).toContain('translated-p1');
  });

  it('switches to Single mode and navigates with ArrowLeft', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => {
      root.render(
        <ChapterReaderModal
          isOpen={true}
          onClose={vi.fn()}
          pages={mockPages}
        />
      );
    });

    // Find view mode buttons
    const singleBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Single'));
    expect(singleBtn).toBeDefined();

    await act(async () => {
      singleBtn?.click();
    });

    // In single mode, only 1 image rendered at a time
    let images = container.querySelectorAll('img');
    expect(images.length).toBe(1);
    expect(images[0].src).toContain('translated-p1');

    // ArrowLeft navigates to next page in RTL mode
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });

    images = container.querySelectorAll('img');
    expect(images.length).toBe(1);
    expect(images[0].src).toContain('translated-p2');
  });

  it('triggers onExportZip callback when export button clicked', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const onExportZip = vi.fn();

    await act(async () => {
      root.render(
        <ChapterReaderModal
          isOpen={true}
          onClose={vi.fn()}
          pages={mockPages}
          onExportZip={onExportZip}
        />
      );
    });

    const exportBtn = container.querySelector('button[title*="Download Chapter ZIP"]') as HTMLButtonElement;
    expect(exportBtn).not.toBeNull();

    await act(async () => {
      exportBtn.click();
    });

    expect(onExportZip).toHaveBeenCalled();
  });

  it('restores the saved page on open and scrolls the webtoon viewport to it', async () => {
    const scopeId = 'https://example.com/chapter-1/';
    storedProgress[STORAGE_KEYS.READER_PROGRESS] = {
      [scopeId]: { scopeId, pageIndex: 1, updatedAt: 1000 },
    };
    const threePages: ChapterReaderPage[] = [
      ...mockPages,
      { id: '3', url: 'https://example.com/p3.jpg', width: 800, height: 1200, top: 1200, isTranslated: false, status: 'idle' },
    ];
    const restoreGeometry = installPageGeometry();
    try {
      const { container } = await renderReader({ pages: threePages, scopeId });
      await flushStorage();

      expect(container.textContent).toContain('Page 2 / 3');
      const viewport = container.querySelector<HTMLElement>('.kites-reader-viewport')!;
      expect(viewport.scrollTop).toBe(1200);

      const singleBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Single'));
      await act(async () => {
        singleBtn?.click();
      });
      const images = container.querySelectorAll('img');
      expect(images.length).toBe(1);
      expect(images[0].src).toContain('translated-p2');
    } finally {
      restoreGeometry();
    }
  });

  it('clamps a saved page index that exceeds the current page count', async () => {
    const scopeId = 'https://example.com/chapter-1/';
    storedProgress[`${STORAGE_KEYS.READER_PROGRESS}:${scopeId}`] = {
      scopeId,
      pageIndex: 9,
      updatedAt: 1000,
    };

    const { container } = await renderReader({ scopeId });
    await flushStorage();

    expect(container.textContent).toContain('Page 2 / 2');
    const singleBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Single'));
    await act(async () => {
      singleBtn?.click();
    });
    const images = container.querySelectorAll('img');
    expect(images.length).toBe(1);
    expect(images[0].src).toContain('translated-p2');
  });

  it('saves the current page when the reader closes', async () => {
    const scopeId = 'https://example.com/chapter-1/';
    const onClose = vi.fn();
    const { container } = await renderReader({ scopeId, onClose });
    await flushStorage();

    const singleBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Single'));
    await act(async () => {
      singleBtn?.click();
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(container.textContent).toContain('Page 2 / 2');

    const closeBtn = container.querySelector<HTMLButtonElement>('button[title="Exit Reader (Esc)"]')!;
    await act(async () => {
      closeBtn.click();
    });

    expect(onClose).toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(storedProgress[`${STORAGE_KEYS.READER_PROGRESS}:${scopeId}`]).toEqual({
        scopeId,
        pageIndex: 1,
        updatedAt: expect.any(Number),
      });
    });
  });

  it('saves progress after a page change in single mode', async () => {
    vi.useFakeTimers();
    const scopeId = 'https://example.com/chapter-1/';
    const { container } = await renderReader({ scopeId });
    await flushStorage();

    const singleBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Single'));
    await act(async () => {
      singleBtn?.click();
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_WAIT_MS);
    });
    await flushStorage();

    expect(storedProgress[`${STORAGE_KEYS.READER_PROGRESS}:${scopeId}`]).toEqual({
      scopeId,
      pageIndex: 1,
      updatedAt: expect.any(Number),
    });
  });

  it('saves the active page after scrolling in webtoon mode', async () => {
    vi.useFakeTimers();
    const scopeId = 'https://example.com/chapter-1/';
    const restoreGeometry = installPageGeometry();
    try {
      const { container } = await renderReader({ scopeId });
      await flushStorage();

      const viewport = container.querySelector<HTMLElement>('.kites-reader-viewport')!;
      Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 600 });
      viewport.scrollTop = 1200;
      await act(async () => {
        viewport.dispatchEvent(new Event('scroll'));
      });
      expect(container.textContent).toContain('Page 2 / 2');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_WAIT_MS);
      });
      await flushStorage();

      expect(storedProgress[`${STORAGE_KEYS.READER_PROGRESS}:${scopeId}`]).toEqual({
        scopeId,
        pageIndex: 1,
        updatedAt: expect.any(Number),
      });
    } finally {
      restoreGeometry();
    }
  });

  it('does not persist progress when the chapter has no pages', async () => {
    const scopeId = 'https://example.com/chapter-1/';
    const { container } = await renderReader({ scopeId, pages: [] });
    await flushStorage();

    const closeBtn = container.querySelector<HTMLButtonElement>('button[title="Exit Reader (Esc)"]')!;
    await act(async () => {
      closeBtn.click();
    });
    await flushStorage();

    expect(storageSet).not.toHaveBeenCalled();
  });

  it('opens the story-context editor from the reader header with a selectable textarea', async () => {
    const { container } = await renderReader({
      storyContext: {
        note: 'Hero is a knight.',
        previousPagesCount: 2,
        previousLinesCount: 5,
        supported: true,
        activeEngineSupportsStoryContext: true,
      },
      onSaveStoryContext: vi.fn(async () => undefined),
      onCreateProjectFromChapter: vi.fn(async () => undefined),
    });

    const contextButton = container.querySelector<HTMLButtonElement>('button[aria-label="Story context"]');
    expect(contextButton).not.toBeNull();
    expect(contextButton?.textContent).toContain('Context (2)');

    await act(async () => {
      contextButton!.click();
    });

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chapter story context"]');
    expect(textarea).not.toBeNull();
    expect(textarea?.value).toBe('Hero is a knight.');
    expect(textarea?.style.userSelect).toBe('text');
    expect(container.textContent).toContain('Previous pages: 2 pages / 5 lines will be included');
    expect(container.textContent).toContain('Save as Studio project');
    expect(container.textContent).toContain('Never sent to WebLLM, Google Translate, or the Cloud Shared Pool');
  });

  it('saves the chapter note and creates a Studio project from the reader panel', async () => {
    const onSaveStoryContext = vi.fn(async () => undefined);
    const onCreateProjectFromChapter = vi.fn(async () => undefined);
    const { container } = await renderReader({
      storyContext: {
        note: 'Old note.',
        previousPagesCount: 0,
        supported: true,
        activeEngineSupportsStoryContext: true,
      },
      onSaveStoryContext,
      onCreateProjectFromChapter,
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Story context"]')!.click();
    });
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chapter story context"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'New note.');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const saveButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Save');
    await act(async () => {
      saveButton!.click();
      await Promise.resolve();
    });
    expect(onSaveStoryContext).toHaveBeenCalledWith('New note.');

    const createButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Save as Studio project')
    );
    await act(async () => {
      createButton!.click();
      await Promise.resolve();
    });
    expect(onCreateProjectFromChapter).toHaveBeenCalledTimes(1);
  });

  it('shows the linked project note and hides the create-project action when linked', async () => {
    const { container } = await renderReader({
      storyContext: {
        note: 'Chapter note.',
        projectTitle: 'Chapter 1',
        projectNote: 'Project note.',
        previousPagesCount: 1,
        supported: true,
        activeEngineSupportsStoryContext: true,
      },
      onSaveStoryContext: vi.fn(async () => undefined),
      onCreateProjectFromChapter: vi.fn(async () => undefined),
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Story context"]')!.click();
    });

    expect(container.textContent).toContain('Linked Studio project: Chapter 1');
    expect(container.textContent).toContain('Project note.');
    expect(container.textContent).not.toContain('Save as Studio project');
  });

  it('hides the Context button and panel when story-context props are absent', async () => {
    const { container } = await renderReader({});

    expect(container.querySelector('button[aria-label="Story context"]')).toBeNull();
    expect(container.querySelector('textarea[aria-label="Chapter story context"]')).toBeNull();
  });

  it('disables the reader context editor when session storage is unavailable', async () => {
    const { container } = await renderReader({
      storyContext: {
        note: '',
        previousPagesCount: 0,
        supported: false,
        activeEngineSupportsStoryContext: false,
      },
      onSaveStoryContext: vi.fn(async () => undefined),
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Story context"]')!.click();
    });

    expect(container.textContent).toContain('Live story context is unavailable in this browser.');
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chapter story context"]')).toBeNull();
  });

  it('renders two pages per spread and advances by two in double mode', async () => {
    const threePages: ChapterReaderPage[] = [
      ...mockPages,
      {
        id: '3',
        url: 'https://example.com/p3.jpg',
        translatedUrl: 'blob:https://example.com/translated-p3',
        width: 800,
        height: 1200,
        top: 1200,
        isTranslated: true,
        status: 'completed',
      },
    ];
    const { container } = await renderReader({ pages: threePages });

    const doubleBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Double'));
    await act(async () => {
      doubleBtn?.click();
    });

    let images = container.querySelectorAll('img');
    expect(images.length).toBe(2);
    expect(images[0].src).toContain('translated-p1');
    expect(images[1].src).toContain('translated-p2');
    expect(container.textContent).toContain('Page 1-2 / 3');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });

    images = container.querySelectorAll('img');
    expect(images.length).toBe(1);
    expect(images[0].src).toContain('translated-p3');
    expect(container.textContent).toContain('Page 3 / 3');
  });

  it('switches back to webtoon mode showing all pages', async () => {
    const { container } = await renderReader();

    const singleBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Single'));
    await act(async () => {
      singleBtn?.click();
    });
    expect(container.querySelectorAll('img').length).toBe(1);

    const webtoonBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Webtoon'));
    await act(async () => {
      webtoonBtn?.click();
    });

    expect(container.querySelectorAll('img').length).toBe(2);
    expect(container.textContent).toContain('Page 1 / 2');
  });

  it('navigates in LTR direction and clamps at the first and last page', async () => {
    const { container } = await renderReader();
    const singleBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Single'));
    await act(async () => {
      singleBtn?.click();
    });

    const directionBtn = container.querySelector<HTMLButtonElement>('button[title^="Reading Direction"]')!;
    expect(directionBtn.title).toContain('Right-to-Left');
    await act(async () => {
      directionBtn.click();
    });
    expect(container.querySelector('button[title^="Reading Direction"]')?.textContent).toContain('LTR');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(container.querySelector('img')?.src).toContain('translated-p2');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(container.querySelector('img')?.src).toContain('translated-p2');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(container.querySelector('img')?.src).toContain('translated-p1');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(container.querySelector('img')?.src).toContain('translated-p1');
  });

  it('cycles webtoon width presets with w and W', async () => {
    const { container } = await renderReader();
    const activeWidth = () => container.querySelector('button[title^="Width: "].active')?.getAttribute('title');
    expect(activeWidth()).toBe('Width: md');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }));
    });
    expect(activeWidth()).toBe('Width: lg');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'W', bubbles: true }));
    });
    expect(activeWidth()).toBe('Width: full');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }));
    });
    expect(activeWidth()).toBe('Width: md');
  });

  it.each([
    ['INPUT', () => document.createElement('input')],
    ['TEXTAREA', () => document.createElement('textarea')],
    ['contentEditable', () => {
      const div = document.createElement('div');
      Object.defineProperty(div, 'isContentEditable', { value: true });
      return div;
    }],
  ])('ignores keyboard shortcuts when the target is %s', async (_label, createTarget) => {
    const { container } = await renderReader();
    const target = createTarget();
    document.body.appendChild(target);

    await act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true }));
    });

    expect(container.querySelector('img')?.src).toContain('translated-p1');
  });

  it('shows an error toast and skips export when no pages are translated', async () => {
    const rawPages: ChapterReaderPage[] = [
      { id: '1', url: 'https://example.com/raw1.jpg', width: 800, height: 1200, top: 0, isTranslated: false, status: 'idle' },
    ];
    const onExportZip = vi.fn();
    const { container } = await renderReader({ pages: rawPages, onExportZip });

    const exportBtn = container.querySelector<HTMLButtonElement>('button[title*="No translated pages"]')!;
    await act(async () => {
      exportBtn.click();
    });

    expect(onExportZip).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Translate pages in this reader before downloading ZIP.'
    );
  });

  it('shows an error toast when ZIP export rejects', async () => {
    const onExportZip = vi.fn().mockRejectedValue(new Error('zip failed'));
    const { container } = await renderReader({ onExportZip });

    const exportBtn = container.querySelector<HTMLButtonElement>('button[title*="Download Chapter ZIP"]')!;
    await act(async () => {
      exportBtn.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('ZIP Export failed. Try again.');
  });

  it('shows the exporter status message instead of success when the ZIP export resolves an error phase', async () => {
    const status: ChapterZipStatus = {
      phase: 'error', busy: false, total: 2, processed: 2, included: 0, failed: 2, percent: 0,
      message: 'No translated images could be loaded. Nothing downloaded.', errors: [],
    };
    const onExportZip = vi.fn().mockResolvedValue(status);
    const { container } = await renderReader({ onExportZip });

    const exportBtn = container.querySelector<HTMLButtonElement>('button[title*="Download Chapter ZIP"]')!;
    await act(async () => {
      exportBtn.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'No translated images could be loaded. Nothing downloaded.'
    );
    expect(container.textContent).not.toContain('Download started (2 pages)');
  });

  it('reports a partial ZIP export with the exporter partial message', async () => {
    const status: ChapterZipStatus = {
      phase: 'partial', busy: false, total: 2, processed: 2, included: 1, failed: 1, percent: 100,
      message: 'Download started: 1/2 pages; 1 could not be loaded.', errors: ['Page 2: offline'],
    };
    const onExportZip = vi.fn().mockResolvedValue(status);
    const { container } = await renderReader({ onExportZip });

    const exportBtn = container.querySelector<HTMLButtonElement>('button[title*="Download Chapter ZIP"]')!;
    await act(async () => {
      exportBtn.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Download started: 1/2 pages; 1 could not be loaded.'
    );
    expect(container.textContent).not.toContain('Download started (2 pages)');
  });

  it('shows the success toast when the exporter resolves the success phase', async () => {
    const status: ChapterZipStatus = {
      phase: 'success', busy: false, total: 2, processed: 2, included: 2, failed: 0, percent: 100,
      message: 'Download started: 2/2 pages.', errors: [],
    };
    const onExportZip = vi.fn().mockResolvedValue(status);
    const { container } = await renderReader({ onExportZip });

    const exportBtn = container.querySelector<HTMLButtonElement>('button[title*="Download Chapter ZIP"]')!;
    await act(async () => {
      exportBtn.click();
      await Promise.resolve();
    });

    expect(container.querySelector('[role="status"]')?.textContent).toContain('Download started (2 pages)');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows the real exporter error status as a failure toast instead of download success', async () => {
    const records: ChapterImageRecord[] = mockPages.map((page, index) => ({
      originalUrl: page.url,
      translatedUrl: page.translatedUrl!,
      sourcePage: 'https://example.com/chapter',
      documentPath: null,
      documentY: page.top,
      sequence: index + 1,
    }));
    const exporter = createChapterExporter({
      getRecords: () => records,
      getSourcePage: () => 'https://example.com/chapter',
      getTitle: () => 'Chapter 1',
      fetcher: vi.fn().mockRejectedValue(new Error('offline')),
      download: vi.fn(),
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { container } = await renderReader({ onExportZip: () => exporter.exportChapter(records) });

      const exportBtn = container.querySelector<HTMLButtonElement>('button[title*="Download Chapter ZIP"]')!;
      await act(async () => {
        exportBtn.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        'No translated images could be loaded. Nothing downloaded.'
      );
      expect(container.textContent).not.toContain('Download started (2 pages)');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('ignores a second export click while an export is in flight', async () => {
    let resolveExport!: () => void;
    const onExportZip = vi.fn(() => new Promise<void>((resolve) => {
      resolveExport = resolve;
    }));
    const { container } = await renderReader({ onExportZip });

    const exportBtn = container.querySelector<HTMLButtonElement>('button[title*="Download Chapter ZIP"]')!;
    await act(async () => {
      exportBtn.click();
    });
    expect(exportBtn.disabled).toBe(true);

    await act(async () => {
      exportBtn.click();
    });
    expect(onExportZip).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveExport();
      await Promise.resolve();
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Download started (2 pages)');
  });

  it('shows Translating x/y while chapter translation is in progress', async () => {
    const mixedPages: ChapterReaderPage[] = [
      mockPages[0],
      { id: '2', url: 'https://example.com/raw2.jpg', width: 800, height: 1200, top: 600, isTranslated: false, status: 'queued' },
    ];
    const { container } = await renderReader({
      pages: mixedPages,
      isTranslatingChapter: true,
      onTranslateAll: vi.fn(),
    });

    expect(container.textContent).toContain('Translating 1/2…');
  });

  it('shows All Translated when every page is translated', async () => {
    const { container } = await renderReader();

    expect(container.textContent).toContain('All Translated');
  });

  it('passes only untranslated URLs to onTranslateAll for mixed pages', async () => {
    const mixedPages: ChapterReaderPage[] = [
      mockPages[0],
      { id: '2', url: 'https://example.com/raw2.jpg', width: 800, height: 1200, top: 600, isTranslated: false, status: 'idle' },
      { id: '3', url: 'https://example.com/raw3.jpg', width: 800, height: 1200, top: 1200, isTranslated: false, status: 'idle' },
    ];
    const onTranslateAll = vi.fn();
    const { container } = await renderReader({ pages: mixedPages, onTranslateAll });

    const translateBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Translate Chapter')
    );
    expect(translateBtn?.textContent).toContain('Translate Chapter (2)');

    await act(async () => {
      translateBtn?.click();
    });

    expect(onTranslateAll).toHaveBeenCalledWith([
      'https://example.com/raw2.jpg',
      'https://example.com/raw3.jpg',
    ]);
  });

  it('falls back to the raw URL when a translated page has no translatedUrl', async () => {
    const pages: ChapterReaderPage[] = [
      { ...mockPages[0], translatedUrl: undefined },
    ];
    const { container } = await renderReader({ pages });

    expect(container.querySelector('img')?.src).toBe('https://example.com/p1.jpg');
  });

  it('traps Tab focus inside the dialog and restores focus on unmount', async () => {
    const originalOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get(this: HTMLElement) {
        return this.parentElement;
      },
    });
    try {
      const outside = document.createElement('button');
      document.body.appendChild(outside);
      outside.focus();

      const { container, root } = await renderReader();
      const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'));
      expect(document.activeElement).toBe(buttons[0]);

      const last = buttons[buttons.length - 1];
      last.focus();
      await act(async () => {
        last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });
      expect(document.activeElement).toBe(buttons[0]);

      buttons[0].focus();
      await act(async () => {
        buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
      });
      expect(document.activeElement).toBe(last);

      await act(async () => {
        root.unmount();
      });
      expect(document.activeElement).toBe(outside);
    } finally {
      if (originalOffsetParent) Object.defineProperty(HTMLElement.prototype, 'offsetParent', originalOffsetParent);
      else delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
    }
  });
});
