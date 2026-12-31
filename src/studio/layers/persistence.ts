import { db, type ImageRecord, type TextBlock } from '../../db';
import type { ImageLayer, TextObject } from '../types';
import { migratePageToLayerTree } from './migrate';
import { normalizeLayerTree } from './tree';
import type { PageLayerTree } from './types';

/**
 * Loads and normalizes the persisted layer tree for one image record.
 *
 * @param imageId - Owning image record id.
 * @returns Stored tree, or null when the page has never been saved with a tree.
 */
export async function loadPageLayerTree(imageId: number): Promise<PageLayerTree | null> {
  const record = await db.pageLayers.get(imageId);
  return record ? normalizeLayerTree(record.tree) : null;
}

/**
 * Loads a page's persisted layer tree, migrating from its text blocks when no tree
 * has been stored yet.
 *
 * @param image - Page image record (provides the storage key).
 * @param textBlocks - Persisted text blocks for the page.
 * @returns Normalized layer tree.
 */
export async function loadOrMigratePageLayerTree(
  image: Pick<ImageRecord, 'id'> | null | undefined,
  textBlocks: TextBlock[]
): Promise<PageLayerTree> {
  if (image?.id !== undefined) {
    const stored = await loadPageLayerTree(image.id);
    if (stored) return stored;
  }
  return migratePageToLayerTree({ textBlocks });
}

/**
 * Persists one page's layer tree.
 *
 * @param imageId - Owning image record id.
 * @param tree - Layer tree to store; normalized before writing.
 * @returns Resolves once the record is written.
 */
export async function savePageLayerTree(imageId: number, tree: PageLayerTree): Promise<void> {
  await db.pageLayers.put({ imageId, tree: normalizeLayerTree(tree), updatedAt: Date.now() });
}

/**
 * Deletes one page's persisted layer tree.
 *
 * @param imageId - Owning image record id.
 * @returns Resolves once the record is removed.
 */
export async function deletePageLayerTree(imageId: number): Promise<void> {
  await db.pageLayers.delete(imageId);
}

/**
 * Maps a Studio text object to its canonical persisted `TextBlock` row, carrying the
 * stable `textObjectId` that layer tree text nodes reference.
 *
 * @param imageId - Owning image record id.
 * @param obj - Runtime text object.
 * @returns Persisted text block row.
 */
export function textObjectToTextBlock(imageId: number, obj: TextObject): TextBlock {
  return {
    imageId,
    textObjectId: obj.id,
    originalText: obj.originalText || '',
    translatedText: obj.text,
    posX: obj.x,
    posY: obj.y,
    width: obj.width,
    height: obj.height,
    fontSize: obj.fontSize || 16,
    fontFamily: obj.fontFamily || 'WildWords, CCWildWords, sans-serif',
    bold: obj.bold,
    italic: obj.italic,
    align: obj.align,
    color: obj.color || '#000000',
    strokeColor: obj.strokeColor || '#ffffff',
    color2: obj.color2,
    isGradient: obj.isGradient,
    gradientAngle: obj.gradientAngle,
    strokeColor2: obj.strokeColor2,
    isStrokeGradient: obj.isStrokeGradient,
    strokeWidth: obj.strokeWidth,
    strokeBlur: obj.strokeBlur,
    shadowDistance: obj.shadowDistance,
    shadowAngle: obj.shadowAngle,
    shadowBlur: obj.shadowBlur,
    shadowColor: obj.shadowColor,
    uppercase: obj.uppercase,
    lowercase: obj.lowercase,
    letterSpacing: obj.letterSpacing,
    backgroundFill: obj.backgroundFill,
    backgroundPadding: obj.backgroundPadding,
    backgroundBorderRadius: obj.backgroundBorderRadius,
    charStyles: obj.charStyles,
    warpPreset: obj.warpPreset,
    warpBend: obj.warpBend,
    quadPoints: obj.quadPoints,
    direction: obj.isVertical ? 'v' : 'h',
    lines: obj.lines,
    lineSpacing: obj.lineSpacing,
    positionedLines: obj.positionedLines,
    typesetMode: obj.typesetMode,
    borderRadius: obj.borderRadius,
    isRounded: obj.isRounded,
    contourPoints: obj.contourPoints,
    isSkipped: obj.isSkipped,
    isArtwork: obj.isArtwork,
    angle: obj.rotation ?? 0,
  };
}

/**
 * Saves one Studio page in a single transaction: clean-plate image blob, canonical
 * text blocks and (when provided) the reconciled layer tree.
 *
 * @param imageId - Owning image record id.
 * @param savedImageBlob - Clean-plate raster blob.
 * @param textObjects - Current text objects.
 * @param layerTree - Reconciled layer tree to persist.
 * @returns Resolves once the transaction commits.
 */
export async function savePageRecords(
  imageId: number,
  savedImageBlob: Blob,
  textObjects: TextObject[],
  layerTree?: PageLayerTree
): Promise<void> {
  await db.transaction('rw', db.images, db.textBlocks, db.pageLayers, async () => {
    await db.images.update(imageId, { translatedImageBlob: savedImageBlob });
    await db.textBlocks.where({ imageId }).delete();
    const blocks = textObjects.map((obj) => textObjectToTextBlock(imageId, obj));
    if (blocks.length > 0) await db.textBlocks.bulkAdd(blocks);
    if (layerTree) {
      await db.pageLayers.put({ imageId, tree: normalizeLayerTree(layerTree), updatedAt: Date.now() });
    }
  });
}

/**
 * Revokes a runtime sticker object URL when it is a blob URL.
 *
 * @param src - Runtime image layer source URL.
 * @returns Nothing.
 */
export function revokeImageLayerObjectUrl(src: string | undefined): void {
  if (!src || !src.startsWith('blob:')) return;
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  URL.revokeObjectURL(src);
}

/** Injectable image-decoding hooks for {@link hydrateImageLayersFromTree}. */
export interface HydrateImageLayersOptions {
  /** Decodes a sticker blob into a drawable image; defaults to an HTMLImageElement. */
  loadImage?: (blob: Blob, src: string) => Promise<ImageBitmap | HTMLImageElement | undefined>;
  /** Creates a runtime URL for a sticker blob; defaults to `URL.createObjectURL`. */
  createObjectUrl?: (blob: Blob) => string;
}

function defaultCreateObjectUrl(blob: Blob): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    return URL.createObjectURL(blob);
  }
  return '';
}

function defaultLoadImage(_blob: Blob, src: string): Promise<HTMLImageElement | undefined> {
  if (typeof Image === 'undefined' || !src) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(undefined);
    img.src = src;
  });
}

/**
 * Builds runtime sticker layers from the persisted image nodes of a layer tree
 * synchronously, attaching blobs and object URLs without decoding bitmaps. The
 * layer tree and runtime scene stay consistent while decoding runs asynchronously.
 *
 * @param tree - Layer tree containing persisted image nodes.
 * @param options - Optional URL factory override.
 * @returns Runtime image layers in tree order, with `imageBitmap` unset.
 */
export function imageLayersFromTree(
  tree: PageLayerTree,
  options: Pick<HydrateImageLayersOptions, 'createObjectUrl'> = {}
): ImageLayer[] {
  const createObjectUrl = options.createObjectUrl ?? defaultCreateObjectUrl;
  const normalized = normalizeLayerTree(tree);
  const layers: ImageLayer[] = [];

  for (const node of normalized.layers) {
    if (node.kind !== 'image' || !node.refId || !node.image) continue;
    const blob = node.image.blob;
    let src = '';
    if (blob) {
      try {
        src = createObjectUrl(blob);
      } catch {
        src = '';
      }
    }
    layers.push({
      id: node.refId,
      name: node.name,
      src,
      blob,
      imageBitmap: undefined,
      x: node.image.x,
      y: node.image.y,
      width: node.image.width,
      height: node.image.height,
      rotation: node.image.rotation,
      opacity: node.opacity,
      flipH: node.image.flipH,
      flipV: node.image.flipV,
      isVisible: node.visible,
      isLocked: node.locked,
    });
  }

  return layers;
}

/**
 * Decodes bitmaps for runtime sticker layers that carry a blob and URL. Layers
 * whose bytes are missing or fail to decode are returned unchanged so their tree
 * node and blob are not dropped on the next save.
 *
 * @param layers - Runtime image layers to decode.
 * @param options - Optional image loader override.
 * @returns Image layers with decoded bitmaps where decoding succeeded.
 */
export async function decodeImageLayerBitmaps(
  layers: ImageLayer[],
  options: Pick<HydrateImageLayersOptions, 'loadImage'> = {}
): Promise<ImageLayer[]> {
  const loadImage = options.loadImage ?? defaultLoadImage;
  const decoded: ImageLayer[] = [];

  for (const layer of layers) {
    if (!layer.blob || !layer.src) {
      decoded.push(layer);
      continue;
    }
    let imageBitmap: ImageBitmap | HTMLImageElement | undefined;
    try {
      imageBitmap = await loadImage(layer.blob, layer.src);
    } catch {
      imageBitmap = undefined;
    }
    decoded.push(imageBitmap ? { ...layer, imageBitmap } : layer);
  }

  return decoded;
}

/**
 * Rebuilds runtime sticker layers from the persisted image nodes of a layer tree.
 * A layer whose bytes are missing or fail to decode is still returned without a
 * bitmap so its tree node and blob are not dropped on the next save.
 *
 * @param tree - Layer tree containing persisted image nodes.
 * @param options - Optional image loader and URL factory overrides.
 * @returns Runtime image layers in tree order.
 */
export async function hydrateImageLayersFromTree(
  tree: PageLayerTree,
  options: HydrateImageLayersOptions = {}
): Promise<ImageLayer[]> {
  return decodeImageLayerBitmaps(imageLayersFromTree(tree, options), options);
}

/**
 * Hydrates sticker layers and revokes the temporary object URLs after the callback
 * finishes. Use when the hydrated layers are only needed for one render/export pass.
 *
 * @param tree - Layer tree containing persisted image nodes.
 * @param run - Callback receiving hydrated runtime image layers.
 * @param options - Optional image loader override.
 * @returns The callback result.
 */
export async function withHydratedImageLayers<T>(
  tree: PageLayerTree,
  run: (layers: ImageLayer[]) => Promise<T> | T,
  options: Pick<HydrateImageLayersOptions, 'loadImage'> = {}
): Promise<T> {
  const objectUrls: string[] = [];
  const layers = await hydrateImageLayersFromTree(tree, {
    ...options,
    createObjectUrl: (blob) => {
      if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
      const url = URL.createObjectURL(blob);
      objectUrls.push(url);
      return url;
    },
  });
  try {
    return await run(layers);
  } finally {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      objectUrls.forEach((url) => URL.revokeObjectURL(url));
    }
  }
}
