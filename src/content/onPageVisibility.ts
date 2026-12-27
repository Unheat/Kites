import type { PopupState } from '../shared/types';
import {
  DEFAULT_TRANSLATE_BUTTON_OPACITY,
  clampTranslateButtonOpacity,
} from '../shared/onPageVisibility';

/** On-page visibility preferences consumed by the content-script overlay. */
export interface OnPageVisibilitySettings {
  /** Whether the floating translate button renders on images. */
  showTranslateButton: boolean;
  /** Opacity percentage (0–100) applied to the floating translate button. */
  translateButtonOpacity: number;
  /** Whether the floating Open Reader pill renders when translated pages are available. */
  showReaderPill: boolean;
}

/** Defaults used before stored settings load or when fields are missing. */
export const DEFAULT_ON_PAGE_VISIBILITY_SETTINGS: OnPageVisibilitySettings = {
  showTranslateButton: true,
  translateButtonOpacity: DEFAULT_TRANSLATE_BUTTON_OPACITY,
  showReaderPill: true,
};

/**
 * Resolves on-page visibility settings from a popup state snapshot.
 *
 * Missing or non-boolean switches default to enabled; opacity is clamped to 0–100.
 *
 * @param state - Popup state loaded from storage or delivered by a storage change.
 * @returns Normalized on-page visibility settings.
 */
export function resolveOnPageVisibilitySettings(
  state: Partial<PopupState> | undefined
): OnPageVisibilitySettings {
  return {
    showTranslateButton: state?.showTranslateButton !== false,
    translateButtonOpacity: clampTranslateButtonOpacity(state?.translateButtonOpacity),
    showReaderPill: state?.showReaderPill !== false,
  };
}
