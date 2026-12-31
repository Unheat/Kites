import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POPUP_STATE, type PopupState } from '../../shared/types';
import FallbackConfigPanel from './FallbackConfigPanel';

const WEB_LLM_MODEL_ID = 'Llama-3.2-1B-Instruct-q4f16_1-MLC';

vi.hoisted(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).chrome = {
    runtime: {
      lastError: undefined,
      sendMessage: vi.fn(),
    },
  };
});

/**
 * Stubs the background model-status RPCs used by the fallback panel.
 *
 * @param overrides - Cached model statuses and active download entries to return.
 * @returns Nothing.
 */
function mockModelMessages(overrides: {
  statuses?: Record<string, boolean>;
  downloads?: Record<string, { progress: number; status: string }>;
} = {}) {
  const { statuses = {}, downloads = {} } = overrides;
  (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
    if (message.type === 'GET_MODEL_STATUSES') {
      callback?.({ status: 'success', statuses, downloads: {} });
      return undefined;
    }
    if (message.type === 'GET_ACTIVE_DOWNLOADS') {
      callback?.({ status: 'success', downloads });
      return undefined;
    }
    return undefined;
  });
}

/**
 * Builds a popup state with WebGPU LLM acceleration enabled.
 *
 * @param overrides - Popup state fields to override.
 * @returns Popup state for the panel.
 */
function webgpuState(overrides: Partial<PopupState> = {}): PopupState {
  return {
    ...DEFAULT_POPUP_STATE,
    webgpuSupported: true,
    webgpuMaster: true,
    webgpuOverrides: { ...DEFAULT_POPUP_STATE.webgpuOverrides, llm: true },
    ...overrides,
  };
}

/**
 * Renders the fallback configuration panel and flushes the mount-time status queries.
 *
 * @param state - Popup state to render.
 * @param updateState - Spy receiving state updates.
 * @returns Rendered container, React root, and the update spy.
 */
async function renderPanel(state: PopupState, updateState = vi.fn()) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<FallbackConfigPanel state={state} updateState={updateState} onClose={vi.fn()} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { container, root, updateState };
}

/**
 * Finds the Add Fallback Engine button in the rendered panel.
 *
 * @param container - Rendered panel root.
 * @returns The add button.
 */
function findAddButton(container: HTMLElement): HTMLButtonElement {
  return Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent?.includes('Add Fallback Engine')
  )!;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockModelMessages();
});

describe('FallbackConfigPanel model hydration', () => {
  it('offers downloaded WebLLM models as fallback engines and adds one', async () => {
    mockModelMessages({ statuses: { [WEB_LLM_MODEL_ID]: true } });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(webgpuState(), updateState);

    const statusCalls = (chrome.runtime.sendMessage as any).mock.calls.filter(
      ([message]: [any]) => message.type === 'GET_MODEL_STATUSES'
    );
    expect(statusCalls).toHaveLength(1);
    expect(statusCalls[0][0].payload.modelIds).toContain(WEB_LLM_MODEL_ID);

    const addButton = findAddButton(container);
    expect(addButton.disabled).toBe(false);
    await act(async () => {
      addButton.click();
    });

    expect(updateState).toHaveBeenCalledWith({ fallbackChain: [WEB_LLM_MODEL_ID] });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('hydrates a downloaded model from GET_ACTIVE_DOWNLOADS ready entries', async () => {
    mockModelMessages({ downloads: { [WEB_LLM_MODEL_ID]: { progress: 1, status: 'ready' } } });
    const updateState = vi.fn();
    const { container, root } = await renderPanel(webgpuState(), updateState);

    const downloadCalls = (chrome.runtime.sendMessage as any).mock.calls.filter(
      ([message]: [any]) => message.type === 'GET_ACTIVE_DOWNLOADS'
    );
    expect(downloadCalls).toHaveLength(1);

    await act(async () => {
      findAddButton(container).click();
    });
    expect(updateState).toHaveBeenCalledWith({ fallbackChain: [WEB_LLM_MODEL_ID] });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('keeps a stored local fallback visible with its model name even when not downloaded', async () => {
    const { container, root } = await renderPanel({
      ...DEFAULT_POPUP_STATE,
      fallbackChain: [WEB_LLM_MODEL_ID],
    });

    const select = container.querySelector('select')!;
    expect(select.value).toBe(WEB_LLM_MODEL_ID);
    expect(select.options[select.selectedIndex]?.textContent).toContain(WEB_LLM_MODEL_ID);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('disables Add Fallback when no unused engine is available', async () => {
    const updateState = vi.fn();
    const { container, root } = await renderPanel(DEFAULT_POPUP_STATE, updateState);

    const addButton = findAddButton(container);
    expect(addButton.disabled).toBe(true);
    await act(async () => {
      addButton.click();
    });
    expect(updateState).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
