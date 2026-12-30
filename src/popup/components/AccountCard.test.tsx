import type { ComponentProps } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserAccountInfo } from '../../shared/types';
import { DEFAULT_POPUP_STATE } from '../../shared/types';
import { AccountCard } from './AccountCard';
import { PopupStateContext } from '../services/PopupStateContext';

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
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
    if (message.type === 'REFRESH_CLOUD_QUOTA') {
      callback?.({ success: true, quota: { remaining: 42, resetsAt: 0 } });
      return undefined;
    }
    if (message.type === 'SIGN_IN_GOOGLE') {
      callback?.({ success: true, userAccount: SIGNED_IN_ACCOUNT });
      return undefined;
    }
    if (message.type === 'SIGN_OUT_GOOGLE') {
      callback?.({ success: true });
      return undefined;
    }
    return undefined;
  });
});

async function renderAccountCard(props: Partial<ComponentProps<typeof AccountCard>> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const onAccountChange = vi.fn();
  await act(async () => {
    root.render(
      <AccountCard
        userAccount={SIGNED_IN_ACCOUNT}
        onAccountChange={onAccountChange}
        {...props}
      />
    );
  });
  return { container, root, onAccountChange };
}

describe('AccountCard Cloud Pass scope', () => {
  it('shows the full Cloud Pass card scoped to Cloud Shared Pool when that engine is selected', async () => {
    const { container, root } = await renderAccountCard({ activeEngineId: 'cloudflare-translate' });

    expect(container.textContent).toContain('Cloud Shared Pool');
    expect(container.textContent).not.toContain('Kites Cloud Pass');
    expect(container.textContent).not.toContain('Active');
    expect(container.textContent).toContain('42 / 100 translations left');
    expect(container.textContent).not.toContain('Quota applies only to Cloud Shared Pool translations.');
    expect(container.textContent).toContain('Manga Reader');
    expect(container.textContent).toContain('reader@example.com');
    expect(container.textContent).toContain('Sign out');

    expect(container.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
    const quotaLabel = Array.from(container.querySelectorAll('span')).find(
      (span) => span.textContent?.trim() === '42 / 100 translations left'
    );
    const quotaRow = quotaLabel?.parentElement;
    const trigger = quotaRow?.querySelector<HTMLElement>('[role="button"]');
    expect(trigger?.textContent?.trim()).toBe('?');
    expect(trigger?.getAttribute('aria-label')).toBeTruthy();
    expect(quotaRow?.querySelector('[role="tooltip"]')?.textContent).toContain('do not use your Cloud Pass quota');

    await act(async () => {
      trigger?.focus();
    });
    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => {
      trigger?.blur();
    });
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('collapses to a one-line Cloud Shared Pool summary when another engine is selected', async () => {
    const { container, root } = await renderAccountCard({ activeEngineId: 'gg-translate' });

    expect(container.textContent).toContain('Cloud Shared Pool — 42 / 100 left');
    expect(container.textContent).not.toContain('translations left');
    expect(container.textContent).not.toContain('Quota applies only to Cloud Shared Pool translations.');
    expect(container.querySelector('[role="tooltip"]')).toBeNull();
    expect(container.textContent).not.toContain('Sign out');
    expect(container.textContent).not.toContain('reader@example.com');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('shows a compact sign-in row when signed out and another engine is selected', async () => {
    const { container, root, onAccountChange } = await renderAccountCard({
      activeEngineId: 'gg-translate',
      userAccount: undefined,
    });

    expect(container.textContent).toContain('Cloud Shared Pool — 100 free/day');
    expect(container.textContent).not.toContain('translations left');
    expect(container.textContent).not.toContain('Quota applies only to Cloud Shared Pool translations.');
    expect(container.querySelector('[role="tooltip"]')).toBeNull();

    const signInButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Sign in'
    );
    expect(signInButton).toBeDefined();

    await act(async () => {
      signInButton?.click();
    });

    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: 'SIGN_IN_GOOGLE' }, expect.any(Function));
    expect(onAccountChange).toHaveBeenCalledWith(SIGNED_IN_ACCOUNT);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('shows the scoped sign-in card with the quota hint when Cloud Shared Pool is selected and signed out', async () => {
    const { container, root } = await renderAccountCard({
      activeEngineId: 'cloudflare-translate',
      userAccount: undefined,
    });

    expect(container.textContent).toContain('Cloud Shared Pool');
    expect(container.textContent).not.toContain('Kites Cloud Pass');
    expect(container.textContent).toContain('Sign in with Google');
    expect(container.textContent).not.toContain('Quota applies only to Cloud Shared Pool translations.');

    expect(container.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
    const unlockText = Array.from(container.querySelectorAll('strong')).find(
      (strong) => strong.textContent?.includes('100 free cloud translations/day')
    );
    expect(unlockText?.parentElement?.querySelector('[role="button"]')?.textContent?.trim()).toBe('?');
    expect(unlockText?.parentElement?.querySelector('[role="tooltip"]')?.textContent).toContain(
      'do not use your Cloud Pass quota'
    );

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('falls back to the compact summary when no engine is provided', async () => {
    const { container, root } = await renderAccountCard({ activeEngineId: undefined });

    expect(container.textContent).toContain('Cloud Shared Pool — 42 / 100 left');
    expect(container.textContent).not.toContain('Sign out');
    expect(container.querySelector('[role="tooltip"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('falls back to the popup state context when activeEngineId is omitted', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <PopupStateContext.Provider value={{ ...DEFAULT_POPUP_STATE, activeEngineId: 'cloudflare-translate' }}>
          <AccountCard userAccount={SIGNED_IN_ACCOUNT} onAccountChange={vi.fn()} />
        </PopupStateContext.Provider>
      );
    });

    expect(container.textContent).toContain('Cloud Shared Pool');
    expect(container.textContent).not.toContain('Kites Cloud Pass');
    expect(container.textContent).toContain('42 / 100 translations left');
    expect(container.textContent).toContain('Sign out');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it.each([
    ['an error response', (_runtime: any) => ({ success: false, error: 'Denied' }), 'Denied'],
    ['lastError', (runtime: any) => {
      runtime.lastError = { message: 'Network failed' };
      return undefined;
    }, 'Network failed'],
  ])('shows the sign-in failure for %s without changing the account', async (_label, makeResponse, expectedError) => {
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'SIGN_IN_GOOGLE') {
        const response = makeResponse(chrome.runtime);
        callback?.(response);
        (chrome.runtime as any).lastError = undefined;
      }
      return undefined;
    });
    const { container, root, onAccountChange } = await renderAccountCard({
      activeEngineId: 'gg-translate',
      userAccount: undefined,
    });

    const signInButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Sign in'
    );
    await act(async () => {
      signInButton?.click();
    });

    expect(container.textContent).toContain(expectedError);
    expect(onAccountChange).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('calls onAccountChange with undefined after a successful sign-out', async () => {
    const { container, root, onAccountChange } = await renderAccountCard({ activeEngineId: 'cloudflare-translate' });

    const signOutButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Sign out')
    );
    await act(async () => {
      signOutButton?.click();
    });

    expect(onAccountChange).toHaveBeenCalledWith(undefined);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('shows an error when sign-out fails', async () => {
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'SIGN_OUT_GOOGLE') {
        callback?.({ success: false, error: 'Sign out failed remotely' });
      }
      return undefined;
    });
    const { container, root, onAccountChange } = await renderAccountCard({ activeEngineId: 'cloudflare-translate' });

    const signOutButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Sign out')
    );
    await act(async () => {
      signOutButton?.click();
    });

    expect(container.textContent).toContain('Sign out failed remotely');
    expect(onAccountChange).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('updates the quota through onAccountChange when the mount refresh succeeds', async () => {
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'REFRESH_CLOUD_QUOTA') {
        callback?.({ success: true, quota: { remaining: 7, resetsAt: 123 } });
      }
      return undefined;
    });
    const { container, root, onAccountChange } = await renderAccountCard({ activeEngineId: 'cloudflare-translate' });

    expect(onAccountChange).toHaveBeenCalledWith({
      ...SIGNED_IN_ACCOUNT,
      quotaRemaining: 7,
      quotaResetsAt: 123,
    });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('ignores a failed quota refresh on mount', async () => {
    (chrome.runtime.sendMessage as any).mockImplementation((message: any, callback?: (response: any) => void) => {
      if (message.type === 'REFRESH_CLOUD_QUOTA') {
        callback?.({ success: false });
      }
      return undefined;
    });
    const { container, root, onAccountChange } = await renderAccountCard({ activeEngineId: 'cloudflare-translate' });

    expect(onAccountChange).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('defaults a signed-in account without quotaRemaining to 100', async () => {
    const { container, root } = await renderAccountCard({
      activeEngineId: 'cloudflare-translate',
      userAccount: { ...SIGNED_IN_ACCOUNT, quotaRemaining: undefined },
    });

    expect(container.textContent).toContain('100 / 100 translations left');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('renders the account picture when present and initials otherwise', async () => {
    const withPicture = await renderAccountCard({
      activeEngineId: 'cloudflare-translate',
      userAccount: { ...SIGNED_IN_ACCOUNT, picture: 'https://example.com/avatar.jpg' },
    });
    expect(withPicture.container.querySelector('img[alt="User"]')?.getAttribute('src')).toBe(
      'https://example.com/avatar.jpg'
    );
    await act(async () => {
      withPicture.root.unmount();
    });
    withPicture.container.remove();

    const withoutPicture = await renderAccountCard({
      activeEngineId: 'cloudflare-translate',
      userAccount: { ...SIGNED_IN_ACCOUNT, picture: undefined },
    });
    expect(withoutPicture.container.querySelector('img[alt="User"]')).toBeNull();
    expect(withoutPicture.container.textContent).toContain('M');
    await act(async () => {
      withoutPicture.root.unmount();
    });
    withoutPicture.container.remove();
  });
});
