import { useEffect } from 'react';
import { STORAGE_KEYS } from '../constants';
import { applyUiLanguageSetting } from './index';

/**
 * Applies the stored UI language setting to the shared i18n runtime and mirrors the
 * resolved language onto the document element, following storage changes.
 *
 * @returns Nothing.
 */
export function useStoredUiLanguage(): void {
  useEffect(() => {
    const applyLanguage = (setting: unknown) => {
      const resolved = applyUiLanguageSetting(setting);
      document.documentElement.lang = resolved;
    };
    if (typeof chrome === 'undefined' || !chrome.storage?.local) {
      applyLanguage(undefined);
      return;
    }
    chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE, (data) => {
      const state = data?.[STORAGE_KEYS.POPUP_STATE] as { uiLanguage?: unknown } | undefined;
      applyLanguage(state?.uiLanguage);
    });
    const handleStorageChange = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string
    ) => {
      if (areaName !== 'local') return;
      const nextState = changes[STORAGE_KEYS.POPUP_STATE]?.newValue as { uiLanguage?: unknown } | undefined;
      if (nextState) applyLanguage(nextState.uiLanguage);
    };
    chrome.storage.onChanged?.addListener(handleStorageChange);
    return () => chrome.storage.onChanged?.removeListener(handleStorageChange);
  }, []);
}
