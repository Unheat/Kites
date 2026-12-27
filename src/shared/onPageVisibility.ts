/**
 * Canonical opacity states for the floating image translate button.
 *
 * Ranges are inclusive percentages. The popup labels, the background normalizer
 * and the content-script renderer all derive from this catalog so the slider
 * wording and the rendered opacity cannot drift apart.
 */
export const TRANSLATE_BUTTON_OPACITY_STATES = [
  { id: 'invisible', label: 'Invisible', min: 0, max: 0 },
  { id: 'dim', label: 'Dim', min: 1, max: 49 },
  { id: 'faint', label: 'Faint', min: 50, max: 99 },
  { id: 'visible', label: 'Visible', min: 100, max: 100 },
] as const;

/** Identifier of one canonical translate-button opacity state. */
export type TranslateButtonOpacityStateId = (typeof TRANSLATE_BUTTON_OPACITY_STATES)[number]['id'];

/** Default opacity percentage for the floating translate button. */
export const DEFAULT_TRANSLATE_BUTTON_OPACITY = 100;

/** Lowest opacity percentage accepted by the slider and normalizer. */
export const MIN_TRANSLATE_BUTTON_OPACITY = 0;

/** Highest opacity percentage accepted by the slider and normalizer. */
export const MAX_TRANSLATE_BUTTON_OPACITY = 100;

/** Step size in percentage points for the popup opacity slider. */
export const TRANSLATE_BUTTON_OPACITY_STEP = 5;

/**
 * Normalizes a persisted or user-supplied translate-button opacity.
 *
 * Non-numeric, non-finite and missing values fall back to the default 100%.
 * Numeric values are rounded to whole percentages and clamped to 0–100.
 *
 * @param value - Raw opacity value from storage, state or a range input.
 * @returns Integer opacity percentage between 0 and 100.
 */
export function clampTranslateButtonOpacity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_TRANSLATE_BUTTON_OPACITY;
  }
  return Math.min(MAX_TRANSLATE_BUTTON_OPACITY, Math.max(MIN_TRANSLATE_BUTTON_OPACITY, Math.round(value)));
}

/**
 * Resolves the canonical opacity state for a percentage.
 *
 * @param opacity - Opacity percentage; clamped before lookup.
 * @returns Canonical state id whose range contains the clamped opacity.
 */
export function getTranslateButtonOpacityState(opacity: number): TranslateButtonOpacityStateId {
  const clamped = clampTranslateButtonOpacity(opacity);
  const match = TRANSLATE_BUTTON_OPACITY_STATES.find((state) => clamped >= state.min && clamped <= state.max);
  return match?.id ?? 'visible';
}

/**
 * Returns the user-facing label for an opacity percentage.
 *
 * @param opacity - Opacity percentage; clamped before lookup.
 * @returns Label of the matching canonical opacity state.
 */
export function getTranslateButtonOpacityLabel(opacity: number): string {
  const id = getTranslateButtonOpacityState(opacity);
  return TRANSLATE_BUTTON_OPACITY_STATES.find((state) => state.id === id)?.label ?? 'Visible';
}

/**
 * Reports whether the floating translate button accepts pointer and keyboard input.
 *
 * @param opacity - Opacity percentage; clamped before evaluation.
 * @returns True when the button is visible enough to interact with.
 */
export function isTranslateButtonInteractive(opacity: number): boolean {
  return clampTranslateButtonOpacity(opacity) > 0;
}

/**
 * Converts an opacity percentage into the CSS opacity fraction.
 *
 * @param opacity - Opacity percentage; clamped before conversion.
 * @returns CSS opacity between 0 and 1.
 */
export function translateButtonOpacityFraction(opacity: number): number {
  return clampTranslateButtonOpacity(opacity) / MAX_TRANSLATE_BUTTON_OPACITY;
}
