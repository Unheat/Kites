import { db } from '../db';
import { notifyProjectLibraryChanged } from './libraryRevision';
import {
  SUPPORTED_STUDIO_FILE_EXTENSIONS,
  SUPPORTED_STUDIO_MIME_TYPES,
} from './constants';
import type { TranslateFn } from './i18n';

export interface BatchUploadProgress {
  current: number;
  total: number;
  currentFileName: string;
}

/** Machine-readable error codes for Studio upload validation and queue failures. */
export type StudioUploadErrorCode =
  | 'empty-selection'
  | 'invalid-file'
  | 'unsupported-format'
  | 'queue-rejected'
  | 'queue-failed';

/** Interpolation values carried by a Studio upload error for UI translation. */
export interface StudioUploadErrorParams {
  /** Display name of the file that failed, when applicable. */
  fileName?: string;
  /** Background or runtime failure reason, when available. */
  reason?: string;
  /** Number of pages already queued before the failure. */
  queuedCount?: number;
  /** Total number of pages in the batch. */
  totalCount?: number;
}

/**
 * Error thrown when Studio upload validation or queueing fails.
 * Carries a machine-readable code and interpolation params so the UI can translate it.
 */
export class StudioUploadError extends Error {
  readonly code: StudioUploadErrorCode;
  readonly params: StudioUploadErrorParams;

  /**
   * @param code - Machine-readable failure code.
   * @param params - Optional interpolation values for the translated message.
   */
  constructor(code: StudioUploadErrorCode, params: StudioUploadErrorParams = {}) {
    super(code);
    this.name = 'StudioUploadError';
    this.code = code;
    this.params = params;
  }
}

/**
 * Custom error thrown during batch upload when one page fails after earlier pages succeeded.
 * Keeps track of already-persisted and queued job IDs so the caller can refresh the library and navigate.
 */
export class BatchUploadError extends StudioUploadError {
  readonly queuedJobIds: number[];

  /**
   * @param params - File name, failure reason, and batch progress counts.
   * @param queuedJobIds - Job IDs already queued before the failure.
   */
  constructor(params: StudioUploadErrorParams, queuedJobIds: number[]) {
    super('queue-failed', params);
    this.name = 'BatchUploadError';
    this.queuedJobIds = queuedJobIds;
  }
}

/**
 * Formats a Studio upload error for display using the active UI translator.
 *
 * @param error - Thrown error from a Studio upload path.
 * @param t - Active UI translator.
 * @returns Localized message, background reason verbatim, or generic fallback.
 */
export function formatStudioUploadError(error: unknown, t: TranslateFn): string {
  if (error instanceof StudioUploadError) {
    switch (error.code) {
      case 'empty-selection':
      case 'invalid-file':
        return t('studio.upload.errors.invalidFile');
      case 'unsupported-format':
        return t('studio.upload.errors.unsupportedFormat', {
          fileName: error.params.fileName ?? '',
        });
      case 'queue-rejected':
        return error.params.reason ?? t('studio.upload.errors.queueRejected');
      case 'queue-failed': {
        const reason = error.params.reason || t('studio.upload.errors.queueRejected');
        if ((error.params.queuedCount ?? 0) === 0) return reason;
        return t('studio.upload.errors.queueFailed', {
          fileName: error.params.fileName ?? '',
          reason,
          queued: error.params.queuedCount ?? 0,
          total: error.params.totalCount ?? 0,
        });
      }
    }
  }
  return error instanceof Error ? error.message : t('studio.app.uploadErrorFallback');
}

/**
 * Checks whether a given file matches supported Studio raster image formats (PNG, JPEG, WebP, AVIF).
 * Explicitly rejects SVG (known extension wedge risk) and animated GIF.
 *
 * @param file File candidate to test.
 * @returns True if format is supported and file is non-empty.
 */
export function isSupportedStudioImage(file: File): boolean {
  if (!file || file.size === 0) return false;
  const name = file.name.toLowerCase();

  // Explicitly reject vector or animated formats known to break inpainting or OCR
  if (
    file.type === 'image/svg+xml' ||
    file.type === 'image/gif' ||
    name.endsWith('.svg') ||
    name.endsWith('.gif')
  ) {
    return false;
  }

  if (file.type && (SUPPORTED_STUDIO_MIME_TYPES as readonly string[]).includes(file.type.toLowerCase())) {
    return true;
  }

  return (SUPPORTED_STUDIO_FILE_EXTENSIONS as readonly string[]).some((ext) => name.endsWith(ext));
}

export interface UploadBatchOptions {
  folderId?: number;
}

/** Pattern splitting a path into alternating numeric and non-numeric segments for natural sorting. */
const NATURAL_PATH_SEGMENT_PATTERN = /(\d+|\D+)/g;

/**
 * Returns the label used for an uploaded page: the folder-relative path when the file came
 * from a directory picker, otherwise the bare file name.
 *
 * @param file File selected by a Studio upload control.
 * @returns Relative path for folder uploads, or the file name for multi-file selections.
 */
export function getUploadDisplayName(file: File): string {
  return file.webkitRelativePath || file.name;
}

/**
 * Compares two upload paths in natural order so numbered pages sort 2 before 10.
 * Numeric segments compare by value, text segments compare case-insensitively, and the raw
 * path breaks ties so the order is deterministic.
 *
 * @param a First path to compare.
 * @param b Second path to compare.
 * @returns Negative when `a` sorts first, positive when `b` sorts first, zero when equal.
 */
export function compareNaturalPaths(a: string, b: string): number {
  const aParts = a.match(NATURAL_PATH_SEGMENT_PATTERN) ?? [];
  const bParts = b.match(NATURAL_PATH_SEGMENT_PATTERN) ?? [];
  const sharedLength = Math.min(aParts.length, bParts.length);

  for (let i = 0; i < sharedLength; i++) {
    const aPart = aParts[i];
    const bPart = bParts[i];
    if (aPart === bPart) continue;

    const aNumeric = /^\d+$/.test(aPart);
    const bNumeric = /^\d+$/.test(bPart);
    if (aNumeric && bNumeric) {
      const aDigits = aPart.replace(/^0+(?=\d)/, '');
      const bDigits = bPart.replace(/^0+(?=\d)/, '');
      if (aDigits.length !== bDigits.length) return aDigits.length - bDigits.length;
      if (aDigits !== bDigits) return aDigits < bDigits ? -1 : 1;
      if (aPart.length !== bPart.length) return aPart.length - bPart.length;
      continue;
    }

    const aLower = aPart.toLowerCase();
    const bLower = bPart.toLowerCase();
    if (aLower !== bLower) return aLower < bLower ? -1 : 1;
  }

  if (aParts.length !== bParts.length) return aParts.length - bParts.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Result of preparing a folder selection for Studio upload. */
export interface FolderUploadSelection {
  /** Supported image files ordered by natural relative path. */
  files: File[];
  /** Number of selected files skipped because they are not supported Studio images. */
  skippedCount: number;
}

/**
 * Filters a directory-picker selection to supported Studio images and orders them by natural
 * relative path so page order matches the folder.
 *
 * @param files Files from an `<input type="file" webkitdirectory>` change event.
 * @returns Supported files in upload order plus the count of skipped files.
 */
export function collectFolderUploadFiles(files: ArrayLike<File>): FolderUploadSelection {
  const allFiles = Array.from(files);
  const supportedFiles = allFiles.filter((file) => isSupportedStudioImage(file));
  supportedFiles.sort((a, b) =>
    compareNaturalPaths(getUploadDisplayName(a), getUploadDisplayName(b))
  );
  return {
    files: supportedFiles,
    skippedCount: allFiles.length - supportedFiles.length,
  };
}

/**
 * Persists a single page to IndexedDB and enqueues it with the background worker.
 *
 * @param file Validated image file.
 * @param options Optional project association metadata.
 * @returns The persisted job ID.
 */
async function uploadSinglePage(
  file: File,
  options?: { folderId?: number; projectOrder?: number }
): Promise<number> {
  const jobId = await db.transaction('rw', db.translationJobs, db.images, async () => {
    const id = await db.translationJobs.add({
      timestamp: Date.now(),
      status: 'queued',
      srcUrl: getUploadDisplayName(file),
      folderId: options?.folderId,
      projectOrder: options?.projectOrder,
    });
    await db.images.add({ jobId: id as number, rawImageBlob: file });
    return id as number;
  });

  try {
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      source: 'dashboard',
      request: true,
      type: 'ENQUEUE_STUDIO_JOB',
      payload: { jobId },
    });
    if (response?.status !== 'queued') {
      throw new StudioUploadError(
        'queue-rejected',
        typeof response?.error === 'string' ? { reason: response.error } : {}
      );
    }
    console.log('[Studio] Uploaded page queued:', jobId);
    return jobId;
  } catch (error) {
    console.error('[Studio] Failed to queue uploaded page:', jobId, error);
    try {
      await db.translationJobs.update(jobId, { status: 'error' });
    } catch (persistError) {
      console.error('[Studio] Failed to mark uploaded page as errored:', jobId, persistError);
    }
    if (error instanceof StudioUploadError) throw error;
    throw new StudioUploadError('queue-rejected', {
      reason: error instanceof Error ? error.message : String(error),
    });
  } finally {
    // The row and its final queue status are both persisted now, so project views re-read once:
    // a page that failed to queue must appear with its error badge, not a stale "queued" one.
    notifyProjectLibraryChanged();
  }
}

/**
 * Uploads a batch of manga/comic pages sequentially, validating formats first,
 * persisting them to Dexie DB, and queueing each with the background queue.
 *
 * @param files Array of user-selected image files.
 * @param onProgress Optional progress callback invoked before each page is processed.
 * @param options Optional batch options (target folder and queue metadata).
 * @returns Array of persisted job IDs in input order.
 * @throws BatchUploadError if queueing any page fails, preserving any already-queued job IDs.
 */
export async function uploadStudioPagesBatch(
  files: File[],
  onProgress?: (progress: BatchUploadProgress) => void,
  options?: UploadBatchOptions
): Promise<number[]> {
  if (!files || files.length === 0) {
    throw new StudioUploadError('empty-selection');
  }

  for (const file of files) {
    if (!file || file.size === 0 || (!file.type.startsWith('image/') && !isSupportedStudioImage(file))) {
      throw new StudioUploadError('invalid-file');
    }
    if (!isSupportedStudioImage(file)) {
      throw new StudioUploadError('unsupported-format', { fileName: getUploadDisplayName(file) });
    }
  }

  let baseOrder = 0;
  if (options?.folderId !== undefined) {
    const existingMembers = await db.translationJobs.where('folderId').equals(options.folderId).toArray();
    baseOrder = existingMembers.length;
  }

  const queuedJobIds: number[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    onProgress?.({
      current: i + 1,
      total: files.length,
      currentFileName: getUploadDisplayName(file),
    });

    try {
      const jobId = await uploadSinglePage(file, {
        folderId: options?.folderId,
        projectOrder: options?.folderId !== undefined ? baseOrder + i : undefined,
      });
      queuedJobIds.push(jobId);
    } catch (error) {
      if (files.length > 1 && queuedJobIds.length > 0) {
        const reason =
          error instanceof StudioUploadError && error.code === 'queue-rejected'
            ? (error.params.reason ?? '')
            : error instanceof Error
              ? error.message
              : String(error);
        throw new BatchUploadError(
          {
            fileName: getUploadDisplayName(file),
            reason,
            queuedCount: queuedJobIds.length,
            totalCount: files.length,
          },
          queuedJobIds
        );
      }
      throw error;
    }
  }

  return queuedJobIds;
}

/**
 * Persists an uploaded page atomically, then asks the existing background queue to translate it.
 * Messaging happens after the IndexedDB transaction commits so the worker can read the raw blob.
 *
 * @param file Image file selected by either Studio page-upload control.
 * @returns The persisted job ID after the background acknowledges queue acceptance.
 * @throws When validation, persistence, or queue acknowledgement fails. Persisted failures remain retryable.
 */
export async function uploadStudioPage(file: File): Promise<number> {
  const ids = await uploadStudioPagesBatch([file]);
  return ids[0];
}
