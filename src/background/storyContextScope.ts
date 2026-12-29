/**
 * storyContextScope.ts
 *
 * Live chapter scope key resolution, page-index helpers, and the in-memory chapter-like flag
 * map shared by background story-context handlers.
 */

import { DEFAULT_POPUP_STATE, type PopupState } from '../shared/types';
import { getChapterScopeId } from '../shared/siteRules';
import { buildStoryContextKey } from '../shared/storyContext';

/** Parsed parts of a live chapter session key. */
export interface ParsedStoryContextKey {
  /** Canonical chapter scope URL. */
  scopeId: string;
  /** Source language id. */
  sourceLang: string;
  /** Target language id. */
  targetLang: string;
}

/** In-memory chapter-like flags reported by the top frame, keyed by tab id. */
const chapterLikeByTab = new Map<number, boolean>();

/**
 * Parses a live chapter session key back into its scope and language parts.
 *
 * @param key - Session key produced by `buildStoryContextKey`.
 * @returns Parsed parts, or undefined for malformed keys or non-http scopes.
 */
export function parseStoryContextKey(key: string): ParsedStoryContextKey | undefined {
  if (typeof key !== 'string' || !key.startsWith('chapter:')) return undefined;
  const parts = key.slice('chapter:'.length).split('::');
  if (parts.length !== 3) return undefined;
  const [encodedScope, sourceLang, targetLang] = parts;
  if (!encodedScope || !sourceLang || !targetLang) return undefined;
  let scopeId: string;
  try {
    scopeId = decodeURIComponent(encodedScope);
  } catch {
    return undefined;
  }
  try {
    const url = new URL(scopeId);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  } catch {
    return undefined;
  }
  return { scopeId, sourceLang, targetLang };
}

/**
 * Resolves the live chapter session key for a top-level tab URL and language pair.
 *
 * @param tabUrl - Top-level tab URL (never an iframe URL).
 * @param popupState - Saved popup state carrying source and target languages.
 * @returns Session key, or undefined for non-http URLs or missing languages.
 */
export function resolveChapterScopeKey(
  tabUrl: string | undefined,
  popupState: Pick<PopupState, 'sourceLang' | 'targetLang'> | undefined,
): string | undefined {
  if (!tabUrl || typeof tabUrl !== 'string') return undefined;
  try {
    const url = new URL(tabUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  } catch {
    return undefined;
  }
  const scopeId = getChapterScopeId(tabUrl);
  if (!scopeId) return undefined;
  const sourceLang = popupState?.sourceLang ?? DEFAULT_POPUP_STATE.sourceLang;
  const targetLang = popupState?.targetLang ?? DEFAULT_POPUP_STATE.targetLang;
  return buildStoryContextKey(scopeId, sourceLang, targetLang);
}

/**
 * Validates a 1-based chapter page index.
 *
 * @param value - Unknown page index from a message or job row.
 * @returns Positive integer page index, or undefined.
 */
export function normalizeChapterPageIndex(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return undefined;
  return value;
}

/**
 * Maps batch URLs to 1-based chapter page indexes.
 *
 * Explicit `pages` entries win when their page index is valid; otherwise the URL's position in
 * the batch order is used.
 *
 * @param pages - Optional `{ url, pageIndex }` list from the batch message.
 * @param urls - Ordered batch URLs.
 * @returns Map of URL to 1-based page index.
 */
export function buildBatchPageIndexMap(pages: unknown, urls: readonly string[]): Map<string, number> {
  const explicit = new Map<string, number>();
  if (Array.isArray(pages)) {
    for (const entry of pages) {
      if (!entry || typeof entry !== 'object') continue;
      const candidate = entry as { url?: unknown; pageIndex?: unknown };
      if (typeof candidate.url !== 'string') continue;
      const pageIndex = normalizeChapterPageIndex(candidate.pageIndex);
      if (pageIndex !== undefined) explicit.set(candidate.url, pageIndex);
    }
  }
  const result = new Map<string, number>();
  urls.forEach((url, index) => {
    result.set(url, explicit.get(url) ?? index + 1);
  });
  return result;
}

/**
 * Records whether a tab's top frame currently looks like a chapter reader.
 *
 * @param tabId - Tab id.
 * @param chapterLike - Whether the page is chapter-like.
 */
export function setChapterLikeForTab(tabId: number, chapterLike: boolean): void {
  chapterLikeByTab.set(tabId, chapterLike);
}

/**
 * Reads the in-memory chapter-like flag for a tab.
 *
 * @param tabId - Tab id.
 * @returns Recorded flag, or undefined when the tab has not reported yet.
 */
export function getChapterLikeForTab(tabId: number): boolean | undefined {
  return chapterLikeByTab.get(tabId);
}

/**
 * Clears the in-memory chapter-like flag for a tab.
 *
 * @param tabId - Tab id.
 */
export function clearChapterLikeForTab(tabId: number): void {
  chapterLikeByTab.delete(tabId);
}

/** Minimal Chrome tabs surface needed to clear per-tab state when a tab closes. */
export interface ChapterLikeTabCleanupApi {
  tabs?: {
    onRemoved?: { addListener: (listener: (tabId: number) => void) => void };
  };
}

/**
 * Registers a `chrome.tabs.onRemoved` listener that clears the closed tab's chapter-like flag.
 *
 * @param api - Chrome APIs, defaulting to the current extension's API when available.
 * @returns Whether registration succeeded; absent tabs APIs are a harmless no-op.
 */
export function registerChapterLikeTabCleanup(
  api: ChapterLikeTabCleanupApi = globalThis.chrome ?? {},
): boolean {
  if (!api.tabs?.onRemoved?.addListener) return false;
  api.tabs.onRemoved.addListener((tabId) => clearChapterLikeForTab(tabId));
  return true;
}
