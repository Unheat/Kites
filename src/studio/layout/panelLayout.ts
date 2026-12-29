import { STUDIO_PANEL_LAYOUT_STORAGE_KEY } from '../../shared/constants';

/** Identifies one of the two resizable Studio side panels. */
export type StudioPanelSide = 'left' | 'right';

/** Width limits and default for one Studio side panel, in CSS pixels. */
export interface StudioPanelBounds {
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
}

/**
 * Width bounds for the Studio side panels.
 *
 * Left (tools + settings) defaults to the historical 352px (`w-88`) and may grow to 560px;
 * right (Layers) defaults to the historical 256px (`w-64`) and may grow to 480px. Minimums keep
 * the tool grid and layer rows usable before the panel collapses.
 */
export const STUDIO_PANEL_BOUNDS: Record<StudioPanelSide, StudioPanelBounds> = {
  left: { defaultWidth: 352, minWidth: 240, maxWidth: 560 },
  right: { defaultWidth: 256, minWidth: 200, maxWidth: 480 },
};

/**
 * Fraction of a panel's minimum width the pointer must overshoot before a drag collapses it.
 *
 * Expressed as a ratio of `minWidth` rather than absolute pixels so the hysteresis stays
 * proportional across screen sizes and zoom levels: 0.35 gives 84px for the left panel
 * (240px minimum) and 70px for the right panel (200px minimum).
 */
export const STUDIO_PANEL_COLLAPSE_OVERSHOOT_RATIO = 0.35;

/**
 * Computes how far a drag must overshoot a panel's minimum width to commit a collapse.
 *
 * The panel stays pinned at its minimum width while the pointer is below it by less than
 * this distance; the collapse branch runs only once `minWidth - rawWidth >= distance`.
 *
 * @param side - Panel being resized.
 * @returns Overshoot distance in whole CSS pixels, proportional to the panel's minimum width.
 */
export function collapseOvershootDistance(side: StudioPanelSide): number {
  return Math.round(STUDIO_PANEL_BOUNDS[side].minWidth * STUDIO_PANEL_COLLAPSE_OVERSHOOT_RATIO);
}

/** Keyboard resize increment for the panel separator, in CSS pixels. */
export const STUDIO_PANEL_KEYBOARD_STEP = 16;

/** Persisted layout of both Studio side panels. */
export interface StudioPanelLayoutState {
  leftWidth: number;
  leftCollapsed: boolean;
  rightWidth: number;
  rightCollapsed: boolean;
}

/** Default panel layout used on first load and by width resets. */
export const DEFAULT_STUDIO_PANEL_LAYOUT: StudioPanelLayoutState = {
  leftWidth: STUDIO_PANEL_BOUNDS.left.defaultWidth,
  leftCollapsed: false,
  rightWidth: STUDIO_PANEL_BOUNDS.right.defaultWidth,
  rightCollapsed: false,
};

/**
 * Clamps a requested panel width to its side's bounds.
 *
 * @param side - Panel being resized.
 * @param width - Requested width in CSS pixels; non-finite values fall back to the default.
 * @returns Rounded width within `[minWidth, maxWidth]`.
 */
export function clampPanelWidth(side: StudioPanelSide, width: number): number {
  const bounds = STUDIO_PANEL_BOUNDS[side];
  if (!Number.isFinite(width)) return bounds.defaultWidth;
  return Math.min(bounds.maxWidth, Math.max(bounds.minWidth, Math.round(width)));
}

/**
 * Resolves the browser localStorage object without throwing in restricted contexts.
 *
 * @returns localStorage when available, otherwise undefined.
 */
function getLocalStorage(): Storage | undefined {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Reads and validates the persisted Studio panel layout.
 *
 * Missing, unreadable, or corrupt entries return `null` so callers keep their current state;
 * valid entries have widths clamped to bounds and booleans coerced strictly.
 *
 * @param storage - Storage implementation; defaults to the browser localStorage.
 * @returns Normalized layout, or `null` when nothing valid is stored.
 */
export function readStoredPanelLayout(
  storage: Storage | undefined = getLocalStorage()
): StudioPanelLayoutState | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(STUDIO_PANEL_LAYOUT_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    return {
      leftWidth:
        typeof record.leftWidth === 'number'
          ? clampPanelWidth('left', record.leftWidth)
          : DEFAULT_STUDIO_PANEL_LAYOUT.leftWidth,
      leftCollapsed: record.leftCollapsed === true,
      rightWidth:
        typeof record.rightWidth === 'number'
          ? clampPanelWidth('right', record.rightWidth)
          : DEFAULT_STUDIO_PANEL_LAYOUT.rightWidth,
      rightCollapsed: record.rightCollapsed === true,
    };
  } catch {
    return null;
  }
}

/**
 * Persists the Studio panel layout to localStorage.
 *
 * Storage failures are ignored because layout persistence is a best-effort UI preference.
 *
 * @param layout - Layout snapshot to store.
 * @param storage - Storage implementation; defaults to the browser localStorage.
 */
export function writeStoredPanelLayout(
  layout: StudioPanelLayoutState,
  storage: Storage | undefined = getLocalStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(STUDIO_PANEL_LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // localStorage can be unavailable or full; the in-memory layout still works.
  }
}
