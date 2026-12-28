import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  GoogleOAuthStrategy,
  AUTH_STORAGE_KEY,
  AUTH_STORAGE_EXPIRES_KEY,
} from './GoogleOAuthStrategy';
import { STORAGE_KEYS } from '../../shared/constants';

describe('GoogleOAuthStrategy', () => {
  let strategy: GoogleOAuthStrategy;
  let mockStorage: Record<string, any>;
  const originalFetch = globalThis.fetch;
  const originalChrome = (globalThis as any).chrome;

  beforeEach(() => {
    strategy = new GoogleOAuthStrategy();
    mockStorage = {};

    globalThis.fetch = vi.fn();

    // Mock Chrome Extension API environment
    (globalThis as any).chrome = {
      runtime: {
        lastError: null,
        getManifest: vi.fn(() => ({
          oauth2: {
            client_id: 'test-client-id.apps.googleusercontent.com',
            scopes: ['https://www.googleapis.com/auth/userinfo.email', 'openid'],
          },
        })),
      },
      identity: {
        getRedirectURL: vi.fn(() => 'https://test-ext-id.chromiumapp.org/'),
        launchWebAuthFlow: vi.fn(),
        getAuthToken: vi.fn(),
        removeCachedAuthToken: vi.fn((_opts, cb) => cb && cb()),
      },
      storage: {
        local: {
          get: vi.fn((keys: string | string[]) => {
            const keyList = Array.isArray(keys) ? keys : [keys];
            const result: Record<string, any> = {};
            for (const k of keyList) {
              if (k in mockStorage) result[k] = mockStorage[k];
            }
            return Promise.resolve(result);
          }),
          set: vi.fn((data: Record<string, any>) => {
            Object.assign(mockStorage, data);
            return Promise.resolve();
          }),
          remove: vi.fn((keys: string[]) => {
            for (const k of keys) delete mockStorage[k];
            return Promise.resolve();
          }),
        },
      },
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    (globalThis as any).chrome = originalChrome;
    vi.restoreAllMocks();
  });

  describe('signIn', () => {
    it('successfully signs in using launchWebAuthFlow and returns user account info', async () => {
      // 1. Mock launchWebAuthFlow success with redirect URL
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        cb('https://test-ext-id.chromiumapp.org/#access_token=mock-access-token-123&expires_in=3600&token_type=Bearer');
      });

      // 2. Mock Google UserInfo endpoint
      (globalThis.fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          email: 'reader@example.com',
          name: 'Manga Reader',
          picture: 'https://example.com/avatar.jpg',
          sub: 'google-sub-456',
        }),
      });

      const userAccount = await strategy.signIn();

      expect(userAccount).toEqual({
        provider: 'google',
        email: 'reader@example.com',
        name: 'Manga Reader',
        picture: 'https://example.com/avatar.jpg',
        sub: 'google-sub-456',
        signedIn: true,
      });

      // Verify token was stored in local storage
      expect(mockStorage[AUTH_STORAGE_KEY]).toBe('mock-access-token-123');
      expect(mockStorage[AUTH_STORAGE_EXPIRES_KEY]).toBeGreaterThan(Date.now());

      // Verify launchWebAuthFlow called with prompt=select_account
      expect(chrome.identity.launchWebAuthFlow).toHaveBeenCalledWith(
        expect.objectContaining({
          interactive: true,
          url: expect.stringContaining('prompt=select_account'),
        }),
        expect.any(Function)
      );

      // Verify getAuthToken was NOT called because launchWebAuthFlow succeeded
      expect(chrome.identity.getAuthToken).not.toHaveBeenCalled();
    });

    it('handles user cancellation in launchWebAuthFlow without invoking fallback', async () => {
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = { message: 'The user did not approve access.' };
        cb(undefined);
      });

      await expect(strategy.signIn()).rejects.toThrow('Google sign-in was cancelled');

      // Crucial: do not trigger secondary prompt if user explicitly cancelled
      expect(chrome.identity.getAuthToken).not.toHaveBeenCalled();
    });

    it('falls back to getAuthToken if launchWebAuthFlow encounters technical failure', async () => {
      // 1. launchWebAuthFlow fails with configuration/redirect error
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = { message: 'redirect_uri_mismatch or unsupported' };
        cb(undefined);
      });

      // 2. getAuthToken fallback succeeds
      (chrome.identity.getAuthToken as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = null;
        cb('fallback-chrome-token');
      });

      // 3. Userinfo fetch
      (globalThis.fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          email: 'chrome_user@example.com',
          name: 'Chrome User',
          sub: 'sub-789',
        }),
      });

      const userAccount = await strategy.signIn();
      expect(userAccount.email).toBe('chrome_user@example.com');
      expect(mockStorage[AUTH_STORAGE_KEY]).toBe('fallback-chrome-token');
      expect(chrome.identity.getAuthToken).toHaveBeenCalledWith(
        { interactive: true },
        expect.any(Function)
      );
    });

    it('throws error if userinfo API returns non-200', async () => {
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        cb('https://test-ext-id.chromiumapp.org/#access_token=bad-token&expires_in=3600');
      });

      (globalThis.fetch as any).mockResolvedValueOnce({
        ok: false,
        status: 401,
      });

      await expect(strategy.signIn()).rejects.toThrow('Failed to fetch user profile: HTTP 401');
    });

    it('throws when both launchWebAuthFlow and getAuthToken fail', async () => {
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = { message: 'redirect_uri_mismatch' };
        cb(undefined);
      });
      (chrome.identity.getAuthToken as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = { message: 'Not signed in to Chrome' };
        cb(undefined);
      });

      await expect(strategy.signIn()).rejects.toThrow('Not signed in to Chrome');
    });

    it('throws when both identity flows are unavailable', async () => {
      delete (chrome.identity as any).launchWebAuthFlow;
      delete (chrome.identity as any).getAuthToken;

      await expect(strategy.signIn()).rejects.toThrow('Could not acquire Google OAuth token');
    });

    it('falls back to getAuthToken when the redirect carries no token', async () => {
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = null;
        cb('https://test-ext-id.chromiumapp.org/');
      });
      (chrome.identity.getAuthToken as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = null;
        cb('fallback-after-empty-redirect');
      });
      (globalThis.fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => ({ email: 'fallback@example.com', sub: 'sub-fallback' }),
      });

      const account = await strategy.signIn();
      expect(account.email).toBe('fallback@example.com');
      expect(mockStorage[AUTH_STORAGE_KEY]).toBe('fallback-after-empty-redirect');
    });

    it('treats an access_denied redirect error as user cancellation without fallback', async () => {
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = null;
        cb('https://test-ext-id.chromiumapp.org/#error=access_denied');
      });

      await expect(strategy.signIn()).rejects.toThrow('Google sign-in was cancelled');
      expect(chrome.identity.getAuthToken).not.toHaveBeenCalled();
    });

    it('rejects when the userinfo request fails at the network layer', async () => {
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = null;
        cb('https://test-ext-id.chromiumapp.org/#access_token=net-token&expires_in=3600');
      });
      (globalThis.fetch as any).mockRejectedValueOnce(new Error('Network down'));

      await expect(strategy.signIn()).rejects.toThrow('Network down');
    });

    it('falls back to default scopes when the manifest declares none', async () => {
      (chrome.runtime.getManifest as any).mockReturnValue({ oauth2: { client_id: 'id', scopes: [] } });
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((opts: any, cb: any) => {
        expect(opts.url).toContain(encodeURIComponent('https://www.googleapis.com/auth/userinfo.profile'));
        (chrome.runtime as any).lastError = null;
        cb('https://test-ext-id.chromiumapp.org/#access_token=scope-token&expires_in=3600');
      });
      (globalThis.fetch as any).mockResolvedValueOnce({
        ok: true,
        json: async () => ({ email: 'scope@example.com', sub: 'sub-scope' }),
      });

      await strategy.signIn();
      expect(mockStorage[AUTH_STORAGE_KEY]).toBe('scope-token');
    });
  });

  describe('signOut', () => {
    it('revokes remote token, clears Chrome cache, and wipes storage', async () => {
      mockStorage[AUTH_STORAGE_KEY] = 'token-to-delete';
      mockStorage[AUTH_STORAGE_EXPIRES_KEY] = Date.now() + 3600_000;

      (globalThis.fetch as any).mockResolvedValueOnce({ ok: true });

      await strategy.signOut();

      // Revoke endpoint hit
      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringContaining('https://oauth2.googleapis.com/revoke?token=token-to-delete'),
        expect.any(Object)
      );

      // Chrome token cache cleared
      expect(chrome.identity.removeCachedAuthToken).toHaveBeenCalledWith(
        { token: 'token-to-delete' },
        expect.any(Function)
      );

      // Storage cleared
      expect(mockStorage[AUTH_STORAGE_KEY]).toBeUndefined();
      expect(mockStorage[AUTH_STORAGE_EXPIRES_KEY]).toBeUndefined();
    });

    it('clears storage without revoking when no token is stored', async () => {
      (chrome.identity.getAuthToken as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = { message: 'Not signed in to Chrome' };
        cb(undefined);
      });

      await strategy.signOut();

      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(chrome.identity.removeCachedAuthToken).not.toHaveBeenCalled();
      expect(mockStorage[AUTH_STORAGE_KEY]).toBeUndefined();
    });

    it('still clears local state when remote revocation fails', async () => {
      mockStorage[AUTH_STORAGE_KEY] = 'token-to-delete';
      mockStorage[AUTH_STORAGE_EXPIRES_KEY] = Date.now() + 3600_000;
      (globalThis.fetch as any).mockRejectedValueOnce(new Error('offline'));

      await strategy.signOut();

      expect(mockStorage[AUTH_STORAGE_KEY]).toBeUndefined();
      expect(mockStorage[AUTH_STORAGE_EXPIRES_KEY]).toBeUndefined();
      expect(chrome.identity.removeCachedAuthToken).toHaveBeenCalled();
    });
  });

  describe('getValidToken', () => {
    it('returns unexpired token directly from storage', async () => {
      mockStorage[AUTH_STORAGE_KEY] = 'cached-valid-token';
      mockStorage[AUTH_STORAGE_EXPIRES_KEY] = Date.now() + 1800_000; // 30 min left

      const token = await strategy.getValidToken();
      expect(token).toBe('cached-valid-token');
      expect(chrome.identity.getAuthToken).not.toHaveBeenCalled();
      expect(chrome.identity.launchWebAuthFlow).not.toHaveBeenCalled();
    });

    it('attempts silent getAuthToken when cached token is expired', async () => {
      mockStorage[AUTH_STORAGE_KEY] = 'old-expired-token';
      mockStorage[AUTH_STORAGE_EXPIRES_KEY] = Date.now() - 1000; // expired

      (chrome.identity.getAuthToken as any).mockImplementation((_opts: any, cb: any) => {
        cb('refreshed-chrome-token');
      });

      const token = await strategy.getValidToken();
      expect(token).toBe('refreshed-chrome-token');
      expect(chrome.identity.getAuthToken).toHaveBeenCalledWith(
        { interactive: false },
        expect.any(Function)
      );
      expect(mockStorage[AUTH_STORAGE_KEY]).toBe('refreshed-chrome-token');
    });

    it.each([
      ['an expired cached token', { [AUTH_STORAGE_KEY]: 'old-expired-token', [AUTH_STORAGE_EXPIRES_KEY]: Date.now() - 1000 }],
      ['no cached token', {}],
    ])('returns undefined when getAuthToken fails with %s without launching conflicting web flows', async (_label, storage) => {
      Object.assign(mockStorage, storage);

      (chrome.identity.getAuthToken as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = { message: 'Not signed in to Chrome' };
        cb(undefined);
      });

      const token = await strategy.getValidToken();
      expect(token).toBeUndefined();
      // Crucial: getValidToken must never call launchWebAuthFlow to avoid blocking interactive flows
      expect(chrome.identity.launchWebAuthFlow).not.toHaveBeenCalled();
    });

    it('refreshes a cached token that expires within the 60s safety buffer', async () => {
      mockStorage[AUTH_STORAGE_KEY] = 'almost-expired-token';
      mockStorage[AUTH_STORAGE_EXPIRES_KEY] = Date.now() + 30_000;

      (chrome.identity.getAuthToken as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = null;
        cb('refreshed-buffer-token');
      });

      const token = await strategy.getValidToken();
      expect(token).toBe('refreshed-buffer-token');
      expect(chrome.identity.getAuthToken).toHaveBeenCalledWith({ interactive: false }, expect.any(Function));
    });

    it('returns a cached token without expiresAt as valid', async () => {
      mockStorage[AUTH_STORAGE_KEY] = 'no-expiry-token';

      const token = await strategy.getValidToken();
      expect(token).toBe('no-expiry-token');
      expect(chrome.identity.getAuthToken).not.toHaveBeenCalled();
    });

    it('falls back to generic getAuthToken when reading popup state throws', async () => {
      mockStorage[AUTH_STORAGE_KEY] = 'old-expired-token';
      mockStorage[AUTH_STORAGE_EXPIRES_KEY] = Date.now() - 1000;
      (chrome.storage.local.get as any)
        .mockImplementationOnce(async () => ({
          [AUTH_STORAGE_KEY]: 'old-expired-token',
          [AUTH_STORAGE_EXPIRES_KEY]: Date.now() - 1000,
        }))
        .mockRejectedValueOnce(new Error('storage locked'));

      (chrome.identity.getAuthToken as any).mockImplementation((opts: any, cb: any) => {
        expect(opts).toEqual({ interactive: false });
        (chrome.runtime as any).lastError = null;
        cb('generic-after-storage-error');
      });

      const token = await strategy.getValidToken();
      expect(token).toBe('generic-after-storage-error');
    });

    it('accepts an object token returned by getAuthToken', async () => {
      mockStorage[AUTH_STORAGE_KEY] = 'old-expired-token';
      mockStorage[AUTH_STORAGE_EXPIRES_KEY] = Date.now() - 1000;

      (chrome.identity.getAuthToken as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = null;
        cb({ token: 'object-shape-token' });
      });

      const token = await strategy.getValidToken();
      expect(token).toBe('object-shape-token');
      expect(mockStorage[AUTH_STORAGE_KEY]).toBe('object-shape-token');
    });

    it('attempts targeted silent getAuthToken with account ID when userAccount.sub is present in popupState', async () => {
      mockStorage[AUTH_STORAGE_KEY] = 'old-expired-token';
      mockStorage[AUTH_STORAGE_EXPIRES_KEY] = Date.now() - 1000;
      mockStorage[STORAGE_KEYS.POPUP_STATE] = {
        userAccount: {
          sub: 'google-sub-user-999',
          signedIn: true,
          email: 'custom@gmail.com',
        },
      };

      (chrome.identity.getAuthToken as any).mockImplementation((opts: any, cb: any) => {
        expect(opts).toEqual({
          account: { id: 'google-sub-user-999' },
          interactive: false,
        });
        cb('refreshed-multi-account-token');
      });

      const token = await strategy.getValidToken();
      expect(token).toBe('refreshed-multi-account-token');
      expect(mockStorage[AUTH_STORAGE_KEY]).toBe('refreshed-multi-account-token');
    });

    it('falls back to generic getAuthToken if targeted account refresh fails', async () => {
      mockStorage[AUTH_STORAGE_KEY] = 'old-expired-token';
      mockStorage[AUTH_STORAGE_EXPIRES_KEY] = Date.now() - 1000;
      mockStorage[STORAGE_KEYS.POPUP_STATE] = {
        userAccount: {
          sub: 'google-sub-user-999',
          signedIn: true,
        },
      };

      let callCount = 0;
      (chrome.identity.getAuthToken as any).mockImplementation((opts: any, cb: any) => {
        callCount++;
        if (callCount === 1) {
          expect(opts.account?.id).toBe('google-sub-user-999');
          (chrome.runtime as any).lastError = { message: 'Account not found in profile' };
          cb(undefined);
        } else {
          expect(opts.account).toBeUndefined();
          expect(opts.interactive).toBe(false);
          (chrome.runtime as any).lastError = undefined;
          cb('refreshed-fallback-token');
        }
      });

      const token = await strategy.getValidToken();
      expect(token).toBe('refreshed-fallback-token');
      expect(callCount).toBe(2);
    });
  });

  describe('concurrency and active flow handling', () => {
    it('deduplicates concurrent signIn calls into a single launchWebAuthFlow execution', async () => {
      let callbackHolder: any;
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        callbackHolder = cb;
      });

      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({
          email: 'concurrent@example.com',
          name: 'Concurrent User',
          sub: 'sub-concurrent',
        }),
      });

      const promise1 = strategy.signIn();
      const promise2 = strategy.signIn();

      expect(chrome.identity.launchWebAuthFlow).toHaveBeenCalledTimes(1);

      callbackHolder('https://test-ext-id.chromiumapp.org/#access_token=token-concurrent&expires_in=3600');

      const [res1, res2] = await Promise.all([promise1, promise2]);
      expect(res1.email).toBe('concurrent@example.com');
      expect(res2.email).toBe('concurrent@example.com');
    });

    it('does not fall back to getAuthToken if launchWebAuthFlow fails with active flow error', async () => {
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = { message: 'Only one web auth flow is allowed at a time.' };
        cb(undefined);
      });

      await expect(strategy.signIn()).rejects.toThrow('An authentication window is already in progress');
      expect(chrome.identity.getAuthToken).not.toHaveBeenCalled();
    });

    it('starts a fresh flow after a completed sign-in', async () => {
      (chrome.identity.launchWebAuthFlow as any).mockImplementation((_opts: any, cb: any) => {
        (chrome.runtime as any).lastError = null;
        cb('https://test-ext-id.chromiumapp.org/#access_token=token-again&expires_in=3600');
      });
      (globalThis.fetch as any).mockResolvedValue({
        ok: true,
        json: async () => ({ email: 'again@example.com', sub: 'sub-again' }),
      });

      await strategy.signIn();
      await strategy.signIn();

      expect(chrome.identity.launchWebAuthFlow).toHaveBeenCalledTimes(2);
    });
  });
});
