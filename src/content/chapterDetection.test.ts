import { describe, expect, it } from 'vitest';
import {
  SOCIAL_FEED_HOSTS,
  isChapterLikePage,
  isSocialFeedHost,
} from './chapterDetection';

describe('isSocialFeedHost', () => {
  it('matches social feed hosts and their subdomains case-insensitively', () => {
    for (const host of SOCIAL_FEED_HOSTS) {
      expect(isSocialFeedHost(host)).toBe(true);
      expect(isSocialFeedHost(`www.${host}`)).toBe(true);
      expect(isSocialFeedHost(`mobile.${host}`)).toBe(true);
      expect(isSocialFeedHost(host.toUpperCase())).toBe(true);
    }
  });

  it('does not match unrelated hosts or suffix lookalikes', () => {
    expect(isSocialFeedHost('')).toBe(false);
    expect(isSocialFeedHost('example.com')).toBe(false);
    expect(isSocialFeedHost('notx.com')).toBe(false);
    expect(isSocialFeedHost('x.com.example.com')).toBe(false);
    expect(isSocialFeedHost('mangadex.org')).toBe(false);
  });
});

describe('isChapterLikePage', () => {
  const base = {
    isTopFrame: true,
    customSelector: undefined as string | undefined,
    hasReaderContainer: false,
    chapterPageCount: 0,
    hostname: 'example.com',
  };

  it('requires the top frame', () => {
    expect(isChapterLikePage({ ...base, isTopFrame: false, hasReaderContainer: true, chapterPageCount: 5 })).toBe(false);
    expect(isChapterLikePage({ ...base, isTopFrame: false, customSelector: '#reader' })).toBe(false);
  });

  it('accepts a custom selector or a known reader container', () => {
    expect(isChapterLikePage({ ...base, customSelector: '#reader' })).toBe(true);
    expect(isChapterLikePage({ ...base, hasReaderContainer: true })).toBe(true);
    expect(isChapterLikePage({ ...base, hostname: 'x.com', hasReaderContainer: true })).toBe(true);
  });

  it('accepts two or more pages on non-social hosts only', () => {
    expect(isChapterLikePage({ ...base, chapterPageCount: 1 })).toBe(false);
    expect(isChapterLikePage({ ...base, chapterPageCount: 2 })).toBe(true);
    expect(isChapterLikePage({ ...base, hostname: 'x.com', chapterPageCount: 5 })).toBe(false);
    expect(isChapterLikePage({ ...base, hostname: 'old.reddit.com', chapterPageCount: 5 })).toBe(false);
    expect(isChapterLikePage({ ...base, hostname: 'mangadex.org', chapterPageCount: 2 })).toBe(true);
  });
});
