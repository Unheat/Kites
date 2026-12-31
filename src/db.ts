import Dexie, { type EntityTable } from 'dexie';
import type { TypesetMode } from './shared/constants';
import type { HistoryRetentionPeriod } from './shared/types';
import { STORAGE_KEYS } from './shared/constants';
import { notifyProjectLibraryChanged } from './shared/libraryRevision';
import type { PageLayerTree } from './studio/layers/types';
import type { CharStyleOverride, Point } from './studio/types';

// Retention presets use elapsed 24-hour days; a month is a fixed 30-day window.
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
export const JOB_RETENTION_DAYS = 7;

export const RETENTION_PERIOD_DAYS: Readonly<Record<HistoryRetentionPeriod, number | null>> = {
  '1day': 1,
  '1week': JOB_RETENTION_DAYS,
  '1month': 30,
  'never': null,
};

export interface TranslationJob {
  id?: number;
  timestamp: number;
  status?: 'queued' | 'downloading' | 'processing' | 'completed' | 'error';
  srcUrl?: string;
  mockTranslatedBlocks?: any[];
  folderId?: number; // Optional reference to a ProjectFolder
  projectOrder?: number; // Page ordering sequence inside a ProjectFolder
  pageName?: string; // Optional user or chapter page label
  tabId?: number; // Tracks which tab requested this job for the Pub/Sub response
  ocrEngineId?: string;
  inpaintTier?: string;
  colorTier?: string;
  translationEngineId?: string;
  bubbleMode?: string;
  renderFontPresetId?: string;
  renderFontBold?: boolean;
  sourceLang?: string;
  targetLang?: string;
  completedAt?: number;
  durationMs?: number;
  /** Canonical chapter scope key captured at queue time for live story-context windows (PR 2). */
  chapterScopeKey?: string;
  /** 1-based page position within the chapter when known; orders live story-context windows. */
  chapterPageIndex?: number;
}

export interface ProjectFolder {
  id?: number;
  title: string;
  timestamp: number;
  isFavorite: boolean;
  updatedAt?: number;
  coverJobId?: number;
  customOrder?: number[];
  description?: string;
  /** User-authored "Story so far" note for this project; sent only to opted-in Custom APIs. */
  storyContext?: string;
  /** Maximum previous pages included in this project's story-context window (1..30). */
  storyContextMaxPages?: number;
  /** Maximum dialogue lines taken from each previous page (1..8). */
  storyContextLinesPerPage?: number;
  /** Epoch ms of the last story-context edit. */
  storyContextUpdatedAt?: number;
}

export interface ImageRecord {
  id?: number;
  jobId: number;
  rawImageBlob: Blob;
  /** Inpainted plate with the source text removed; the dashboard shows this, not the lettering. */
  translatedImageBlob?: Blob;
  /** The page as delivered to the content script: translated text drawn in. Refreshed by Studio persistence. */
  bakedImageBlob?: Blob;
}

export interface TextBlock {
  id?: number;
  /**
   * Stable Studio text object id referenced by page layer tree text nodes.
   * Absent on pipeline-created rows, which fall back to the row id.
   */
  textObjectId?: string;
  imageId: number;
  originalText: string;
  translatedText: string;
  posX: number;
  posY: number;
  width: number;
  height: number;
  fontSize: number;
  fontFamily: string;
  color: string;
  /** Outline color used by the renderer (background-sampled). */
  strokeColor?: string;
  /** Secondary fill color for gradient text. */
  color2?: string;
  /** Whether the text fill is a two-stop gradient. */
  isGradient?: boolean;
  /** Gradient angle in degrees. */
  gradientAngle?: number;
  /** Secondary outline color for gradient strokes. */
  strokeColor2?: string;
  /** Whether the text outline is a two-stop gradient. */
  isStrokeGradient?: boolean;
  /** Outline width multiplier used by Studio's TextRenderer; legacy rows default to 2. */
  strokeWidth?: number;
  /** Outline blur radius in pixels. */
  strokeBlur?: number;
  /** Drop-shadow distance in pixels. */
  shadowDistance?: number;
  /** Drop-shadow angle in degrees. */
  shadowAngle?: number;
  /** Drop-shadow blur radius in pixels. */
  shadowBlur?: number;
  /** Drop-shadow color. */
  shadowColor?: string;
  /** Display uppercase override applied by Studio typesetting. */
  uppercase?: boolean;
  /** Display lowercase override applied by Studio typesetting. */
  lowercase?: boolean;
  /** Extra letter spacing in pixels. */
  letterSpacing?: number;
  /** Background box fill color, or 'transparent' when disabled. */
  backgroundFill?: string;
  /** Background box padding in pixels. */
  backgroundPadding?: number;
  /** Background box corner radius in pixels. */
  backgroundBorderRadius?: number;
  /** Per-character style overrides indexed by character offset. */
  charStyles?: (CharStyleOverride | null)[];
  /** Warp mesh preset id ('none' when unset). */
  warpPreset?: string;
  /** Warp bend amount (0..1). */
  warpBend?: number;
  /** Four-corner warp quad in page coordinates. */
  quadPoints?: [Point, Point, Point, Point];
  direction?: 'h' | 'v';
  /** Exact Canvas layout lines, persisted so Studio preview matches baked output. */
  lines?: string[];
  /** Rendered line advance as a multiple of font size, shared with Studio. */
  lineSpacing?: number;
  /** Studio editing preference; never used to reinterpret saved layout on load. */
  typesetMode?: TypesetMode;
  /** Mathematical bubble corner radius in image pixels (0 = rectangle, >0 = oval/ellipse curvature). */
  borderRadius?: number;
  /** Whether this text block was fitted to a rounded speech bubble. */
  isRounded?: boolean;
  /** Organic bubble contour relative to (posX, posY) for scanline contour typesetting in Studio. */
  contourPoints?: Array<{ x: number; y: number }>;
  /** Koharu scanline placements (box-local) so Studio paints the exact baked layout before any edit. */
  positionedLines?: Array<{ text: string; x: number; y: number; width: number; height: number }>;
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
  isSkipped?: boolean;
  /**
   * Preserved artwork (sound effect / display lettering / fragment) under the active SFX policy.
   *
   * Such a block is never erased and never drawn: the original ink stays on the page. Studio must
   * honour the same pair, otherwise it paints a translation over artwork the pipeline left intact.
   */
  isArtwork?: boolean;
  /** Text block rotation angle in degrees (mean line angle, e.g. -180 to 180). */
  angle?: number;
}

/** A font face persisted in the on-demand library (catalog download or user import). */
export interface FontRecord {
  /** Stable key: catalog id, or `import-<sanitized>-<timestamp>` for user imports. */
  id: string;
  /** CSS family name the face registers under. */
  family: string;
  /** Display label for pickers. */
  label: string;
  /** Where this face came from; imports render on the storing machine's terms. */
  source: 'catalog' | 'import';
  /** Raw font bytes (woff2/ttf/otf). */
  data: ArrayBuffer;
  addedAt: number;
}

/** Persisted per-page layer tree, keyed by the owning image record id. */
export interface PageLayersRecord {
  imageId: number;
  tree: PageLayerTree;
  updatedAt: number;
}

const db = new Dexie('KitesDatabase') as Dexie & {
  translationJobs: EntityTable<TranslationJob, 'id'>;
  projectFolders: EntityTable<ProjectFolder, 'id'>;
  images: EntityTable<ImageRecord, 'id'>;
  textBlocks: EntityTable<TextBlock, 'id'>;
  fonts: EntityTable<FontRecord, 'id'>;
  pageLayers: EntityTable<PageLayersRecord, 'imageId'>;
};

db.version(4).stores({
  translationJobs: '++id, timestamp, status, folderId, srcUrl',
  projectFolders: '++id, title, timestamp, isFavorite',
  images: '++id, jobId',
  textBlocks: '++id, imageId'
});

db.version(5).stores({
  translationJobs: '++id, timestamp, status, folderId, srcUrl, projectOrder',
  projectFolders: '++id, title, timestamp, updatedAt, isFavorite',
  images: '++id, jobId',
  textBlocks: '++id, imageId'
});

db.version(6).stores({
  translationJobs: '++id, timestamp, status, folderId, srcUrl, projectOrder',
  projectFolders: '++id, title, timestamp, updatedAt, isFavorite',
  images: '++id, jobId',
  textBlocks: '++id, imageId',
  fonts: 'id, family'
});

db.version(7).stores({
  translationJobs: '++id, timestamp, status, folderId, srcUrl, projectOrder',
  projectFolders: '++id, title, timestamp, updatedAt, isFavorite',
  images: '++id, jobId',
  textBlocks: '++id, imageId',
  fonts: 'id, family',
  pageLayers: 'imageId'
});

/**
 * Deletes job rows with their image and text children, without opening a transaction.
 * Callers own the transaction and the project-library invalidation, so this stays safe to use
 * inside a larger write that must commit before any view re-reads.
 *
 * @param jobIds - Translation job identifiers to remove; must be non-empty.
 * @returns Resolves once the parent and child rows are deleted.
 */
async function deleteJobRows(jobIds: number[]): Promise<void> {
  const images = await db.images.where('jobId').anyOf(jobIds).toArray();
  const imageIds = images.flatMap((image) => image.id === undefined ? [] : [image.id]);

  if (imageIds.length > 0) {
    await db.textBlocks.where('imageId').anyOf(imageIds).delete();
    await db.pageLayers.bulkDelete(imageIds);
  }
  await db.images.where('jobId').anyOf(jobIds).delete();
  await db.translationJobs.bulkDelete(jobIds);
}

/**
 * Deletes jobs and all associated image and text records in one transaction.
 *
 * @param jobIds - Translation job identifiers to remove.
 * @returns Resolves after every parent and child record is deleted and project views are notified.
 */
export async function deleteJobs(jobIds: number[]): Promise<void> {
  if (jobIds.length === 0) return;

  await db.transaction('rw', db.translationJobs, db.images, db.textBlocks, db.pageLayers, () => deleteJobRows(jobIds));

  // The deleted job may have been a project member, so mounted project views must re-read.
  notifyProjectLibraryChanged();
}

/**
 * Deletes inactive translation jobs older than the specified retention window.
 * Associated image and text records are removed in the same transaction.
 * Queued, downloading, and processing jobs are never eligible for auto-deletion.
 *
 * @param retentionOrDays - Retention preset or positive finite days. When omitted,
 * reads saved settings, defaulting to seven days only when no preference exists.
 * @returns Resolves after cleanup, or skips deletion for disabled/invalid retention
 * and settings read failures; database failures are logged.
 */
export async function cleanupOldJobs(
  retentionOrDays?: number | HistoryRetentionPeriod
): Promise<void> {
  let retention: unknown = retentionOrDays;
  if (retention === undefined && typeof chrome !== 'undefined') {
    try {
      if (!chrome.storage?.local) {
        console.error('[Database] Settings storage unavailable. Skipping cleanup.');
        return;
      }
      const data: Record<string, unknown> = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
      const state = data[STORAGE_KEYS.POPUP_STATE];
      if (state !== undefined && (state === null || typeof state !== 'object' || Array.isArray(state))) {
        console.error('[Database] Invalid saved settings. Skipping cleanup.');
        return;
      }
      retention = (state as { historyRetention?: unknown } | undefined)?.historyRetention;
    } catch (error) {
      // A failed read must not override a possibly saved "never" preference.
      console.error('[Database] Failed to read retention settings. Skipping cleanup:', error);
      return;
    }
  }

  let daysToKeep: number | null;
  if (retention === undefined) {
    daysToKeep = JOB_RETENTION_DAYS;
  } else if (typeof retention === 'number' && retentionOrDays !== undefined) {
    daysToKeep = retention;
  } else if (typeof retention === 'string' && Object.prototype.hasOwnProperty.call(RETENTION_PERIOD_DAYS, retention)) {
    daysToKeep = RETENTION_PERIOD_DAYS[retention as HistoryRetentionPeriod];
  } else {
    console.error('[Database] Invalid retention setting. Skipping cleanup.');
    return;
  }

  if (daysToKeep === null) {
    console.log('[Database] Auto-delete disabled ("never"). Skipping cleanup.');
    return;
  }
  if (!Number.isFinite(daysToKeep) || daysToKeep <= 0) {
    console.error('[Database] Retention days must be positive and finite. Skipping cleanup.');
    return;
  }

  const cutoffTime = Date.now() - (daysToKeep * MILLISECONDS_PER_DAY);
  try {
    console.log(`[Database] Running cleanup for jobs older than ${daysToKeep} days...`);
    // Select and cascade under one write lock so an inactive job cannot become
    // active between the eligibility check and deletion in another context.
    let removedCount = 0;
    await db.transaction('rw', db.translationJobs, db.images, db.textBlocks, db.pageLayers, async () => {
      const oldJobKeys = await db.translationJobs.where('timestamp').below(cutoffTime)
        .filter((job) => job.folderId === undefined && (job.status === undefined || job.status === 'completed' || job.status === 'error'))
        .primaryKeys();
      const oldJobs = oldJobKeys.filter((jobId): jobId is number => jobId !== undefined);
      if (oldJobs.length > 0) {
        await deleteJobRows(oldJobs);
        removedCount = oldJobs.length;
        console.log(`[Database] Cleaned up ${oldJobs.length} old jobs.`);
      } else {
        console.log('[Database] No old jobs to clean up.');
      }
    });
    // Notify only once the lock is released: subscribers re-read IndexedDB immediately.
    if (removedCount > 0) notifyProjectLibraryChanged();
  } catch (error) {
    console.error('[Database] Cleanup failed:', error);
  }
}

export { db };
export default db;
