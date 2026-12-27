// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PopupApp } from './index';
import { DEFAULT_POPUP_STATE, type CustomApiConfig, type PopupState } from '../shared/types';
import { STORAGE_KEYS } from '../shared/constants';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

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
 * Installs an in-memory `chrome.storage.local` fake and the extension APIs the popup calls.
 *
 * @param popupState - State returned by the background `GET_POPUP_STATE` handler.
 * @param initialStorage - Optional persisted entries to seed the fake store with.
 * @returns The backing map and mocked extension APIs.
 */
function installFakeChrome(popupState: PopupState, initialStorage: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initialStorage));
  const local = {
    get: vi.fn((keys?: string | string[] | null, callback?: (data: Record<string, unknown>) => void) => {
      let result: Record<string, unknown> = {};
      if (keys == null) {
        result = Object.fromEntries(store);
      } else {
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          if (store.has(key)) result[key] = structuredClone(store.get(key));
        }
      }
      if (callback) {
        callback(result);
        return undefined;
      }
      return Promise.resolve(result);
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, structuredClone(value));
      }
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) store.delete(key);
    }),
  };
  const sendMessage = vi.fn((message: any, callback?: (response: any) => void) => {
    if (message?.type === 'GET_POPUP_STATE') {
      callback?.(popupState);
      return;
    }
    if (message?.type === 'GET_ACTIVE_DOWNLOADS') {
      callback?.({ status: 'success', downloads: {} });
      return;
    }
    if (message?.type === 'GET_MODEL_STATUSES') {
      callback?.({ status: 'success', statuses: {}, downloads: {} });
      return;
    }
    callback?.({ status: 'success' });
  });
  (globalThis as any).chrome = {
    runtime: {
      lastError: undefined,
      sendMessage,
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    tabs: {
      query: vi.fn((_query: unknown, callback?: (tabs: unknown[]) => void) => callback?.([])),
      create: vi.fn(),
    },
    storage: {
      local,
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  };
  return { store, local, sendMessage };
}

/**
 * Renders the popup app and waits for the async state/draft load to settle.
 *
 * @param container - Root element that hosts the popup.
 * @returns The mounted React root.
 */
async function renderPopup(container: HTMLDivElement): Promise<Root> {
  const root = createRoot(container);
  await act(async () => {
    root.render(<PopupApp />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  return root;
}

describe('PopupApp Custom API draft reopen', () => {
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
    document.documentElement.style.cssText = '';
    document.body.style.cssText = '';
  });

  it('reopens Settings -> Advanced -> Custom API form with the stored draft', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      {
        [STORAGE_KEYS.WEBGPU_SUPPORTED]: true,
        [STORAGE_KEYS.CUSTOM_API_DRAFT]: {
          new: {
            provider: 'openai-compatible',
            modelName: 'deepseek-chat',
            apiKey: 'sk-draft-secret',
            baseUrl: 'https://api.deepseek.com/v1',
            customPrompt: '',
            showAdvanced: false,
            outputModeOverride: null,
            updatedAt: 1,
          },
        },
      }
    );

    root = await renderPopup(container);

    expect((container.querySelector('#settings-panel-advanced') as HTMLElement | null)?.hidden).toBe(false);
    expect(container.textContent).toContain('Manage Custom APIs');
    expect(
      (container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement | null)?.value
    ).toBe('deepseek-chat');
    expect(
      (container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]') as HTMLInputElement | null)?.value
    ).toBe('https://api.deepseek.com/v1');
    expect((container.querySelector('input[type="password"]') as HTMLInputElement | null)?.value).toBe('sk-draft-secret');
  });

  it('opens the edit form directly from the Open in tab deep link', async () => {
    window.history.replaceState({}, '', '/?panel=custom-api&draft=api_saved');
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [SAVED_API] },
      {
        [STORAGE_KEYS.WEBGPU_SUPPORTED]: true,
        [STORAGE_KEYS.CUSTOM_API_DRAFT]: {
          api_saved: {
            provider: 'openai-compatible',
            modelName: 'deepseek-reasoner',
            apiKey: '',
            baseUrl: 'https://api.deepseek.com/v1',
            customPrompt: 'Translate into terse manga dialogue.',
            showAdvanced: true,
            outputModeOverride: 'json-object',
            updatedAt: 1,
          },
        },
      }
    );

    root = await renderPopup(container);

    expect((container.querySelector('#settings-panel-advanced') as HTMLElement | null)?.hidden).toBe(false);
    expect(
      (container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement | null)?.value
    ).toBe('deepseek-reasoner');
    // The saved key never reaches the DOM; the draft had no replacement key.
    expect((container.querySelector('input[type="password"]') as HTMLInputElement | null)?.value).toBe('');
    // Already in a tab, so the escape hatch is hidden and the column is widened.
    expect(
      Array.from(container.querySelectorAll('button')).some((button) => button.textContent?.trim() === 'Open in tab ↗')
    ).toBe(false);
    expect(document.documentElement.style.maxWidth).toBe('none');
  });

  it('stays on Home when no valid draft exists', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      {
        [STORAGE_KEYS.WEBGPU_SUPPORTED]: true,
        [STORAGE_KEYS.CUSTOM_API_DRAFT]: {
          api_deleted: {
            provider: 'openai',
            modelName: 'gpt-4o',
            apiKey: 'sk-deleted',
            baseUrl: '',
            customPrompt: '',
            showAdvanced: false,
            outputModeOverride: null,
            updatedAt: 1,
          },
        },
      }
    );

    root = await renderPopup(container);

    expect(container.textContent).toContain('Crop & Translate Area');
    expect(container.textContent).not.toContain('Manage Custom APIs');
    expect(container.querySelector('#settings-panel-advanced')).toBeNull();
  });
});
