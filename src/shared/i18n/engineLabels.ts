/**
 * Display-name helpers for engine and tier catalogs rendered in the popup and Studio.
 *
 * Shared catalogs keep their English labels as the single source of truth for ids and
 * non-UI consumers; the popup and Studio translate those labels through catalog keys
 * derived from the stable ids, falling back to the catalog label when a key is missing.
 */
import type { TranslateFn } from './index';

/** Minimal engine shape needed to resolve a translated display name. */
export interface EngineLabelSource {
  /** Stable engine or tier identifier. */
  id: string;
  /** English catalog label used as the fallback. */
  name: string;
  /** Engine family; only hosted API engines carry catalog translation keys. */
  type: 'local' | 'api' | 'custom';
}

/**
 * Resolves the translated display name for a translation engine row.
 *
 * @param engine - Engine row from the popup model registry or custom API list.
 * @param t - Active translator function.
 * @returns Translated label for hosted API engines, or the original name otherwise.
 */
export function translateEngineName(engine: EngineLabelSource, t: TranslateFn): string {
  if (engine.type === 'api') {
    return t(`catalog.engines.${engine.id}`, { defaultValue: engine.name });
  }
  return engine.name;
}

/**
 * Resolves the translated display name for an inpainting tier.
 *
 * @param id - Inpaint tier identifier.
 * @param fallback - English catalog name used when the key is missing.
 * @param t - Active translator function.
 * @returns Translated tier name.
 */
export function translateInpaintTierName(id: string, fallback: string, t: TranslateFn): string {
  return t(`catalog.inpaintTiers.${id}.name`, { defaultValue: fallback });
}

/**
 * Resolves the translated display name for a colorization tier.
 *
 * @param id - Color tier identifier.
 * @param fallback - English catalog name used when the key is missing.
 * @param t - Active translator function.
 * @returns Translated tier name.
 */
export function translateColorTierName(id: string, fallback: string, t: TranslateFn): string {
  return t(`catalog.colorTiers.${id}.name`, { defaultValue: fallback });
}

/**
 * Resolves the translated display name for an OCR tier.
 *
 * @param id - OCR tier identifier.
 * @param fallback - English catalog name used when the key is missing.
 * @param t - Active translator function.
 * @returns Translated tier name.
 */
export function translateOcrTierName(id: string, fallback: string, t: TranslateFn): string {
  return t(`catalog.ocrTiers.${id}.name`, { defaultValue: fallback });
}

/**
 * Resolves the translated badge tag for an inpainting tier.
 *
 * @param id - Inpaint tier identifier.
 * @param fallback - English catalog tag used when the key is missing.
 * @param t - Active translator function.
 * @returns Translated tier tag.
 */
export function translateInpaintTierTag(id: string, fallback: string, t: TranslateFn): string {
  return t(`catalog.inpaintTiers.${id}.tag`, { defaultValue: fallback });
}

/**
 * Resolves the translated badge tag for a colorization tier.
 *
 * @param id - Color tier identifier.
 * @param fallback - English catalog tag used when the key is missing.
 * @param t - Active translator function.
 * @returns Translated tier tag.
 */
export function translateColorTierTag(id: string, fallback: string, t: TranslateFn): string {
  return t(`catalog.colorTiers.${id}.tag`, { defaultValue: fallback });
}

/**
 * Resolves the translated badge tag for an OCR tier.
 *
 * @param id - OCR tier identifier.
 * @param fallback - English catalog tag used when the key is missing.
 * @param t - Active translator function.
 * @returns Translated tier tag.
 */
export function translateOcrTierTag(id: string, fallback: string, t: TranslateFn): string {
  return t(`catalog.ocrTiers.${id}.tag`, { defaultValue: fallback });
}

/**
 * Resolves the translated display name for a bubble-detection mode.
 *
 * @param id - Bubble mode identifier.
 * @param fallback - English catalog name used when the key is missing.
 * @param t - Active translator function.
 * @returns Translated mode name.
 */
export function translateBubbleModeName(id: string, fallback: string, t: TranslateFn): string {
  return t(`catalog.bubbleModes.${id}.name`, { defaultValue: fallback });
}

/** Raw offscreen download statuses mapped to catalog keys; unknown values pass through. */
const DOWNLOAD_STATUS_KEYS: Record<string, string> = {
  Queued: 'settings.engines.downloadQueued',
  'Downloading...': 'settings.engines.downloadStatusDownloading',
  'Downloading OCR weights...': 'settings.engines.downloadStatusOcr',
  'Downloading weights...': 'settings.engines.downloadStatusWeights',
  'Downloading bubble weights...': 'settings.engines.downloadStatusBubble',
  'Downloading color weights...': 'settings.engines.downloadStatusColor',
};

/**
 * Translates the raw download status string for display.
 *
 * @param status - Raw status stored in popup download state.
 * @param t - Active translator function.
 * @returns Translated status label, or the raw status when no catalog key exists.
 */
export function formatDownloadStatus(status: string, t: TranslateFn): string {
  const key = DOWNLOAD_STATUS_KEYS[status];
  return key ? t(key) : status;
}
