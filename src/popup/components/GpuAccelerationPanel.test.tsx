import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POPUP_STATE, type PopupState } from '../../shared/types';
import GpuAccelerationPanel from './GpuAccelerationPanel';

vi.hoisted(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).chrome = {
    runtime: {
      lastError: undefined,
      sendMessage: vi.fn(),
    },
  };
});

describe('GpuAccelerationPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('labels disabled tiers as Off in every VRAM row', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      webgpuSupported: true,
      webgpuMaster: true,
      bubbleMode: 'off',
      activeInpaintId: 'none',
      activeColorId: 'none',
    };

    await act(async () => {
      root.render(<GpuAccelerationPanel state={state} updateState={vi.fn()} />);
    });

    const masterBox = container.querySelector<HTMLDivElement>('.w-full.flex.items-center.justify-between.p-2\\.5');
    await act(async () => {
      masterBox?.click();
    });

    const offLabels = container.textContent?.match(/Off • 0 MB/g) ?? [];
    expect(offLabels.length).toBeGreaterThanOrEqual(3);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it.each([
    { label: 'Translation', key: 'llm' },
    { label: 'Image Cleaning', key: 'inpaint' },
    { label: 'Text Detection', key: 'ocr' },
    { label: 'Bubble Detection', key: 'bubble' },
    { label: 'Colorization', key: 'color' },
  ] as const)('toggles the $label GPU override', async ({ label, key }) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      webgpuSupported: true,
      webgpuMaster: true,
      bubbleMode: 'neural',
      webgpuOverrides: {
        ...DEFAULT_POPUP_STATE.webgpuOverrides,
        bubble: true,
      },
    };

    await act(async () => {
      root.render(<GpuAccelerationPanel state={state} updateState={updateState} />);
    });

    const masterBox = container.querySelector<HTMLDivElement>('.w-full.flex.items-center.justify-between.p-2\\.5');
    await act(async () => {
      masterBox?.click();
    });

    expect(container.textContent).toContain(label);
    const row = Array.from(
      container.querySelectorAll<HTMLDivElement>('.flex.items-center.justify-between.p-2\\.5.rounded-md')
    ).find((candidate) => candidate.textContent?.includes(label))!;
    const toggle = row.querySelector<HTMLButtonElement>('.kites-switch-sm')!;
    expect(toggle.getAttribute('data-state')).toBe('checked');

    await act(async () => {
      toggle.click();
    });

    expect(updateState).toHaveBeenCalledWith({
      webgpuOverrides: { ...DEFAULT_POPUP_STATE.webgpuOverrides, [key]: false },
    });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('updates webgpuSupported from a successful re-check', async () => {
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'CHECK_WEBGPU_SUPPORT') {
        callback?.({ status: 'success', supported: true });
        return undefined;
      }
      return undefined;
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GpuAccelerationPanel
          state={{ ...DEFAULT_POPUP_STATE, webgpuSupported: false }}
          updateState={updateState}
        />
      );
    });

    const recheck = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Re-check'
    )!;
    await act(async () => {
      recheck.click();
      await Promise.resolve();
    });

    expect(updateState).toHaveBeenNthCalledWith(1, { webgpuSupported: null });
    expect(updateState).toHaveBeenNthCalledWith(2, { webgpuSupported: true });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it.each([
    {
      caseName: 'lastError',
      respond: (callback: (response: any) => void) => {
        (chrome.runtime as any).lastError = { message: 'probe failed' };
        callback(undefined);
        (chrome.runtime as any).lastError = undefined;
      },
    },
    {
      caseName: 'a non-success response',
      respond: (callback: (response: any) => void) => callback({ status: 'error', error: 'nope' }),
    },
  ])('marks WebGPU unsupported when the re-check fails with $caseName', async ({ respond }) => {
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'CHECK_WEBGPU_SUPPORT') {
        respond(callback!);
        return undefined;
      }
      return undefined;
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GpuAccelerationPanel
          state={{ ...DEFAULT_POPUP_STATE, webgpuSupported: false }}
          updateState={updateState}
        />
      );
    });

    const recheck = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Re-check'
    )!;
    await act(async () => {
      recheck.click();
      await Promise.resolve();
    });

    expect(updateState).toHaveBeenLastCalledWith({ webgpuSupported: false });

    await act(async () => {
      root.unmount();
    });
    container.remove();
    errorSpy.mockRestore();
  });

  it('marks WebGPU unsupported after the re-check times out and ignores a late callback', async () => {
    vi.useFakeTimers();
    try {
      let lateCallback: ((response: any) => void) | undefined;
      (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
        if (message.type === 'CHECK_WEBGPU_SUPPORT') {
          lateCallback = callback;
          return undefined;
        }
        return undefined;
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      const updateState = vi.fn();

      await act(async () => {
        root.render(
          <GpuAccelerationPanel
            state={{ ...DEFAULT_POPUP_STATE, webgpuSupported: false }}
            updateState={updateState}
          />
        );
      });

      const recheck = Array.from(container.querySelectorAll('button')).find(
        (button) => button.textContent === 'Re-check'
      )!;
      await act(async () => {
        recheck.click();
      });
      expect(updateState).toHaveBeenCalledWith({ webgpuSupported: null });

      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      expect(updateState).toHaveBeenCalledWith({ webgpuSupported: false });

      updateState.mockClear();
      await act(async () => {
        lateCallback?.({ status: 'success', supported: true });
      });
      expect(updateState).not.toHaveBeenCalled();

      await act(async () => {
        root.unmount();
      });
      container.remove();
      warnSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('toggles webgpuMaster from the master switch', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GpuAccelerationPanel
          state={{ ...DEFAULT_POPUP_STATE, webgpuSupported: true, webgpuMaster: true }}
          updateState={updateState}
        />
      );
    });

    const masterSwitch = container.querySelector<HTMLButtonElement>('button.kites-switch-md')!;
    expect(masterSwitch.getAttribute('data-state')).toBe('checked');
    await act(async () => {
      masterSwitch.click();
    });

    expect(updateState).toHaveBeenCalledWith({ webgpuMaster: false });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('expands the granular config when the master box is clicked', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <GpuAccelerationPanel
          state={{ ...DEFAULT_POPUP_STATE, webgpuSupported: true, webgpuMaster: true }}
          updateState={vi.fn()}
        />
      );
    });

    expect(container.querySelectorAll('.kites-switch-sm').length).toBe(0);
    const masterBox = container.querySelector<HTMLDivElement>('.w-full.flex.items-center.justify-between.p-2\\.5');
    await act(async () => {
      masterBox?.click();
    });
    expect(container.querySelectorAll('.kites-switch-sm').length).toBe(5);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('disables the master switch when WebGPU is unsupported', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <GpuAccelerationPanel
          state={{ ...DEFAULT_POPUP_STATE, webgpuSupported: false, webgpuMaster: true }}
          updateState={vi.fn()}
        />
      );
    });

    const masterSwitch = container.querySelector<HTMLButtonElement>('button.kites-switch-md')!;
    expect(masterSwitch.disabled).toBe(true);
    expect(masterSwitch.getAttribute('data-disabled')).toBe('true');
    expect(masterSwitch.getAttribute('data-state')).toBe('unchecked');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it.each([
    {
      caseName: 'WebGPU is unsupported',
      state: { ...DEFAULT_POPUP_STATE, webgpuSupported: false, webgpuMaster: true },
    },
    {
      caseName: 'the master switch is off',
      state: { ...DEFAULT_POPUP_STATE, webgpuSupported: true, webgpuMaster: false },
    },
  ])('does not expand the granular config when $caseName', async ({ state }) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<GpuAccelerationPanel state={state} updateState={vi.fn()} />);
    });

    const masterBox = container.querySelector<HTMLDivElement>('.w-full.flex.items-center.justify-between.p-2\\.5');
    await act(async () => {
      masterBox?.click();
    });
    expect(container.querySelectorAll('.kites-switch-sm').length).toBe(0);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it.each([
    { supported: null, label: '...', showRecheck: false },
    { supported: false, label: 'Unsupported✗', showRecheck: true },
  ])('renders the $label status badge for webgpuSupported $supported', async ({ supported, label, showRecheck }) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <GpuAccelerationPanel
          state={{ ...DEFAULT_POPUP_STATE, webgpuSupported: supported }}
          updateState={vi.fn()}
        />
      );
    });

    expect(container.textContent).toContain(label);
    const recheck = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Re-check'
    );
    expect(Boolean(recheck)).toBe(showRecheck);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('shows the active engine name and VRAM estimate from the model registry', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <GpuAccelerationPanel
          state={{
            ...DEFAULT_POPUP_STATE,
            webgpuSupported: true,
            webgpuMaster: true,
            activeEngineId: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
          }}
          updateState={vi.fn()}
        />
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const masterBox = container.querySelector<HTMLDivElement>('.w-full.flex.items-center.justify-between.p-2\\.5');
    await act(async () => {
      masterBox?.click();
    });

    expect(container.textContent).toContain('Llama-3.2-1B-Instruct-q4f16_1-MLC • ~879 MB');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('falls back to default VRAM labels for unknown inpaint and bubble modes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <GpuAccelerationPanel
          state={{
            ...DEFAULT_POPUP_STATE,
            webgpuSupported: true,
            webgpuMaster: true,
            activeInpaintId: 'unknown-inpaint' as any,
            bubbleMode: 'unknown-bubble' as any,
          }}
          updateState={vi.fn()}
        />
      );
    });

    const masterBox = container.querySelector<HTMLDivElement>('.w-full.flex.items-center.justify-between.p-2\\.5');
    await act(async () => {
      masterBox?.click();
    });

    expect(container.textContent).toContain('Inpaint Engine • ~50 MB');
    expect(container.textContent).toContain('Off • 0 MB');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('shows the Precise Fill tier label and VRAM cost for the builtin stroke-fill inpaint tier', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <GpuAccelerationPanel
          state={{
            ...DEFAULT_POPUP_STATE,
            webgpuSupported: true,
            webgpuMaster: true,
            activeInpaintId: 'stroke-fill',
          }}
          updateState={vi.fn()}
        />
      );
    });

    const masterBox = container.querySelector<HTMLDivElement>('.w-full.flex.items-center.justify-between.p-2\\.5');
    await act(async () => {
      masterBox?.click();
    });

    expect(container.textContent).toContain('Precise Fill • 0 MB');
    expect(container.textContent).not.toContain('Inpaint Engine • ~50 MB');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('names the active Custom API instead of falling back to Google Translate', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <GpuAccelerationPanel
          state={{
            ...DEFAULT_POPUP_STATE,
            webgpuSupported: true,
            webgpuMaster: true,
            activeEngineId: 'api_123',
            customApis: [
              {
                id: 'api_123',
                provider: 'openai-compatible',
                modelName: 'deepseek-chat',
                apiKey: 'sk-test',
                baseUrl: 'https://api.deepseek.com/v1',
              },
            ],
          }}
          updateState={vi.fn()}
        />
      );
    });

    const masterBox = container.querySelector<HTMLDivElement>('.w-full.flex.items-center.justify-between.p-2\\.5');
    await act(async () => {
      masterBox?.click();
    });

    expect(container.textContent).toContain('openai-compatible/deepseek-chat • 0 MB');
    expect(container.textContent).not.toContain('Google Translate • 0 MB');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
