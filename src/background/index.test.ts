import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { STORAGE_KEYS } from '../shared/constants';

type MessageListener = (
  message: any,
  sender: any,
  sendResponse: (response?: any) => void,
) => boolean | void;

vi.mock('../db', () => ({
  db: {
    translationJobs: {
      where: vi.fn(),
      update: vi.fn(),
    },
    images: {},
    textBlocks: {},
    pageLayers: {},
  },
  cleanupOldJobs: vi.fn(),
}));

let messageListener: MessageListener | undefined;
let stored: Record<string, unknown> = {};
const setSpy = vi.fn(async (values: Record<string, unknown>) => {
  Object.assign(stored, values);
});

/**
 * Installs a minimal Chrome extension API stub for the background module.
 *
 * @returns Nothing; replaces `globalThis.chrome`.
 */
function installChromeStub(): void {
  (globalThis as any).chrome = {
    runtime: {
      onMessage: {
        addListener: (listener: MessageListener) => {
          messageListener = listener;
        },
      },
      onStartup: { addListener: vi.fn() },
      onInstalled: { addListener: vi.fn() },
      getURL: vi.fn((path: string) => `mock-url-${path}`),
      sendMessage: vi.fn().mockResolvedValue(undefined),
    },
    contextMenus: {
      onClicked: { addListener: vi.fn() },
      create: vi.fn(),
      removeAll: vi.fn(),
    },
    storage: {
      onChanged: { addListener: vi.fn() },
      local: {
        get: vi.fn(async (keys: string | string[]) => {
          const requested = Array.isArray(keys) ? keys : [keys];
          const result: Record<string, unknown> = {};
          for (const key of requested) {
            if (key in stored) result[key] = stored[key];
          }
          return result;
        }),
        set: setSpy,
        remove: vi.fn(async () => {}),
      },
    },
    tabs: {
      query: vi.fn(),
      sendMessage: vi.fn(),
      onRemoved: { addListener: vi.fn() },
    },
    commands: { onCommand: { addListener: vi.fn() } },
  };
}

/**
 * Dispatches one runtime message through the registered background listener.
 *
 * @param message - Message payload to deliver.
 * @returns The response sent by the handler.
 */
function dispatch(message: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!messageListener) {
      reject(new Error('Background message listener was not registered'));
      return;
    }
    const handled = messageListener(message, {}, resolve);
    if (handled !== true) reject(new Error(`Message ${String(message.type)} was not handled asynchronously`));
  });
}

describe('background cloud auth and quota messages', () => {
  beforeAll(async () => {
    installChromeStub();
    await import('./index');
  });

  beforeEach(() => {
    stored = {};
    setSpy.mockClear();
  });

  it('returns the stored token expiry alongside the auth token', async () => {
    const expiresAt = Date.now() + 30 * 60 * 1000;
    stored[STORAGE_KEYS.AUTH_TOKEN] = 'google-token';
    stored[STORAGE_KEYS.AUTH_EXPIRES_AT] = expiresAt;

    await expect(dispatch({
      type: 'GET_AUTH_TOKEN',
      target: 'background',
      source: 'offscreen',
      request: true,
    })).resolves.toEqual({ success: true, token: 'google-token', expiresAt });
  });

  it('omits the expiry when no auth token is available', async () => {
    await expect(dispatch({
      type: 'GET_AUTH_TOKEN',
      target: 'background',
      source: 'offscreen',
      request: true,
    })).resolves.toEqual({ success: false, token: '' });
  });

  it('writes live quota headers into popup state', async () => {
    stored[STORAGE_KEYS.POPUP_STATE] = {
      targetLang: 'en',
      userAccount: { quotaRemaining: 1, quotaResetsAt: 100, email: 'user@example.com' },
    };

    await expect(dispatch({
      type: 'SYNC_CLOUD_QUOTA',
      target: 'background',
      source: 'offscreen',
      remaining: 42,
      resetsAt: 123456,
    })).resolves.toEqual({ success: true });

    expect(stored[STORAGE_KEYS.POPUP_STATE]).toEqual({
      targetLang: 'en',
      userAccount: { quotaRemaining: 42, quotaResetsAt: 123456, email: 'user@example.com' },
    });
    expect(setSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects a non-numeric remaining quota without writing state', async () => {
    stored[STORAGE_KEYS.POPUP_STATE] = {
      userAccount: { quotaRemaining: 1 },
    };

    await expect(dispatch({
      type: 'SYNC_CLOUD_QUOTA',
      target: 'background',
      source: 'offscreen',
      remaining: 'not-a-number',
    })).resolves.toEqual({ success: false, error: 'Invalid quota remaining' });

    expect(setSpy).not.toHaveBeenCalled();
  });

  it('does not create popup state when the user is signed out', async () => {
    await expect(dispatch({
      type: 'SYNC_CLOUD_QUOTA',
      target: 'background',
      source: 'offscreen',
      remaining: 5,
    })).resolves.toEqual({ success: false });

    expect(setSpy).not.toHaveBeenCalled();
  });
});
