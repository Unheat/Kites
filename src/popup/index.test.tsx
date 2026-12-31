// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { completePopupState, PopupApp } from './index';
import { DEFAULT_POPUP_STATE, type CustomApiConfig, type PopupState } from '../shared/types';
import { STORAGE_KEYS } from '../shared/constants';
import { applyUiLanguageSetting } from '../shared/i18n';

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

interface FakeChromeOptions {
  /** Emit `chrome.storage.onChanged` events for local writes, as Chrome does. */
  echoStorageChanges?: boolean;
  /** Hold local writes until `releaseWrites()` is called. */
  deferWrites?: boolean;
}

type FakeStorageChange = { oldValue?: unknown; newValue?: unknown };
type FakeStorageListener = (changes: Record<string, FakeStorageChange>, areaName: string) => void;

/**
 * Installs an in-memory `chrome.storage.local` fake and the extension APIs the popup calls.
 *
 * @param popupState - State returned by the background `GET_POPUP_STATE` handler.
 * @param initialStorage - Optional persisted entries to seed the fake store with.
 * @param options - Storage echo and write-gating controls for drag tests.
 * @returns The backing map and mocked extension APIs.
 */
function installFakeChrome(
  popupState: PopupState,
  initialStorage: Record<string, unknown> = {},
  options: FakeChromeOptions = {}
) {
  const store = new Map<string, unknown>(Object.entries(initialStorage));
  const storageListeners = new Set<FakeStorageListener>();
  const pendingWrites: Array<() => void> = [];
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
      const applyWrite = () => {
        const changes: Record<string, FakeStorageChange> = {};
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: structuredClone(store.get(key)), newValue: structuredClone(value) };
          store.set(key, structuredClone(value));
        }
        if (options.echoStorageChanges) {
          for (const listener of storageListeners) listener(changes, 'local');
        }
      };
      if (options.deferWrites) {
        await new Promise<void>((resolve) => {
          pendingWrites.push(() => {
            applyWrite();
            resolve();
          });
        });
        return;
      }
      applyWrite();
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
  const messageListeners = new Set<(message: unknown) => void>();
  const onMessage = {
    addListener: vi.fn((listener: (message: unknown) => void) => {
      messageListeners.add(listener);
    }),
    removeListener: vi.fn((listener: (message: unknown) => void) => {
      messageListeners.delete(listener);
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
      sendMessage,
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
      onMessage,
    },
    tabs: {
      query: vi.fn((_query: unknown, callback?: (tabs: unknown[]) => void) =>
        callback?.([{ windowId: 42 }])
      ),
      create: vi.fn(),
    },
    sidePanel,
    storage: {
      local,
      onChanged: {
        addListener: vi.fn((listener: FakeStorageListener) => {
          storageListeners.add(listener);
        }),
        removeListener: vi.fn((listener: FakeStorageListener) => {
          storageListeners.delete(listener);
        }),
      },
    },
  };
  const emitMessage = (message: unknown) => {
    for (const listener of messageListeners) listener(message);
  };
  const releaseWrites = () => {
    const pending = pendingWrites.splice(0);
    for (const release of pending) release();
  };
  const emitStorageChange = (changes: Record<string, FakeStorageChange>, areaName = 'local') => {
    for (const listener of storageListeners) listener(changes, areaName);
  };
  return { store, local, sendMessage, sidePanel, emitMessage, pendingWrites, releaseWrites, emitStorageChange };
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
    container.id = 'root';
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

  it('opens the edit form directly from the side panel deep link', async () => {
    window.history.replaceState({}, '', '/sidepanel.html?panel=custom-api&draft=api_saved');
    const { sidePanel } = installFakeChrome(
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
    // Already in the side panel, so the escape hatch is hidden and the column is widened.
    expect(
      Array.from(container.querySelectorAll('button')).some((button) => button.textContent?.trim() === 'Open in sidebar')
    ).toBe(false);
    expect(document.documentElement.style.maxWidth).toBe('none');
    expect(container.style.maxWidth).toBe('480px');
    expect(sidePanel.setOptions).not.toHaveBeenCalled();
  });

  it('opens the Custom API form in an already-open side panel when the popup sends the sidebar message', async () => {
    window.history.replaceState({}, '', '/sidepanel.html');
    const { emitMessage } = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [SAVED_API] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );

    root = await renderPopup(container);
    expect(container.textContent).toContain('Crop & Translate Area');

    await act(async () => {
      emitMessage({ type: 'OPEN_CUSTOM_API_SIDEPANEL', target: 'api_saved' });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect((container.querySelector('#settings-panel-advanced') as HTMLElement | null)?.hidden).toBe(false);
    expect(
      (container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement | null)?.value
    ).toBe('deepseek-chat');
  });

  it.each([
    { action: 'cancel', button: 'Cancel' },
    { action: 'save', button: 'Save API' },
  ])('does not reopen a stale draft after $action in the side panel', async ({ action, button }) => {
    window.history.replaceState({}, '', '/sidepanel.html?panel=custom-api&draft=new');
    const { store, sidePanel } = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      {
        [STORAGE_KEYS.WEBGPU_SUPPORTED]: true,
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
      }
    );

    root = await renderPopup(container);
    expect(
      (container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement | null)?.value
    ).toBe('gpt-4o');

    await act(async () => {
      Array.from(container.querySelectorAll('button'))
        .find((candidate) => candidate.textContent?.trim() === button)
        ?.click();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(store.has(STORAGE_KEYS.CUSTOM_API_DRAFT)).toBe(false);
    if (action === 'save') {
      expect((store.get(STORAGE_KEYS.POPUP_STATE) as PopupState | undefined)?.customApis).toHaveLength(1);
    }
    expect(sidePanel.close).toHaveBeenCalledWith({ windowId: 42 });

    await act(async () => {
      root!.unmount();
    });
    root = undefined;
    window.history.replaceState({}, '', '/');
    root = await renderPopup(container);
    expect(container.textContent).toContain('Crop & Translate Area');
    expect(container.textContent).not.toContain('Manage Custom APIs');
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

  it('persists an Engines-pane Custom API save before closing the side panel', async () => {
    window.history.replaceState({}, '', '/sidepanel.html');
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    const events: string[] = [];
    const originalSet = fake.local.set.getMockImplementation()!;
    fake.local.set.mockImplementation(async (items: Record<string, unknown>) => {
      events.push('set:start');
      await new Promise((resolve) => setTimeout(resolve, 30));
      await originalSet(items);
      events.push('set:done');
    });
    fake.sidePanel.close.mockImplementation(async () => {
      events.push('close');
    });

    root = await renderPopup(container);
    await act(async () => {
      (container.querySelector('button[title="Settings"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      (container.querySelector('button[aria-label="Translation engine"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await act(async () => {
      Array.from(container.querySelectorAll('button'))
        .find((button) => button.textContent?.includes('Add Custom API Key'))
        ?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const modelInput = container.querySelector(
      'input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]'
    ) as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    expect(modelInput).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(modelInput, 'gpt-4o');
      modelInput.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(apiKeyInput, 'sk-engines-secret');
      apiKeyInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      Array.from(container.querySelectorAll('button'))
        .find((button) => button.textContent?.trim() === 'Save API')
        ?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(events).toEqual(['set:start', 'set:done', 'close']);
    expect((fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState | undefined)?.customApis).toHaveLength(1);
    expect(fake.store.has(STORAGE_KEYS.CUSTOM_API_DRAFT)).toBe(false);
  });

  it('shows the current domain pill and toggles disabling and re-enabling the site', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, disabledDomains: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    (chrome.tabs.query as any).mockImplementation((_query: unknown, callback?: (tabs: unknown[]) => void) =>
      callback?.([{ windowId: 42, url: 'https://MangaDex.org/chapter/1' }])
    );

    root = await renderPopup(container);
    expect(container.textContent).toContain('mangadex.org');
    expect(container.textContent).toContain('Disable on site');

    const disableButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Disable on site'
    )!;
    await act(async () => {
      disableButton.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect((fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState).disabledDomains).toEqual(['mangadex.org']);
    expect(container.textContent).toContain('PAUSED');
    expect(container.textContent).toContain('Disabled · Enable');
    const main = container.querySelector('.flex-1.flex.flex-col.transition-opacity')!;
    expect(main.className).toContain('opacity-40');

    const enableButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Disabled · Enable'
    )!;
    await act(async () => {
      enableButton.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect((fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState).disabledDomains).toEqual([]);
    expect(container.textContent).not.toContain('PAUSED');
    expect(container.textContent).toContain('Disable on site');
  });

  it('re-enables a host disabled by a wildcard pattern without dropping other domains', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, disabledDomains: ['*.mangadex.org', 'bato.to'] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    (chrome.tabs.query as any).mockImplementation((_query: unknown, callback?: (tabs: unknown[]) => void) =>
      callback?.([{ windowId: 42, url: 'https://www.mangadex.org/chapter/1' }])
    );

    root = await renderPopup(container);
    expect(container.textContent).toContain('PAUSED');
    const enableButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Disabled · Enable'
    )!;
    await act(async () => {
      enableButton.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect((fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState).disabledDomains).toEqual(['bato.to']);
    expect(container.textContent).not.toContain('PAUSED');
    expect(container.textContent).toContain('Disable on site');
  });

  it('shows the OFF badge and dims content when the extension is disabled', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, isExtensionEnabled: false },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );

    root = await renderPopup(container);
    expect(container.textContent).toContain('OFF');
    const main = container.querySelector('.flex-1.flex.flex-col.transition-opacity')!;
    expect(main.className).toContain('opacity-40');

    const powerButton = container.querySelector<HTMLButtonElement>('button[title="Enable Kites"]')!;
    await act(async () => {
      powerButton.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect((fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState).isExtensionEnabled).toBe(true);
    expect(container.textContent).not.toContain('OFF');
    expect(container.querySelector('button[title="Disable Kites"]')).not.toBeNull();
  });

  it('toggles dark mode classes on html and body', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, isDark: true },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );

    root = await renderPopup(container);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.body.classList.contains('dark')).toBe(true);

    const lightButton = container.querySelector<HTMLButtonElement>('button[title="Switch to Light Mode"]')!;
    await act(async () => {
      lightButton.click();
    });

    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.body.classList.contains('dark')).toBe(false);
    expect(container.querySelector('button[title="Switch to Dark Mode"]')).not.toBeNull();
  });

  it('sends START_AREA_SELECTION and closes the popup from Crop & Translate Area', async () => {
    installFakeChrome(DEFAULT_POPUP_STATE, { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true });
    (chrome.tabs.query as any).mockImplementation((_query: unknown, callback?: (tabs: unknown[]) => void) => {
      const tabs = [{ id: 55, windowId: 42, url: 'https://mangadex.org/chapter/1' }];
      callback?.(tabs);
      return Promise.resolve(tabs);
    });
    const sendMessage = vi.fn(async () => undefined);
    (chrome.tabs as any).sendMessage = sendMessage;
    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});

    root = await renderPopup(container);
    const cropButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Crop & Translate Area')
    )!;
    await act(async () => {
      cropButton.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(sendMessage).toHaveBeenCalledWith(55, { type: 'START_AREA_SELECTION' });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    closeSpy.mockRestore();
  });

  it('opens the edit studio in a new tab', async () => {
    installFakeChrome(DEFAULT_POPUP_STATE, { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true });

    root = await renderPopup(container);
    const studioButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Open Edit Studio')
    )!;
    await act(async () => {
      studioButton.click();
    });

    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'chrome-extension://test/index.html' });
  });

  it('navigates between Home, Batch, and Settings tabs', async () => {
    installFakeChrome(DEFAULT_POPUP_STATE, { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true });

    root = await renderPopup(container);
    expect(container.textContent).toContain('Crop & Translate Area');

    await act(async () => {
      Array.from(container.querySelectorAll('button'))
        .find((button) => button.getAttribute('title') === 'Chapter Page Scanner & Batch Translate')!
        .click();
    });
    expect(container.textContent).toContain('Current Page');

    await act(async () => {
      (container.querySelector('button[title="Settings"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[role="tablist"][aria-label="Settings sections"]')).not.toBeNull();

    await act(async () => {
      (container.querySelector('button[title="Home"]') as HTMLButtonElement).click();
    });
    expect(container.textContent).toContain('Crop & Translate Area');
  });

  it.each([
    {
      caseName: 'lastError',
      respond: (callback: (state: any) => void) => {
        (chrome.runtime as any).lastError = { message: 'state unavailable' };
        callback(undefined);
        (chrome.runtime as any).lastError = undefined;
      },
    },
    {
      caseName: 'a non-object response',
      respond: (callback: (state: any) => void) => callback('not-an-object'),
    },
  ])('falls back to defaults when GET_POPUP_STATE returns $caseName', async ({ respond }) => {
    const fake = installFakeChrome(DEFAULT_POPUP_STATE, { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true });
    const original = fake.sendMessage.getMockImplementation()!;
    fake.sendMessage.mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message?.type === 'GET_POPUP_STATE') {
        respond(callback!);
        return;
      }
      return original(message, callback);
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root = await renderPopup(container);
    expect(container.textContent).toContain('Crop & Translate Area');
    expect(container.textContent).not.toContain('OFF');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    warnSpy.mockRestore();
  });

  it('uses the cached WEBGPU_SUPPORTED value without probing', async () => {
    const fake = installFakeChrome(DEFAULT_POPUP_STATE, { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true });

    root = await renderPopup(container);
    await act(async () => {
      (container.querySelector('button[title="Settings"]') as HTMLButtonElement).click();
    });

    expect(container.textContent).toContain('Supported✓');
    expect(fake.sendMessage.mock.calls.some(([message]) => message?.type === 'CHECK_WEBGPU_SUPPORT')).toBe(false);
  });

  it('sets webgpuSupported false in RAM when the WebGPU probe fails', async () => {
    const fake = installFakeChrome(DEFAULT_POPUP_STATE);
    const original = fake.sendMessage.getMockImplementation()!;
    fake.sendMessage.mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message?.type === 'CHECK_WEBGPU_SUPPORT') {
        callback?.({ status: 'error', error: 'no gpu' });
        return;
      }
      return original(message, callback);
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    root = await renderPopup(container);
    await act(async () => {
      (container.querySelector('button[title="Settings"]') as HTMLButtonElement).click();
    });

    expect(container.textContent).toContain('Unsupported✗');
    expect(fake.store.has(STORAGE_KEYS.POPUP_STATE)).toBe(false);
    warnSpy.mockRestore();
  });

  it('sets webgpuSupported false in RAM when the WebGPU probe times out', async () => {
    vi.useFakeTimers();
    try {
      const fake = installFakeChrome(DEFAULT_POPUP_STATE);
      const original = fake.sendMessage.getMockImplementation()!;
      let probeCallback: ((response: any) => void) | undefined;
      fake.sendMessage.mockImplementation((message: any, callback?: (response: any) => void) => {
        if (message?.type === 'CHECK_WEBGPU_SUPPORT') {
          probeCallback = callback;
          return;
        }
        return original(message, callback);
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      root = createRoot(container);
      await act(async () => {
        root!.render(<PopupApp />);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30);
      });
      expect(container.textContent).toContain('Crop & Translate Area');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      await act(async () => {
        probeCallback?.({ status: 'success', supported: true });
      });
      await act(async () => {
        (container.querySelector('button[title="Settings"]') as HTMLButtonElement).click();
      });

      expect(container.textContent).toContain('Unsupported✗');
      expect(fake.store.has(STORAGE_KEYS.POPUP_STATE)).toBe(false);
      warnSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('updates state when chrome.storage.onChanged reports a new popup state', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, isDark: true },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    let storageListener: ((changes: any, areaName: string) => void) | undefined;
    (chrome.storage.onChanged.addListener as any).mockImplementation((listener: any) => {
      storageListener = listener;
    });

    root = await renderPopup(container);
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    await act(async () => {
      storageListener?.(
        { [STORAGE_KEYS.POPUP_STATE]: { newValue: { ...DEFAULT_POPUP_STATE, isDark: false } } },
        'local'
      );
    });

    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.body.classList.contains('dark')).toBe(false);
  });

  it.each([
    { caseName: 'a whitespace target', target: '   ' },
    { caseName: 'a non-string target', target: 123 },
  ])('ignores side-panel messages with $caseName', async ({ target }) => {
    window.history.replaceState({}, '', '/sidepanel.html');
    const { emitMessage } = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [SAVED_API] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );

    root = await renderPopup(container);
    expect(container.textContent).toContain('Crop & Translate Area');

    await act(async () => {
      emitMessage({ type: 'OPEN_CUSTOM_API_SIDEPANEL', target });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain('Crop & Translate Area');
    expect(container.querySelector('#settings-panel-advanced')).toBeNull();
  });

  it('goes Home when the explicit side-panel deep link targets an unknown API', async () => {
    window.history.replaceState({}, '', '/sidepanel.html?panel=custom-api&draft=api_missing');
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [SAVED_API] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );

    root = await renderPopup(container);

    expect(container.textContent).toContain('Crop & Translate Area');
    expect(container.querySelector('#settings-panel-advanced')).toBeNull();
  });

  it('persists webgpuSupported false as null when updating state', async () => {
    const fake = installFakeChrome({ ...DEFAULT_POPUP_STATE, webgpuSupported: false });
    const original = fake.sendMessage.getMockImplementation()!;
    fake.sendMessage.mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message?.type === 'CHECK_WEBGPU_SUPPORT') {
        callback?.({ status: 'success', supported: false });
        return;
      }
      return original(message, callback);
    });

    root = await renderPopup(container);
    const powerButton = container.querySelector<HTMLButtonElement>('button[title="Disable Kites"]')!;
    await act(async () => {
      powerButton.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const persisted = fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState;
    expect(persisted.webgpuSupported).toBeNull();
    expect(persisted.isExtensionEnabled).toBe(false);
  });

  it('serializes rapid state writes so the last persisted state includes both updates', async () => {
    const fake = installFakeChrome(DEFAULT_POPUP_STATE, { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true });
    const events: string[] = [];
    let writeIndex = 0;
    let inFlight = 0;
    const originalSet = fake.local.set.getMockImplementation()!;
    fake.local.set.mockImplementation(async (items: Record<string, unknown>) => {
      const id = ++writeIndex;
      inFlight += 1;
      events.push(`start:${id}:${inFlight}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await originalSet(items);
      inFlight -= 1;
      events.push(`done:${id}:${inFlight}`);
    });

    root = await renderPopup(container);
    const powerButton = container.querySelector<HTMLButtonElement>('button[title="Disable Kites"]')!;
    const lightButton = container.querySelector<HTMLButtonElement>('button[title="Switch to Light Mode"]')!;
    await act(async () => {
      powerButton.click();
      lightButton.click();
      await new Promise((resolve) => setTimeout(resolve, 80));
    });

    expect(events).toEqual(['start:1:1', 'done:1:0', 'start:2:1', 'done:2:0']);
    const persisted = fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState;
    expect(persisted.isExtensionEnabled).toBe(false);
    expect(persisted.isDark).toBe(false);
  });

  it('preserves an external storage change made while local writes are queued', async () => {
    const fake = installFakeChrome(
      DEFAULT_POPUP_STATE,
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true },
      { echoStorageChanges: true, deferWrites: true }
    );

    root = await renderPopup(container);
    const powerButton = container.querySelector<HTMLButtonElement>('button[title="Disable Kites"]')!;
    const lightButton = container.querySelector<HTMLButtonElement>('button[title="Switch to Light Mode"]')!;
    const externalState: PopupState = { ...DEFAULT_POPUP_STATE, activeEngineId: 'api_external' };
    await act(async () => {
      powerButton.click();
      lightButton.click();
      fake.store.set(STORAGE_KEYS.POPUP_STATE, structuredClone(externalState));
      fake.emitStorageChange({
        [STORAGE_KEYS.POPUP_STATE]: { newValue: structuredClone(externalState) },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.pendingWrites).toHaveLength(1);

    for (let round = 0; round < 5 && fake.pendingWrites.length > 0; round += 1) {
      await act(async () => {
        fake.releaseWrites();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }

    const persisted = fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState;
    expect(persisted.activeEngineId).toBe('api_external');
    expect(persisted.isDark).toBe(false);
    expect(persisted.isExtensionEnabled).toBe(false);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(container.textContent).toContain('OFF');
  });

  it('merges an external change that arrives while a queued write is in flight', async () => {
    const fake = installFakeChrome(
      DEFAULT_POPUP_STATE,
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true },
      { echoStorageChanges: true, deferWrites: true }
    );

    root = await renderPopup(container);
    const powerButton = container.querySelector<HTMLButtonElement>('button[title="Disable Kites"]')!;
    const lightButton = container.querySelector<HTMLButtonElement>('button[title="Switch to Light Mode"]')!;
    await act(async () => {
      powerButton.click();
      lightButton.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(fake.pendingWrites).toHaveLength(1);

    const externalState: PopupState = { ...DEFAULT_POPUP_STATE, activeEngineId: 'api_external' };
    await act(async () => {
      fake.store.set(STORAGE_KEYS.POPUP_STATE, structuredClone(externalState));
      fake.emitStorageChange({
        [STORAGE_KEYS.POPUP_STATE]: { newValue: structuredClone(externalState) },
      });
    });

    for (let round = 0; round < 6 && fake.pendingWrites.length > 0; round += 1) {
      await act(async () => {
        fake.releaseWrites();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    expect(fake.pendingWrites).toHaveLength(0);

    const persisted = fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState;
    expect(persisted.activeEngineId).toBe('api_external');
    expect(persisted.isDark).toBe(false);
    expect(persisted.isExtensionEnabled).toBe(false);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(container.textContent).toContain('OFF');
  });

  it('catches storage write failures without crashing the popup', async () => {
    const fake = installFakeChrome(DEFAULT_POPUP_STATE, { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true });
    fake.local.set.mockRejectedValue(new Error('quota exceeded'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    root = await renderPopup(container);
    const powerButton = container.querySelector<HTMLButtonElement>('button[title="Disable Kites"]')!;
    await act(async () => {
      powerButton.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(errorSpy).toHaveBeenCalledWith('[Popup] Failed to persist popup state:', expect.any(Error));
    expect(container.textContent).toContain('OFF');
    errorSpy.mockRestore();
  });

  it('completePopupState deep-merges webgpuOverrides and handles undefined', () => {
    expect(completePopupState()).toEqual(DEFAULT_POPUP_STATE);
    const partial = completePopupState({
      isDark: false,
      webgpuOverrides: { llm: false } as any,
    });
    expect(partial.isDark).toBe(false);
    expect(partial.webgpuOverrides).toEqual({
      ...DEFAULT_POPUP_STATE.webgpuOverrides,
      llm: false,
    });
  });
});

describe('PopupApp Floating Controls opacity drag', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    container.id = 'root';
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

  /**
   * Opens Settings → Reading so the Floating Controls sliders are visible.
   *
   * @returns Nothing.
   */
  async function openReadingSettings() {
    await act(async () => {
      (container.querySelector('button[title="Settings"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('#settings-tab-reading') as HTMLButtonElement).click();
    });
  }

  /**
   * Sets a range input's value and dispatches the input event React listens to.
   *
   * @param input - Range input to update.
   * @param value - Next string value.
   * @returns Nothing.
   */
  async function setRangeValue(input: HTMLInputElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  /**
   * Drains pending microtasks so the serialized storage write queue reaches `local.set`.
   *
   * @returns Nothing.
   */
  async function flushMicrotasks() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it('ignores storage echoes from its own writes while dragging the opacity slider', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true },
      { echoStorageChanges: true, deferWrites: true }
    );
    root = await renderPopup(container);
    await openReadingSettings();

    const slider = container.querySelector<HTMLInputElement>('#translate-button-opacity')!;
    const preview = () =>
      container.querySelector<HTMLElement>('[data-kites-opacity-preview="translateButton"]');
    expect(slider.value).toBe('100');

    await setRangeValue(slider, '90');
    await flushMicrotasks();
    expect(fake.pendingWrites).toHaveLength(1);

    await setRangeValue(slider, '85');
    await flushMicrotasks();
    // The first write's echo arrives while the UI already shows the newer 85% step.
    await act(async () => {
      fake.releaseWrites();
    });
    await flushMicrotasks();
    expect(slider.value).toBe('85');
    expect(preview()?.style.opacity).toBe('0.85');

    // The second write's echo must not disturb the newer local value either.
    await act(async () => {
      fake.releaseWrites();
    });
    await flushMicrotasks();
    expect(slider.value).toBe('85');
    expect(preview()?.style.opacity).toBe('0.85');

    // External storage changes (not written by this popup) still apply.
    await act(async () => {
      fake.emitStorageChange({
        [STORAGE_KEYS.POPUP_STATE]: {
          newValue: { ...DEFAULT_POPUP_STATE, translateButtonOpacity: 60, showTranslateButton: true },
        },
      });
    });
    expect(slider.value).toBe('60');
    expect(preview()?.style.opacity).toBe('0.6');
  });

  it('keeps the slider draggable through 0% and restores the control when dragged back up', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    root = await renderPopup(container);
    await openReadingSettings();

    const slider = container.querySelector<HTMLInputElement>('#translate-button-opacity')!;
    const preview = () =>
      container.querySelector<HTMLElement>('[data-kites-opacity-preview="translateButton"]');
    const switchButton = () =>
      container.querySelector<HTMLButtonElement>('#show-translate-button')!;

    await act(async () => {
      slider.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    await setRangeValue(slider, '0');
    expect(slider.disabled).toBe(false);
    expect(switchButton().getAttribute('aria-checked')).toBe('false');
    expect(preview()?.className).toContain('border-dashed');

    await setRangeValue(slider, '5');
    expect(slider.value).toBe('5');
    expect(slider.disabled).toBe(false);
    expect(switchButton().getAttribute('aria-checked')).toBe('true');
    expect(preview()?.style.opacity).toBe('0.05');

    // Releasing the pointer at 0% leaves the control off and the slider disabled.
    await setRangeValue(slider, '0');
    await act(async () => {
      slider.dispatchEvent(new Event('pointerup', { bubbles: true }));
    });
    expect(slider.disabled).toBe(true);
    expect(switchButton().getAttribute('aria-checked')).toBe('false');
    expect(preview()?.className).toContain('border-dashed');
    const persisted = fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState;
    expect(persisted.translateButtonOpacity).toBe(0);
    expect(persisted.showTranslateButton).toBe(false);
  });

  it('keeps the slider enabled while focused at 0% so keyboard users can raise it again', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    root = await renderPopup(container);
    await openReadingSettings();

    const slider = container.querySelector<HTMLInputElement>('#translate-button-opacity')!;
    const switchButton = () =>
      container.querySelector<HTMLButtonElement>('#show-translate-button')!;

    await act(async () => {
      slider.focus();
    });
    expect(document.activeElement).toBe(slider);

    await setRangeValue(slider, '0');
    expect(slider.disabled).toBe(false);
    expect(switchButton().getAttribute('aria-checked')).toBe('false');

    await setRangeValue(slider, '5');
    expect(slider.value).toBe('5');
    expect(switchButton().getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      slider.blur();
    });
    await setRangeValue(slider, '0');
    expect(slider.disabled).toBe(true);
  });
});

describe('PopupApp header tabs', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    container.id = 'root';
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

  it('exposes the header views as a tablist and moves between them with arrow keys', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    root = await renderPopup(container);

    const tablist = container.querySelector('[role="tablist"][aria-label="Popup sections"]');
    expect(tablist?.className).toContain('kites-tab-strip');
    const tabs = Array.from(tablist?.querySelectorAll('[role="tab"]') ?? []) as HTMLButtonElement[];
    expect(tabs.map((tab) => tab.id)).toEqual(['popup-tab-home', 'popup-tab-batch', 'popup-tab-settings']);
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(tabs.every((tab) => tab.getAttribute('aria-controls') === 'popup-panel')).toBe(true);
    expect(container.querySelector('#popup-panel')?.getAttribute('role')).toBe('tabpanel');
    expect(container.querySelector('#popup-panel')?.getAttribute('aria-labelledby')).toBe('popup-tab-home');

    const home = tabs[0];
    home.focus();
    await act(async () => {
      home.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(container.querySelector('#popup-tab-batch')?.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('#popup-panel')?.getAttribute('aria-labelledby')).toBe('popup-tab-batch');
    expect(document.activeElement?.id).toBe('popup-tab-batch');

    await act(async () => {
      home.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(container.querySelector('#popup-tab-settings')?.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('#settings-panel-engines')).not.toBeNull();

    await act(async () => {
      home.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(container.querySelector('#popup-tab-home')?.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('Crop & Translate Area');
  });
});

describe('PopupApp UI language', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    container.id = 'root';
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = undefined;
    }
    applyUiLanguageSetting('en');
    document.documentElement.lang = '';
    container.remove();
    window.history.replaceState({}, '', '/');
    document.documentElement.style.cssText = '';
    document.body.style.cssText = '';
  });

  it('applies the stored UI language on load and updates the document language', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, uiLanguage: 'vi', customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    root = await renderPopup(container);

    expect(container.querySelector('#popup-tab-home')?.getAttribute('title')).toBe('Trang chính');
    expect(container.querySelector('#popup-tab-settings')?.getAttribute('title')).toBe('Cài đặt');
    expect(document.documentElement.lang).toBe('vi');
  });

  it('follows Chrome UI language while the setting is auto', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, uiLanguage: 'auto', customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    (globalThis as any).chrome.i18n = { getUILanguage: () => 'zh-CN' };
    root = await renderPopup(container);

    expect(container.querySelector('#popup-tab-home')?.getAttribute('title')).toBe('首页');
    expect(container.querySelector('#popup-tab-settings')?.getAttribute('title')).toBe('设置');
    expect(document.documentElement.lang).toBe('zh-CN');
  });

  it('maps new browser locales to their UI catalogs while the setting is auto', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, uiLanguage: 'auto', customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    (globalThis as any).chrome.i18n = { getUILanguage: () => 'pt-PT' };
    root = await renderPopup(container);

    expect(container.querySelector('#popup-tab-home')?.getAttribute('title')).toBe('Início');
    expect(container.querySelector('#popup-tab-settings')?.getAttribute('title')).toBe('Configurações');
    expect(document.documentElement.lang).toBe('pt-BR');

    await act(async () => {
      root!.unmount();
    });
    container.innerHTML = '';
    (globalThis as any).chrome.i18n = { getUILanguage: () => 'es-MX' };
    root = await renderPopup(container);

    expect(container.querySelector('#popup-tab-home')?.getAttribute('title')).toBe('Inicio');
    expect(container.querySelector('#popup-tab-settings')?.getAttribute('title')).toBe('Configuración');
    expect(document.documentElement.lang).toBe('es');
  });

  it('switches language when another surface updates the stored setting', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, uiLanguage: 'en', customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    root = await renderPopup(container);
    expect(container.querySelector('#popup-tab-home')?.getAttribute('title')).toBe('Home');

    await act(async () => {
      fake.emitStorageChange({
        [STORAGE_KEYS.POPUP_STATE]: {
          newValue: { ...DEFAULT_POPUP_STATE, uiLanguage: 'zh-CN', customApis: [] },
        },
      });
    });

    expect(container.querySelector('#popup-tab-home')?.getAttribute('title')).toBe('首页');
    expect(document.documentElement.lang).toBe('zh-CN');
  });
});

describe('PopupApp Story context placement and feature gate', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    container.id = 'root';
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

  it('keeps Story context off the Home tab and opens it from Settings -> Advanced -> Integrations when enabled', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    root = await renderPopup(container);

    expect(container.textContent).not.toContain('Story context');
    expect(container.querySelector('textarea[aria-label="Chapter story context"]')).toBeNull();

    await act(async () => {
      (container.querySelector('button[title="Settings"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('#settings-tab-reading') as HTMLButtonElement).click();
    });
    expect(container.querySelector('#settings-panel-reading')?.textContent).not.toContain('Story context');

    await act(async () => {
      (container.querySelector('#settings-tab-advanced') as HTMLButtonElement).click();
    });
    const advanced = container.querySelector('#settings-panel-advanced') as HTMLElement;
    expect(advanced.textContent).toContain('Story context');
    expect(advanced.textContent).toContain('This chapter / this Studio project only');

    const storyContextRow = Array.from(advanced.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Story context')
    ) as HTMLButtonElement | undefined;
    expect(storyContextRow).toBeDefined();
    await act(async () => {
      storyContextRow!.click();
    });

    expect(advanced.querySelector('#story-context-feature-toggle')?.getAttribute('aria-checked')).toBe('true');
    expect(advanced.querySelector('textarea[aria-label="Chapter story context"]')).not.toBeNull();
  });

  it('defaults Story context off and hides the panel until the feature toggle is enabled', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    root = await renderPopup(container);

    await act(async () => {
      (container.querySelector('button[title="Settings"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (container.querySelector('#settings-tab-advanced') as HTMLButtonElement).click();
    });
    const advanced = container.querySelector('#settings-panel-advanced') as HTMLElement;
    const storyContextRow = Array.from(advanced.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Story context')
    ) as HTMLButtonElement | undefined;
    expect(storyContextRow).toBeDefined();
    await act(async () => {
      storyContextRow!.click();
    });

    const toggle = advanced.querySelector<HTMLButtonElement>('#story-context-feature-toggle');
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    expect(advanced.querySelector('textarea[aria-label="Chapter story context"]')).toBeNull();
    expect(fake.sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'GET_STORY_CONTEXT' }),
      expect.anything()
    );

    await act(async () => {
      toggle!.click();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    expect(advanced.querySelector('#story-context-feature-toggle')?.getAttribute('aria-checked')).toBe('true');
    expect(advanced.querySelector('textarea[aria-label="Chapter story context"]')).not.toBeNull();
    const persisted = fake.store.get(STORAGE_KEYS.POPUP_STATE) as PopupState;
    expect(persisted.storyContextFeatureEnabled).toBe(true);
  });
});

describe('PopupApp footer sidebar button', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;
  let closeSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    container = document.createElement('div');
    container.id = 'root';
    document.body.appendChild(container);
    closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = undefined;
    }
    closeSpy.mockRestore();
    container.remove();
    window.history.replaceState({}, '', '/');
    document.documentElement.style.cssText = '';
    document.body.style.cssText = '';
  });

  it('opens the popup in the side panel from the footer and closes the popup', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    root = await renderPopup(container);

    const sidebarButton = container.querySelector<HTMLButtonElement>('button[aria-label="Open in sidebar"]');
    expect(sidebarButton).not.toBeNull();
    expect(sidebarButton?.getAttribute('title')).toBe(
      'Open Kites in the browser side panel so it stays open while you browse'
    );
    const studioButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Open Edit Studio')
    );
    expect(sidebarButton?.parentElement).toBe(studioButton?.parentElement);

    await act(async () => {
      sidebarButton!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fake.sidePanel.setOptions).toHaveBeenCalledWith({ path: 'sidepanel.html', enabled: true });
    expect(fake.sidePanel.open).toHaveBeenCalledWith({ windowId: 42 });
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('keeps the sidebar button in the shared footer on the Batch and Settings tabs', async () => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    root = await renderPopup(container);

    await act(async () => {
      (container.querySelector('#popup-tab-batch') as HTMLButtonElement).click();
    });
    expect(container.querySelector('button[aria-label="Open in sidebar"]')).not.toBeNull();

    await act(async () => {
      (container.querySelector('#popup-tab-settings') as HTMLButtonElement).click();
    });
    expect(container.querySelector('button[aria-label="Open in sidebar"]')).not.toBeNull();
  });

  it('hides the sidebar button when the popup is already rendered in the side panel', async () => {
    window.history.replaceState({}, '', '/sidepanel.html');
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    root = await renderPopup(container);

    expect(container.querySelector('button[aria-label="Open in sidebar"]')).toBeNull();
  });

  it.each([
    { label: 'sidePanel is missing', remove: () => delete (globalThis as any).chrome.sidePanel },
    { label: 'sidePanel.open is missing', remove: () => delete (globalThis as any).chrome.sidePanel.open },
  ])('hides the sidebar button when $label', async ({ remove }) => {
    installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    remove();
    root = await renderPopup(container);

    expect(container.querySelector('button[aria-label="Open in sidebar"]')).toBeNull();
  });

  it('keeps the popup open and logs when opening the side panel rejects', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fake.sidePanel.open.mockRejectedValueOnce(new Error('no user gesture'));
    root = await renderPopup(container);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Open in sidebar"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(errorSpy).toHaveBeenCalledWith('[Popup] Failed to open side panel:', expect.any(Error));
    expect(closeSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('still opens the side panel when configuring its path rejects', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fake.sidePanel.setOptions.mockRejectedValueOnce(new Error('setOptions failed'));
    root = await renderPopup(container);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Open in sidebar"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(errorSpy).toHaveBeenCalledWith('[Popup] Failed to configure side panel:', expect.any(Error));
    expect(fake.sidePanel.open).toHaveBeenCalledWith({ windowId: 42 });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });

  it('queries the active tab for a window id when the mount query returned none', async () => {
    const fake = installFakeChrome(
      { ...DEFAULT_POPUP_STATE, customApis: [] },
      { [STORAGE_KEYS.WEBGPU_SUPPORTED]: true }
    );
    const query = vi.fn()
      .mockImplementationOnce((_query: unknown, callback: (tabs: unknown[]) => void) => callback([{}]))
      .mockImplementationOnce((_query: unknown, callback: (tabs: unknown[]) => void) => callback([{ windowId: 77 }]));
    (globalThis as any).chrome.tabs.query = query;
    root = await renderPopup(container);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Open in sidebar"]')!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(query).toHaveBeenCalledTimes(2);
    expect(fake.sidePanel.open).toHaveBeenCalledWith({ windowId: 77 });
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
