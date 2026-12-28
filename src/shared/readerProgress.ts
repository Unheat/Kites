import { STORAGE_KEYS } from './constants';

/** Persisted reading position for one canonical chapter scope. */
export interface ReaderProgressEntry {
  /** Canonical chapter identifier returned by getChapterScopeId. */
  scopeId: string;
  /** Zero-based index of the last page shown in the reader. */
  pageIndex: number;
  /** Epoch milliseconds when the position was recorded. */
  updatedAt: number;
}

/** Map of canonical chapter scope ids to their saved reading positions. */
export type ReaderProgressMap = Record<string, ReaderProgressEntry>;

/** Maximum number of chapter entries retained in chrome.storage.local. */
export const READER_PROGRESS_MAX_ENTRIES = 50;

/** Maximum age of a saved reading position before it is pruned (30 days). */
export const READER_PROGRESS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Log prefix for reader-progress storage failures. */
const READER_PROGRESS_LOG_PREFIX = '[Kites]';

/**
 * Validates and normalizes the raw stored reader-progress payload.
 *
 * Invalid entries are dropped, fractional page indexes are floored, and the
 * returned map is keyed by each entry's canonical scope id.
 *
 * @param raw - Raw value read from chrome.storage.local.
 * @returns Normalized map keyed by canonical chapter scope id.
 */
export function normalizeReaderProgress(raw: unknown): ReaderProgressMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: ReaderProgressMap = {};
  for (const value of Object.values(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const candidate = value as Partial<ReaderProgressEntry>;
    if (typeof candidate.scopeId !== 'string' || candidate.scopeId.length === 0) continue;
    if (
      typeof candidate.pageIndex !== 'number' ||
      !Number.isFinite(candidate.pageIndex) ||
      candidate.pageIndex < 0
    ) {
      continue;
    }
    if (
      typeof candidate.updatedAt !== 'number' ||
      !Number.isFinite(candidate.updatedAt) ||
      candidate.updatedAt < 0
    ) {
      continue;
    }
    result[candidate.scopeId] = {
      scopeId: candidate.scopeId,
      pageIndex: Math.floor(candidate.pageIndex),
      updatedAt: candidate.updatedAt,
    };
  }
  return result;
}

/**
 * Drops stale entries and caps the map to the most recently updated chapters.
 *
 * @param entries - Normalized reader-progress map.
 * @param now - Current epoch milliseconds used for the age cutoff.
 * @param maxEntries - Maximum entries to keep (defaults to READER_PROGRESS_MAX_ENTRIES).
 * @param maxAgeMs - Maximum entry age in milliseconds (defaults to READER_PROGRESS_MAX_AGE_MS).
 * @returns A new map containing only fresh, most-recent entries.
 */
export function pruneReaderProgress(
  entries: ReaderProgressMap,
  now: number,
  maxEntries: number = READER_PROGRESS_MAX_ENTRIES,
  maxAgeMs: number = READER_PROGRESS_MAX_AGE_MS,
): ReaderProgressMap {
  const cutoff = now - maxAgeMs;
  const kept = Object.values(entries)
    .filter((entry) => entry.updatedAt >= cutoff)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(0, maxEntries));
  const result: ReaderProgressMap = {};
  for (const entry of kept) {
    result[entry.scopeId] = entry;
  }
  return result;
}

/**
 * Clamps a saved zero-based page index to the current chapter's page range.
 *
 * @param pageIndex - Saved zero-based page index.
 * @param pageCount - Number of pages currently available in the chapter.
 * @returns A zero-based index within [0, pageCount - 1], or 0 when no pages exist.
 */
export function clampReaderPageIndex(pageIndex: number, pageCount: number): number {
  if (!Number.isFinite(pageCount) || pageCount < 1) return 0;
  const lastIndex = Math.floor(pageCount) - 1;
  if (!Number.isFinite(pageIndex) || pageIndex <= 0) return 0;
  return Math.min(Math.floor(pageIndex), lastIndex);
}

/**
 * Resolves the saved zero-based page index for a chapter, clamped to its current page count.
 *
 * @param entries - Normalized reader-progress map.
 * @param scopeId - Canonical chapter scope id.
 * @param pageCount - Number of pages currently available in the chapter.
 * @returns The clamped page index, or null when the chapter has no saved progress or no pages.
 */
export function getReaderProgressPageIndex(
  entries: ReaderProgressMap,
  scopeId: string,
  pageCount: number,
): number | null {
  if (!scopeId || pageCount < 1) return null;
  const entry = entries[scopeId];
  if (!entry) return null;
  return clampReaderPageIndex(entry.pageIndex, pageCount);
}

/**
 * Reads and normalizes the stored reader-progress map.
 *
 * @returns The normalized map from chrome.storage.local.
 */
async function readStoredReaderProgress(): Promise<ReaderProgressMap> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.READER_PROGRESS);
  return normalizeReaderProgress(data?.[STORAGE_KEYS.READER_PROGRESS]);
}

/**
 * Loads the persisted reader-progress map from chrome.storage.local.
 *
 * Storage failures are logged and degrade to an empty map so opening the
 * reader never fails because progress could not be read.
 *
 * @returns The normalized map, or an empty map when storage is unavailable or unreadable.
 */
export async function loadReaderProgress(): Promise<ReaderProgressMap> {
  try {
    return await readStoredReaderProgress();
  } catch (error) {
    console.error(`${READER_PROGRESS_LOG_PREFIX} Failed to load reader progress:`, error);
    return {};
  }
}

/**
 * Persists a chapter's reading position, pruning stale entries before writing.
 *
 * Storage failures are logged and swallowed so reading is never interrupted.
 *
 * @param scopeId - Canonical chapter scope id.
 * @param pageIndex - Zero-based page index to remember.
 * @param now - Epoch milliseconds for the entry timestamp (defaults to Date.now()).
 * @returns Resolves once the pruned map has been written, or immediately for an empty scope id.
 */
export async function saveReaderProgress(
  scopeId: string,
  pageIndex: number,
  now: number = Date.now(),
): Promise<void> {
  if (!scopeId) return;
  const normalizedPageIndex = Number.isFinite(pageIndex) ? Math.max(0, Math.floor(pageIndex)) : 0;
  try {
    const existing = await readStoredReaderProgress();
    const updated: ReaderProgressMap = {
      ...existing,
      [scopeId]: { scopeId, pageIndex: normalizedPageIndex, updatedAt: now },
    };
    await chrome.storage.local.set({
      [STORAGE_KEYS.READER_PROGRESS]: pruneReaderProgress(updated, now),
    });
  } catch (error) {
    console.error(`${READER_PROGRESS_LOG_PREFIX} Failed to save reader progress:`, error);
  }
}
