import type { TextBlock } from '../../db';
import { t } from '../../shared/i18n';
import type { ImageLayer } from '../types';
import { BACKGROUND_LAYER_ID, RASTER_LAYER_ID, createImageLayerNode, createLayerNode, textLayerId } from './tree';
import type { LayerNode, PageLayerTree } from './types';

/**
 * Derives the stable text object id for a persisted text block: the Studio
 * `textObjectId` when present, otherwise the legacy row-id or coordinate fallback.
 * Shared with `restoreTextObject` so layer references survive reloads.
 *
 * @param block - Persisted text block.
 * @returns Text object id as a string.
 */
export function textBlockObjectId(block: Pick<TextBlock, 'id' | 'posX' | 'posY' | 'textObjectId'>): string {
  if (typeof block.textObjectId === 'string' && block.textObjectId) return block.textObjectId;
  return String(block.id || `tb-${block.posX}-${block.posY}`);
}

/** Input records used to migrate an existing page into a default layer tree. */
export interface MigratePageInput {
  /** Persisted text blocks for the page. */
  textBlocks: TextBlock[];
  /** Persisted sticker layers to include as image layers. */
  imageLayers?: ImageLayer[];
}

/**
 * Migrates an existing page into its default layer tree:
 * background (original scan, locked) -> raster (clean plate) -> image layers
 * (stickers) -> text layers (from text blocks).
 *
 * @param input - Existing page text blocks and optional sticker layers.
 * @returns Bottom-first layer tree referencing the page's text blocks by id.
 */
export function migratePageToLayerTree(input: MigratePageInput): PageLayerTree {
  const layers: LayerNode[] = [
    createLayerNode('background', { id: BACKGROUND_LAYER_ID }),
    createLayerNode('raster', { id: RASTER_LAYER_ID }),
  ];

  (input.imageLayers ?? []).forEach((layer, index) => layers.push(createImageLayerNode(layer, index)));

  input.textBlocks.forEach((block, index) => {
    const refId = textBlockObjectId(block);
    const text = block.translatedText?.trim() ?? '';
    layers.push(
      createLayerNode('text', {
        id: textLayerId(refId),
        refId,
        name: text ? text.slice(0, 24) : t('studio.layers.defaultNames.textIndexed', { index: index + 1 }),
        visible: true,
        locked: false,
        opacity: 1,
      })
    );
  });

  return { version: 1, layers };
}
