import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { STORAGE_KEYS } from '../../shared/constants';
import {
  CUSTOM_API_DRAFT_SAVE_DELAY_MS,
  NEW_CUSTOM_API_DRAFT_TARGET,
  clearCustomApiDraft,
  isCustomApiDraftBlank,
  readCustomApiDraft,
  saveCustomApiDraft,
  type CustomApiFormDraft,
  type CustomApiFormDraftInput,
} from './customApiDraft';

/**
 * Writes the current draft unless the form was saved or cancelled.
 *
 * @param target - `new` or the edited API id.
 * @param draft - Latest form values.
 * @param cleared - True once save or cancel has taken ownership of clearing the draft.
 * @returns A promise that settles after the storage write attempt.
 */
function persistDraft(
  target: string,
  draft: CustomApiFormDraftInput,
  cleared: boolean
): Promise<void> {
  if (cleared) return Promise.resolve();
  if (target === NEW_CUSTOM_API_DRAFT_TARGET && isCustomApiDraftBlank(draft)) {
    return clearCustomApiDraft(target);
  }
  return saveCustomApiDraft(target, draft);
}

/** Controls returned by {@link useCustomApiDraft}. */
export interface CustomApiDraftControls {
  /** True when the form was populated from a stored draft. */
  restored: boolean;
  /** Marks the form as edited so autosave starts. */
  markDirty: () => void;
  /** Stops autosave and removes this target's stored draft. */
  clear: () => Promise<void>;
  /** Writes the latest snapshot immediately (used before opening a tab). */
  flush: () => Promise<void>;
}

/**
 * Persists an in-progress Custom API form draft and restores it on mount.
 *
 * @param target - `new` or the edited API id.
 * @param draft - Current form values.
 * @param onRestore - Applies a stored draft to the form state.
 * @returns Restore status plus dirty/clear/flush controls for the form.
 */
export function useCustomApiDraft(
  target: string,
  draft: CustomApiFormDraftInput,
  onRestore: (draft: CustomApiFormDraft) => void
): CustomApiDraftControls {
  const [restored, setRestored] = useState(false);
  const dirtyRef = useRef(false);
  const clearedRef = useRef(false);
  const draftRef = useRef<CustomApiFormDraftInput>(draft);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onRestoreRef = useRef(onRestore);
  const { provider, modelName, apiKey, baseUrl, customPrompt, showAdvanced, outputModeOverride } = draft;

  // Layout effect keeps the snapshot current before any pagehide that follows an input event.
  useLayoutEffect(() => {
    draftRef.current = draft;
    onRestoreRef.current = onRestore;
  });

  // Another mounted form (or tab) can save or cancel the same target; stop this instance
  // from resurrecting its stale snapshot on the next re-render, pagehide, or unmount.
  useEffect(() => {
    const onChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined;
    if (!onChanged?.addListener) return;
    const handleChange = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string
    ) => {
      if (areaName !== 'local') return;
      const change = changes[STORAGE_KEYS.CUSTOM_API_DRAFT];
      if (!change) return;
      const oldDrafts = change.oldValue as Record<string, unknown> | undefined;
      const newDrafts = change.newValue as Record<string, unknown> | undefined;
      const hadTarget = Boolean(oldDrafts && typeof oldDrafts === 'object' && target in oldDrafts);
      const hasTarget = Boolean(newDrafts && typeof newDrafts === 'object' && target in newDrafts);
      if (!hadTarget || hasTarget) return;
      dirtyRef.current = false;
      clearedRef.current = true;
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
    onChanged.addListener(handleChange);
    return () => onChanged.removeListener(handleChange);
  }, [target]);

  useEffect(() => {
    let cancelled = false;
    void readCustomApiDraft(target).then((stored) => {
      if (cancelled || !stored || dirtyRef.current || clearedRef.current) return;
      dirtyRef.current = true;
      draftRef.current = {
        provider: stored.provider,
        modelName: stored.modelName,
        apiKey: stored.apiKey,
        baseUrl: stored.baseUrl,
        customPrompt: stored.customPrompt,
        showAdvanced: stored.showAdvanced,
        outputModeOverride: stored.outputModeOverride,
      };
      onRestoreRef.current(stored);
      setRestored(true);
    });
    return () => {
      cancelled = true;
    };
  }, [target]);

  // Debounced autosave: Chrome can destroy the popup at any moment on focus loss.
  // Depend on field values so unrelated parent re-renders do not reschedule the write.
  useEffect(() => {
    if (!dirtyRef.current) return;
    if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void persistDraft(target, draftRef.current, clearedRef.current);
    }, CUSTOM_API_DRAFT_SAVE_DELAY_MS);
    return () => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [provider, modelName, apiKey, baseUrl, customPrompt, showAdvanced, outputModeOverride, target]);

  // Flush the pending draft when the popup unloads or the form unmounts mid-edit.
  useEffect(() => {
    const flushDraft = () => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (!dirtyRef.current) return;
      void persistDraft(target, draftRef.current, clearedRef.current);
    };
    window.addEventListener('pagehide', flushDraft);
    return () => {
      window.removeEventListener('pagehide', flushDraft);
      flushDraft();
    };
  }, [target]);

  const markDirty = () => {
    dirtyRef.current = true;
    clearedRef.current = false;
  };

  const clear = async () => {
    clearedRef.current = true;
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await clearCustomApiDraft(target);
  };

  const flush = async () => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!dirtyRef.current) return;
    await persistDraft(target, draftRef.current, clearedRef.current);
  };

  return { restored, markDirty, clear, flush };
}
