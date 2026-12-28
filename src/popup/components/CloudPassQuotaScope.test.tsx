import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POPUP_STATE, type PopupState, type UserAccountInfo } from '../../shared/types';
import { PopupStateContext } from '../services/PopupStateContext';
import SettingsView from './SettingsView';

const SIGNED_IN_ACCOUNT: UserAccountInfo = {
  provider: 'google',
  email: 'reader@example.com',
  name: 'Manga Reader',
  sub: 'user-1',
  signedIn: true,
  quotaRemaining: 42,
};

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
    if (message.type === 'REFRESH_CLOUD_QUOTA') {
      callback?.({ success: true, quota: { remaining: 42, resetsAt: 0 } });
      return undefined;
    }
    if (message.type === 'SIGN_OUT_GOOGLE') {
      callback?.({ success: true });
      return undefined;
    }
    return undefined;
  });
});

async function renderEnginesTab(state: PopupState, updateState = vi.fn()) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <PopupStateContext.Provider value={state}>
        <SettingsView state={state} updateState={updateState} />
      </PopupStateContext.Provider>
    );
  });
  return { container, root };
}

describe('SettingsView Cloud Pass account wiring', () => {
  it('resets the active engine and filters the fallback chain when signing out of Cloud Shared Pool', async () => {
    const updateState = vi.fn();
    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeEngineId: 'cloudflare-translate',
      fallbackChain: ['cloudflare-translate', 'gg-translate'],
      userAccount: SIGNED_IN_ACCOUNT,
    };
    const { container, root } = await renderEnginesTab(state, updateState);
    updateState.mockClear();

    const signOutButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Sign out'
    ) as HTMLButtonElement;
    await act(async () => {
      signOutButton.click();
      await Promise.resolve();
    });

    expect(updateState).toHaveBeenCalledTimes(1);
    expect(updateState).toHaveBeenCalledWith({
      userAccount: undefined,
      activeEngineId: DEFAULT_POPUP_STATE.activeEngineId,
      fallbackChain: ['gg-translate'],
    });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
