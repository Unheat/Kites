import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../shared/constants';
import { DEFAULT_POPUP_STATE } from '../../shared/types';
import { studioStore } from './studioStore';

beforeEach(() => {
  studioStore.setState({
    syncWithGlobal: true,
    selectedInpaintEngineId: DEFAULT_POPUP_STATE.activeInpaintId,
    selectedOcrEngineId: DEFAULT_POPUP_STATE.activeOcrId,
    selectedTranslationEngineId: DEFAULT_POPUP_STATE.activeEngineId,
    selectedColorEngineId: DEFAULT_POPUP_STATE.activeColorId ?? 'none',
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Studio global settings hydration', () => {
  it('reads the normalized popup state instead of the raw storage object', async () => {
    const sendMessage = vi.fn((_message: unknown, callback: (state: unknown) => void) => {
      callback({
        ...DEFAULT_POPUP_STATE,
        activeInpaintId: 'aotgan',
        activeOcrId: 'v6-medium',
        activeEngineId: 'cloudflare-translate',
        activeColorId: 'none',
      });
    });
    const storageGet = vi.fn((_key: string, callback: (value: unknown) => void) => {
      callback({
        [STORAGE_KEYS.POPUP_STATE]: {
          ...DEFAULT_POPUP_STATE,
          activeInpaintId: 'aot',
          activeOcrId: 'paddle-dbnet',
          activeEngineId: 'stale-engine',
          activeColorId: 'manga-colorization-v2',
        },
      });
    });
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      storage: { local: { get: storageGet } },
    });

    studioStore.hydrateFromStorage();

    await vi.waitFor(() => expect(studioStore.getState().selectedInpaintEngineId).toBe('aotgan'));
    expect(studioStore.getState().selectedOcrEngineId).toBe('v6-medium');
    expect(studioStore.getState().selectedTranslationEngineId).toBe('cloudflare-translate');
    expect(studioStore.getState().selectedColorEngineId).toBe('none');
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'GET_POPUP_STATE' }),
      expect.any(Function),
    );
    expect(storageGet).not.toHaveBeenCalled();
  });

  it('rehydrates when popup settings change while Studio stays open', async () => {
    let storageListener: ((changes: unknown, areaName: string) => void) | undefined;
    const removeListener = vi.fn();
    const sendMessage = vi.fn((_message: unknown, callback: (state: unknown) => void) => {
      callback({
        ...DEFAULT_POPUP_STATE,
        activeInpaintId: 'telea',
        activeOcrId: 'v6-small',
        activeEngineId: 'gg-translate',
        activeColorId: 'none',
      });
    });
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      storage: {
        local: { get: vi.fn() },
        onChanged: {
          addListener: (listener: typeof storageListener) => {
            storageListener = listener;
          },
          removeListener,
        },
      },
    });

    const unsubscribe = studioStore.subscribeToGlobalState();

    await vi.waitFor(() => expect(studioStore.getState().selectedInpaintEngineId).toBe('telea'));
    sendMessage.mockImplementation((_message: unknown, callback: (state: unknown) => void) => {
      callback({
        ...DEFAULT_POPUP_STATE,
        activeInpaintId: 'stroke-fill',
        activeOcrId: 'v6-tiny',
        activeEngineId: 'gg-translate',
        activeColorId: 'none',
      });
    });

    storageListener?.({ [STORAGE_KEYS.POPUP_STATE]: { newValue: { activeInpaintId: 'stroke-fill' } } }, 'local');

    await vi.waitFor(() => expect(studioStore.getState().selectedInpaintEngineId).toBe('stroke-fill'));
    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(storageListener);
  });

  it('ignores popup state when chrome.runtime.lastError is set', () => {
    const runtime: Record<string, unknown> = {
      sendMessage: (_message: unknown, callback: (state: unknown) => void) => {
        runtime.lastError = { message: 'failed' };
        callback({ ...DEFAULT_POPUP_STATE, activeInpaintId: 'aotgan' });
      },
    };
    vi.stubGlobal('chrome', { runtime, storage: { local: { get: vi.fn() } } });

    studioStore.hydrateFromStorage();

    expect(studioStore.getState().selectedInpaintEngineId).toBe(DEFAULT_POPUP_STATE.activeInpaintId);
  });

  it('ignores an undefined popup state response', () => {
    const sendMessage = vi.fn((_message: unknown, callback: (state: unknown) => void) => {
      callback(undefined);
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage }, storage: { local: { get: vi.fn() } } });

    studioStore.hydrateFromStorage();

    expect(studioStore.getState().selectedInpaintEngineId).toBe(DEFAULT_POPUP_STATE.activeInpaintId);
  });

  it('does nothing when chrome is undefined', () => {
    vi.stubGlobal('chrome', undefined);
    expect(() => studioStore.hydrateFromStorage()).not.toThrow();
    expect(studioStore.getState().selectedInpaintEngineId).toBe(DEFAULT_POPUP_STATE.activeInpaintId);
  });

  it('ignores popup state when syncWithGlobal is disabled', () => {
    studioStore.setState({ syncWithGlobal: false });
    const sendMessage = vi.fn((_message: unknown, callback: (state: unknown) => void) => {
      callback({ ...DEFAULT_POPUP_STATE, activeInpaintId: 'aotgan' });
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage }, storage: { local: { get: vi.fn() } } });

    studioStore.hydrateFromStorage();

    expect(studioStore.getState().selectedInpaintEngineId).toBe(DEFAULT_POPUP_STATE.activeInpaintId);
  });

  it('keeps current selections for missing fields in a partial popup state', () => {
    const sendMessage = vi.fn((_message: unknown, callback: (state: unknown) => void) => {
      callback({ activeInpaintId: 'aotgan' });
    });
    vi.stubGlobal('chrome', { runtime: { sendMessage }, storage: { local: { get: vi.fn() } } });

    studioStore.hydrateFromStorage();

    expect(studioStore.getState().selectedInpaintEngineId).toBe('aotgan');
    expect(studioStore.getState().selectedOcrEngineId).toBe(DEFAULT_POPUP_STATE.activeOcrId);
    expect(studioStore.getState().selectedTranslationEngineId).toBe(DEFAULT_POPUP_STATE.activeEngineId);
    expect(studioStore.getState().selectedColorEngineId).toBe(DEFAULT_POPUP_STATE.activeColorId ?? 'none');
  });

  it('falls back to hydration when chrome.storage.onChanged is unavailable', async () => {
    const sendMessage = vi.fn((_message: unknown, callback: (state: unknown) => void) => {
      callback({ ...DEFAULT_POPUP_STATE, activeInpaintId: 'telea' });
    });
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      storage: { local: { get: vi.fn() } },
    });

    const unsubscribe = studioStore.subscribeToGlobalState();

    await vi.waitFor(() => expect(studioStore.getState().selectedInpaintEngineId).toBe('telea'));
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(() => unsubscribe()).not.toThrow();
  });

  it('rehydrates only for local popup-state storage changes', async () => {
    let storageListener: ((changes: unknown, areaName: string) => void) | undefined;
    const sendMessage = vi.fn((_message: unknown, callback: (state: unknown) => void) => {
      callback({ ...DEFAULT_POPUP_STATE, activeInpaintId: 'telea' });
    });
    vi.stubGlobal('chrome', {
      runtime: { sendMessage },
      storage: {
        local: { get: vi.fn() },
        onChanged: {
          addListener: (listener: typeof storageListener) => {
            storageListener = listener;
          },
          removeListener: vi.fn(),
        },
      },
    });

    const unsubscribe = studioStore.subscribeToGlobalState();
    expect(sendMessage).toHaveBeenCalledTimes(1);

    storageListener?.({ otherKey: { newValue: 1 } }, 'local');
    storageListener?.({ [STORAGE_KEYS.POPUP_STATE]: { newValue: {} } }, 'sync');
    expect(sendMessage).toHaveBeenCalledTimes(1);

    storageListener?.({ [STORAGE_KEYS.POPUP_STATE]: { newValue: {} } }, 'local');
    expect(sendMessage).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('persists all four engine categories when syncWithGlobal is enabled', async () => {
    const get = vi.fn().mockResolvedValue({ [STORAGE_KEYS.POPUP_STATE]: { existing: true } });
    const set = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', { storage: { local: { get, set } } });

    studioStore.setEngineSelection('inpaint', 'aotgan');
    studioStore.setEngineSelection('ocr', 'v6-medium');
    studioStore.setEngineSelection('translation', 'cloudflare-translate');
    studioStore.setEngineSelection('color', 'none');

    expect(studioStore.getState().selectedInpaintEngineId).toBe('aotgan');
    expect(studioStore.getState().selectedOcrEngineId).toBe('v6-medium');
    expect(studioStore.getState().selectedTranslationEngineId).toBe('cloudflare-translate');
    expect(studioStore.getState().selectedColorEngineId).toBe('none');
    await vi.waitFor(() => expect(set).toHaveBeenCalledTimes(4));
    const persisted = set.mock.calls.map((call) => call[0][STORAGE_KEYS.POPUP_STATE]);
    expect(persisted).toEqual(expect.arrayContaining([
      expect.objectContaining({ activeInpaintId: 'aotgan' }),
      expect.objectContaining({ activeOcrId: 'v6-medium' }),
      expect.objectContaining({ activeEngineId: 'cloudflare-translate' }),
      expect.objectContaining({ activeColorId: 'none' }),
    ]));
  });

  it('does not persist engine selections when syncWithGlobal is disabled', async () => {
    const get = vi.fn().mockResolvedValue({});
    const set = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', { storage: { local: { get, set } } });
    studioStore.setState({ syncWithGlobal: false });

    studioStore.setEngineSelection('ocr', 'v6-small');

    expect(studioStore.getState().selectedOcrEngineId).toBe('v6-small');
    await Promise.resolve();
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });
});