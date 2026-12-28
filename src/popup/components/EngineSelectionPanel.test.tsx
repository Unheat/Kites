import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POPUP_STATE, type PopupState, type UserAccountInfo } from '../../shared/types';
import { DEFAULT_OCR_TIER_ID } from '../../shared/ocrTiers';
import EngineSelectionPanel, { BUBBLE_MODE_OPTIONS, orderChangedCatalog, type Engine } from './EngineSelectionPanel';

const WEB_LLM_MODEL_ID = 'Llama-3.2-1B-Instruct-q4f16_1-MLC';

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

  it('closes the bubble menu on Escape and returns focus to its trigger', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    const state: PopupState = { ...DEFAULT_POPUP_STATE, bubbleMode: 'heuristic' };

    await act(async () => {
      root.render(<EngineSelectionPanel state={state} updateState={updateState} />);
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Layout and Bubble Fit"]'
    );
    expect(trigger).not.toBeNull();

    await act(async () => {
      trigger?.click();
    });
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('derives the bubble trigger label from the option catalog', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      bubbleMode: 'off',
    };

    await act(async () => {
      root.render(<EngineSelectionPanel state={state} updateState={updateState} />);
    });

    const offName = BUBBLE_MODE_OPTIONS.find((option) => option.id === 'off')?.name;
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Layout and Bubble Fit"]');
    expect(offName).toBe('Off');
    expect(trigger?.textContent).toContain(offName ?? 'Off');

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

  it('renders unified YOLO (AI) option in dropdown', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      bubbleMode: 'off',
    };

    await act(async () => {
      root.render(<EngineSelectionPanel state={state} updateState={updateState} />);
    });

    const bubbleButton = container.querySelector<HTMLButtonElement>('button[aria-label="Layout and Bubble Fit"]');
    await act(async () => {
      bubbleButton?.click();
    });

    const buttons = Array.from(container.querySelectorAll('button'));
    const yoloBtn = buttons.find((b) => b.textContent?.includes('YOLO (AI)'));

    expect(yoloBtn).toBeDefined();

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

  it('shows the Cloud Pass quota inline on the Cloud Shared Pool option and free labels on no-quota engines', async () => {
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
    expect(googleOption?.textContent).toContain('Free · no quota');

    const webgpuOption = options.find((option) => option.textContent?.includes('WebGPU'));
    expect(webgpuOption).toBeDefined();
    expect(webgpuOption?.textContent).toContain('Free · no quota');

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
    expect(googleOption?.textContent).toContain('Free · no quota');

    const webgpuOption = options.find((option) => option.textContent?.includes('WebGPU'));
    expect(webgpuOption?.textContent).toContain('Free · no quota');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
