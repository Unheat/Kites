import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POPUP_STATE, type PopupState, type UserAccountInfo } from '../../shared/types';
import { DEFAULT_OCR_TIER_ID, OCR_TIER_ORDER } from '../../shared/ocrTiers';
import EngineSelectionPanel, { BUBBLE_MODE_OPTIONS, orderChangedCatalog, type Engine } from './EngineSelectionPanel';

const WEB_LLM_MODEL_ID = 'Llama-3.2-1B-Instruct-q4f16_1-MLC';

vi.mock('../../shared/fontLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/fontLibrary')>();
  return {
    ...actual,
    listLibrary: vi.fn(async () => ({
      installed: [{ id: 'import-my-font', family: 'My Font', label: 'My Font', source: 'import' as const }],
      pending: [],
    })),
  };
});

vi.hoisted(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).chrome = {
    runtime: {
      lastError: undefined,
      sendMessage: vi.fn(),
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
    if (message.type === 'GET_ACTIVE_DOWNLOADS') {
      callback?.({ status: 'success', downloads: {} });
      return undefined;
    }
    if (message.type === 'GET_MODEL_STATUSES') {
      callback?.({ status: 'success', statuses: {}, downloads: {} });
      return undefined;
    }
    if (message.type === 'START_MODEL_DOWNLOAD') {
      return Promise.resolve({ status: 'error', error: 'network unavailable' });
    }
    return undefined;
  });
});

async function renderPanel(state: PopupState, updateState = vi.fn()) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<EngineSelectionPanel state={state} updateState={updateState} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { container, root, updateState };
}

describe('orderChangedCatalog', () => {
  it('pins the default, then groups downloaded engines in lexical order', () => {
    const engines: Engine[] = [
      { id: 'pending', name: 'Beta', type: 'local', isDownloaded: false },
      { id: 'downloaded-z', name: 'Zulu', type: 'local', isDownloaded: true },
      { id: 'default', name: 'Google Translate', type: 'api', isDownloaded: true },
      { id: 'downloaded-a', name: 'Alpha', type: 'local', isDownloaded: true },
    ];

    expect(orderChangedCatalog(engines, 'default').map(engine => engine.id)).toEqual([
      'default',
      'downloaded-a',
      'downloaded-z',
      'pending',
    ]);
    expect(engines.map(engine => engine.id)).toEqual(['pending', 'downloaded-z', 'default', 'downloaded-a']);
  });

  it('orders translation catalog: defaults -> installed -> best-of-size -> other models', () => {
    const engines: Engine[] = [
      { id: 'gemma-2-2b-it-q4f16_1-MLC', name: 'gemma-2-2b', type: 'local', isDownloaded: false },
      { id: 'Qwen3.5-9B-q4f16_1-MLC', name: 'Qwen3.5-9B', type: 'local', isDownloaded: false },
      { id: 'custom-gpt', name: 'openai/gpt-4o', type: 'custom', isDownloaded: true },
      { id: 'cloudflare-translate', name: 'Cloud Shared Pool', type: 'api', isDownloaded: true },
      { id: 'Qwen3.5-0.8B-q4f16_1-MLC', name: 'Qwen3.5-0.8B', type: 'local', isDownloaded: false },
      { id: 'gg-translate', name: 'Google Translate', type: 'api', isDownloaded: true },
      { id: 'Llama-3.1-70B-Instruct-q3f16_1-MLC', name: 'Llama-3.1-70B', type: 'local', isDownloaded: false },
      { id: 'Qwen3.5-4B-q4f16_1-MLC', name: 'Qwen3.5-4B', type: 'local', isDownloaded: false },
      { id: 'Qwen3.5-2B-q4f16_1-MLC', name: 'Qwen3.5-2B', type: 'local', isDownloaded: false },
    ];

    const ordered = orderChangedCatalog(engines, 'gg-translate');
    expect(ordered.map(e => e.id)).toEqual([
      'gg-translate',
      'cloudflare-translate',
      'custom-gpt',
      'Qwen3.5-0.8B-q4f16_1-MLC',
      'Qwen3.5-4B-q4f16_1-MLC',
      'Qwen3.5-2B-q4f16_1-MLC',
      'Qwen3.5-9B-q4f16_1-MLC',
      'gemma-2-2b-it-q4f16_1-MLC',
      'Llama-3.1-70B-Instruct-q3f16_1-MLC',
    ]);
  });

  it('keeps non-translation drops in default -> installed -> alphabetical order', () => {
    const engines: Engine[] = [
      { id: 'lama-manga', name: 'LaMa Manga', type: 'local', isDownloaded: true },
      { id: 'aotgan', name: 'AOT-GAN', type: 'local', isDownloaded: false },
      { id: 'none', name: 'Off', type: 'local', isDownloaded: true },
      { id: 'simple', name: 'Simple Fill', type: 'local', isDownloaded: true },
      { id: 'telea', name: 'Telea Diffusion', type: 'local', isDownloaded: true },
    ];

    expect(orderChangedCatalog(engines, 'simple').map((engine) => engine.id)).toEqual([
      'simple',
      'lama-manga',
      'none',
      'telea',
      'aotgan',
    ]);
  });

  it('orders OCR tiers newest-first by catalog order regardless of install state', () => {
    const engines: Engine[] = [
      { id: 'v3-mobile', name: 'PaddleOCR v3 Mobile', type: 'local', isDownloaded: true },
      { id: 'v6-tiny', name: 'PaddleOCR v6 Tiny', type: 'local', isDownloaded: false },
      { id: 'v6-small', name: 'PaddleOCR v6 Small', type: 'local', isDownloaded: true },
      { id: 'v5-mobile', name: 'PaddleOCR v5 Mobile', type: 'local', isDownloaded: true },
      { id: 'v6-medium', name: 'PaddleOCR v6 Medium', type: 'local', isDownloaded: false },
    ];

    expect(orderChangedCatalog(engines, DEFAULT_OCR_TIER_ID, OCR_TIER_ORDER).map((engine) => engine.id)).toEqual([
      'v6-small',
      'v6-medium',
      'v6-tiny',
      'v5-mobile',
      'v3-mobile',
    ]);
  });

  it('returns an empty list and keeps unknown defaults from pinning anything', () => {
    expect(orderChangedCatalog([], 'gg-translate')).toEqual([]);
    const engines: Engine[] = [
      { id: 'alpha', name: 'Alpha', type: 'local', isDownloaded: true },
      { id: 'beta', name: 'Beta', type: 'local', isDownloaded: false },
    ];
    expect(orderChangedCatalog(engines, 'unknown-default').map((engine) => engine.id)).toEqual([
      'alpha',
      'beta',
    ]);
  });
});

describe('WebLLM download control', () => {
  it('uses a clickable sibling button, routes once, and re-enables after rejected acknowledgement', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      webgpuSupported: true,
      webgpuMaster: true,
      webgpuOverrides: { ...DEFAULT_POPUP_STATE.webgpuOverrides, llm: true },
    };

    await act(async () => {
      root.render(<EngineSelectionPanel state={state} updateState={vi.fn()} />);
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button')?.click();
    });

    const downloadButton = container.querySelector<HTMLButtonElement>(`button[aria-label="Download ${WEB_LLM_MODEL_ID}"]`);
    expect(downloadButton).not.toBeNull();
    const rowButton = downloadButton?.previousElementSibling as HTMLButtonElement | null;
    expect(rowButton?.tagName).toBe('BUTTON');
    expect(rowButton?.disabled).toBe(true);
    expect(rowButton?.contains(downloadButton ?? null)).toBe(false);
    expect(downloadButton?.disabled).toBe(false);

    await act(async () => {
      downloadButton?.click();
      await Promise.resolve();
    });

    const downloadCalls = (chrome.runtime.sendMessage as any).mock.calls.filter(([message]: [any]) => message.type === 'START_MODEL_DOWNLOAD');
    expect(downloadCalls).toHaveLength(1);
    expect(downloadCalls[0][0]).toEqual({
      type: 'START_MODEL_DOWNLOAD',
      target: 'background',
      source: 'popup',
      request: true,
      payload: { modelId: WEB_LLM_MODEL_ID, category: 'translation' },
    });
    expect(downloadButton?.disabled).toBe(false);
    expect(container.textContent).toContain('Failed: network unavailable');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('deletes an installed WebGPU model and resets the selection to Google Translate', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'GET_ACTIVE_DOWNLOADS') {
        callback?.({ status: 'success', downloads: {} });
        return undefined;
      }
      if (message.type === 'GET_MODEL_STATUSES') {
        callback?.({ status: 'success', statuses: { [WEB_LLM_MODEL_ID]: true }, downloads: {} });
        return undefined;
      }
      if (message.type === 'DELETE_MODEL') {
        return Promise.resolve({ status: 'success', removedEntries: 7, alsoRemoved: [] });
      }
      return undefined;
    });

    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeEngineId: WEB_LLM_MODEL_ID,
      fallbackChain: [WEB_LLM_MODEL_ID, 'gg-translate'],
      webgpuSupported: true,
      webgpuMaster: true,
      webgpuOverrides: { ...DEFAULT_POPUP_STATE.webgpuOverrides, llm: true },
    };

    await act(async () => {
      root.render(<EngineSelectionPanel state={state} updateState={updateState} />);
      await Promise.resolve();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button')?.click();
    });

    const deleteButton = container.querySelector<HTMLButtonElement>(`button[aria-label="Delete ${WEB_LLM_MODEL_ID}"]`);
    expect(deleteButton).not.toBeNull();

    await act(async () => {
      deleteButton?.click();
    });
    const confirmDelete = Array.from(container.querySelectorAll('button')).find((candidate) => candidate.textContent === 'Delete');
    expect(confirmDelete).toBeDefined();

    await act(async () => {
      confirmDelete?.click();
      await Promise.resolve();
    });

    const deleteCalls = (chrome.runtime.sendMessage as any).mock.calls.filter(([message]: [any]) => message.type === 'DELETE_MODEL');
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0][0]).toEqual({
      type: 'DELETE_MODEL',
      target: 'background',
      source: 'popup',
      request: true,
      payload: { modelId: WEB_LLM_MODEL_ID, category: 'translation' },
    });
    // A deleted model must not stay selected, or the next browser start would download it again.
    expect(updateState).toHaveBeenCalledWith({ activeEngineId: 'gg-translate', fallbackChain: ['gg-translate'] });
    expect(container.textContent).toContain('Download it again to use it.');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('renders Layout & Bubble Fit selector and updates bubbleMode state', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      bubbleMode: 'heuristic',
    };

    await act(async () => {
      root.render(<EngineSelectionPanel state={state} updateState={updateState} />);
    });

    const bubbleButton = container.querySelector<HTMLButtonElement>('button[aria-label="Layout and Bubble Fit"]');
    expect(bubbleButton).not.toBeNull();
    expect(bubbleButton?.textContent).toContain('Heuristic');

    await act(async () => {
      bubbleButton?.click();
    });

    const bubbleDropdown = bubbleButton?.closest('.relative');
    const offName = BUBBLE_MODE_OPTIONS.find((option) => option.id === 'off')?.name;
    const offButton = Array.from(bubbleDropdown?.querySelectorAll('button') || []).find((b) => b.textContent?.includes(offName ?? 'Off'));
    expect(offButton).toBeDefined();

    await act(async () => {
      offButton?.click();
    });

    expect(updateState).toHaveBeenCalledWith({ bubbleMode: 'off' });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('exposes expanded state and controls for every selector trigger', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    await act(async () => {
      root.render(<EngineSelectionPanel state={DEFAULT_POPUP_STATE} updateState={updateState} />);
    });

    for (const label of [
      'Translation engine',
      'Image cleaning engine',
      'Manga colorization',
      'OCR engine',
      'Layout and Bubble Fit',
      'Text Rendering Options',
    ]) {
      const trigger = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      expect(trigger, label).not.toBeNull();
      expect(trigger?.getAttribute('aria-expanded'), label).toBe('false');
      expect(trigger?.getAttribute('aria-controls'), label).toBeNull();

      await act(async () => {
        trigger?.click();
      });
      expect(trigger?.getAttribute('aria-expanded'), label).toBe('true');
      const controls = trigger?.getAttribute('aria-controls');
      expect(controls, label).toBeTruthy();
      expect(document.getElementById(controls ?? ''), label).not.toBeNull();

      await act(async () => {
        trigger?.click();
      });
      expect(trigger?.getAttribute('aria-expanded'), label).toBe('false');
      expect(trigger?.getAttribute('aria-controls'), label).toBeNull();
    }

    const translation = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Translation engine"]'
    );
    const fontOptions = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Text Rendering Options"]'
    );
    await act(async () => {
      translation?.click();
    });
    await act(async () => {
      fontOptions?.click();
    });
    expect(translation?.getAttribute('aria-expanded')).toBe('false');
    expect(fontOptions?.getAttribute('aria-expanded')).toBe('true');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(fontOptions?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(fontOptions);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('triggers on-demand download for Neural YOLO when uninstalled', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      bubbleMode: 'heuristic',
    };

    await act(async () => {
      root.render(<EngineSelectionPanel state={state} updateState={updateState} />);
    });

    const bubbleButton = container.querySelector<HTMLButtonElement>('button[aria-label="Layout and Bubble Fit"]');
    await act(async () => {
      bubbleButton?.click();
    });

    const downloadButton = container.querySelector<HTMLElement>('div[title="Download model"]');
    expect(downloadButton).not.toBeNull();

    await act(async () => {
      downloadButton?.click();
      await Promise.resolve();
    });

    const downloadCalls = (chrome.runtime.sendMessage as any).mock.calls.filter(([message]: [any]) =>
      message.type === 'START_MODEL_DOWNLOAD' && message.payload?.modelId === 'bubble-yolo'
    );
    expect(downloadCalls).toHaveLength(1);
    expect(downloadCalls[0][0].payload).toEqual({
      modelId: 'bubble-yolo',
      category: 'bubble',
    });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('renders Manga Colorization selector and queues download when uninstalled', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeColorId: 'none',
    };

    await act(async () => {
      root.render(<EngineSelectionPanel state={state} updateState={updateState} />);
    });

    const colorHeading = Array.from(container.querySelectorAll('h4')).find(h => h.textContent === 'Manga Colorization');
    expect(colorHeading).toBeDefined();

    const colorContainer = colorHeading?.closest('.flex.flex-col');
    const colorDropdownButton = colorContainer?.querySelector<HTMLButtonElement>('button');
    expect(colorDropdownButton).not.toBeNull();
    expect(colorDropdownButton?.textContent).toContain('Off');

    await act(async () => {
      colorDropdownButton?.click();
    });

    const menu = colorContainer?.querySelector('.shadow-sm');
    const colorButtons = Array.from(menu?.querySelectorAll('[role="button"]') || []);
    const neuralColorBtn = colorButtons.find((b) => b.textContent?.includes('Manga Colorizer (AI)'));
    expect(neuralColorBtn).toBeDefined();

    const downloadButton = neuralColorBtn?.querySelector('[aria-label="Download Manga Colorizer (AI)"]');
    expect(downloadButton).not.toBeNull();

    await act(async () => {
      downloadButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const downloadCalls = (chrome.runtime.sendMessage as any).mock.calls.filter(([message]: [any]) => message.type === 'START_MODEL_DOWNLOAD');
    expect(downloadCalls.some(([message]: [any]) =>
      message.payload?.modelId === 'manga-colorization-v2' && message.payload?.category === 'color'
    )).toBe(true);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('never offers delete for the default OCR tier, but does for other installed tiers', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'GET_ACTIVE_DOWNLOADS') {
        callback?.({ status: 'success', downloads: {} });
        return undefined;
      }
      if (message.type === 'GET_MODEL_STATUSES') {
        callback?.({ status: 'success', statuses: { 'v6-small': true, 'v6-medium': true }, downloads: {} });
        return undefined;
      }
      return undefined;
    });

    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeOcrId: DEFAULT_OCR_TIER_ID,
    };

    await act(async () => {
      root.render(<EngineSelectionPanel state={state} updateState={updateState} />);
    });

    const ocrHeading = Array.from(container.querySelectorAll('h4')).find(h => h.textContent === 'OCR Engine');
    expect(ocrHeading).toBeDefined();
    const ocrContainer = ocrHeading?.closest('.flex.flex-col');
    await act(async () => {
      ocrContainer?.querySelector<HTMLButtonElement>('button')?.click();
    });

    // The default tier is re-downloaded at every startup and is the deletion fallback selection:
    // removing its files would be silently undone, so the control must not exist at all.
    expect(container.querySelector('[aria-label="Delete PaddleOCR v6 Small (Default)"]')).toBeNull();
    expect(container.querySelector('[aria-label="Download PaddleOCR v6 Small (Default)"]')).toBeNull();
    expect(container.querySelector('[aria-label="Delete PaddleOCR v6 Medium"]')).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});

describe('Cloud Pass quota scope', () => {
  const signedInAccount: UserAccountInfo = {
    provider: 'google',
    email: 'reader@example.com',
    name: 'Manga Reader',
    sub: 'user-1',
    signedIn: true,
    quotaRemaining: 73,
  };

  async function renderTranslationDropdown(state: PopupState) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<EngineSelectionPanel state={state} updateState={vi.fn()} />);
    });
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Translation engine"]');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger?.click();
    });
    const options = Array.from(container.querySelectorAll<HTMLButtonElement>('#translation-engine-options button'));
    return { container, root, trigger, options };
  }

  it('shows the Cloud Pass quota inline on the Cloud Shared Pool option and "no quota" on free engines', async () => {
    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeEngineId: 'gg-translate',
      userAccount: signedInAccount,
      webgpuSupported: true,
    };
    const { container, root, options } = await renderTranslationDropdown(state);

    const cloudOption = options.find((option) => option.textContent?.includes('Cloud Shared Pool'));
    expect(cloudOption?.textContent).toContain('73 / 100 translations left · Kites Cloud Pass');

    const googleOption = options.find((option) => option.textContent?.includes('Google Translate'));
    expect(googleOption?.textContent).toContain('no quota');
    expect(googleOption?.textContent).not.toContain('Free');

    const webgpuOption = options.find((option) => option.textContent?.includes('WebGPU'));
    expect(webgpuOption).toBeDefined();
    expect(webgpuOption?.textContent).toContain('· no quota');
    expect(webgpuOption?.textContent).not.toContain('Free');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('shows the Cloud Pass quota in the selected-engine display only when Cloud Shared Pool is selected', async () => {
    const cloudState: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeEngineId: 'cloudflare-translate',
      userAccount: signedInAccount,
    };
    const cloudRender = await renderTranslationDropdown(cloudState);
    expect(cloudRender.trigger?.textContent).toContain('Cloud Shared Pool');
    expect(cloudRender.trigger?.textContent).toContain('73 / 100 translations left · Kites Cloud Pass');
    await act(async () => {
      cloudRender.root.unmount();
    });
    cloudRender.container.remove();

    const googleState: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeEngineId: 'gg-translate',
      userAccount: signedInAccount,
    };
    const googleRender = await renderTranslationDropdown(googleState);
    expect(googleRender.trigger?.textContent).toContain('Google Translate');
    expect(googleRender.trigger?.textContent).not.toContain('translations left');
    expect(googleRender.trigger?.textContent).not.toContain('Kites Cloud Pass');
    await act(async () => {
      googleRender.root.unmount();
    });
    googleRender.container.remove();
  });

  it('shows the Story context badge only while the global feature toggle is on', async () => {
    const optedInApi = {
      id: 'api-1',
      provider: 'openai' as const,
      modelName: 'gpt-4o',
      apiKey: 'key',
      storyContextEnabled: true,
    };
    const enabledState: PopupState = {
      ...DEFAULT_POPUP_STATE,
      storyContextFeatureEnabled: true,
      activeEngineId: 'api-1',
      customApis: [optedInApi],
    };
    const enabledRender = await renderTranslationDropdown(enabledState);
    const enabledOption = enabledRender.options.find((option) => option.textContent?.includes('gpt-4o'));
    expect(enabledOption?.textContent).toContain('[Story context]');
    await act(async () => {
      enabledRender.root.unmount();
    });
    enabledRender.container.remove();

    const disabledState: PopupState = {
      ...enabledState,
      storyContextFeatureEnabled: false,
    };
    const disabledRender = await renderTranslationDropdown(disabledState);
    const disabledOption = disabledRender.options.find((option) => option.textContent?.includes('gpt-4o'));
    expect(disabledOption).toBeDefined();
    expect(disabledOption?.textContent).not.toContain('[Story context]');
    await act(async () => {
      disabledRender.root.unmount();
    });
    disabledRender.container.remove();
  });

  it('keeps the Cloud Shared Pool option sign-in gated without a quota when signed out', async () => {
    const { container, root, options } = await renderTranslationDropdown(DEFAULT_POPUP_STATE);

    const cloudOption = options.find((option) => option.textContent?.includes('Cloud Shared Pool'));
    expect(cloudOption?.textContent).toContain('[Sign In Required]');
    expect(cloudOption?.textContent).not.toContain('translations left');

    const googleOption = options.find((option) => option.textContent?.includes('Google Translate'));
    expect(googleOption?.textContent).toContain('no quota');
    expect(googleOption?.textContent).not.toContain('Free');

    const webgpuOption = options.find((option) => option.textContent?.includes('WebGPU'));
    expect(webgpuOption?.textContent).toContain('· no quota');
    expect(webgpuOption?.textContent).not.toContain('Free');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});

describe('Engine selection and rendering options', () => {
  it('selects Cloud Shared Pool as the active translation engine when signed in', async () => {
    const updateState = vi.fn();
    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeEngineId: 'gg-translate',
      userAccount: {
        provider: 'google',
        email: 'reader@example.com',
        sub: 'user-1',
        signedIn: true,
        quotaRemaining: 73,
      },
    };
    const { container, root } = await renderPanel(state, updateState);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Translation engine"]')!;
    await act(async () => {
      trigger.click();
    });
    const cloudOption = Array.from(
      container.querySelectorAll<HTMLButtonElement>('#translation-engine-options button')
    ).find((button) => button.textContent?.includes('Cloud Shared Pool'))!;
    await act(async () => {
      cloudOption.click();
    });

    expect(updateState).toHaveBeenCalledWith({ activeEngineId: 'cloudflare-translate' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('keeps Cloud Shared Pool disabled while signed out', async () => {
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Translation engine"]')!;
    await act(async () => {
      trigger.click();
    });
    const cloudOption = Array.from(
      container.querySelectorAll<HTMLButtonElement>('#translation-engine-options button')
    ).find((button) => button.textContent?.includes('Cloud Shared Pool'))!;
    expect(cloudOption.disabled).toBe(true);

    await act(async () => {
      cloudOption.click();
    });
    expect(updateState).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('keeps the VRAM estimate when a local model is filtered by search', async () => {
    const { container, root } = await renderPanel({
      ...DEFAULT_POPUP_STATE,
      webgpuSupported: true,
    });

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Translation engine"]')!;
    await act(async () => {
      trigger.click();
    });
    const optionBeforeSearch = Array.from(
      container.querySelectorAll<HTMLButtonElement>('#translation-engine-options button')
    ).find((button) => button.textContent?.includes(WEB_LLM_MODEL_ID));
    expect(optionBeforeSearch?.textContent).toContain('~879 MB');

    const search = container.querySelector<HTMLInputElement>('input[placeholder="Search models..."]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Llama-3.2-1B');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const optionAfterSearch = Array.from(
      container.querySelectorAll<HTMLButtonElement>('#translation-engine-options button')
    ).find((button) => button.textContent?.includes(WEB_LLM_MODEL_ID));
    expect(optionAfterSearch).toBeDefined();
    expect(optionAfterSearch?.textContent).toContain('~879 MB');
    expect(optionAfterSearch?.textContent).not.toContain('Local');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('selects an installed inpaint engine', async () => {
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Image cleaning engine"]')!;
    await act(async () => {
      trigger.click();
    });
    const simpleFill = Array.from(
      container.querySelectorAll<HTMLButtonElement>('#image-cleaning-engine-options button')
    ).find((button) => button.textContent?.includes('Simple Fill'))!;
    await act(async () => {
      simpleFill.click();
    });

    expect(updateState).toHaveBeenCalledWith({ activeInpaintId: 'simple' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('selects an installed colorization engine', async () => {
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'GET_ACTIVE_DOWNLOADS') {
        callback?.({ status: 'success', downloads: {} });
        return undefined;
      }
      if (message.type === 'GET_MODEL_STATUSES') {
        callback?.({ status: 'success', statuses: { 'manga-colorization-v2': true }, downloads: {} });
        return undefined;
      }
      return undefined;
    });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Manga colorization"]')!;
    await act(async () => {
      trigger.click();
    });
    const colorizer = Array.from(
      container.querySelectorAll<HTMLElement>('#manga-colorization-options > div > div > div[role="button"]')
    ).find((option) => option.textContent?.includes('Manga Colorizer (AI)'))!;
    await act(async () => {
      colorizer.click();
    });

    expect(updateState).toHaveBeenCalledWith({ activeColorId: 'manga-colorization-v2' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('lists OCR tiers newest-first in catalog order even when older tiers are installed', async () => {
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'GET_ACTIVE_DOWNLOADS') {
        callback?.({ status: 'success', downloads: {} });
        return undefined;
      }
      if (message.type === 'GET_MODEL_STATUSES') {
        callback?.({
          status: 'success',
          statuses: { 'v6-small': true, 'v5-mobile': true, 'v3-mobile': true },
          downloads: {},
        });
        return undefined;
      }
      return undefined;
    });
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="OCR engine"]')!;
    await act(async () => {
      trigger.click();
    });
    const optionNames = Array.from(
      container.querySelectorAll<HTMLElement>('#ocr-engine-options > div > div > div[role="button"]')
    ).map((option) => option.querySelector('span')?.textContent?.trim());

    expect(optionNames).toEqual([
      'PaddleOCR v6 Small',
      'PaddleOCR v6 Medium',
      'PaddleOCR v6 Tiny',
      'PaddleOCR v5 Mobile',
      'PaddleOCR v5 Server',
      'PaddleOCR v5 English Mobile',
      'PaddleOCR v4 Mobile',
      'PaddleOCR v4 Server',
      'PaddleOCR v3 Mobile',
      'PaddleOCR v3 Japanese Mobile',
    ]);
    // Installed state stays visible without reordering: older installed tiers keep their delete control.
    expect(container.querySelector('[aria-label="Delete PaddleOCR v3 Mobile"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Download PaddleOCR v6 Medium"]')).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('selects an installed OCR tier', async () => {
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'GET_ACTIVE_DOWNLOADS') {
        callback?.({ status: 'success', downloads: {} });
        return undefined;
      }
      if (message.type === 'GET_MODEL_STATUSES') {
        callback?.({ status: 'success', statuses: { 'v6-medium': true }, downloads: {} });
        return undefined;
      }
      return undefined;
    });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="OCR engine"]')!;
    await act(async () => {
      trigger.click();
    });
    const medium = Array.from(
      container.querySelectorAll<HTMLElement>('#ocr-engine-options > div > div > div[role="button"]')
    ).find((option) => option.textContent?.includes('PaddleOCR v6 Medium'))!;
    await act(async () => {
      medium.click();
    });

    expect(updateState).toHaveBeenCalledWith({ activeOcrId: 'v6-medium' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('selects a font preset and a custom font family', async () => {
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Render Font"]')!;
    expect(trigger.textContent).toContain('Wild Words');

    await act(async () => {
      trigger.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const animeAce = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
      button.textContent?.includes('Anime Ace')
    )!;
    await act(async () => {
      animeAce.click();
    });
    expect(updateState).toHaveBeenCalledWith({ renderFontPresetId: 'anime-ace' });

    await act(async () => {
      trigger.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const customFont = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
      button.textContent?.includes('My Font')
    )!;
    await act(async () => {
      customFont.click();
    });
    expect(updateState).toHaveBeenCalledWith({ renderFontPresetId: 'font:My Font' });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('shows the custom font family on the render font trigger', async () => {
    const state: PopupState = { ...DEFAULT_POPUP_STATE, renderFontPresetId: 'font:My Font' };
    const { container, root } = await renderPanel(state);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Render Font"]')!;
    expect(trigger.textContent).toContain('My Font');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('toggles bold, italic, stroke, alignment, and minimum font size', async () => {
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const optionsTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Text Rendering Options"]'
    )!;
    await act(async () => {
      optionsTrigger.click();
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Bold Font"]')!.click();
    });
    expect(updateState).toHaveBeenCalledWith({ renderFontBold: true });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Italic Font"]')!.click();
    });
    expect(updateState).toHaveBeenCalledWith({ renderFontItalic: true });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Toggle Text Stroke"]')!.click();
    });
    expect(updateState).toHaveBeenCalledWith({ renderFontStrokeDisabled: true });

    const leftAlign = Array.from(
      container.querySelectorAll<HTMLButtonElement>('#text-rendering-options button')
    ).find((button) => button.querySelector('svg')?.getAttribute('class')?.includes('text-align-start'))!;
    await act(async () => {
      leftAlign.click();
    });
    expect(updateState).toHaveBeenCalledWith({ renderFontAlignment: 'left' });

    const range = container.querySelector<HTMLInputElement>(
      '#text-rendering-options input[type="range"]'
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(range, '12');
      range.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(updateState).toHaveBeenCalledWith({ renderFontMinSize: 12 });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});

describe('Model deletion and download progress', () => {
  function mockModelMessages(overrides: {
    statuses?: Record<string, boolean>;
    downloads?: Record<string, { progress: number; status: string }>;
    deleteResponse?: unknown;
    downloadResponse?: unknown;
  }) {
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'GET_ACTIVE_DOWNLOADS') {
        callback?.({ status: 'success', downloads: overrides.downloads ?? {} });
        return undefined;
      }
      if (message.type === 'GET_MODEL_STATUSES') {
        callback?.({ status: 'success', statuses: overrides.statuses ?? {}, downloads: {} });
        return undefined;
      }
      if (message.type === 'DELETE_MODEL') {
        return Promise.resolve(overrides.deleteResponse ?? { status: 'success', removedEntries: 7, alsoRemoved: [] });
      }
      if (message.type === 'START_MODEL_DOWNLOAD') {
        return Promise.resolve(overrides.downloadResponse ?? { status: 'success' });
      }
      return undefined;
    });
  }

  function webgpuState(overrides: Partial<PopupState> = {}): PopupState {
    return {
      ...DEFAULT_POPUP_STATE,
      webgpuSupported: true,
      webgpuMaster: true,
      webgpuOverrides: { ...DEFAULT_POPUP_STATE.webgpuOverrides, llm: true },
      ...overrides,
    };
  }

  it('cancels model deletion without sending a delete request', async () => {
    mockModelMessages({ statuses: { [WEB_LLM_MODEL_ID]: true } });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(
      webgpuState({ activeEngineId: WEB_LLM_MODEL_ID }),
      updateState
    );

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Translation engine"]')!;
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>(`button[aria-label="Delete ${WEB_LLM_MODEL_ID}"]`)!.click();
    });
    const cancel = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Cancel'
    )!;
    await act(async () => {
      cancel.click();
    });

    const deleteCalls = (chrome.runtime.sendMessage as any).mock.calls.filter(
      ([message]: [any]) => message.type === 'DELETE_MODEL'
    );
    expect(deleteCalls).toHaveLength(0);
    expect(container.querySelector(`button[aria-label="Delete ${WEB_LLM_MODEL_ID}"]`)).not.toBeNull();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('shows a delete failure notice and keeps the model installed', async () => {
    mockModelMessages({
      statuses: { [WEB_LLM_MODEL_ID]: true },
      deleteResponse: { status: 'error', error: 'disk busy' },
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const updateState = vi.fn();
    const { container, root } = await renderPanel(
      webgpuState({ activeEngineId: WEB_LLM_MODEL_ID }),
      updateState
    );

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Translation engine"]')!;
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>(`button[aria-label="Delete ${WEB_LLM_MODEL_ID}"]`)!.click();
    });
    const confirmDelete = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Delete'
    )!;
    await act(async () => {
      confirmDelete.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(container.textContent).toContain('Delete failed: disk busy');
    expect(container.querySelector(`button[aria-label="Delete ${WEB_LLM_MODEL_ID}"]`)).not.toBeNull();
    expect(updateState).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
    container.remove();
    errorSpy.mockRestore();
  });

  it('removes a deleted model from the fallback chain even when another engine is active', async () => {
    mockModelMessages({ statuses: { [WEB_LLM_MODEL_ID]: true } });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(
      webgpuState({
        activeEngineId: 'gg-translate',
        fallbackChain: [WEB_LLM_MODEL_ID, 'gg-translate'],
      }),
      updateState
    );

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Translation engine"]')!;
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>(`button[aria-label="Delete ${WEB_LLM_MODEL_ID}"]`)!.click();
    });
    const confirmDelete = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Delete'
    )!;
    await act(async () => {
      confirmDelete.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(updateState).toHaveBeenCalledWith({ fallbackChain: ['gg-translate'] });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('resets activeOcrId to the default tier when deleting the active OCR model', async () => {
    mockModelMessages({ statuses: { 'v6-small': true, 'v6-medium': true } });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(
      { ...DEFAULT_POPUP_STATE, activeOcrId: 'v6-medium' },
      updateState
    );

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="OCR engine"]')!;
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      container.querySelector<HTMLElement>('[aria-label="Delete PaddleOCR v6 Medium"]')!.click();
    });
    const confirmDelete = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Delete'
    )!;
    await act(async () => {
      confirmDelete.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const deleteCalls = (chrome.runtime.sendMessage as any).mock.calls.filter(
      ([message]: [any]) => message.type === 'DELETE_MODEL'
    );
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0][0]).toEqual({
      type: 'DELETE_MODEL',
      target: 'background',
      source: 'popup',
      request: true,
      payload: { modelId: 'v6-medium', category: 'ocr' },
    });
    expect(updateState).toHaveBeenCalledWith({ activeOcrId: DEFAULT_OCR_TIER_ID });
    expect(container.textContent).toContain('Deleted PaddleOCR v6 Medium. Download it again to use it.');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('cancels OCR tier deletion without selecting the tier or closing the menu', async () => {
    mockModelMessages({ statuses: { 'v6-medium': true } });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="OCR engine"]')!;
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      container.querySelector<HTMLElement>('[aria-label="Delete PaddleOCR v6 Medium"]')!.click();
    });
    const confirmDelete = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Delete'
    )!;
    const cancel = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Cancel'
    )!;
    expect(confirmDelete.closest('[role="button"]')).toBeNull();
    await act(async () => {
      cancel.click();
    });

    expect(updateState).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(Array.from(container.querySelectorAll('button')).some((button) => button.textContent === 'Delete')).toBe(false);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('deletes a non-active OCR tier without selecting it', async () => {
    mockModelMessages({ statuses: { 'v6-medium': true } });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="OCR engine"]')!;
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      container.querySelector<HTMLElement>('[aria-label="Delete PaddleOCR v6 Medium"]')!.click();
    });
    const confirmDelete = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Delete'
    )!;
    await act(async () => {
      confirmDelete.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const deleteCalls = (chrome.runtime.sendMessage as any).mock.calls.filter(
      ([message]: [any]) => message.type === 'DELETE_MODEL'
    );
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0][0]).toEqual({
      type: 'DELETE_MODEL',
      target: 'background',
      source: 'popup',
      request: true,
      payload: { modelId: 'v6-medium', category: 'ocr' },
    });
    expect(updateState).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('cancels color tier deletion without selecting the tier or closing the menu', async () => {
    mockModelMessages({ statuses: { 'manga-colorization-v2': true } });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Manga colorization"]')!;
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      container.querySelector<HTMLElement>('[aria-label="Delete Manga Colorizer (AI)"]')!.click();
    });
    const confirmDelete = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Delete'
    )!;
    const cancel = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Cancel'
    )!;
    expect(confirmDelete.closest('[role="button"]')).toBeNull();
    await act(async () => {
      cancel.click();
    });

    expect(updateState).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(Array.from(container.querySelectorAll('button')).some((button) => button.textContent === 'Delete')).toBe(false);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('deletes a non-active color tier without selecting it', async () => {
    mockModelMessages({ statuses: { 'manga-colorization-v2': true } });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Manga colorization"]')!;
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      container.querySelector<HTMLElement>('[aria-label="Delete Manga Colorizer (AI)"]')!.click();
    });
    const confirmDelete = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Delete'
    )!;
    await act(async () => {
      confirmDelete.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const deleteCalls = (chrome.runtime.sendMessage as any).mock.calls.filter(
      ([message]: [any]) => message.type === 'DELETE_MODEL'
    );
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0][0]).toEqual({
      type: 'DELETE_MODEL',
      target: 'background',
      source: 'popup',
      request: true,
      payload: { modelId: 'manga-colorization-v2', category: 'color' },
    });
    expect(updateState).not.toHaveBeenCalled();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('clears the pending state after a successful download request', async () => {
    mockModelMessages({});
    const { container, root } = await renderPanel(webgpuState());

    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Translation engine"]')!;
    await act(async () => {
      trigger.click();
    });
    const downloadButton = container.querySelector<HTMLButtonElement>(
      `button[aria-label="Download ${WEB_LLM_MODEL_ID}"]`
    )!;
    await act(async () => {
      downloadButton.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(container.textContent).not.toContain('Failed:');
    expect(container.textContent).toContain('Queued');
    expect(downloadButton.disabled).toBe(true);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('shows the active download progress bar from GET_ACTIVE_DOWNLOADS', async () => {
    mockModelMessages({
      downloads: { [WEB_LLM_MODEL_ID]: { progress: 0.5, status: 'Downloading' } },
    });
    const { container, root } = await renderPanel(webgpuState());

    const progressbar = container.querySelector('[role="progressbar"]');
    expect(progressbar).not.toBeNull();
    expect(progressbar?.getAttribute('aria-valuenow')).toBe('50');
    expect(container.textContent).toContain('50%');
    expect(container.textContent).toContain('Downloading');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
