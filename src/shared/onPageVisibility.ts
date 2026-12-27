/** Identifier of one canonical on-page opacity state. */
export type OnPageOpacityStateId = 'hidden' | 'dim' | 'faint' | 'visible';

/** One canonical opacity state range with its user-facing label. */
export interface OnPageOpacityStateDefinition {
  /** Stable state id used by popup hooks and tests. */
  id: OnPageOpacityStateId;
  /** User-facing label for the state. */
  label: string;
  /** Lowest opacity percentage in the state (inclusive). */
  min: number;
  /** Highest opacity percentage in the state (inclusive). */
  max: number;
}

/**
 * Canonical opacity states for the floating on-page controls.
 *
 * Ranges are inclusive percentages. The popup labels, the background normalizer
 * and the content-script renderer all derive from this catalog so the slider
 * wording and the rendered opacity cannot drift apart. Zero percent is the
 * hidden state: effective visibility requires both the switch on and opacity
 * above zero, so there is no separate invisible-but-mounted state.
 */
export const ON_PAGE_OPACITY_STATES: readonly OnPageOpacityStateDefinition[] = [
  { id: 'hidden', label: 'Hidden', min: 0, max: 0 },
  { id: 'dim', label: 'Dim', min: 1, max: 49 },
  { id: 'faint', label: 'Faint', min: 50, max: 99 },
  { id: 'visible', label: 'Visible', min: 100, max: 100 },
];

/** Default opacity percentage for every floating on-page control. */
export const DEFAULT_ON_PAGE_OPACITY = 100;

/** Default opacity percentage for the floating Open Reader pill. */
export const DEFAULT_READER_PILL_OPACITY = DEFAULT_ON_PAGE_OPACITY;

/** Lowest opacity percentage accepted by the slider and normalizer. */
export const MIN_ON_PAGE_OPACITY = 0;

/** Highest opacity percentage accepted by the slider and normalizer. */
export const MAX_ON_PAGE_OPACITY = 100;

/** Step size in percentage points for the popup opacity sliders. */
export const ON_PAGE_OPACITY_STEP = 5;

/**
 * Normalizes a persisted or user-supplied on-page control opacity.
 *
 * Non-numeric, non-finite and missing values fall back to the default 100%.
 * Numeric values are rounded to whole percentages and clamped to 0–100.
 *
 * @param value - Raw opacity value from storage, state or a range input.
 * @returns Integer opacity percentage between 0 and 100.
 */
export function clampOnPageOpacity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_ON_PAGE_OPACITY;
  }
  return Math.min(MAX_ON_PAGE_OPACITY, Math.max(MIN_ON_PAGE_OPACITY, Math.round(value)));
}

/**
 * Resolves the canonical opacity state for a percentage.
 *
 * @param opacity - Opacity percentage; clamped before lookup.
 * @returns Canonical state id whose range contains the clamped opacity.
 */
export function getOnPageOpacityState(opacity: number): OnPageOpacityStateId {
  const clamped = clampOnPageOpacity(opacity);
  const match = ON_PAGE_OPACITY_STATES.find((state) => clamped >= state.min && clamped <= state.max);
  return match?.id ?? 'visible';
}

/**
 * Returns the user-facing label for an opacity percentage.
 *
 * @param opacity - Opacity percentage; clamped before lookup.
 * @returns Label of the matching canonical opacity state.
 */
export function getOnPageOpacityLabel(opacity: number): string {
  const id = getOnPageOpacityState(opacity);
  return ON_PAGE_OPACITY_STATES.find((state) => state.id === id)?.label ?? 'Visible';
}

/**
 * Reports whether an on-page control accepts pointer and keyboard input.
 *
 * @param opacity - Opacity percentage; clamped before evaluation.
 * @returns True when the control is visible enough to interact with.
 */
export function isOnPageOpacityInteractive(opacity: number): boolean {
  return clampOnPageOpacity(opacity) > 0;
}

/**
 * Converts an opacity percentage into the CSS opacity fraction.
 *
 * @param opacity - Opacity percentage; clamped before conversion.
 * @returns CSS opacity between 0 and 1.
 */
export function onPageOpacityFraction(opacity: number): number {
  return clampOnPageOpacity(opacity) / MAX_ON_PAGE_OPACITY;
}

/**
 * Resolves whether a floating on-page control renders at all.
 *
 * Effective visibility is the switch state combined with a non-zero opacity:
 * 0% behaves exactly like switching the control off.
 *
 * @param show - Switch state for the control.
 * @param opacity - Opacity percentage; clamped before evaluation.
 * @returns True when the control should render and accept input.
 */
export function isOnPageControlVisible(show: boolean, opacity: number): boolean {
  return show && clampOnPageOpacity(opacity) > 0;
}

/** One floating on-page control with its popup fields, element ids and default opacity. */
export interface OnPageFloatingControlDefinition {
  /** Stable catalog id used for DOM hooks and tests. */
  id: 'translateButton' | 'readerPill';
  /** Card title shown in the popup. */
  label: string;
  /** Help tooltip copy explaining what the control does and what off means. */
  hint: string;
  /** PopupState boolean field that switches the control on or off. */
  showField: 'showTranslateButton' | 'showReaderPill';
  /** PopupState numeric field holding the control's opacity percentage. */
  opacityField: 'translateButtonOpacity' | 'readerPillOpacity';
  /** DOM id of the popup switch. */
  switchId: string;
  /** DOM id of the popup opacity slider. */
  sliderId: string;
  /** Opacity percentage restored when the control is switched on from 0%. */
  defaultOpacity: number;
}

/**
 * Canonical catalog of the two floating on-page controls.
 *
 * Popup cards, the background normalizer and tests derive labels, fields and
 * element ids from this list so the two controls stay symmetric.
 */
export const ON_PAGE_FLOATING_CONTROLS: readonly OnPageFloatingControlDefinition[] = [
  {
    id: 'translateButton',
    label: 'Translate Button',
    hint: 'Off hides the floating translate button on images. Right-click an image and choose Translate Image instead.',
    showField: 'showTranslateButton',
    opacityField: 'translateButtonOpacity',
    switchId: 'show-translate-button',
    sliderId: 'translate-button-opacity',
    defaultOpacity: DEFAULT_ON_PAGE_OPACITY,
  },
  {
    id: 'readerPill',
    label: 'Open Reader Pill',
    hint: 'Shows the Open Reader pill at the bottom-right when translated pages are available.',
    showField: 'showReaderPill',
    opacityField: 'readerPillOpacity',
    switchId: 'show-reader-pill',
    sliderId: 'reader-pill-opacity',
    defaultOpacity: DEFAULT_READER_PILL_OPACITY,
  },
];

/** Identifier of one floating on-page control. */
export type OnPageFloatingControlId = (typeof ON_PAGE_FLOATING_CONTROLS)[number]['id'];

/** Catalog entry for one floating on-page control. */
export type OnPageFloatingControl = (typeof ON_PAGE_FLOATING_CONTROLS)[number];
