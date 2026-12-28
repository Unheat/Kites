// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import StoryContextPanel from './StoryContextPanel';
import StoryContextSection from './StoryContextSection';
import { DEFAULT_POPUP_STATE, type CustomApiConfig, type PopupState } from '../../shared/types';
import { buildStoryContextKey } from '../../shared/storyContext';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const originalChrome = (globalThis as any).chrome;
const SCOPE_KEY = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;

const optedInApi: CustomApiConfig = {
  id: 'api-1',
  provider: 'openai',
  modelName: 'gpt-4o',
  apiKey: 'key',
  storyContextEnabled: true,
};

/**
 * Flushes pending React effects and promises.
 *
 * @returns Resolves after queued microtasks run.
 */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

/**
 * Writes through the native value setter so React's controlled-input tracker emits the change.
 *
 * @param element - Controlled textarea or select.
 * @param value - Next value.
 */
function setControlValue(element: HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

describe('StoryContextPanel', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;
  let sendMessage: ReturnType<typeof vi.fn>;
  let contextResponse: Record<string, any>;
  let projectsResponse: Record<string, any>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    contextResponse = {
      status: 'success',
      scopeKey: SCOPE_KEY,
      chapterLike: true,
      note: 'Hero is a knight.',
      projectId: null,
      previousPagesCount: 2,
      previousLinesCount: 5,
      supported: true,
      activeEngineSupportsStoryContext: true,
      updatedAt: 100,
    };
    projectsResponse = {
      status: 'success',
      projects: [
        { id: 7, title: 'Chapter 1', hasStoryContext: true },
        { id: 8, title: 'Chapter 2', hasStoryContext: false },
      ],
    };
    sendMessage = vi.fn((message: any, callback?: (response: any) => void) => {
      if (message.type === 'GET_STORY_CONTEXT') {
        callback?.({ ...contextResponse });
        return;
      }
      if (message.type === 'GET_STORY_CONTEXT_PROJECTS') {
        callback?.({ ...projectsResponse });
        return;
      }
      if (message.type === 'SET_STORY_CONTEXT') {
        contextResponse = { ...contextResponse, note: message.payload.note, updatedAt: 200 };
        callback?.({ ...contextResponse });
        return;
      }
      if (message.type === 'CLEAR_STORY_CONTEXT_SESSION') {
        contextResponse = { ...contextResponse, note: '', projectId: null, projectTitle: undefined, projectNote: undefined };
        callback?.({ ...contextResponse });
        return;
      }
      if (message.type === 'SET_CHAPTER_PROJECT') {
        const project = projectsResponse.projects.find((candidate: any) => candidate.id === message.payload.projectId);
        contextResponse = {
          ...contextResponse,
          projectId: message.payload.projectId,
          projectTitle: project?.title,
          projectNote: project ? 'Project note.' : undefined,
        };
        callback?.({ ...contextResponse });
        return;
      }
      if (message.type === 'CREATE_PROJECT_FROM_CHAPTER') {
        contextResponse = { ...contextResponse, projectId: 9, projectTitle: 'Created Chapter' };
        callback?.({ status: 'success', projectId: 9, title: 'Created Chapter', adoptedJobCount: 3 });
        return;
      }
      callback?.({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { lastError: undefined, sendMessage } };
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount());
      root = undefined;
    }
    container.remove();
    (globalThis as any).chrome = originalChrome;
  });

  /**
   * Renders the panel with the supplied popup state and action callbacks.
   *
   * @param state - Popup state override.
   * @param handlers - Optional updateState and onManageApis callbacks.
   * @returns Nothing.
   */
  async function renderPanel(
    state: Partial<PopupState> = {},
    handlers: {
      updateState?: (updates: Partial<PopupState>) => void | Promise<void>;
      onManageApis?: (apiId?: string) => void;
    } = {},
  ): Promise<void> {
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <StoryContextPanel
          state={{ ...DEFAULT_POPUP_STATE, sourceLang: 'ja', targetLang: 'en', activeEngineId: 'api-1', customApis: [optedInApi], ...state }}
          updateState={handlers.updateState ?? vi.fn()}
          onManageApis={handlers.onManageApis ?? vi.fn()}
          activeTabId={9}
          activeTabTitle="Chapter 1"
          activeTabUrl="https://example.com/chapter-1"
        />,
      );
    });
    await flush();
  }

  it('renders the compact chapter scope, note, counters, and previous pages without inline help copy', async () => {
    await renderPanel();

    expect(container.textContent).toContain('example.com/chapter-1');
    expect(container.textContent).not.toContain('Live chapter context: your Story so far note');
    expect(container.textContent).not.toContain('Never sent to WebLLM');
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chapter story context"]')!;
    expect(textarea.value).toBe('Hero is a knight.');
    expect(textarea.rows).toBe(3);
    expect(container.textContent).toContain('Hero is a knight.'.length + '/4000');
    expect(container.textContent).toContain('Previous pages: 2 pages / 5 lines will be included');
    expect(sendMessage).toHaveBeenCalledWith(
      { type: 'GET_STORY_CONTEXT', target: 'background', source: 'popup', request: true, payload: { tabId: 9 } },
      expect.any(Function),
    );
  });

  it('saves and clears the chapter note through the background', async () => {
    await renderPanel();
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chapter story context"]')!;
    await act(async () => {
      setControlValue(textarea, 'Updated note.');
    });
    const saveButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Save')!;
    await act(async () => {
      saveButton.click();
      await Promise.resolve();
    });
    await flush();
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: 'SET_STORY_CONTEXT',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { note: 'Updated note.', tabId: 9 },
      },
      expect.any(Function),
    );
    expect(container.textContent).toContain('Saved');

    const clearButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Clear')!;
    await act(async () => {
      clearButton.click();
      await Promise.resolve();
    });
    await flush();
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: 'CLEAR_STORY_CONTEXT_SESSION',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { tabId: 9 },
      },
      expect.any(Function),
    );
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chapter story context"]')!.value).toBe('');
  });

  it('links and unlinks a Studio project and shows the project note preview', async () => {
    await renderPanel();
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="Linked Studio project"]')!;
    expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['None', 'Chapter 1', 'Chapter 2']);

    await act(async () => {
      setControlValue(select, '7');
    });
    await flush();
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: 'SET_CHAPTER_PROJECT',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { projectId: 7, tabId: 9 },
      },
      expect.any(Function),
    );
    expect(container.textContent).toContain('Linked');
    expect(container.textContent).toContain('Project note.');

    const unlinkButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Unlink')!;
    await act(async () => {
      unlinkButton.click();
      await Promise.resolve();
    });
    await flush();
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: 'SET_CHAPTER_PROJECT',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { projectId: null, tabId: 9 },
      },
      expect.any(Function),
    );
  });

  it('creates a Studio project from the chapter and reports the adopted page count', async () => {
    await renderPanel();
    const createButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Create Studio project')
    )!;
    await act(async () => {
      createButton.click();
      await Promise.resolve();
    });
    await flush();
    expect(sendMessage).toHaveBeenCalledWith(
      {
        type: 'CREATE_PROJECT_FROM_CHAPTER',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { title: 'Chapter 1', tabId: 9 },
      },
      expect.any(Function),
    );
    expect(container.textContent).toContain('Created "Created Chapter" (3 pages adopted)');
  });

  it('shows the target API and no action when the active Custom API opted in', async () => {
    await renderPanel();
    const status = container.querySelector('[data-story-context-engine-status="sent"]');
    expect(status?.textContent).toContain('Story context is sent to openai/gpt-4o.');
    expect(status?.querySelector('button')).toBeNull();
  });

  it('shows the API-off status and opens that API edit form', async () => {
    const onManageApis = vi.fn();
    await renderPanel(
      { activeEngineId: 'api-1', customApis: [{ ...optedInApi, storyContextEnabled: false }] },
      { onManageApis },
    );
    const status = container.querySelector('[data-story-context-engine-status="api-off"]');
    expect(status?.textContent).toContain('Story context is off for openai/gpt-4o.');
    expect(status?.textContent).toContain('Turn on "Send story context" for this API.');
    const editButton = Array.from(status!.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Edit API',
    )!;
    expect(editButton).toBeDefined();
    await act(async () => {
      editButton.click();
    });
    expect(onManageApis).toHaveBeenCalledWith('api-1');
  });

  it.each([
    ['gg-translate', 'Google Translate'],
    ['cloudflare-translate', 'Cloud Shared Pool'],
    ['Qwen2.5-3B-Instruct-q4f16_1-MLC', 'Qwen2.5-3B-Instruct-q4f16_1-MLC'],
    ['mystery-engine', 'mystery-engine'],
    ['', 'Unknown engine'],
  ])('shows the Custom-API-only status for %s and opens Manage Custom APIs', async (engineId, engineLabel) => {
    const onManageApis = vi.fn();
    await renderPanel({ activeEngineId: engineId, customApis: [] }, { onManageApis });
    const status = container.querySelector('[data-story-context-engine-status="unsupported"]');
    expect(status?.textContent).toContain(
      `Story context is only sent to Custom APIs. Active engine: ${engineLabel}.`,
    );
    const manageButton = Array.from(status!.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Manage Custom APIs',
    )!;
    expect(manageButton).toBeDefined();
    await act(async () => {
      manageButton.click();
    });
    expect(onManageApis).toHaveBeenCalledWith();
  });

  it('offers a one-click switch to an opted-in Custom API when another engine is active', async () => {
    const updateState = vi.fn();
    await renderPanel({ activeEngineId: 'gg-translate', customApis: [optedInApi] }, { updateState });
    const status = container.querySelector('[data-story-context-engine-status="unsupported"]')!;
    expect(status.textContent).toContain('Active engine: Google Translate.');
    const switchButton = Array.from(status.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Switch to openai/gpt-4o',
    )!;
    expect(switchButton).toBeDefined();
    expect(Array.from(status.querySelectorAll('button')).some(
      (button) => button.textContent?.trim() === 'Manage Custom APIs',
    )).toBe(false);
    await act(async () => {
      switchButton.click();
    });
    expect(updateState).toHaveBeenCalledWith({ activeEngineId: 'api-1' });
  });

  it('updates the status line immediately after switching to an opted-in API', async () => {
    contextResponse = { ...contextResponse, activeEngineSupportsStoryContext: false };
    function StatefulPanel() {
      const [state, setState] = useState<PopupState>({
        ...DEFAULT_POPUP_STATE,
        sourceLang: 'ja',
        targetLang: 'en',
        activeEngineId: 'gg-translate',
        customApis: [optedInApi],
      });
      return (
        <StoryContextPanel
          state={state}
          updateState={(updates) => setState((previous) => ({ ...previous, ...updates }))}
          onManageApis={vi.fn()}
          activeTabId={9}
          activeTabTitle="Chapter 1"
          activeTabUrl="https://example.com/chapter-1"
        />
      );
    }
    root = createRoot(container);
    await act(async () => {
      root!.render(<StatefulPanel />);
    });
    await flush();
    const switchButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Switch to openai/gpt-4o',
    )!;
    await act(async () => {
      switchButton.click();
    });
    await flush();
    const status = container.querySelector('[data-story-context-engine-status="sent"]');
    expect(status?.textContent).toContain('Story context is sent to openai/gpt-4o.');
    expect(container.querySelector('[data-story-context-engine-status="unsupported"]')).toBeNull();
  });

  it('shows Not a chapter page and disables editing when the page has no chapter scope', async () => {
    contextResponse = { ...contextResponse, scopeKey: undefined, chapterLike: false, note: '', previousPagesCount: 0 };
    await renderPanel();
    expect(container.textContent).toContain('Not a chapter page');
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chapter story context"]')!.disabled).toBe(true);
  });

  it('shows the unavailable message when session storage is unavailable', async () => {
    contextResponse = { ...contextResponse, supported: false, note: '' };
    await renderPanel();
    expect(container.textContent).toContain('Live chapter context is unavailable in this browser.');
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Chapter story context"]')).toBeNull();
    expect(container.querySelector('[data-story-context-engine-status="sent"]')?.textContent).toContain(
      'Story context is sent to openai/gpt-4o.',
    );
  });
});

describe('StoryContextSection', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;
  let sendMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    sendMessage = vi.fn((message: any, callback?: (response: any) => void) => {
      if (message.type === 'GET_STORY_CONTEXT') {
        callback?.({
          status: 'success',
          scopeKey: SCOPE_KEY,
          chapterLike: true,
          note: 'Hero is a knight.',
          projectId: null,
          previousPagesCount: 0,
          previousLinesCount: 0,
          supported: true,
          activeEngineSupportsStoryContext: true,
        });
        return;
      }
      if (message.type === 'GET_STORY_CONTEXT_PROJECTS') {
        callback?.({ status: 'success', projects: [] });
        return;
      }
      callback?.({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { lastError: undefined, sendMessage } };
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount());
      root = undefined;
    }
    container.remove();
    (globalThis as any).chrome = originalChrome;
  });

  /**
   * Renders the integration section with the supplied popup state.
   *
   * @param state - Popup state override.
   * @param onClose - Close callback.
   * @returns Nothing.
   */
  async function renderSection(state: Partial<PopupState> = {}, onClose = vi.fn()): Promise<void> {
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <StoryContextSection
          state={{ ...DEFAULT_POPUP_STATE, sourceLang: 'ja', targetLang: 'en', activeEngineId: 'api-1', customApis: [optedInApi], ...state }}
          updateState={vi.fn()}
          activeTabId={9}
          activeTabTitle="Chapter 1"
          activeTabUrl="https://example.com/chapter-1"
          onClose={onClose}
        />,
      );
    });
    await flush();
  }

  it('renders the integration header, help tooltip, scope line, and off toggle without mounting the panel', async () => {
    const onClose = vi.fn();
    await renderSection({ storyContextFeatureEnabled: false }, onClose);

    expect(container.textContent).toContain('Story context');
    expect(container.textContent).toContain('This chapter / this Studio project only');
    expect(container.textContent).toContain('Live chapter context: your Story so far note plus previous translated pages');
    expect(container.textContent).toContain('Never sent to WebLLM, Google Translate, or the Cloud Shared Pool');
    const toggle = container.querySelector<HTMLButtonElement>('#story-context-feature-toggle')!;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Enable Story context');
    expect(container.querySelector('#story-context-feature-label')?.textContent).toBe('Enabled');
    expect(container.textContent).not.toContain('Enable Story context');
    expect(container.querySelector('textarea[aria-label="Chapter story context"]')).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('turns the feature on through updateState and mounts the compact panel when enabled', async () => {
    const updateState = vi.fn();
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <StoryContextSection
          state={{ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: false, activeEngineId: 'api-1', customApis: [optedInApi] }}
          updateState={updateState}
          activeTabId={9}
          onClose={vi.fn()}
        />,
      );
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('#story-context-feature-toggle')!.click();
    });
    expect(updateState).toHaveBeenCalledWith({ storyContextFeatureEnabled: true });

    await act(async () => root!.unmount());
    root = undefined;
    await renderSection({ storyContextFeatureEnabled: true });
    expect(container.querySelector<HTMLButtonElement>('#story-context-feature-toggle')!.getAttribute('aria-checked')).toBe('true');
    expect(container.querySelector('textarea[aria-label="Chapter story context"]')).not.toBeNull();
    expect(sendMessage).toHaveBeenCalledWith(
      { type: 'GET_STORY_CONTEXT', target: 'background', source: 'popup', request: true, payload: { tabId: 9 } },
      expect.any(Function),
    );
  });

  it('forwards the engine status action to Manage Custom APIs', async () => {
    const onManageApis = vi.fn();
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <StoryContextSection
          state={{ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, activeEngineId: 'gg-translate', customApis: [] }}
          updateState={vi.fn()}
          onManageApis={onManageApis}
          activeTabId={9}
          onClose={vi.fn()}
        />,
      );
    });
    await flush();
    const manageButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Manage Custom APIs',
    )!;
    expect(manageButton).toBeDefined();
    await act(async () => {
      manageButton.click();
    });
    expect(onManageApis).toHaveBeenCalledWith();
  });
});
