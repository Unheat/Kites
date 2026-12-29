// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import AddApiForm from './AddApiForm';
import { STORAGE_KEYS } from '../../shared/constants';
import type { CustomApiConfig } from '../../shared/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/** Debounce window used by the form's draft autosave, plus scheduling slack. */
const DRAFT_SETTLE_MS = 400;

const SAVED_API: CustomApiConfig = {
  id: 'api_saved',
  provider: 'openai-compatible',
  modelName: 'deepseek-chat',
  apiKey: 'sk-original-secret',
  baseUrl: 'https://api.deepseek.com/v1',
  customPrompt: 'Translate into terse manga dialogue.',
  outputMode: 'json-object',
};

/**
 * Installs an in-memory `chrome.storage.local` fake and the extension APIs the form touches.
 *
 * @param initial - Optional persisted entries to seed the fake store with.
 * @returns The backing map and the mocked storage API.
 */
function installFakeChrome(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  const listeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
  >();
  const emit = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => {
    for (const listener of listeners) listener(changes, 'local');
  };
  const local = {
    get: vi.fn(async (keys?: string | string[] | null) => {
      if (keys == null) return Object.fromEntries(store);
      const list = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of list) {
        if (store.has(key)) result[key] = structuredClone(store.get(key));
      }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [key, value] of Object.entries(items)) {
        const oldValue = store.has(key) ? structuredClone(store.get(key)) : undefined;
        const newValue = structuredClone(value);
        store.set(key, newValue);
        changes[key] = { oldValue, newValue };
      }
      emit(changes);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        if (!store.has(key)) continue;
        changes[key] = { oldValue: structuredClone(store.get(key)), newValue: undefined };
        store.delete(key);
      }
      if (Object.keys(changes).length > 0) emit(changes);
    }),
  };
  const onChanged = {
    addListener: vi.fn((listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void) => {
      listeners.add(listener);
    }),
    removeListener: vi.fn((listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void) => {
      listeners.delete(listener);
    }),
  };
  const sidePanel = {
    open: vi.fn(async () => undefined),
    setOptions: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  };
  (globalThis as any).chrome = {
    runtime: {
      lastError: undefined,
      sendMessage: vi.fn(),
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
    },
    tabs: {
      query: vi.fn((_query: unknown, callback?: (tabs: unknown[]) => void) =>
        callback?.([{ windowId: 42 }])
      ),
      create: vi.fn(),
    },
    sidePanel,
    storage: { local, onChanged },
  };
  return { store, local, onChanged, sidePanel };
}

/**
 * Writes through the native value setter so React's controlled-input tracker emits the change.
 *
 * @param element - The controlled input or textarea to update.
 * @param value - The next value.
 */
function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Selects an option on a controlled `<select>` through the native setter.
 *
 * @param element - The select element to update.
 * @param value - The option value to select.
 */
function selectOption(element: HTMLSelectElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Finds a button by its trimmed visible text.
 *
 * @param container - Root element to search.
 * @param text - Exact visible label.
 * @returns The matching button, if any.
 */
function findButton(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === text
  ) as HTMLButtonElement | undefined;
}

/**
 * Waits for the debounced draft write and React's async restore to settle.
 *
 * @param ms - Milliseconds to wait.
 */
async function settle(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/**
 * Reads the persisted draft map from the fake store.
 *
 * @param store - Backing map installed by {@link installFakeChrome}.
 * @returns The draft map, or undefined when nothing is stored.
 */
function storedDrafts(store: Map<string, unknown>): Record<string, any> | undefined {
  return store.get(STORAGE_KEYS.CUSTOM_API_DRAFT) as Record<string, any> | undefined;
}

describe('AddApiForm draft persistence', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = undefined;
    }
    container.remove();
    window.history.replaceState({}, '', '/');
  });

  it('restores every entered field after the popup closes and the form remounts', async () => {
    installFakeChrome();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm storyContextFeatureEnabled onSave={vi.fn()} onCancel={vi.fn()} />);
    });

    const provider = container.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      selectOption(provider, 'openai-compatible');
    });

    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const baseUrlInput = container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'deepseek-chat');
      typeInto(baseUrlInput, 'https://api.deepseek.com/v1');
      typeInto(apiKeyInput, 'sk-draft-secret');
    });

    const advancedToggle = findButton(container, '▸ Advanced Options');
    await act(async () => {
      advancedToggle?.click();
    });
    const promptArea = container.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      typeInto(promptArea, 'Translate into terse manga dialogue.');
    });
    const storyContextCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => {
      storyContextCheckbox.click();
    });
    const contextWindowInput = container.querySelector('#custom-api-context-window') as HTMLInputElement;
    const storyBudgetInput = container.querySelector('#custom-api-story-budget') as HTMLInputElement;
    const maxInputInput = container.querySelector('#custom-api-max-input-tokens') as HTMLInputElement;
    const maxOutputInput = container.querySelector('#custom-api-max-output-tokens') as HTMLInputElement;
    await act(async () => {
      typeInto(contextWindowInput, '16384');
      typeInto(storyBudgetInput, '4096');
      typeInto(maxInputInput, '2048');
      typeInto(maxOutputInput, '1024');
    });

    const jsonObjectButton = findButton(container, 'JSON Object');
    await act(async () => {
      jsonObjectButton?.click();
    });

    await settle(DRAFT_SETTLE_MS);

    // Closing the popup destroys the React tree; reopening mounts a fresh form.
    await act(async () => {
      root!.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm storyContextFeatureEnabled onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await settle(20);

    expect((container.querySelector('select') as HTMLSelectElement).value).toBe('openai-compatible');
    expect((container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement).value).toBe('deepseek-chat');
    expect((container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]') as HTMLInputElement).value).toBe('https://api.deepseek.com/v1');
    expect((container.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('sk-draft-secret');
    expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Translate into terse manga dialogue.');
    expect((container.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
    expect((container.querySelector('#custom-api-context-window') as HTMLInputElement).value).toBe('16384');
    expect((container.querySelector('#custom-api-story-budget') as HTMLInputElement).value).toBe('4096');
    expect((container.querySelector('#custom-api-max-input-tokens') as HTMLInputElement).value).toBe('2048');
    expect((container.querySelector('#custom-api-max-output-tokens') as HTMLInputElement).value).toBe('1024');
    expect(findButton(container, 'JSON Object')?.getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('Restored unsaved draft.');
  });

  it('debounces draft writes while typing and flushes immediately on pagehide', async () => {
    const { store } = installFakeChrome();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });

    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o-mini');
    });
    expect(storedDrafts(store)).toBeUndefined();

    await settle(DRAFT_SETTLE_MS);
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o-mini');

    await act(async () => {
      typeInto(modelInput, 'gpt-4o');
    });
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o-mini');

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    await settle(20);
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o');
  });

  it('clears the draft on cancel so the next form opens empty', async () => {
    const { store } = installFakeChrome();
    const onCancel = vi.fn();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={onCancel} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o');
    });
    await settle(DRAFT_SETTLE_MS);
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o');

    await act(async () => {
      findButton(container, 'Cancel')?.click();
      await Promise.resolve();
    });
    await settle(20);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(storedDrafts(store)).toBeUndefined();

    await act(async () => {
      root!.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await settle(20);
    expect((container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement).value).toBe('');
  });

  it('clears the draft after a successful save', async () => {
    const { store } = installFakeChrome();
    const onSave = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={onSave} onCancel={vi.fn()} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o');
      typeInto(apiKeyInput, 'sk-save-secret');
    });
    await settle(DRAFT_SETTLE_MS);
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o');

    await act(async () => {
      findButton(container, 'Save API')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(storedDrafts(store)).toBeUndefined();
  });

  it('isolates edit drafts per API and never stores the saved API key', async () => {
    const { store } = installFakeChrome();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm initialApi={SAVED_API} onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'deepseek-reasoner');
      typeInto(apiKeyInput, 'sk-replacement-secret');
    });
    await settle(DRAFT_SETTLE_MS);

    const drafts = storedDrafts(store);
    expect(drafts?.api_saved?.modelName).toBe('deepseek-reasoner');
    expect(drafts?.api_saved?.apiKey).toBe('sk-replacement-secret');
    expect(JSON.stringify(drafts)).not.toContain('sk-original-secret');

    await act(async () => {
      root!.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm initialApi={SAVED_API} onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await settle(20);
    expect((container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement).value).toBe('deepseek-reasoner');
    expect((container.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('sk-replacement-secret');

    // A different API must not inherit the first API's draft.
    await act(async () => {
      root!.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <AddApiForm
          initialApi={{ ...SAVED_API, id: 'api_other', modelName: 'other-model', apiKey: 'sk-other-secret' }}
          onSave={vi.fn()}
          onCancel={vi.fn()}
        />
      );
    });
    await settle(20);
    expect((container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement).value).toBe('other-model');
    expect((container.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('');
  });

  it('does not persist a blank new-API draft', async () => {
    const { store } = installFakeChrome();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o');
    });
    await act(async () => {
      typeInto(modelInput, '');
    });
    await settle(DRAFT_SETTLE_MS);
    expect(storedDrafts(store)).toBeUndefined();
  });

  it('flushes the draft and opens the form in the side panel', async () => {
    const { store, sidePanel } = installFakeChrome();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm initialApi={SAVED_API} onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'deepseek-reasoner');
    });

    const openInSidebar = findButton(container, 'Open in sidebar');
    expect(openInSidebar).toBeDefined();
    await act(async () => {
      openInSidebar?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    expect(storedDrafts(store)?.api_saved?.modelName).toBe('deepseek-reasoner');
    expect(sidePanel.setOptions).toHaveBeenCalledWith({
      path: 'sidepanel.html?panel=custom-api&draft=api_saved',
      enabled: true,
    });
    expect(sidePanel.open).toHaveBeenCalledWith({ windowId: 42 });
    expect((globalThis as any).chrome.runtime.sendMessage).toHaveBeenCalledWith(
      { type: 'OPEN_CUSTOM_API_SIDEPANEL', target: 'api_saved' },
      expect.any(Function)
    );
  });

  it.each([
    { action: 'save', button: 'Save API' },
    { action: 'cancel', button: 'Cancel' },
  ])('closes the side panel after $action and clears the draft', async ({ action, button }) => {
    const { store, sidePanel } = installFakeChrome();
    const onSave = vi.fn();
    const onCancel = vi.fn();
    window.history.replaceState({}, '', '/sidepanel.html?panel=custom-api&draft=new');
    (globalThis as any).chrome.runtime.sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={onSave} onCancel={onCancel} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o');
      if (action === 'save') typeInto(apiKeyInput, 'sk-save-secret');
    });
    await settle(DRAFT_SETTLE_MS);
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o');

    await act(async () => {
      findButton(container, button)?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    if (action === 'save') {
      expect(onSave).toHaveBeenCalledTimes(1);
      expect(onCancel).not.toHaveBeenCalled();
    } else {
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(onSave).not.toHaveBeenCalled();
    }
    expect(storedDrafts(store)).toBeUndefined();
    expect(sidePanel.close).toHaveBeenCalledWith({ windowId: 42 });
  });

  it('keeps the side panel open with the error and draft intact when validation fails', async () => {
    const { store, sidePanel } = installFakeChrome();
    const onSave = vi.fn();
    window.history.replaceState({}, '', '/sidepanel.html?panel=custom-api&draft=new');
    (globalThis as any).chrome.runtime.sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      callback({ status: 'error', error: 'Invalid API key' });
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={onSave} onCancel={vi.fn()} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o');
      typeInto(apiKeyInput, 'sk-bad-secret');
    });
    await settle(DRAFT_SETTLE_MS);

    await act(async () => {
      findButton(container, 'Save API')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    expect(onSave).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Invalid API key');
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o');
    expect(storedDrafts(store)?.new?.apiKey).toBe('sk-bad-secret');
    expect(sidePanel.close).not.toHaveBeenCalled();
  });

  it('keeps the draft autosaved when the side panel closes manually without saving', async () => {
    const { store, sidePanel } = installFakeChrome();
    window.history.replaceState({}, '', '/sidepanel.html?panel=custom-api&draft=new');

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o-mini');
    });

    // Manual close destroys the panel before the debounce timer fires.
    await act(async () => {
      root!.unmount();
    });
    root = undefined;
    await settle(20);
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o-mini');

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await settle(20);
    expect((container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement).value).toBe('gpt-4o-mini');
    expect(container.textContent).toContain('Restored unsaved draft.');
    expect(sidePanel.close).not.toHaveBeenCalled();
  });

  it('falls back to window.close when the side panel close API is unavailable', async () => {
    const { sidePanel } = installFakeChrome();
    window.history.replaceState({}, '', '/sidepanel.html?panel=custom-api&draft=new');
    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});
    delete (sidePanel as { close?: unknown }).close;

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await act(async () => {
      findButton(container, 'Cancel')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    expect(closeSpy).toHaveBeenCalledTimes(1);
    closeSpy.mockRestore();
  });

  it('hides the Open in sidebar button when the side panel API is unavailable', async () => {
    installFakeChrome();
    delete (globalThis as any).chrome.sidePanel;

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });

    expect(findButton(container, 'Open in sidebar')).toBeUndefined();
  });

  it('does not resurrect a draft cleared by another mounted form for the same target', async () => {
    const { store } = installFakeChrome({
      [STORAGE_KEYS.CUSTOM_API_DRAFT]: {
        new: {
          provider: 'openai',
          modelName: 'gpt-4o',
          apiKey: 'sk-draft-secret',
          baseUrl: '',
          customPrompt: '',
          showAdvanced: false,
          outputModeOverride: null,
          updatedAt: 1,
        },
      },
    });
    const secondContainer = document.createElement('div');
    document.body.appendChild(secondContainer);
    const secondRoot = createRoot(secondContainer);

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
      secondRoot.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await settle(20);
    const modelSelector = 'input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]';
    expect((container.querySelector(modelSelector) as HTMLInputElement).value).toBe('gpt-4o');
    expect((secondContainer.querySelector(modelSelector) as HTMLInputElement).value).toBe('gpt-4o');

    // Cancel in the first form clears the shared draft.
    await act(async () => {
      findButton(container, 'Cancel')?.click();
      await Promise.resolve();
    });
    await settle(20);
    expect(storedDrafts(store)).toBeUndefined();

    // The second form's pagehide and unmount must not write the stale snapshot back.
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    await settle(20);
    expect(storedDrafts(store)).toBeUndefined();

    await act(async () => {
      secondRoot.unmount();
    });
    secondContainer.remove();
    await settle(20);
    expect(storedDrafts(store)).toBeUndefined();

    // A fresh form opens empty instead of restoring the cancelled draft.
    await act(async () => {
      root!.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await settle(20);
    expect((container.querySelector(modelSelector) as HTMLInputElement).value).toBe('');
  });

  it('resumes autosave after an external clear when the user edits again', async () => {
    const { store } = installFakeChrome({
      [STORAGE_KEYS.CUSTOM_API_DRAFT]: {
        new: {
          provider: 'openai',
          modelName: 'gpt-4o',
          apiKey: '',
          baseUrl: '',
          customPrompt: '',
          showAdvanced: false,
          outputModeOverride: null,
          updatedAt: 1,
        },
      },
    });
    const secondContainer = document.createElement('div');
    document.body.appendChild(secondContainer);
    const secondRoot = createRoot(secondContainer);

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
      secondRoot.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await settle(20);

    await act(async () => {
      findButton(container, 'Cancel')?.click();
      await Promise.resolve();
    });
    await settle(20);
    expect(storedDrafts(store)).toBeUndefined();

    const secondModelInput = secondContainer.querySelector(
      'input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]'
    ) as HTMLInputElement;
    await act(async () => {
      typeInto(secondModelInput, 'gpt-4o-mini');
    });
    await settle(DRAFT_SETTLE_MS);
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o-mini');

    await act(async () => {
      secondRoot.unmount();
    });
    secondContainer.remove();
  });

  it('keeps a new-API draft when another form clears a different API target', async () => {
    const { store } = installFakeChrome();
    const secondContainer = document.createElement('div');
    document.body.appendChild(secondContainer);
    const secondRoot = createRoot(secondContainer);

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
      secondRoot.render(<AddApiForm initialApi={SAVED_API} onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    const newModelInput = container.querySelector(
      'input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]'
    ) as HTMLInputElement;
    const editModelInput = secondContainer.querySelector(
      'input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]'
    ) as HTMLInputElement;
    await act(async () => {
      typeInto(newModelInput, 'gpt-4o');
      typeInto(editModelInput, 'deepseek-reasoner');
    });
    await settle(DRAFT_SETTLE_MS);
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o');
    expect(storedDrafts(store)?.api_saved?.modelName).toBe('deepseek-reasoner');

    // Cancelling the edit form removes only its target; the new-API draft stays intact.
    await act(async () => {
      findButton(secondContainer, 'Cancel')?.click();
      await Promise.resolve();
    });
    await settle(20);
    expect(storedDrafts(store)?.api_saved).toBeUndefined();
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o');

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    await settle(20);
    expect(storedDrafts(store)?.new?.modelName).toBe('gpt-4o');

    await act(async () => {
      secondRoot.unmount();
    });
    secondContainer.remove();
  });

  it('keeps the newer edit when a second mounted form restored an older draft', async () => {
    const { store } = installFakeChrome({
      [STORAGE_KEYS.CUSTOM_API_DRAFT]: {
        new: {
          provider: 'openai',
          modelName: 'old-model',
          apiKey: '',
          baseUrl: '',
          customPrompt: '',
          showAdvanced: false,
          outputModeOverride: null,
          updatedAt: 1,
        },
      },
    });
    const secondContainer = document.createElement('div');
    document.body.appendChild(secondContainer);
    const secondRoot = createRoot(secondContainer);
    const modelSelector = 'input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]';

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
      secondRoot.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await settle(20);
    expect((container.querySelector(modelSelector) as HTMLInputElement).value).toBe('old-model');
    expect((secondContainer.querySelector(modelSelector) as HTMLInputElement).value).toBe('old-model');

    // Only the first form is edited; the second form still holds the restored snapshot.
    await act(async () => {
      typeInto(container.querySelector(modelSelector) as HTMLInputElement, 'newer-model');
    });
    await settle(DRAFT_SETTLE_MS);
    expect(storedDrafts(store)?.new?.modelName).toBe('newer-model');

    // Closing the popup flushes both forms; the restored-only form must not overwrite.
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    await settle(20);
    await act(async () => {
      root!.unmount();
      secondRoot.unmount();
    });
    secondContainer.remove();
    await settle(20);
    expect(storedDrafts(store)?.new?.modelName).toBe('newer-model');

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await settle(20);
    expect((container.querySelector(modelSelector) as HTMLInputElement).value).toBe('newer-model');
  });

  it('lets the later edit win when two mounted forms are both edited', async () => {
    const modelSelector = 'input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]';
    const seed = () => ({
      [STORAGE_KEYS.CUSTOM_API_DRAFT]: {
        new: {
          provider: 'openai',
          modelName: 'old-model',
          apiKey: '',
          baseUrl: '',
          customPrompt: '',
          showAdvanced: false,
          outputModeOverride: null,
          updatedAt: 1,
        },
      },
    });
    const mountPair = async () => {
      const secondContainer = document.createElement('div');
      document.body.appendChild(secondContainer);
      const secondRoot = createRoot(secondContainer);
      root = createRoot(container);
      await act(async () => {
        root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
        secondRoot.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
      });
      await settle(20);
      return { secondContainer, secondRoot };
    };
    const unmountPair = async (secondContainer: HTMLDivElement, secondRoot: Root) => {
      await act(async () => {
        root!.unmount();
        secondRoot.unmount();
      });
      secondContainer.remove();
      await settle(20);
    };

    // Order 1: second-mounted form edited first, first-mounted form edited later.
    let fake = installFakeChrome(seed());
    let pair = await mountPair();
    await act(async () => {
      typeInto(pair.secondContainer.querySelector(modelSelector) as HTMLInputElement, 'from-second');
    });
    await settle(10);
    await act(async () => {
      typeInto(container.querySelector(modelSelector) as HTMLInputElement, 'from-first');
    });
    await settle(DRAFT_SETTLE_MS);
    expect(storedDrafts(fake.store)?.new?.modelName).toBe('from-first');
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    await settle(20);
    await unmountPair(pair.secondContainer, pair.secondRoot);
    expect(storedDrafts(fake.store)?.new?.modelName).toBe('from-first');

    // Order 2: first-mounted form edited first, second-mounted form edited later.
    fake = installFakeChrome(seed());
    pair = await mountPair();
    await act(async () => {
      typeInto(container.querySelector(modelSelector) as HTMLInputElement, 'from-first');
    });
    await settle(10);
    await act(async () => {
      typeInto(pair.secondContainer.querySelector(modelSelector) as HTMLInputElement, 'from-second');
    });
    await settle(DRAFT_SETTLE_MS);
    expect(storedDrafts(fake.store)?.new?.modelName).toBe('from-second');
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
    });
    await settle(20);
    await unmountPair(pair.secondContainer, pair.secondRoot);
    expect(storedDrafts(fake.store)?.new?.modelName).toBe('from-second');
  });

  it('hides the Open in sidebar button when the form already runs in the side panel', async () => {
    const { sidePanel } = installFakeChrome();
    window.history.replaceState({}, '', '/sidepanel.html?panel=custom-api&draft=new');

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });

    expect(findButton(container, 'Open in sidebar')).toBeUndefined();
    expect(sidePanel.setOptions).not.toHaveBeenCalled();
  });

  it.each([
    {
      caseName: 'a new API without a model name',
      initialApi: undefined,
      modelName: '',
      apiKey: '',
      expectedError: 'Model name and API key are required.',
    },
    {
      caseName: 'an edit without a model name',
      initialApi: SAVED_API,
      modelName: '   ',
      apiKey: '',
      expectedError: 'Model name is required.',
    },
    {
      caseName: 'a new API without an API key',
      initialApi: undefined,
      modelName: 'gpt-4o',
      apiKey: '',
      expectedError: 'Model name and API key are required.',
    },
  ])('rejects $caseName without sending a validation request', async ({ initialApi, modelName, apiKey, expectedError }) => {
    installFakeChrome();
    const sendMessage = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;
    const onSave = vi.fn();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm initialApi={initialApi} onSave={onSave} onCancel={vi.fn()} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      if (modelName) typeInto(modelInput, modelName);
      if (apiKey) typeInto(apiKeyInput, apiKey);
    });

    await act(async () => {
      findButton(container, initialApi ? 'Save Changes' : 'Save API')?.click();
      await Promise.resolve();
    });
    await settle(20);

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(expectedError);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('rejects an invalid openai-compatible base URL without sending a validation request', async () => {
    installFakeChrome();
    const sendMessage = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await act(async () => {
      selectOption(container.querySelector('select') as HTMLSelectElement, 'openai-compatible');
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const baseUrlInput = container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o');
      typeInto(baseUrlInput, 'not-a-url');
      typeInto(apiKeyInput, 'sk-secret');
    });

    await act(async () => {
      findButton(container, 'Save API')?.click();
      await Promise.resolve();
    });
    await settle(20);

    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Base URL must be an absolute HTTP(S) URL.');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('shows the runtime lastError when the validation message fails', async () => {
    installFakeChrome();
    const onSave = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      (globalThis as any).chrome.runtime.lastError = { message: 'Receiving end does not exist.' };
      callback(undefined);
      (globalThis as any).chrome.runtime.lastError = undefined;
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={onSave} onCancel={vi.fn()} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o');
      typeInto(apiKeyInput, 'sk-secret');
    });

    await act(async () => {
      findButton(container, 'Save API')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Receiving end does not exist.');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('shows a fallback error when the validator returns no response', async () => {
    installFakeChrome();
    const onSave = vi.fn();
    (globalThis as any).chrome.runtime.sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      callback(undefined);
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={onSave} onCancel={vi.fn()} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o');
      typeInto(apiKeyInput, 'sk-secret');
    });

    await act(async () => {
      findButton(container, 'Save API')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('No response from background validator.');
    expect(onSave).not.toHaveBeenCalled();
  });

  it.each([
    { error: 'response_format is not supported', hinted: true },
    { error: 'json_schema rejected by provider', hinted: true },
    { error: 'json_object unavailable', hinted: true },
    { error: 'Structured output disabled', hinted: true },
    { error: 'Invalid API key', hinted: false },
  ])('appends the structured-output hint only for structured-output rejections: $error', async ({ error, hinted }) => {
    installFakeChrome();
    (globalThis as any).chrome.runtime.sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      callback({ status: 'error', error });
    });

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o');
      typeInto(apiKeyInput, 'sk-secret');
    });

    await act(async () => {
      findButton(container, 'Save API')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    const alert = container.querySelector('[role="alert"]')?.textContent ?? '';
    const hint = 'This endpoint rejected structured output; switch Output Constraints to JSON Object or Prompt Only and retry.';
    expect(alert).toContain(error);
    if (hinted) {
      expect(alert).toContain(hint);
    } else {
      expect(alert).not.toContain(hint);
    }
  });

  it('saves trimmed fields with a normalized base URL and detected output mode', async () => {
    installFakeChrome();
    const onSave = vi.fn();
    const sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={onSave} onCancel={vi.fn()} />);
    });
    await act(async () => {
      selectOption(container.querySelector('select') as HTMLSelectElement, 'openai-compatible');
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const baseUrlInput = container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, '  deepseek-chat  ');
      typeInto(baseUrlInput, 'https://api.deepseek.com/v1/chat/completions/');
      typeInto(apiKeyInput, '  sk-key  ');
    });
    await act(async () => {
      findButton(container, '▸ Advanced Options')?.click();
    });
    const promptArea = container.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      typeInto(promptArea, '  Translate tersely.  ');
    });

    await act(async () => {
      findButton(container, 'Save API')?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    const expectedConfig = {
      id: expect.stringMatching(/^api_/),
      provider: 'openai-compatible',
      modelName: 'deepseek-chat',
      apiKey: 'sk-key',
      baseUrl: 'https://api.deepseek.com/v1',
      customPrompt: 'Translate tersely.',
      outputMode: 'json-object',
    };
    expect(sendMessage.mock.calls[0][0]).toMatchObject({
      type: 'VALIDATE_CUSTOM_API',
      payload: { config: expectedConfig },
    });
    expect(onSave).toHaveBeenCalledWith(expectedConfig);
  });

  it('omits outputMode and baseUrl for providers without structured-output selection', async () => {
    installFakeChrome();
    const onSave = vi.fn();
    const sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={onSave} onCancel={vi.fn()} />);
    });
    await act(async () => {
      selectOption(container.querySelector('select') as HTMLSelectElement, 'claude');
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'claude-3-5-sonnet');
      typeInto(apiKeyInput, 'sk-ant');
    });

    await act(async () => {
      findButton(container, 'Save API')?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    const config = (sendMessage.mock.calls[0][0] as any).payload.config;
    expect(config.provider).toBe('claude');
    expect(config).not.toHaveProperty('outputMode');
    expect(config).not.toHaveProperty('baseUrl');
    expect(config).not.toHaveProperty('customPrompt');
  });

  it('keeps the saved API key and omits a blank custom prompt when editing', async () => {
    installFakeChrome();
    const onSave = vi.fn();
    const sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome.runtime.sendMessage = sendMessage;

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm initialApi={SAVED_API} onSave={onSave} onCancel={vi.fn()} />);
    });
    const promptArea = container.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      typeInto(promptArea, '   ');
    });

    await act(async () => {
      findButton(container, 'Save Changes')?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    const config = (sendMessage.mock.calls[0][0] as any).payload.config;
    expect(config).toMatchObject({
      id: 'api_saved',
      provider: 'openai-compatible',
      modelName: 'deepseek-chat',
      apiKey: 'sk-original-secret',
      baseUrl: 'https://api.deepseek.com/v1',
      outputMode: 'json-object',
    });
    expect(config).not.toHaveProperty('customPrompt');
    expect(onSave).toHaveBeenCalledWith(config);
  });

  it('hides Base URL and Output Constraints when switching to a provider without them', async () => {
    installFakeChrome();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    const providerSelect = container.querySelector('select') as HTMLSelectElement;
    expect(container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]')).toBeNull();
    expect(container.textContent).toContain('Output Constraints');

    await act(async () => {
      selectOption(providerSelect, 'openai-compatible');
    });
    expect(container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]')).not.toBeNull();
    expect(container.textContent).toContain('Output Constraints');

    await act(async () => {
      selectOption(providerSelect, 'claude');
    });
    expect(container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]')).toBeNull();
    expect(container.textContent).not.toContain('Output Constraints');
  });

  it('pins an output mode override and resets to the auto-detected mode', async () => {
    installFakeChrome();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    expect(container.textContent).toContain('Auto-detected: JSON Schema');
    expect(findButton(container, 'JSON Schema')?.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      findButton(container, 'Prompt Only')?.click();
    });
    expect(findButton(container, 'Prompt Only')?.getAttribute('aria-pressed')).toBe('true');
    expect(findButton(container, 'JSON Schema')?.getAttribute('aria-pressed')).toBe('false');
    expect(container.textContent).toContain('Manual · reset to auto');

    await act(async () => {
      findButton(container, 'Manual · reset to auto')?.click();
    });
    expect(container.textContent).toContain('Auto-detected: JSON Schema');
    expect(findButton(container, 'JSON Schema')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('truncates the custom prompt at 4000 characters', async () => {
    installFakeChrome();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await act(async () => {
      findButton(container, '▸ Advanced Options')?.click();
    });
    const promptArea = container.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      typeInto(promptArea, 'a'.repeat(4050));
    });

    expect(promptArea.value).toHaveLength(4000);
    expect(container.textContent).toContain('4000/4000');
  });

  it('falls back to window.close when the side panel close API rejects', async () => {
    const { sidePanel } = installFakeChrome();
    window.history.replaceState({}, '', '/sidepanel.html?panel=custom-api&draft=new');
    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    sidePanel.close.mockRejectedValueOnce(new Error('close failed'));

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await act(async () => {
      findButton(container, 'Cancel')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    expect(closeSpy).toHaveBeenCalledTimes(1);
    closeSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('queries the active tab for a window id when opening the sidebar before capture', async () => {
    const { sidePanel } = installFakeChrome();
    const query = vi.fn()
      .mockImplementationOnce((_query: unknown, callback: (tabs: unknown[]) => void) => callback([{}]))
      .mockImplementationOnce((_query: unknown, callback: (tabs: unknown[]) => void) => callback([{ windowId: 77 }]));
    (globalThis as any).chrome.tabs.query = query;

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await act(async () => {
      findButton(container, 'Open in sidebar')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await settle(20);

    expect(query).toHaveBeenCalledTimes(2);
    expect(sidePanel.open).toHaveBeenCalledWith({ windowId: 77 });
  });
});

describe('AddApiForm story context controls', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = undefined;
    }
    container.remove();
    delete (globalThis as any).chrome;
    window.history.replaceState({}, '', '/');
  });

  it('keeps story context off by default and omits the optional fields on save', async () => {
    const onSave = vi.fn();
    const sendMessage = vi.fn((_message: any, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm storyContextFeatureEnabled onSave={onSave} onCancel={vi.fn()} />);
    });

    await act(async () => {
      typeInto(container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement, 'gpt-4o');
      typeInto(container.querySelector('input[type="password"]') as HTMLInputElement, 'sk-test');
    });

    await act(async () => {
      findButton(container, 'Save API')!.click();
      await Promise.resolve();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as CustomApiConfig;
    expect(saved).toMatchObject({ provider: 'openai', modelName: 'gpt-4o', apiKey: 'sk-test' });
    expect(saved.storyContextEnabled).toBeUndefined();
    expect(saved.contextWindow).toBeUndefined();
    expect(saved.storyContextTokenBudget).toBeUndefined();
    expect(saved.maxInputTokens).toBeUndefined();
    expect(saved.maxOutputTokens).toBeUndefined();
  });

  it('saves the opt-in checkbox, context window, and story budget from the advanced section', async () => {
    const onSave = vi.fn();
    const sendMessage = vi.fn((_message: any, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm storyContextFeatureEnabled onSave={onSave} onCancel={vi.fn()} />);
    });

    await act(async () => {
      typeInto(container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement, 'gpt-4o');
      typeInto(container.querySelector('input[type="password"]') as HTMLInputElement, 'sk-test');
    });

    const advancedToggle = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Advanced Options'),
    ) as HTMLButtonElement;
    await act(async () => {
      advancedToggle.click();
    });

    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    await act(async () => {
      checkbox.click();
    });
    expect(checkbox.checked).toBe(true);

    await act(async () => {
      typeInto(container.querySelector('#custom-api-context-window') as HTMLInputElement, '4096');
      typeInto(container.querySelector('#custom-api-story-budget') as HTMLInputElement, '2048');
    });

    await act(async () => {
      findButton(container, 'Save API')!.click();
      await Promise.resolve();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({
      provider: 'openai',
      modelName: 'gpt-4o',
      apiKey: 'sk-test',
      storyContextEnabled: true,
      contextWindow: 4096,
      storyContextTokenBudget: 2048,
    });
  });

  it.each([
    ['context window', '#custom-api-context-window', '1024', 'Context window must be a number between 2048 and 131072.'],
    ['story budget', '#custom-api-story-budget', '100', 'Story context budget must be a number between 512 and 65536.'],
  ])('rejects an out-of-range %s before contacting the provider', async (_label, selector, value, message) => {
    const onSave = vi.fn();
    const sendMessage = vi.fn();
    (globalThis as any).chrome = { runtime: { sendMessage } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm storyContextFeatureEnabled onSave={onSave} onCancel={vi.fn()} />);
    });

    await act(async () => {
      typeInto(container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement, 'gpt-4o');
      typeInto(container.querySelector('input[type="password"]') as HTMLInputElement, 'sk-test');
    });
    const advancedToggle = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Advanced Options'),
    ) as HTMLButtonElement;
    await act(async () => {
      advancedToggle.click();
    });
    await act(async () => {
      typeInto(container.querySelector(selector) as HTMLInputElement, value);
    });
    await act(async () => {
      findButton(container, 'Save API')!.click();
      await Promise.resolve();
    });

    expect(onSave).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(message);
  });

  it('prefills saved story context settings when editing an API', async () => {
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };
    const initialApi: CustomApiConfig = {
      id: 'api_saved',
      provider: 'openai',
      modelName: 'gpt-4o',
      apiKey: 'sk-saved',
      storyContextEnabled: true,
      contextWindow: 16384,
      storyContextTokenBudget: 4096,
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm storyContextFeatureEnabled initialApi={initialApi} onSave={vi.fn()} onCancel={vi.fn()} />);
    });

    expect((container.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(true);
    expect((container.querySelector('#custom-api-context-window') as HTMLInputElement).value).toBe('16384');
    expect((container.querySelector('#custom-api-story-budget') as HTMLInputElement).value).toBe('4096');
  });

  it('keeps the context window visible and hides story-context controls when the feature toggle is off', async () => {
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm storyContextFeatureEnabled={false} onSave={vi.fn()} onCancel={vi.fn()} />);
    });

    const advancedToggle = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Advanced Options'),
    ) as HTMLButtonElement;
    await act(async () => {
      advancedToggle.click();
    });

    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
    expect(container.querySelector('#custom-api-context-window')).not.toBeNull();
    expect(container.querySelector('#custom-api-story-budget')).toBeNull();
  });

  it('preserves saved story context settings when saving while the feature toggle is off', async () => {
    const onSave = vi.fn();
    const sendMessage = vi.fn((_message: any, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };
    const initialApi: CustomApiConfig = {
      id: 'api_saved',
      provider: 'openai',
      modelName: 'gpt-4o',
      apiKey: 'sk-saved',
      storyContextEnabled: true,
      contextWindow: 16384,
      storyContextTokenBudget: 4096,
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <AddApiForm
          initialApi={initialApi}
          storyContextFeatureEnabled={false}
          onSave={onSave}
          onCancel={vi.fn()}
        />,
      );
    });

    await act(async () => {
      typeInto(container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement, 'gpt-4o-mini');
    });
    await act(async () => {
      findButton(container, 'Save Changes')!.click();
      await Promise.resolve();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({
      id: 'api_saved',
      modelName: 'gpt-4o-mini',
      storyContextEnabled: true,
      contextWindow: 16384,
      storyContextTokenBudget: 4096,
    });
  });
});

describe('AddApiForm token limit controls', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = undefined;
    }
    container.remove();
    delete (globalThis as any).chrome;
    window.history.replaceState({}, '', '/');
  });

  it('shows max input and max output inputs in advanced options even when story context is off', async () => {
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm storyContextFeatureEnabled={false} onSave={vi.fn()} onCancel={vi.fn()} />);
    });

    const advancedToggle = findButton(container, '▸ Advanced Options');
    await act(async () => {
      advancedToggle?.click();
    });

    const maxInputInput = container.querySelector('#custom-api-max-input-tokens') as HTMLInputElement;
    const maxOutputInput = container.querySelector('#custom-api-max-output-tokens') as HTMLInputElement;
    expect(maxInputInput).not.toBeNull();
    expect(maxOutputInput).not.toBeNull();
    expect(maxInputInput.placeholder).toBe('4000');
    expect(maxOutputInput.placeholder).toBe('4096');
    expect(container.textContent).toContain('Max input tokens');
    expect(container.textContent).toContain('Max output tokens');
    expect(container.querySelector('#custom-api-context-window')).not.toBeNull();
    expect(container.querySelector('#custom-api-story-budget')).toBeNull();
  });

  it('derives placeholders from the context window and the other explicit budget', async () => {
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm storyContextFeatureEnabled onSave={vi.fn()} onCancel={vi.fn()} />);
    });

    const advancedToggle = findButton(container, '▸ Advanced Options');
    await act(async () => {
      advancedToggle?.click();
    });

    await act(async () => {
      typeInto(container.querySelector('#custom-api-context-window') as HTMLInputElement, '4096');
    });
    expect((container.querySelector('#custom-api-max-input-tokens') as HTMLInputElement).placeholder).toBe('2032');
    expect((container.querySelector('#custom-api-max-output-tokens') as HTMLInputElement).placeholder).toBe('2048');

    await act(async () => {
      typeInto(container.querySelector('#custom-api-context-window') as HTMLInputElement, '');
      typeInto(container.querySelector('#custom-api-max-output-tokens') as HTMLInputElement, '5000');
    });
    expect((container.querySelector('#custom-api-max-input-tokens') as HTMLInputElement).placeholder).toBe('3176');
  });

  it('saves explicit max input and max output tokens as numbers', async () => {
    const onSave = vi.fn();
    const sendMessage = vi.fn((_message: any, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={onSave} onCancel={vi.fn()} />);
    });

    await act(async () => {
      typeInto(container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement, 'gpt-4o');
      typeInto(container.querySelector('input[type="password"]') as HTMLInputElement, 'sk-test');
    });
    const advancedToggle = findButton(container, '▸ Advanced Options');
    await act(async () => {
      advancedToggle?.click();
    });
    await act(async () => {
      typeInto(container.querySelector('#custom-api-max-input-tokens') as HTMLInputElement, '2048');
      typeInto(container.querySelector('#custom-api-max-output-tokens') as HTMLInputElement, '1024');
    });

    await act(async () => {
      findButton(container, 'Save API')!.click();
      await Promise.resolve();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({
      provider: 'openai',
      modelName: 'gpt-4o',
      apiKey: 'sk-test',
      maxInputTokens: 2048,
      maxOutputTokens: 1024,
    });
  });

  it.each([
    ['max input tokens', '#custom-api-max-input-tokens', '100', 'Max input tokens must be a number between 512 and 131072.'],
    ['max output tokens', '#custom-api-max-output-tokens', '10', 'Max output tokens must be a number between 64 and 65536.'],
  ])('rejects an out-of-range %s before contacting the provider', async (_label, selector, value, message) => {
    const onSave = vi.fn();
    const sendMessage = vi.fn();
    (globalThis as any).chrome = { runtime: { sendMessage } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={onSave} onCancel={vi.fn()} />);
    });

    await act(async () => {
      typeInto(container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement, 'gpt-4o');
      typeInto(container.querySelector('input[type="password"]') as HTMLInputElement, 'sk-test');
    });
    const advancedToggle = findButton(container, '▸ Advanced Options');
    await act(async () => {
      advancedToggle?.click();
    });
    await act(async () => {
      typeInto(container.querySelector(selector) as HTMLInputElement, value);
    });
    await act(async () => {
      findButton(container, 'Save API')!.click();
      await Promise.resolve();
    });

    expect(onSave).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(message);
  });

  it('prefills saved token limits when editing and omits them when cleared', async () => {
    const onSave = vi.fn();
    const sendMessage = vi.fn((_message: any, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };
    const initialApi: CustomApiConfig = {
      id: 'api_saved',
      provider: 'openai',
      modelName: 'gpt-4o',
      apiKey: 'sk-saved',
      maxInputTokens: 2048,
      maxOutputTokens: 1024,
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm initialApi={initialApi} onSave={onSave} onCancel={vi.fn()} />);
    });

    const maxInputInput = container.querySelector('#custom-api-max-input-tokens') as HTMLInputElement;
    const maxOutputInput = container.querySelector('#custom-api-max-output-tokens') as HTMLInputElement;
    expect(maxInputInput.value).toBe('2048');
    expect(maxOutputInput.value).toBe('1024');

    await act(async () => {
      typeInto(maxInputInput, '');
      typeInto(maxOutputInput, '');
    });
    await act(async () => {
      findButton(container, 'Save Changes')!.click();
      await Promise.resolve();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0][0] as CustomApiConfig;
    expect(saved).toMatchObject({ id: 'api_saved', modelName: 'gpt-4o' });
    expect(saved.maxInputTokens).toBeUndefined();
    expect(saved.maxOutputTokens).toBeUndefined();
  });

  it('edits and validates the context window while the feature toggle is off', async () => {
    const onSave = vi.fn();
    const sendMessage = vi.fn((_message: any, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };
    const initialApi: CustomApiConfig = {
      id: 'api_saved',
      provider: 'openai',
      modelName: 'gpt-4o',
      apiKey: 'sk-saved',
      storyContextEnabled: true,
      contextWindow: 16384,
      storyContextTokenBudget: 4096,
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <AddApiForm
          initialApi={initialApi}
          storyContextFeatureEnabled={false}
          onSave={onSave}
          onCancel={vi.fn()}
        />,
      );
    });

    const contextWindowInput = container.querySelector('#custom-api-context-window') as HTMLInputElement;
    expect(contextWindowInput).not.toBeNull();
    expect(contextWindowInput.value).toBe('16384');
    expect(container.querySelector('#custom-api-story-budget')).toBeNull();
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();

    await act(async () => {
      typeInto(contextWindowInput, '1024');
    });
    await act(async () => {
      findButton(container, 'Save Changes')!.click();
      await Promise.resolve();
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Context window must be a number between 2048 and 131072.',
    );

    await act(async () => {
      typeInto(contextWindowInput, '32768');
    });
    expect((container.querySelector('#custom-api-max-input-tokens') as HTMLInputElement).placeholder).toBe('28656');
    expect((container.querySelector('#custom-api-max-output-tokens') as HTMLInputElement).placeholder).toBe('4096');
    await act(async () => {
      findButton(container, 'Save Changes')!.click();
      await Promise.resolve();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({
      id: 'api_saved',
      modelName: 'gpt-4o',
      contextWindow: 32768,
      storyContextEnabled: true,
      storyContextTokenBudget: 4096,
    });
  });
});
