import type { ComponentProps } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserAccountInfo } from '../../shared/types';
import { AccountCard } from './AccountCard';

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
    expect(container.textContent).toContain('Kites Cloud Pass');
    expect(container.textContent).toContain('42 / 100 translations left');
    expect(container.textContent).toContain('Quota applies only to Cloud Shared Pool translations.');
    expect(container.textContent).toContain('Manga Reader');
    expect(container.textContent).toContain('reader@example.com');
    expect(container.textContent).toContain('Sign out');

    const tooltip = container.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toContain('do not use your Cloud Pass quota');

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

    expect(container.textContent).toContain('Cloud Shared Pool — 100 free translations/day');
    expect(container.textContent).not.toContain('translations left');
    expect(container.textContent).not.toContain('Quota applies only to Cloud Shared Pool translations.');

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
    expect(container.textContent).toContain('Kites Cloud Pass');
    expect(container.textContent).toContain('Sign in with Google');
    expect(container.textContent).toContain('Quota applies only to Cloud Shared Pool translations.');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('falls back to the compact summary when no engine is provided', async () => {
    const { container, root } = await renderAccountCard({ activeEngineId: undefined });

    expect(container.textContent).toContain('Cloud Shared Pool — 42 / 100 left');
    expect(container.textContent).not.toContain('Sign out');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
