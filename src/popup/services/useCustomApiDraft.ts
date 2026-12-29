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
 * @param updatedAt - Timestamp of the user's last edit.
 * @returns A promise that settles after the storage write attempt.
 */
function persistDraft(
  target: string,
  draft: CustomApiFormDraftInput,
  cleared: boolean,
  updatedAt: number
): Promise<void> {
  if (cleared) return Promise.resolve();
  if (target === NEW_CUSTOM_API_DRAFT_TARGET && isCustomApiDraftBlank(draft)) {
    return clearCustomApiDraft(target);
  }
  return saveCustomApiDraft(target, draft, updatedAt);
}

/**
 * Cancels a pending debounce timer.
 *
 * @param timerRef - Ref holding the active timer id.
 * @returns Nothing.
 */
function cancelTimer(timerRef: { current: ReturnType<typeof setTimeout> | null }): void {
  if (timerRef.current !== null) {
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }
}

/**
 * Checks whether a stored draft carries the same form values as this instance.
 *
 * @param value - Unknown stored draft value.
 * @param draft - Current form values.
 * @returns True when every form field matches.
 */
function sameDraftValues(value: unknown, draft: CustomApiFormDraftInput): boolean {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<CustomApiFormDraftInput>;
  return (
    candidate.provider === draft.provider &&
    candidate.modelName === draft.modelName &&
    candidate.apiKey === draft.apiKey &&
    candidate.baseUrl === draft.baseUrl &&
    candidate.customPrompt === draft.customPrompt &&
    candidate.showAdvanced === draft.showAdvanced &&
    candidate.outputModeOverride === draft.outputModeOverride &&
    candidate.storyContextEnabled === draft.storyContextEnabled &&
    candidate.contextWindow === draft.contextWindow &&
    candidate.storyContextTokenBudget === draft.storyContextTokenBudget &&
    candidate.maxInputTokens === draft.maxInputTokens &&
    candidate.maxOutputTokens === draft.maxOutputTokens
  );
}

/** Controls returned by {@link useCustomApiDraft}. */
export interface CustomApiDraftControls {
  /** True when the form was populated from a stored draft. */
  restored: boolean;
  /** Marks the form as edited so autosave starts. */
  markDirty: () => void;
  /** Stops autosave and removes this target's stored draft. */
  clear: () => Promise<void>;
  /** Writes the latest snapshot immediately (used before opening the side panel). */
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
  const lastEditAtRef = useRef(0);
  const lastSavedAtRef = useRef(0);
  const {
    provider,
    modelName,
    apiKey,
    baseUrl,
    customPrompt,
    showAdvanced,
    outputModeOverride,
    storyContextEnabled,
    contextWindow,
    storyContextTokenBudget,
    maxInputTokens,
    maxOutputTokens,
  } = draft;

  // Layout effect keeps the snapshot current before any pagehide that follows an input event.
  useLayoutEffect(() => {
    draftRef.current = draft;
    onRestoreRef.current = onRestore;
  });

  // Another mounted form (or tab) can save or cancel the same target. Yield to its newer
  // edit or clear so this instance cannot resurrect or overwrite it on pagehide/unmount.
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
      if (hadTarget && !hasTarget) {
        dirtyRef.current = false;
        clearedRef.current = true;
        cancelTimer(saveTimerRef);
        return;
      }
      if (!hasTarget) return;
      const stored = newDrafts?.[target];
      const storedUpdatedAt =
        stored && typeof stored === 'object' && typeof (stored as { updatedAt?: unknown }).updatedAt === 'number'
          ? (stored as { updatedAt: number }).updatedAt
          : 0;
      if (storedUpdatedAt === lastSavedAtRef.current || sameDraftValues(stored, draftRef.current)) {
        return;
      }
      if (!dirtyRef.current) return;
      if (lastEditAtRef.current <= storedUpdatedAt) {
        dirtyRef.current = false;
        cancelTimer(saveTimerRef);
      }
    };
    onChanged.addListener(handleChange);
    return () => onChanged.removeListener(handleChange);
  }, [target]);

  useEffect(() => {
    let cancelled = false;
    void readCustomApiDraft(target).then((stored) => {
      if (cancelled || !stored || dirtyRef.current || clearedRef.current) return;
      draftRef.current = {
        provider: stored.provider,
        modelName: stored.modelName,
        apiKey: stored.apiKey,
        baseUrl: stored.baseUrl,
        customPrompt: stored.customPrompt,
        showAdvanced: stored.showAdvanced,
        outputModeOverride: stored.outputModeOverride,
        storyContextEnabled: stored.storyContextEnabled,
        contextWindow: stored.contextWindow,
        storyContextTokenBudget: stored.storyContextTokenBudget,
        maxInputTokens: stored.maxInputTokens,
        maxOutputTokens: stored.maxOutputTokens,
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
    cancelTimer(saveTimerRef);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const updatedAt = lastEditAtRef.current || Date.now();
      lastSavedAtRef.current = updatedAt;
      void persistDraft(target, draftRef.current, clearedRef.current, updatedAt);
    }, CUSTOM_API_DRAFT_SAVE_DELAY_MS);
    return () => {
      cancelTimer(saveTimerRef);
    };
  }, [
    provider,
    modelName,
    apiKey,
    baseUrl,
    customPrompt,
    showAdvanced,
    outputModeOverride,
    storyContextEnabled,
    contextWindow,
    storyContextTokenBudget,
    maxInputTokens,
    maxOutputTokens,
    target,
  ]);

  // Flush the pending draft when the popup unloads or the form unmounts mid-edit.
  useEffect(() => {
    const flushDraft = () => {
      cancelTimer(saveTimerRef);
      if (!dirtyRef.current) return;
      const updatedAt = lastEditAtRef.current || Date.now();
      lastSavedAtRef.current = updatedAt;
      void persistDraft(target, draftRef.current, clearedRef.current, updatedAt);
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
    lastEditAtRef.current = Date.now();
  };

  const clear = async () => {
    clearedRef.current = true;
    dirtyRef.current = false;
    cancelTimer(saveTimerRef);
    await clearCustomApiDraft(target);
  };

  const flush = async () => {
    cancelTimer(saveTimerRef);
    if (!dirtyRef.current) return;
    const updatedAt = lastEditAtRef.current || Date.now();
    lastSavedAtRef.current = updatedAt;
    await persistDraft(target, draftRef.current, clearedRef.current, updatedAt);
  };

  return { restored, markDirty, clear, flush };
}
