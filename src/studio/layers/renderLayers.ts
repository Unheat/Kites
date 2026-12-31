import type { ImageLayer, StudioViewMode, TextObject } from '../types';
import { TextRenderer } from '../canvas/TextRenderer';
import { WarpMesh } from '../canvas/WarpMesh';
import { LAYER_BLEND_MODE_BY_ID } from './catalog';
import { reconcileLayerTree } from './scene';
import type { LayerBlendMode, LayerNode, PageLayerTree } from './types';

/** Live scene objects and raster sources consumed by the shared layer renderer. */
export interface LayerSceneSources {
  imageLayers: ImageLayer[];
  textObjects: TextObject[];
  /** Original scan source for the background layer. */
  originalImage?: CanvasImageSource | null;
  /** Clean-plate source for the raster layer. */
  cleanedSource?: CanvasImageSource | null;
}

/** One resolved layer in bottom-first paint order. */
export interface ResolvedLayer {
  node: LayerNode;
  imageLayer?: ImageLayer;
  textObject?: TextObject;
  /** Canvas source for background/raster layers. */
  source?: CanvasImageSource | null;
  /** False when the layer has no renderable content (missing ref, skipped/artwork text). */
  renderable: boolean;
  /** True when the layer paints in the requested view mode. */
  visible: boolean;
  opacity: number;
  blendMode: LayerBlendMode;
}

/** Options controlling how a layer tree resolves into a render plan. */
export interface ResolveLayerOptions {
  /** Presentation mode; defaults to `translated` (the full tree composition). */
  viewMode?: StudioViewMode;
  /** Restrict the plan to overlay layers (image/text) for StudioCanvas's overlay canvas. */
  overlayOnly?: boolean;
}

/**
 * Resolves a page layer tree and live scene into an ordered render plan. The same
 * plan drives canvas painting (`renderLayers`) and PSD layer export so every path
 * agrees on layer order, visibility, opacity and blend mode.
 *
 * @param tree - Page layer tree (reconciled against the live scene).
 * @param sources - Live text objects, image layers and raster sources.
 * @param options - View mode and overlay-only filtering.
 * @returns Resolved layers in bottom-first order.
 */
export function resolveLayerRenderPlan(
  tree: PageLayerTree,
  sources: LayerSceneSources,
  options: ResolveLayerOptions = {}
): ResolvedLayer[] {
  const viewMode = options.viewMode ?? 'translated';
  const reconciled = reconcileLayerTree(tree, {
    textObjects: sources.textObjects,
    imageLayers: sources.imageLayers,
  });
  const imageById = new Map(sources.imageLayers.map((layer) => [layer.id, layer]));
  const textById = new Map(sources.textObjects.map((obj) => [obj.id, obj]));
  const hasRaster = reconciled.layers.some((node) => node.kind === 'raster');
  const plan: ResolvedLayer[] = [];

  for (const node of reconciled.layers) {
    if (options.overlayOnly && node.kind !== 'image' && node.kind !== 'text') continue;

    let imageLayer: ImageLayer | undefined;
    let textObject: TextObject | undefined;
    let source: CanvasImageSource | null | undefined;
    let renderable = true;

    if (node.kind === 'image') {
      imageLayer = node.refId ? imageById.get(node.refId) : undefined;
      renderable = Boolean(imageLayer);
    } else if (node.kind === 'text') {
      textObject = node.refId ? textById.get(node.refId) : undefined;
      renderable = Boolean(
        textObject &&
          !textObject.isSkipped &&
          !textObject.isArtwork &&
          (textObject.text?.trim() || textObject.lines?.length)
      );
    } else if (node.kind === 'background') {
      source = sources.originalImage ?? null;
    } else if (node.kind === 'raster') {
      source = sources.cleanedSource ?? sources.originalImage ?? null;
    }

    let viewAllows = true;
    if (viewMode === 'original') {
      viewAllows = node.kind === 'background';
    } else if (viewMode === 'inpainted') {
      viewAllows = node.kind === 'raster' || (!hasRaster && node.kind === 'background');
    }

    plan.push({
      node,
      imageLayer,
      textObject,
      source,
      renderable,
      visible: node.visible && renderable && viewAllows,
      opacity: node.opacity,
      blendMode: node.blendMode,
    });
  }

  return plan;
}

/** Options for {@link renderLayers} and {@link paintTextObject}. */
export interface RenderLayersOptions {
  /** Reusable scratch canvas for warped text layers. */
  scratchCanvas?: HTMLCanvasElement | null;
}

/**
 * Paints one text object at its own position, honoring warp meshes and rotation.
 * Warped text renders into a box-sized scratch canvas and is then warped through
 * its quad, rotated around the box center like the unwarped renderer. Shared by the
 * layer renderer, rasterize and composition sampling so warped text agrees everywhere.
 *
 * @param ctx - Target canvas 2D context.
 * @param obj - Text object to paint.
 * @param options - Optional reusable scratch canvas for warped text.
 * @returns Nothing.
 */
export function paintTextObject(
  ctx: CanvasRenderingContext2D,
  obj: TextObject,
  options: RenderLayersOptions = {}
): void {
  if (obj.warpPreset && obj.warpPreset !== 'none' && obj.quadPoints) {
    const scratch = options.scratchCanvas ?? document.createElement('canvas');
    scratch.width = Math.max(1, Math.round(obj.width));
    scratch.height = Math.max(1, Math.round(obj.height));
    const scratchCtx = scratch.getContext('2d');
    if (!scratchCtx) return;
    scratchCtx.clearRect(0, 0, scratch.width, scratch.height);
    TextRenderer.renderText(scratchCtx, { ...obj, x: 0, y: 0, rotation: 0 });
    ctx.save();
    ctx.translate(obj.x, obj.y);
    if (obj.rotation) {
      const centerX = obj.width / 2;
      const centerY = obj.height / 2;
      ctx.translate(centerX, centerY);
      ctx.rotate((obj.rotation * Math.PI) / 180);
      ctx.translate(-centerX, -centerY);
    }
    WarpMesh.renderWarpedMesh(ctx, scratch, obj.quadPoints);
    ctx.restore();
    return;
  }
  TextRenderer.renderText(ctx, obj);
}

/**
 * Paints a resolved layer plan onto a Canvas 2D context in bottom-first order.
 * Hidden and non-renderable layers are skipped; each layer applies its own opacity
 * and blend mode. Shared by StudioCanvas, composite export and thumbnails.
 *
 * @param ctx - Target canvas 2D context.
 * @param plan - Plan produced by {@link resolveLayerRenderPlan}.
 * @param options - Optional scratch canvas for warped text.
 * @returns Nothing.
 */
export function renderLayers(
  ctx: CanvasRenderingContext2D,
  plan: ResolvedLayer[],
  options: RenderLayersOptions = {}
): void {
  for (const entry of plan) {
    if (!entry.visible) continue;
    const { node } = entry;
    const blend = LAYER_BLEND_MODE_BY_ID[entry.blendMode];

    if (node.kind === 'background' || node.kind === 'raster') {
      if (!entry.source) continue;
      ctx.save();
      ctx.globalAlpha = entry.opacity;
      ctx.globalCompositeOperation = blend.canvasComposite;
      ctx.drawImage(entry.source, 0, 0);
      ctx.restore();
      continue;
    }

    if (node.kind === 'image') {
      const layer = entry.imageLayer;
      if (!layer?.imageBitmap) continue;
      ctx.save();
      ctx.globalAlpha = entry.opacity;
      ctx.globalCompositeOperation = blend.canvasComposite;
      ctx.translate(layer.x + layer.width / 2, layer.y + layer.height / 2);
      if (layer.rotation) ctx.rotate((layer.rotation * Math.PI) / 180);
      if (layer.flipH || layer.flipV) ctx.scale(layer.flipH ? -1 : 1, layer.flipV ? -1 : 1);
      ctx.drawImage(layer.imageBitmap, -layer.width / 2, -layer.height / 2, layer.width, layer.height);
      ctx.restore();
      continue;
    }

    if (node.kind === 'text') {
      const obj = entry.textObject;
      if (!obj) continue;
      // The plan already decided visibility and layer opacity; keep TextRenderer from
      // re-applying stale per-object flags so the tree stays authoritative.
      const paintObject: TextObject = { ...obj, opacity: 1, isVisible: true };
      ctx.save();
      ctx.globalAlpha = entry.opacity;
      ctx.globalCompositeOperation = blend.canvasComposite;
      paintTextObject(ctx, paintObject, options);
      ctx.restore();
    }
  }
}
