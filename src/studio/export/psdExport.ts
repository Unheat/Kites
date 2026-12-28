import { writePsd, type Psd, type Layer } from 'ag-psd';
import type { TextBlock } from '../../db';
import { t } from '../../shared/i18n';
import { LAYER_BLEND_MODE_BY_ID } from '../layers/catalog';
import { textBlockObjectId } from '../layers/migrate';
import { resolveLayerRenderPlan } from '../layers/renderLayers';
import { createDefaultLayerTree, normalizeLayerTree } from '../layers/tree';
import type { PageLayerTree } from '../layers/types';
import type { ImageLayer, TextObject } from '../types';

/** Default canvas dimension fallback if image natural sizes cannot be read. */
const DEFAULT_CANVAS_DIMENSION = 800;

/** Default text size in points when block fontSize is unspecified. */
const DEFAULT_FONT_SIZE_PT = 18;

/** Default font family name when none is declared on text object. */
const DEFAULT_FONT_NAME = 'Arial';

/** Fallback fill color if hex parsing fails (neutral dark gray). */
const DEFAULT_FILL_COLOR = { r: 0, g: 0, b: 0 };

/** Photoshop document MIME type. */
export const PSD_MIME_TYPE = 'image/vnd.adobe.photoshop';

/**
 * Parses CSS hex color string (e.g. #ff0000 or #f00) into RGB channel fractions.
 *
 * @param hex - Hex color string.
 * @returns Object with r, g, b components (0-255).
 */
export function hexToRgb(hex: string | undefined): { r: number; g: number; b: number } {
  if (!hex || typeof hex !== 'string') return DEFAULT_FILL_COLOR;
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    };
  }
  if (clean.length === 6) {
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }
  return DEFAULT_FILL_COLOR;
}

/**
 * Decodes a raster Blob into an HTMLCanvasElement for layer extraction.
 *
 * @param blob - Raw image binary.
 * @returns Resolves with populated HTMLCanvasElement.
 */
export async function blobToCanvas(blob: Blob): Promise<HTMLCanvasElement> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    throw new Error(t('studio.export.psd.domRequired'));
  }

  const img = new Image();
  const url = URL.createObjectURL(blob);
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error(t('studio.export.psd.decodeFailed')));
      img.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width || DEFAULT_CANVAS_DIMENSION;
    canvas.height = img.naturalHeight || img.height || DEFAULT_CANVAS_DIMENSION;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(t('studio.export.psd.contextFailed'));
    ctx.drawImage(img, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toTextObject(block: TextBlock | TextObject): TextObject {
  if ('text' in block) return block;
  return {
    id: textBlockObjectId(block),
    x: block.posX,
    y: block.posY,
    width: block.width,
    height: block.height,
    text: block.translatedText,
    fontSize: block.fontSize,
    fontFamily: block.fontFamily,
    color: block.color,
    align: block.align,
    isSkipped: block.isSkipped,
    isArtwork: block.isArtwork,
  };
}

function renderStickerCanvas(layer: ImageLayer): HTMLCanvasElement | null {
  if (!layer.imageBitmap) return null;
  const layerCanvas = document.createElement('canvas');
  const w = Math.max(1, Math.round(layer.width));
  const h = Math.max(1, Math.round(layer.height));
  layerCanvas.width = w;
  layerCanvas.height = h;
  const layerCtx = layerCanvas.getContext('2d');
  if (!layerCtx) return null;
  layerCtx.save();
  layerCtx.translate(w / 2, h / 2);
  if (layer.rotation) layerCtx.rotate((layer.rotation * Math.PI) / 180);
  if (layer.flipH || layer.flipV) layerCtx.scale(layer.flipH ? -1 : 1, layer.flipV ? -1 : 1);
  try {
    layerCtx.drawImage(layer.imageBitmap as CanvasImageSource, -w / 2, -h / 2, w, h);
  } catch {
    // Ignore if un-renderable in current environment
  }
  layerCtx.restore();
  return layerCanvas;
}

/**
 * Assembles an Adobe Photoshop PSD document from the shared layer render plan.
 * Layer order, visibility, opacity and blend mode come from the page layer tree;
 * hidden layers are preserved with `hidden: true`, locked layers carry Photoshop's
 * protected flags, and skipped/artwork text blocks are omitted.
 *
 * @param originalCanvas - Canvas containing the raw original page scan.
 * @param cleanedCanvas - Optional canvas containing inpaint-cleaned art (bubbles erased).
 * @param textBlocks - Array of text block metadata or Studio text objects.
 * @param imageLayers - Optional sticker or overlay raster layers.
 * @param layerTree - Optional page layer tree; defaults to background -> raster -> images -> text.
 * @returns Binary ArrayBuffer of the written PSD.
 */
export function buildPsdDocument(
  originalCanvas: HTMLCanvasElement,
  cleanedCanvas: HTMLCanvasElement | null,
  textBlocks: (TextBlock | TextObject)[],
  imageLayers?: ImageLayer[],
  layerTree?: PageLayerTree
): ArrayBuffer {
  const width = originalCanvas.width || DEFAULT_CANVAS_DIMENSION;
  const height = originalCanvas.height || DEFAULT_CANVAS_DIMENSION;
  const textObjects = textBlocks.map(toTextObject);
  const layers = imageLayers ?? [];
  const tree = layerTree
    ? normalizeLayerTree(layerTree)
    : createDefaultLayerTree({ textObjects, imageLayers: layers });
  const plan = resolveLayerRenderPlan(
    tree,
    { imageLayers: layers, textObjects, originalImage: originalCanvas, cleanedSource: cleanedCanvas },
    { viewMode: 'translated' }
  );

  const psdLayers: Layer[] = [];

  for (const entry of plan) {
    if (!entry.renderable) continue;
    const { node } = entry;
    const common: Partial<Layer> = {
      name: node.name,
      hidden: !entry.visible,
      opacity: entry.opacity,
      blendMode: LAYER_BLEND_MODE_BY_ID[entry.blendMode].psdBlendMode,
    };
    if (node.locked) common.protected = { all: true };

    if (node.kind === 'background') {
      psdLayers.push({ ...common, canvas: originalCanvas, left: 0, top: 0 });
      continue;
    }

    if (node.kind === 'raster') {
      if (cleanedCanvas) psdLayers.push({ ...common, canvas: cleanedCanvas, left: 0, top: 0 });
      continue;
    }

    if (node.kind === 'image') {
      const layer = entry.imageLayer;
      if (!layer) continue;
      const layerCanvas = renderStickerCanvas(layer);
      if (!layerCanvas) continue;
      psdLayers.push({ ...common, canvas: layerCanvas, left: Math.round(layer.x), top: Math.round(layer.y) });
      continue;
    }

    if (node.kind === 'text') {
      const obj = entry.textObject;
      if (!obj) continue;
      const textContent = obj.text;
      if (!textContent || !textContent.trim()) continue;
      const blockW = Math.max(10, Math.round(obj.width));
      const blockH = Math.max(10, Math.round(obj.height));
      psdLayers.push({
        ...common,
        left: Math.round(obj.x),
        top: Math.round(obj.y),
        right: Math.round(obj.x + blockW),
        bottom: Math.round(obj.y + blockH),
        text: {
          text: textContent,
          style: {
            font: { name: obj.fontFamily || DEFAULT_FONT_NAME },
            fontSize: obj.fontSize || DEFAULT_FONT_SIZE_PT,
            fillColor: hexToRgb(obj.color),
          },
          paragraphStyle: {
            justification: obj.align === 'center' ? 'center' : obj.align === 'right' ? 'right' : 'left',
          },
          shapeType: 'box',
          boxBounds: [0, 0, blockH, blockW],
        },
      });
    }
  }

  const psd: Psd = {
    width,
    height,
    children: psdLayers,
  };

  return writePsd(psd, { invalidateTextLayers: true });
}

/**
 * Assembles a downloadable PSD Blob from live Studio canvas/image elements and text objects.
 *
 * @param originalSource - HTMLImageElement or HTMLCanvasElement holding the raw original scan.
 * @param cleanedCanvas - Working background canvas containing inpaint/brush edits (or null).
 * @param textBlocks - Array of text blocks or text objects to write as editable text layers.
 * @param imageLayers - Optional sticker or overlay raster layers.
 * @param fallbackWidth - Optional width fallback if originalSource is unavailable.
 * @param fallbackHeight - Optional height fallback if originalSource is unavailable.
 * @param layerTree - Optional page layer tree driving order, visibility, opacity and blend.
 * @returns Blob formatted as image/vnd.adobe.photoshop.
 */
export function exportCanvasToPsdBlob(
  originalSource: HTMLImageElement | HTMLCanvasElement | null,
  cleanedCanvas: HTMLCanvasElement | null,
  textBlocks: (TextBlock | TextObject)[],
  imageLayers?: ImageLayer[],
  fallbackWidth?: number,
  fallbackHeight?: number,
  layerTree?: PageLayerTree
): Blob {
  const width =
    (originalSource
      ? 'naturalWidth' in originalSource
        ? originalSource.naturalWidth || originalSource.width
        : originalSource.width
      : 0) ||
    cleanedCanvas?.width ||
    fallbackWidth ||
    DEFAULT_CANVAS_DIMENSION;

  const height =
    (originalSource
      ? 'naturalHeight' in originalSource
        ? originalSource.naturalHeight || originalSource.height
        : originalSource.height
      : 0) ||
    cleanedCanvas?.height ||
    fallbackHeight ||
    DEFAULT_CANVAS_DIMENSION;

  let origCanvas: HTMLCanvasElement;
  if (
    originalSource &&
    'getContext' in originalSource &&
    typeof originalSource.getContext === 'function'
  ) {
    origCanvas = originalSource as HTMLCanvasElement;
  } else {
    origCanvas = document.createElement('canvas');
    origCanvas.width = width;
    origCanvas.height = height;
    const ctx = origCanvas.getContext('2d');
    if (ctx) {
      if (originalSource) {
        ctx.drawImage(originalSource, 0, 0, width, height);
      } else if (cleanedCanvas) {
        ctx.drawImage(cleanedCanvas, 0, 0, width, height);
      }
    }
  }

  const buffer = buildPsdDocument(origCanvas, cleanedCanvas, textBlocks, imageLayers, layerTree);
  return new Blob([buffer], { type: PSD_MIME_TYPE });
}

/**
 * High-level export helper converting page blobs and text objects into a downloadable PSD Blob.
 *
 * @param originalBlob - Raw image scan blob.
 * @param cleanedBlob - Cleaned inpaint blob (optional).
 * @param textBlocks - Text elements to embed as editable text layers.
 * @param layerTree - Optional page layer tree driving order, visibility, opacity and blend.
 * @param imageLayers - Optional hydrated sticker layers referenced by the tree.
 * @returns Resolves with Blob formatted as image/vnd.adobe.photoshop.
 */
export async function exportPageToPsdBlob(
  originalBlob: Blob,
  cleanedBlob: Blob | null,
  textBlocks: (TextBlock | TextObject)[],
  layerTree?: PageLayerTree | null,
  imageLayers?: ImageLayer[]
): Promise<Blob> {
  const origCanvas = await blobToCanvas(originalBlob);
  const cleanCanvas = cleanedBlob ? await blobToCanvas(cleanedBlob) : null;

  const buffer = buildPsdDocument(origCanvas, cleanCanvas, textBlocks, imageLayers, layerTree ?? undefined);
  return new Blob([buffer], { type: PSD_MIME_TYPE });
}
