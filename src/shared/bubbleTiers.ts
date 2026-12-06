import type { BubbleDetectionMode } from './types';

/** Canonical bubble-mode options used by popup, background validation, and defaults. */
export const BUBBLE_MODE_CATALOG: readonly {
  /** Stable mode identifier. */
  id: BubbleDetectionMode;
  /** User-facing mode label. */
  name: string;
  /** Explanation shown with the mode in the popup. */
  tooltip: string;
  /** Whether selecting the mode requires a downloaded model. */
  isModel?: boolean;
}[] = [
  { id: 'off', name: 'Off', tooltip: 'Tightly hugs source text lines without bubble expansion (Cotrans MST).' },
  { id: 'heuristic', name: 'Heuristic', tooltip: 'Expands into white bubble whitespace with tail severing. Fast (<1ms), zero download.' },
  { id: 'neural', name: 'YOLO (AI)', tooltip: 'Neural segmentation mask with morphological tail severing on AI contours (~11 MB).', isModel: true },
] as const;

/** Default mode when no explicit bubble preference is saved. */
export const DEFAULT_BUBBLE_MODE: BubbleDetectionMode = 'neural';
/** Valid bubble-mode IDs for parsing persisted settings and runtime messages. */
export const BUBBLE_MODE_IDS = new Set<string>(BUBBLE_MODE_CATALOG.map(({ id }) => id));
