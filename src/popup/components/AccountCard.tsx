import React, { useState } from 'react';
import type { UserAccountInfo } from '../../shared/types';
import { LogOut, Sparkles, CheckCircle2 } from 'lucide-react';
import HelpTooltip from './HelpTooltip';
import { usePopupState } from '../services/PopupStateContext';
import {
  CLOUD_PASS_DAILY_QUOTA,
  CLOUD_SHARED_POOL_ENGINE_ID,
  formatCloudQuota,
} from '../services/cloudPass';

interface AccountCardProps {
  userAccount?: UserAccountInfo;
  onAccountChange: (account?: UserAccountInfo) => void;
  /** Selected translation engine id; falls back to the popup state context when omitted. */
  activeEngineId?: string;
}

const CLOUD_POOL_TITLE = 'Cloud Shared Pool';
const CLOUD_PASS_BADGE = 'Kites Cloud Pass';
const CLOUD_QUOTA_SCOPE_HINT = 'Quota applies only to Cloud Shared Pool translations.';
const CLOUD_QUOTA_SCOPE_TOOLTIP =
  'Google Translate, WebGPU models, and custom APIs do not use your Cloud Pass quota.';

export const AccountCard: React.FC<AccountCardProps> = ({
  userAccount,
  onAccountChange,
  activeEngineId: activeEngineIdProp,
}) => {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const userAccountRef = React.useRef(userAccount);
  userAccountRef.current = userAccount;
  const onAccountChangeRef = React.useRef(onAccountChange);
  onAccountChangeRef.current = onAccountChange;
  const popupState = usePopupState();
  const activeEngineId = activeEngineIdProp ?? popupState?.activeEngineId;
  const isCloudPoolSelected = activeEngineId === CLOUD_SHARED_POOL_ENGINE_ID;

  // Automatically refresh live quota from worker on mount when signed in
  React.useEffect(() => {
    if (userAccount?.signedIn && typeof chrome !== 'undefined' && chrome?.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'REFRESH_CLOUD_QUOTA' }, (res) => {
        const latestAccount = userAccountRef.current;
        if (res?.success && res.quota && latestAccount) {
          onAccountChangeRef.current({
            ...latestAccount,
            quotaRemaining: res.quota.remaining,
            quotaResetsAt: res.quota.resetsAt
          });
        }
      });
    }
  }, [userAccount?.signedIn]);

  const handleSignIn = () => {
    setIsLoading(true);
    setError(null);

    chrome.runtime.sendMessage({ type: 'SIGN_IN_GOOGLE' }, (response) => {
      setIsLoading(false);
      if (chrome.runtime.lastError || !response?.success) {
        setError(response?.error || chrome.runtime.lastError?.message || 'Sign in cancelled');
      } else if (response.userAccount) {
        onAccountChange(response.userAccount);
      }
    });
  };

  const handleSignOut = () => {
    setIsLoading(true);
    setError(null);

    chrome.runtime.sendMessage({ type: 'SIGN_OUT_GOOGLE' }, (response) => {
      setIsLoading(false);
      if (response?.success) {
        onAccountChange(undefined);
      } else {
        setError(response?.error || 'Sign out failed');
      }
    });
  };

  const quotaRemaining = userAccount?.quotaRemaining ?? CLOUD_PASS_DAILY_QUOTA;

  const scopeHint = (
    <div className="flex items-start gap-1 text-[10px] text-[var(--color-muted)] leading-snug">
      <span>{CLOUD_QUOTA_SCOPE_HINT}</span>
      <HelpTooltip size="sm" width={200} content={CLOUD_QUOTA_SCOPE_TOOLTIP} />
    </div>
  );

  if (userAccount?.signedIn) {
    const initials = (userAccount.name || userAccount.email || 'U')
      .slice(0, 1)
      .toUpperCase();

    if (!isCloudPoolSelected) {
      return (
        <div className="px-2.5 py-1.5 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md flex items-center gap-1.5 text-[11px] min-w-0">
          <Sparkles className="w-3 h-3 text-[var(--color-editorial)] flex-shrink-0" />
          <span className="truncate">
            <span className="font-medium text-[var(--color-ink)]">{CLOUD_POOL_TITLE}</span>
            <span className="text-[var(--color-muted)]"> — {quotaRemaining} / {CLOUD_PASS_DAILY_QUOTA} left</span>
          </span>
        </div>
      );
    }

    return (
      <div className="p-2.5 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-[var(--color-editorial)] flex-shrink-0" />
            <span className="text-xs font-semibold tracking-wide uppercase text-[var(--color-ink)] truncate">
              {CLOUD_POOL_TITLE}
            </span>
          </div>
          <span className="text-[9px] font-semibold uppercase tracking-wide text-[var(--color-editorial)] bg-[var(--color-editorial)]/10 border border-[var(--color-editorial)]/20 px-1.5 py-0.5 rounded flex-shrink-0">
            {CLOUD_PASS_BADGE}
          </span>
        </div>

        <div className="flex items-center gap-2.5 pt-0.5">
          {userAccount.picture ? (
            <img
              src={userAccount.picture}
              alt="User"
              className="w-8 h-8 rounded-full border border-[var(--color-dust)]/50 object-cover flex-shrink-0"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="w-8 h-8 rounded-full bg-[var(--color-accent-fill)]/15 text-[var(--color-editorial)] font-bold text-xs flex items-center justify-center border border-[var(--color-editorial)]/30 flex-shrink-0">
              {initials}
            </div>
          )}

          <div className="flex-1 min-w-0">
            <div className="text-xs font-semibold text-[var(--color-ink)] truncate leading-tight">
              {userAccount.name || 'Google User'}
            </div>
            <div className="text-[11px] text-[var(--color-muted)] truncate leading-tight mt-0.5">
              {userAccount.email}
            </div>
          </div>

          <span className="flex items-center gap-1 text-[10px] font-medium text-[var(--color-success)] bg-emerald-500/10 px-1.5 py-0.5 rounded flex-shrink-0">
            <CheckCircle2 className="w-3 h-3" />
            Active
          </span>
        </div>

        <div className="pt-1 flex items-center justify-between">
          <span className="text-[10px] text-[var(--color-muted)] font-medium">
            {formatCloudQuota(userAccount.quotaRemaining)}
          </span>
          <button
            type="button"
            onClick={handleSignOut}
            disabled={isLoading}
            className="flex items-center gap-1 text-[11px] font-medium text-[var(--color-muted)] hover:text-[var(--color-editorial)] transition-colors py-0.5 px-1.5 rounded hover:bg-[var(--color-paper)]"
          >
            <LogOut className="w-3 h-3" />
            <span>{isLoading ? 'Signing out...' : 'Sign out'}</span>
          </button>
        </div>

        {scopeHint}

        {error && (
          <div className="text-[11px] text-[var(--color-danger)] bg-red-500/10 px-2 py-1 rounded">
            {error}
          </div>
        )}
      </div>
    );
  }

  if (!isCloudPoolSelected) {
    return (
      <div className="space-y-1">
        <div className="px-2.5 py-1.5 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md flex items-center justify-between gap-2 text-[11px] min-w-0">
          <span className="flex items-center gap-1.5 min-w-0">
            <Sparkles className="w-3 h-3 text-[var(--color-editorial)] flex-shrink-0" />
            <span className="truncate">
              <span className="font-medium text-[var(--color-ink)]">{CLOUD_POOL_TITLE}</span>
              <span className="text-[var(--color-muted)]"> — {CLOUD_PASS_DAILY_QUOTA} free translations/day</span>
            </span>
          </span>
          <button
            type="button"
            onClick={handleSignIn}
            disabled={isLoading}
            className="flex-shrink-0 bg-[var(--color-paper)] text-[var(--color-ink)] border border-[var(--color-dust)] hover:border-[var(--color-editorial)] transition font-medium py-0.5 px-2 rounded text-[10px] disabled:opacity-60"
          >
            {isLoading ? 'Connecting...' : 'Sign in'}
          </button>
        </div>
        {error && (
          <div className="text-[11px] text-[var(--color-danger)] bg-red-500/10 px-2 py-1 rounded">
            {error}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="p-2.5 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Sparkles className="w-3.5 h-3.5 text-[var(--color-editorial)] flex-shrink-0" />
          <span className="text-xs font-semibold tracking-wide uppercase text-[var(--color-ink)] truncate">
            {CLOUD_POOL_TITLE}
          </span>
        </div>
        <span className="text-[9px] font-semibold uppercase tracking-wide text-[var(--color-editorial)] bg-[var(--color-editorial)]/10 border border-[var(--color-editorial)]/20 px-1.5 py-0.5 rounded flex-shrink-0">
          {CLOUD_PASS_BADGE}
        </span>
      </div>

      <p className="text-[11px] text-[var(--color-muted)] leading-relaxed">
        Sign in to unlock <strong className="text-[var(--color-ink)]">{CLOUD_PASS_DAILY_QUOTA} free cloud translations/day</strong> across Gemma, Mistral, and NVIDIA models.
      </p>

      <button
        type="button"
        onClick={handleSignIn}
        disabled={isLoading}
        className="w-full bg-[var(--color-paper)] text-[var(--color-ink)] border border-[var(--color-dust)] hover:border-[var(--color-editorial)] transition font-medium py-1.5 px-3 rounded text-xs flex items-center justify-center gap-2 shadow-sm active:scale-[0.99] disabled:opacity-60"
      >
        {/* Google G Multi-color SVG */}
        <svg className="w-3.5 h-3.5 flex-shrink-0" viewBox="0 0 24 24">
          <path
            fill="#4285F4"
            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
          />
          <path
            fill="#34A853"
            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
          />
          <path
            fill="#FBBC05"
            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
          />
          <path
            fill="#EA4335"
            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
          />
        </svg>
        <span>{isLoading ? 'Connecting Google...' : 'Sign in with Google'}</span>
      </button>

      {scopeHint}

      {error && (
        <div className="text-[11px] text-red-500 bg-red-500/10 px-2 py-1 rounded">
          {error}
        </div>
      )}
    </div>
  );
};
