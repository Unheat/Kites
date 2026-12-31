import { db } from '../../db';
import { restoreTextObject } from '../state/persistedTextObjects';
import { loadOrMigratePageLayerTree, withHydratedImageLayers } from '../layers/persistence';
import { renderLayers, resolveLayerRenderPlan } from '../layers/renderLayers';
import { isBlobLike } from '../layers/tree';
import type { PageLayerTree } from '../layers/types';

/** In-memory URL cache for composited translated page previews keyed by jobId. */
const compositedThumbnailCache = new Map<number, string>();

/**
 * Grace period before an invalidated preview URL is revoked.
 *
 * The cache entry is dropped immediately so the next read regenerates, but a rail tile or
 * project card already rendering the old URL needs one paint to swap to the new one.
 */
const REVOKED_URL_GRACE_MS = 2_000;

/**
 * Ensures an object deserialized from IndexedDB is a valid native Blob.
 */
function toSafeBlob(blob: unknown): Blob {
  if (isBlobLike(blob)) return blob;
  try {
    return new Blob([blob as any], { type: (blob as any)?.type || 'image/png' });
  } catch {
    return new Blob([], { type: 'image/png' });
  }
}

/**
 * Loads a Blob into an HTMLImageElement for canvas drawing.
 *
 * @param blob - Image raster blob.
 * @returns Resolves with loaded HTMLImageElement.
 */
export function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  const safeBlob = toSafeBlob(blob);
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(safeBlob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

/** Options tightening the base-blob fast-path predicate. */
export interface BaseBlobFastPathOptions {
  /**
   * Reject when a visible background layer exists anywhere in the tree. A clean plate can
   * carry transparent pixels (transparency paint/erase), which reveal the original scan below
   * it, so the base blob alone only matches the shared plan when no background is visible.
   */
  requireNoVisibleBackground?: boolean;
}

/**
 * Checks whether the base blob alone matches the shared layer render plan: no text
 * blocks, no visible sticker layers, exactly one visible raster layer at full
 * opacity with normal blending, and no visible background painted above it.
 * Pass {@link BaseBlobFastPathOptions.requireNoVisibleBackground} when a transparent
 * raster must composite over a visible background below it.
 *
 * @param tree - Page layer tree.
 * @param hasTextBlocks - Whether the page has persisted text blocks.
 * @param options - Optional stricter background handling.
 * @returns True when the base blob can be used directly as the rendered page.
 */
export function canUseBaseBlobFastPath(
  tree: PageLayerTree,
  hasTextBlocks: boolean,
  options: BaseBlobFastPathOptions = {}
): boolean {
  if (hasTextBlocks) return false;
  if (tree.layers.some((layer) => layer.kind === 'image' && layer.visible)) return false;
  const visibleRasters = tree.layers.filter((layer) => layer.kind === 'raster' && layer.visible);
  if (visibleRasters.length !== 1) return false;
  const raster = visibleRasters[0];
  if (raster.opacity !== 1 || raster.blendMode !== 'normal') return false;
  const rasterIndex = tree.layers.indexOf(raster);
  return !tree.layers.some(
    (layer, index) =>
      layer.kind === 'background' &&
      layer.visible &&
      (options.requireNoVisibleBackground || index > rasterIndex)
  );
}

/**
 * Generates or retrieves a composited translated preview thumbnail for a job.
 * Loads the page's layer tree (migrating when absent), hydrates persisted stickers,
 * and paints the same layer plan as Studio and export through the shared renderer.
 *
 * @param jobId - Translation job primary key ID.
 * @param maxDimension - Maximum pixel bounding box for thumbnail scaling (default 600px).
 * @returns Resolves with a Blob URL for the composited translated thumbnail.
 */
export async function getTranslatedPageThumbnailUrl(
  jobId: number,
  maxDimension = 600
): Promise<string | null> {
  if (compositedThumbnailCache.has(jobId)) {
    return compositedThumbnailCache.get(jobId)!;
  }

  const imageRecord = await db.images.where({ jobId }).first();
  if (!imageRecord) return null;

  const rawBase = imageRecord.translatedImageBlob || imageRecord.rawImageBlob;
  if (!rawBase) return null;
  const baseBlob = toSafeBlob(rawBase);

  // If no image ID exists, return base blob URL directly
  if (!imageRecord.id) {
    const rawUrl = URL.createObjectURL(baseBlob);
    compositedThumbnailCache.set(jobId, rawUrl);
    return rawUrl;
  }

  const textBlocks = await db.textBlocks.where({ imageId: imageRecord.id }).toArray();
  const tree = await loadOrMigratePageLayerTree(imageRecord, textBlocks);

  // Fast path: the base blob alone matches the shared render plan. Thumbnails must also
  // composite when a visible background sits below the raster, because transparency in
  // the clean plate reveals that background instead of showing through.
  if (canUseBaseBlobFastPath(tree, textBlocks.length > 0, { requireNoVisibleBackground: true })) {
    const directUrl = URL.createObjectURL(baseBlob);
    compositedThumbnailCache.set(jobId, directUrl);
    return directUrl;
  }

  try {
    return await withHydratedImageLayers(tree, async (imageLayers) => {
      const textObjects = textBlocks.map((block) => restoreTextObject(block));
      const rawImg = imageRecord.rawImageBlob ? await loadImageFromBlob(imageRecord.rawImageBlob) : null;
      const cleanImg = imageRecord.translatedImageBlob
        ? await loadImageFromBlob(imageRecord.translatedImageBlob)
        : rawImg;
      const baseImg = cleanImg || rawImg;
      if (!baseImg) {
        const fallback = URL.createObjectURL(baseBlob);
        compositedThumbnailCache.set(jobId, fallback);
        return fallback;
      }

      const origW = baseImg.naturalWidth || baseImg.width || 800;
      const origH = baseImg.naturalHeight || baseImg.height || 1200;

      // Scale down proportionally to bounded thumbnail dimension to minimize memory
      const scale = Math.min(1.0, maxDimension / Math.max(origW, origH));
      const thumbW = Math.max(50, Math.round(origW * scale));
      const thumbH = Math.max(50, Math.round(origH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = thumbW;
      canvas.height = thumbH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        const fallback = URL.createObjectURL(baseBlob);
        compositedThumbnailCache.set(jobId, fallback);
        return fallback;
      }

      const plan = resolveLayerRenderPlan(
        tree,
        {
          imageLayers,
          textObjects,
          originalImage: rawImg,
          cleanedSource: cleanImg,
        },
        { viewMode: 'translated' }
      );
      ctx.save();
      ctx.scale(scale, scale);
      renderLayers(ctx, plan);
      ctx.restore();

      return await new Promise<string>((resolve) => {
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              const fallback = URL.createObjectURL(baseBlob);
              compositedThumbnailCache.set(jobId, fallback);
              resolve(fallback);
              return;
            }
            const compositeUrl = URL.createObjectURL(blob);
            compositedThumbnailCache.set(jobId, compositeUrl);
            resolve(compositeUrl);
          },
          'image/jpeg',
          0.85
        );
      });
    });
  } catch (err) {
    console.warn('[thumbnailRenderer] Failed compositing translated preview, falling back to base image:', err);
    const fallbackUrl = URL.createObjectURL(baseBlob);
    compositedThumbnailCache.set(jobId, fallbackUrl);
    return fallbackUrl;
  }
}

/**
 * Invalidates the cached thumbnail for a job (e.g. after editing text or inpainting in Studio).
 *
 * @param jobId - Job ID whose thumbnail needs refreshing.
 */
export function invalidateJobThumbnail(jobId: number): void {
  const existing = compositedThumbnailCache.get(jobId);
  if (!existing) return;
  compositedThumbnailCache.delete(jobId);
  setTimeout(() => URL.revokeObjectURL(existing), REVOKED_URL_GRACE_MS);
}

/**
 * Clears and revokes all cached thumbnail URLs across the session.
 */
export function clearThumbnailCache(): void {
  for (const url of compositedThumbnailCache.values()) {
    URL.revokeObjectURL(url);
  }
  compositedThumbnailCache.clear();
}
