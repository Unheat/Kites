import { t } from '../../shared/i18n';
import { createDefaultLayerTree } from '../layers/tree';
import { renderLayers, resolveLayerRenderPlan } from '../layers/renderLayers';
import type { PageLayerTree } from '../layers/types';
import type { ImageLayer, StudioViewMode, TextObject } from '../types';

/**
 * Renders the full multi-layer Studio scene into an off-DOM Canvas for export or clipboard sharing.
 * Delegates to the shared layer renderer so canvas, composite, thumbnail and PSD exports agree on
 * layer order, visibility, opacity and blend mode.
 * Note: IndexedDB persistence (ADR-005) uses clean plate background directly; never bake text on DB save.
 *
 * @param imageWidth - Width of the composite image in pixels.
 * @param imageHeight - Height of the composite image in pixels.
 * @param bgCanvas - The active raster canvas holding the cleaned/inpainted artwork.
 * @param originalImage - Pristine raw image source element (used in 'original' view mode).
 * @param viewMode - Current presentation mode ('original', 'inpainted', or 'translated').
 * @param imageLayers - Active sticker/image layers.
 * @param textObjects - Active dialogue and text objects.
 * @param layerTree - Optional page layer tree; defaults to background -> raster -> images -> text.
 * @returns Fully composited HTMLCanvasElement.
 */
export function renderFullCompositeCanvas(
  imageWidth: number,
  imageHeight: number,
  bgCanvas: HTMLCanvasElement | null,
  originalImage: HTMLImageElement | null,
  viewMode: StudioViewMode,
  imageLayers: ImageLayer[],
  textObjects: TextObject[],
  layerTree?: PageLayerTree
): HTMLCanvasElement {
  const exportCanvas = document.createElement('canvas');
  exportCanvas.width = imageWidth;
  exportCanvas.height = imageHeight;
  const ctx = exportCanvas.getContext('2d');
  if (!ctx) return exportCanvas;

  const tree = layerTree ?? createDefaultLayerTree({ textObjects, imageLayers });
  const plan = resolveLayerRenderPlan(
    tree,
    { imageLayers, textObjects, originalImage, cleanedSource: bgCanvas },
    { viewMode }
  );
  renderLayers(ctx, plan);

  return exportCanvas;
}

/**
 * Triggers a browser file download of the given canvas as PNG or JPEG.
 *
 * @param canvas - Source canvas to export.
 * @param filename - Destination filename for the download.
 * @param format - Output format ('png' or 'jpeg').
 * @param quality - Compression quality for lossy formats (0.0 to 1.0).
 */
export async function downloadCanvasAsFile(
  canvas: HTMLCanvasElement,
  filename: string,
  format: 'png' | 'jpeg' = 'png',
  quality: number = 0.95
): Promise<void> {
  const mimeType = format === 'jpeg' ? 'image/jpeg' : 'image/png';
  return new Promise<void>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error(t('studio.export.composite.encodeFailed')));
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        resolve();
      },
      mimeType,
      quality
    );
  });
}

/**
 * Copies the composited canvas bitmap directly to the system clipboard.
 * Enables immediate pasting into Discord, Photoshop, or social media.
 *
 * @param canvas - Source canvas to copy.
 * @returns True if clipboard write succeeded.
 */
export async function copyCanvasToClipboard(canvas: HTMLCanvasElement): Promise<boolean> {
  if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function') {
    return false;
  }
  return new Promise<boolean>((resolve) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        resolve(false);
        return;
      }
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            'image/png': blob,
          }),
        ]);
        resolve(true);
      } catch (err) {
        console.warn('[Studio] Clipboard write error:', err);
        resolve(false);
      }
    }, 'image/png');
  });
}
