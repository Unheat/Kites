/**
 * chapterDetection.ts
 *
 * Heuristic chapter-reader detection for live story-context auto-start and indicators.
 * Explicit editing still works on any http(s) page; this only gates the chapter-like signal.
 */

/** Social feed hosts where a multi-image page is not a manga chapter. */
export const SOCIAL_FEED_HOSTS = [
  'x.com',
  'twitter.com',
  'facebook.com',
  'instagram.com',
  'reddit.com',
  'threads.net',
  'tiktok.com',
  'pinterest.com',
] as const;

/** Inputs used to decide whether the current top-frame page looks like a chapter reader. */
export interface ChapterLikeInput {
  /** Whether the content script is running in the top frame. */
  isTopFrame: boolean;
  /** Active custom CSS selector rule for this domain, when configured. */
  customSelector?: string;
  /** Whether a known manga reader container exists in the document. */
  hasReaderContainer: boolean;
  /** Number of chapter pages detected on the page. */
  chapterPageCount: number;
  /** Current page hostname. */
  hostname: string;
}

/**
 * Checks whether a hostname belongs to a social feed site (including subdomains).
 *
 * @param hostname - Page hostname or host.
 * @returns True when the host is a social feed host.
 */
export function isSocialFeedHost(hostname: string): boolean {
  if (typeof hostname !== 'string') return false;
  const host = hostname.trim().toLowerCase().split(':')[0].replace(/\.$/, '');
  if (!host) return false;
  return SOCIAL_FEED_HOSTS.some((socialHost) => host === socialHost || host.endsWith(`.${socialHost}`));
}

/**
 * Decides whether a page looks like a chapter reader.
 *
 * Requires the top frame and either a custom selector, a known reader container, or at least two
 * detected pages on a non-social-feed host.
 *
 * @param input - Page signals.
 * @returns True when the page is chapter-like.
 */
export function isChapterLikePage(input: ChapterLikeInput): boolean {
  if (!input.isTopFrame) return false;
  if (input.customSelector) return true;
  if (input.hasReaderContainer) return true;
  return input.chapterPageCount >= 2 && !isSocialFeedHost(input.hostname);
}
