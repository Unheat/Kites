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
    return undefined;
  });
});

async function renderEnginesTab(state: PopupState) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <PopupStateContext.Provider value={state}>
        <SettingsView state={state} updateState={vi.fn()} />
      </PopupStateContext.Provider>
    );
  });
  return { container, root };
}

describe('Engines tab Cloud Pass quota scope', () => {
  it('shows the full Cloud Pass card when Cloud Shared Pool is the selected engine', async () => {
    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeEngineId: 'cloudflare-translate',
      userAccount: SIGNED_IN_ACCOUNT,
    };
    const { container, root } = await renderEnginesTab(state);

    expect(container.textContent).toContain('Cloud Shared Pool');
    expect(container.textContent).toContain('Kites Cloud Pass');
    expect(container.textContent).toContain('42 / 100 translations left');
    expect(container.textContent).toContain('Quota applies only to Cloud Shared Pool translations.');
    expect(container.textContent).toContain('Sign out');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('collapses the Cloud Pass card to a scoped summary when another engine is selected', async () => {
    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeEngineId: 'gg-translate',
      userAccount: SIGNED_IN_ACCOUNT,
    };
    const { container, root } = await renderEnginesTab(state);

    expect(container.textContent).toContain('Cloud Shared Pool — 42 / 100 left');
    expect(container.textContent).not.toContain('translations left');
    expect(container.textContent).not.toContain('Quota applies only to Cloud Shared Pool translations.');
    expect(container.textContent).not.toContain('Sign out');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
