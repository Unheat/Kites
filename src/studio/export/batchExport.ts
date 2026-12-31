import { db, type ImageRecord, type TextBlock } from '../../db';
import { t } from '../../shared/i18n';
import { triggerBrowserDownload } from '../../shared/utils/download';
import { renderFullCompositeCanvas } from '../canvas/compositeExport';
import { canUseBaseBlobFastPath, loadImageFromBlob } from '../canvas/thumbnailRenderer';
import { loadOrMigratePageLayerTree, withHydratedImageLayers } from '../layers/persistence';
import type { PageLayerTree } from '../layers/types';
import { restoreTextObject } from '../state/persistedTextObjects';

/** Supported batch archive export variants. */
export type BatchExportFormat = 'images' | 'cbz' | 'psd';

/** Callback progress function reporting completed page count and total. */
export type BatchExportProgressCallback = (current: number, total: number, statusText: string) => void;

/** JPEG quality used when encoding a composited page whose base blob is JPEG. */
const JPEG_EXPORT_QUALITY = 0.95;

/** Image encoding formats available for composited archive pages. */
type CompositeMimeType = 'image/png' | 'image/jpeg';

/**
 * Formats a sequential page index into a 3-digit zero-padded number (e.g. 001, 002).
 *
 * @param index - 1-based page number.
 * @returns Zero-padded string.
 */
export function formatPageNumber(index: number): string {
  return String(index).padStart(3, '0');
}

/**
 * Escapes XML text content so titles containing `&`, `<`, `>`, quotes or apostrophes keep
 * ComicInfo.xml well-formed.
 *
 * @param value - Raw text to embed in an XML element.
 * @returns XML-safe text.
 */
function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Builds standard ComicInfo.xml metadata for CBZ comic archives.
 *
 * @param seriesTitle - Name of the comic or project.
 * @param pageCount - Total number of pages included.
 * @returns XML string.
 */
export function generateComicInfoXml(seriesTitle: string, pageCount: number): string {
  const safeTitle = escapeXmlText(seriesTitle);
  return `<?xml version="1.0" encoding="utf-8"?>
<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <Title>${safeTitle}</Title>
  <Series>${safeTitle}</Series>
  <PageCount>${pageCount}</PageCount>
  <Manga>Yes</Manga>
</ComicInfo>`;
}

/**
 * Encodes a composited page canvas into a binary image blob.
 *
 * @param canvas - Fully composited page canvas.
 * @param mimeType - Target image MIME type.
 * @returns Resolves with the encoded image blob.
 */
function encodeCanvasToBlob(canvas: HTMLCanvasElement, mimeType: CompositeMimeType): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    const onEncoded: BlobCallback = (blob) => {
      if (!blob) {
        reject(new Error(t('studio.export.composite.encodeFailed')));
        return;
      }
      resolve(blob);
    };
    if (mimeType === 'image/jpeg') {
      canvas.toBlob(onEncoded, mimeType, JPEG_EXPORT_QUALITY);
    } else {
      canvas.toBlob(onEncoded, mimeType);
    }
  });
}

/**
 * Composites one persisted Studio page into a full-resolution translated raster blob.
 * The clean plate stages the working background, the raw scan backs the original layer,
 * hydrated sticker layers and restored text objects are rendered through the persisted
 * layer tree in translated view mode, matching single-page Studio export.
 *
 * @param imageRecord - Persisted page image blobs.
 * @param textBlocks - Persisted text blocks for the page.
 * @param tree - Persisted or migrated page layer tree.
 * @param targetLang - Active job target language for legacy text reflow.
 * @param mimeType - Target image MIME type.
 * @returns Resolves with the encoded composite blob.
 */
async function renderCompositePageBlob(
  imageRecord: Pick<ImageRecord, 'rawImageBlob' | 'translatedImageBlob'>,
  textBlocks: TextBlock[],
  tree: PageLayerTree,
  targetLang: string | undefined,
  mimeType: CompositeMimeType
): Promise<Blob> {
  return withHydratedImageLayers(tree, async (imageLayers) => {
    const textObjects = textBlocks.map((block) => restoreTextObject(block, targetLang));
    const rawImg = imageRecord.rawImageBlob ? await loadImageFromBlob(imageRecord.rawImageBlob) : null;
    const cleanImg = imageRecord.translatedImageBlob
      ? await loadImageFromBlob(imageRecord.translatedImageBlob)
      : rawImg;
    const baseImg = cleanImg ?? rawImg;
    if (!baseImg) {
      throw new Error('No raster image available to composite page');
    }
    const width = baseImg.naturalWidth || baseImg.width;
    const height = baseImg.naturalHeight || baseImg.height;
    if (!width || !height) {
      throw new Error('Unable to determine page dimensions for compositing');
    }

    const cleanCanvas = document.createElement('canvas');
    cleanCanvas.width = width;
    cleanCanvas.height = height;
    const cleanCtx = cleanCanvas.getContext('2d');
    if (!cleanCtx) {
      throw new Error('2D canvas context unavailable for page compositing');
    }
    cleanCtx.drawImage(baseImg, 0, 0, width, height);

    const compositeCanvas = renderFullCompositeCanvas(
      width,
      height,
      cleanCanvas,
      rawImg,
      'translated',
      imageLayers,
      textObjects,
      tree
    );
    if (!compositeCanvas.getContext('2d')) {
      throw new Error('2D canvas context unavailable for page compositing');
    }
    return encodeCanvasToBlob(compositeCanvas, mimeType);
  });
}

/**
 * Compiles and downloads an entire manga project as a ZIP, CBZ, or layered PSD bundle.
 *
 * @param projectId - Primary key ID of the project to export.
 * @param format - Export format: 'images' (ZIP of PNGs), 'cbz' (Comic Book ZIP), or 'psd' (ZIP of PSDs).
 * @param onProgress - Optional callback for updating download progress UI.
 * @returns Resolves once download is triggered.
 */
export async function exportProjectBundle(
  projectId: number,
  format: BatchExportFormat = 'images',
  onProgress?: BatchExportProgressCallback
): Promise<void> {
  const project = await db.projectFolders.get(projectId);
  const projectTitle = project?.title || 'manga-project';

  // Read member jobs ordered by projectOrder or timestamp
  const jobs = await db.translationJobs.where('folderId').equals(projectId).sortBy('projectOrder');
  if (jobs.length === 0) {
    throw new Error(t('studio.export.batch.noPages'));
  }

  const [{ default: JSZip }, { exportPageToPsdBlob }] = await Promise.all([
    import('jszip'),
    import('./psdExport'),
  ]);

  const zip = new JSZip();
  const total = jobs.length;

  for (let i = 0; i < total; i++) {
    const job = jobs[i];
    const pageNum = formatPageNumber(i + 1);
    const progressLabel = t('studio.export.batch.processingPage', { current: i + 1, total });
    if (onProgress) onProgress(i + 1, total, progressLabel);

    if (!job.id) continue;
    const imageRecord = await db.images.where({ jobId: job.id }).first();
    if (!imageRecord) continue;

    if (format === 'psd') {
      const textBlocks = imageRecord.id
        ? await db.textBlocks.where({ imageId: imageRecord.id }).toArray()
        : [];
      const tree = await loadOrMigratePageLayerTree(imageRecord, textBlocks);
      const psdBlob = await withHydratedImageLayers(tree, (imageLayers) =>
        exportPageToPsdBlob(
          imageRecord.rawImageBlob,
          imageRecord.translatedImageBlob || null,
          textBlocks,
          tree,
          imageLayers
        )
      );
      zip.file(`${pageNum}.psd`, psdBlob);
    } else {
      const baseBlob = imageRecord.translatedImageBlob || imageRecord.rawImageBlob;
      const isJpeg = baseBlob.type.includes('jpeg');
      const extension = isJpeg ? 'jpg' : 'png';
      let rasterBlob = baseBlob;

      const textBlocks = imageRecord.id
        ? await db.textBlocks.where({ imageId: imageRecord.id }).toArray()
        : [];
      const tree = await loadOrMigratePageLayerTree(imageRecord, textBlocks);
      if (!canUseBaseBlobFastPath(tree, textBlocks.length > 0)) {
        try {
          rasterBlob = await renderCompositePageBlob(
            imageRecord,
            textBlocks,
            tree,
            job.targetLang,
            isJpeg ? 'image/jpeg' : 'image/png'
          );
        } catch (err) {
          console.warn(
            `[batchExport] Failed to composite page ${pageNum}; falling back to base image:`,
            err
          );
          rasterBlob = baseBlob;
        }
      }

      zip.file(`${pageNum}.${extension}`, rasterBlob);
    }
  }

  // Include ComicInfo.xml for CBZ packages
  if (format === 'cbz') {
    zip.file('ComicInfo.xml', generateComicInfoXml(projectTitle, total));
  }

  if (onProgress) onProgress(total, total, t('studio.export.batch.compressing'));

  const zipBlob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  const safeFilename = projectTitle.replace(/[/\\?%*:|"<>]/g, '_');
  const extension = format === 'cbz' ? 'cbz' : 'zip';
  triggerBrowserDownload(zipBlob, `${safeFilename}.${extension}`);
}
