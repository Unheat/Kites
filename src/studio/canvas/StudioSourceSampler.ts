import { t } from '../../shared/i18n';
import { createDefaultLayerTree } from '../layers/tree';
import { renderLayers, resolveLayerRenderPlan, type ResolvedLayer } from '../layers/renderLayers';
import type { PageLayerTree } from '../layers/types';
import type { BoundingBox, ImageLayer, InpaintSource, TextObject } from '../types';

export interface SampleContext {
  originalImage: HTMLImageElement | null;
  backgroundCanvas: HTMLCanvasElement;
  overlayCanvas?: HTMLCanvasElement | null;
  textObjects?: TextObject[];
  imageLayers?: ImageLayer[];
  layerTree?: PageLayerTree;
  isOverlayRendered?: boolean;
  fallbackToBackground?: boolean;
}

/**
 * Encapsulates raster and composition patch extraction for Studio AI operations.
 * Guarantees that sampling logic adheres strictly to the user-selected source,
 * independent of what is currently presented visually on the active canvas viewport.
 */
export class StudioSourceSampler {
  /**
   * Extracts a cropped canvas patch representing the requested source mode.
   *
   * @param source - 'original' | 'background' | 'composition'
   * @param bounds - Clamped image pixel bounding box
   * @param context - Context holding image, background canvas, overlay, and text objects
   * @returns Cropped canvas patch
   */
  public static extractCrop(
    source: InpaintSource | 'composition',
    bounds: BoundingBox,
    context: SampleContext
  ): HTMLCanvasElement {
    const {
      originalImage,
      backgroundCanvas,
      overlayCanvas,
      textObjects,
      imageLayers,
      layerTree,
      isOverlayRendered,
      fallbackToBackground,
    } = context;

    const patchCanvas = document.createElement('canvas');
    patchCanvas.width = bounds.width;
    patchCanvas.height = bounds.height;
    const patchCtx = patchCanvas.getContext('2d');
    if (!patchCtx) {
      throw new Error(t('studio.canvasErrors.sourceContextFailed'));
    }

    if (source === 'original') {
      const isOriginalReady =
        originalImage &&
        originalImage.complete &&
        originalImage.naturalWidth > 0 &&
        originalImage.naturalHeight > 0;

      if (isOriginalReady) {
        patchCtx.drawImage(
          originalImage,
          bounds.x,
          bounds.y,
          bounds.width,
          bounds.height,
          0,
          0,
          bounds.width,
          bounds.height
        );
        return patchCanvas;
      }

      if (fallbackToBackground !== false && backgroundCanvas) {
        // Fallback to background if original artwork is unready
        patchCtx.drawImage(
          backgroundCanvas,
          bounds.x,
          bounds.y,
          bounds.width,
          bounds.height,
          0,
          0,
          bounds.width,
          bounds.height
        );
        return patchCanvas;
      }

      throw new Error(t('studio.canvasErrors.imageNotReady'));
    }

    if (source === 'background') {
      patchCtx.drawImage(
        backgroundCanvas,
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        0,
        0,
        bounds.width,
        bounds.height
      );
      return patchCanvas;
    }

    // source === 'composition'
    // 1. Draw background raster
    patchCtx.drawImage(
      backgroundCanvas,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      0,
      0,
      bounds.width,
      bounds.height
    );

    // 2. Composite translated text
    if (isOverlayRendered && overlayCanvas) {
      patchCtx.drawImage(
        overlayCanvas,
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        0,
        0,
        bounds.width,
        bounds.height
      );
    } else if ((textObjects && textObjects.length > 0) || (imageLayers && imageLayers.length > 0)) {
      // When current presentation viewMode hides the overlay (e.g. user is in Original or Inpainted BG mode),
      // repaint the translated overlay layers through the shared layer renderer so skipped/artwork
      // text stays hidden and stickers keep their tree order, opacity and blend mode.
      const tree = layerTree ?? createDefaultLayerTree({
        textObjects: textObjects ?? [],
        imageLayers: imageLayers ?? [],
      });
      const plan = resolveLayerRenderPlan(
        tree,
        {
          imageLayers: imageLayers ?? [],
          textObjects: textObjects ?? [],
          originalImage: null,
          cleanedSource: backgroundCanvas,
        },
        { viewMode: 'translated', overlayOnly: true }
      ).filter((entry) => StudioSourceSampler.intersectsBounds(entry, bounds));

      patchCtx.save();
      patchCtx.translate(-bounds.x, -bounds.y);
      renderLayers(patchCtx, plan);
      patchCtx.restore();
    }

    return patchCanvas;
  }

  /**
   * Checks whether a resolved overlay layer's box intersects the sampled patch bounds.
   *
   * @param entry - Resolved text or image layer from the render plan.
   * @param bounds - Sampled patch bounds in image pixels.
   * @returns True when the layer can paint pixels inside the patch.
   */
  private static intersectsBounds(entry: ResolvedLayer, bounds: BoundingBox): boolean {
    const box = entry.textObject ?? entry.imageLayer;
    if (!box) return false;
    return !(
      box.x + box.width < bounds.x ||
      box.x > bounds.x + bounds.width ||
      box.y + box.height < bounds.y ||
      box.y > bounds.y + bounds.height
    );
  }
}
