import { db } from '../db';
import { notifyProjectLibraryChanged } from './libraryRevision';
import {
  SUPPORTED_STUDIO_FILE_EXTENSIONS,
  SUPPORTED_STUDIO_MIME_TYPES,
} from './constants';

export interface BatchUploadProgress {
  current: number;
  total: number;
  currentFileName: string;
}

/**
 * Custom error thrown during batch upload when one page fails after earlier pages succeeded.
 * Keeps track of already-persisted and queued job IDs so the caller can refresh the library and navigate.
 */
export class BatchUploadError extends Error {
  readonly queuedJobIds: number[];

  constructor(message: string, queuedJobIds: number[]) {
    super(message);
    this.name = 'BatchUploadError';
    this.queuedJobIds = queuedJobIds;
  }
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
      throw new Error(
        typeof response?.error === 'string'
          ? response.error
          : 'Background did not accept the uploaded page.'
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
    throw error;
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
    throw new Error('Choose a non-empty image file to upload.');
  }

  for (const file of files) {
    if (!file || file.size === 0 || (!file.type.startsWith('image/') && !isSupportedStudioImage(file))) {
      throw new Error('Choose a non-empty image file to upload.');
    }
    if (!isSupportedStudioImage(file)) {
      throw new Error(
        `Unsupported image format for "${getUploadDisplayName(file)}". Only PNG, JPEG, WebP, and AVIF are supported.`
      );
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
      const message = error instanceof Error ? error.message : String(error);
      const contextualMsg =
        files.length > 1 && queuedJobIds.length > 0
          ? `Failed to queue "${getUploadDisplayName(file)}": ${message}. (${queuedJobIds.length}/${files.length} pages queued)`
          : message;
      throw new BatchUploadError(contextualMsg, queuedJobIds);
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
