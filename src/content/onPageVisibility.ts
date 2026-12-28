import type { PopupState } from '../shared/types';
import {
  DEFAULT_ON_PAGE_OPACITY,
  DEFAULT_READER_PILL_OPACITY,
  clampOnPageOpacity,
  isOnPageControlVisible,
} from '../shared/onPageVisibility';

/** On-page visibility preferences consumed by the content-script overlay. */
export interface OnPageVisibilitySettings {
  /** Whether the floating translate button renders on images (effective: switch on and opacity > 0). */
  showTranslateButton: boolean;
  /** Opacity percentage (0–100) applied to the floating translate button. */
  translateButtonOpacity: number;
  /** Whether the floating Open Reader pill renders when translated pages are available (effective: switch on and opacity > 0). */
  showReaderPill: boolean;
  /** Opacity percentage (0–100) applied to the floating Open Reader pill. */
  readerPillOpacity: number;
}

/** Defaults used before stored settings load or when fields are missing. */
export const DEFAULT_ON_PAGE_VISIBILITY_SETTINGS: OnPageVisibilitySettings = {
  showTranslateButton: true,
  translateButtonOpacity: DEFAULT_ON_PAGE_OPACITY,
  showReaderPill: true,
  readerPillOpacity: DEFAULT_READER_PILL_OPACITY,
};

/**
 * Resolves on-page visibility settings from a popup state snapshot.
 *
 * Missing or non-boolean switches default to enabled; opacities are clamped to 0–100.
 * Zero opacity folds into effective visibility so `showTranslateButton` and
 * `showReaderPill` mean "render it" for both render gates and tracking gates.
 *
 * @param state - Popup state loaded from storage or delivered by a storage change.
 * @returns Normalized on-page visibility settings.
 */
export function resolveOnPageVisibilitySettings(
  state: Partial<PopupState> | undefined
): OnPageVisibilitySettings {
  const translateButtonOpacity = clampOnPageOpacity(state?.translateButtonOpacity);
  const readerPillOpacity = clampOnPageOpacity(state?.readerPillOpacity);
  return {
    showTranslateButton: isOnPageControlVisible(state?.showTranslateButton !== false, translateButtonOpacity),
    translateButtonOpacity,
    showReaderPill: isOnPageControlVisible(state?.showReaderPill !== false, readerPillOpacity),
    readerPillOpacity,
  };
}
