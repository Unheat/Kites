import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_STORY_CONTEXT_CHARS,
  MAX_STORY_CONTEXT_SESSION_ENTRIES,
  buildStoryContextKey,
} from '../shared/storyContext';
import {
  isStoryContextSessionAvailable,
  mutateStoryContextSession,
  normalizeStoryContextSessionEntry,
  normalizeStoryContextSessionMap,
  readStoryContextSessionMap,
  writeStoryContextSessionMap,
  type StoryContextSessionMap,
} from './storyContextSession';
import {
  buildBatchPageIndexMap,
  clearChapterLikeForTab,
  getChapterLikeForTab,
  normalizeChapterPageIndex,
  parseStoryContextKey,
  registerChapterLikeTabCleanup,
  resolveChapterScopeKey,
  setChapterLikeForTab,
} from './storyContextScope';

const originalChrome = (globalThis as any).chrome;
const SESSION_KEY = 'kites_story_context_session';

/**
 * Installs an in-memory `chrome.storage.session` fake.
 *
 * @param initial - Optional stored session map value.
 * @returns The backing store and mocked session API.
 */
function installSessionStorage(initial?: unknown) {
  const store = new Map<string, unknown>();
  if (initial !== undefined) store.set(SESSION_KEY, initial);
  const session = {
    get: vi.fn(async (key: string) => ({ [key]: store.get(key) })),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) store.set(key, value);
    }),
  };
  (globalThis as any).chrome = { storage: { session } };
  return { store, session };
}

beforeEach(() => {
  clearChapterLikeForTab(1);
  clearChapterLikeForTab(2);
});

afterEach(() => {
  (globalThis as any).chrome = originalChrome;
});

describe('resolveChapterScopeKey', () => {
  it('builds a chapter key from the canonical top-level scope and languages', () => {
    const languages = { sourceLang: 'ja', targetLang: 'en' };
    expect(resolveChapterScopeKey('https://example.com/g/123/4/?page=2', languages)).toBe(
      buildStoryContextKey('https://example.com/g/123/', 'ja', 'en'),
    );
    expect(resolveChapterScopeKey('https://example.com/chapter-1/page-2/', languages)).toBe(
      buildStoryContextKey('https://example.com/chapter-1/', 'ja', 'en'),
    );
    expect(resolveChapterScopeKey('https://example.com/chapter-1?page=2#top', languages)).toBe(
      buildStoryContextKey('https://example.com/chapter-1#top', 'ja', 'en'),
    );
  });

  it('rejects non-http URLs, empty URLs, and missing languages', () => {
    const languages = { sourceLang: 'ja', targetLang: 'en' };
    expect(resolveChapterScopeKey(undefined, languages)).toBeUndefined();
    expect(resolveChapterScopeKey('', languages)).toBeUndefined();
    expect(resolveChapterScopeKey('chrome://extensions', languages)).toBeUndefined();
    expect(resolveChapterScopeKey('file:///tmp/chapter.html', languages)).toBeUndefined();
    expect(resolveChapterScopeKey('about:blank', languages)).toBeUndefined();
    expect(resolveChapterScopeKey('https://example.com/chapter-1', undefined)).toBe(
      buildStoryContextKey('https://example.com/chapter-1', 'auto', 'en'),
    );
    expect(resolveChapterScopeKey('https://example.com/chapter-1', { sourceLang: '', targetLang: 'en' })).toBeUndefined();
  });
});

describe('parseStoryContextKey', () => {
  it('round-trips a key built by buildStoryContextKey', () => {
    const key = buildStoryContextKey('https://example.com/manga/chapter-1', 'ja', 'vi')!;
    expect(parseStoryContextKey(key)).toEqual({
      scopeId: 'https://example.com/manga/chapter-1',
      sourceLang: 'ja',
      targetLang: 'vi',
    });
  });

  it('rejects malformed keys and non-http scopes', () => {
    expect(parseStoryContextKey('')).toBeUndefined();
    expect(parseStoryContextKey('chapter:')).toBeUndefined();
    expect(parseStoryContextKey('chapter:https%3A%2F%2Fexample.com%2Fa::ja')).toBeUndefined();
    expect(parseStoryContextKey('chapter:https%3A%2F%2Fexample.com%2Fa::ja::')).toBeUndefined();
    expect(parseStoryContextKey('chapter:chrome%3A%2F%2Fextensions::ja::en')).toBeUndefined();
    expect(parseStoryContextKey('chapter:%E0%A4%A::ja::en')).toBeUndefined();
    expect(parseStoryContextKey('other:https%3A%2F%2Fexample.com%2Fa::ja::en')).toBeUndefined();
  });
});

describe('normalizeStoryContextSessionEntry', () => {
  it('normalizes the note, source, project link, and v2 fields', () => {
    const entry = normalizeStoryContextSessionEntry({
      note: '  Hero is a knight.\r\nLine two\u0000  ',
      updatedAt: 1234,
      source: 'auto',
      projectId: 7,
      summary: '  Earlier pages.  ',
      summaryThroughJobId: 42,
      summaryUpdatedAt: 99,
    });
    expect(entry).toEqual({
      note: 'Hero is a knight.\nLine two',
      updatedAt: 1234,
      source: 'auto',
      projectId: 7,
      summary: 'Earlier pages.',
      summaryThroughJobId: 42,
      summaryUpdatedAt: 99,
    });
  });

  it('drops invalid optional fields and empty entries', () => {
    expect(normalizeStoryContextSessionEntry(null)).toBeUndefined();
    expect(normalizeStoryContextSessionEntry({ note: '   ' })).toBeUndefined();
    expect(normalizeStoryContextSessionEntry({ projectId: 0 })).toBeUndefined();
    expect(normalizeStoryContextSessionEntry({ projectId: 1.5 })).toBeUndefined();
    expect(normalizeStoryContextSessionEntry({ note: 'x', projectId: -2, source: 'other', updatedAt: Number.NaN })).toEqual({
      note: 'x',
      updatedAt: 0,
      source: 'manual',
    });
    expect(normalizeStoryContextSessionEntry({ projectId: 3 })).toEqual({
      note: '',
      updatedAt: 0,
      source: 'manual',
      projectId: 3,
    });
  });

  it('caps the note at MAX_STORY_CONTEXT_CHARS', () => {
    const entry = normalizeStoryContextSessionEntry({ note: 'a'.repeat(MAX_STORY_CONTEXT_CHARS + 10) });
    expect(entry?.note).toHaveLength(MAX_STORY_CONTEXT_CHARS);
  });
});

describe('normalizeStoryContextSessionMap', () => {
  it('returns an empty map for malformed payloads', () => {
    expect(normalizeStoryContextSessionMap(undefined)).toEqual({});
    expect(normalizeStoryContextSessionMap(null)).toEqual({});
    expect(normalizeStoryContextSessionMap([])).toEqual({});
    expect(normalizeStoryContextSessionMap('bad')).toEqual({});
    expect(normalizeStoryContextSessionMap(42)).toEqual({});
  });

  it('drops malformed keys and entries', () => {
    const validKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    const map = normalizeStoryContextSessionMap({
      [validKey]: { note: '  Hero.  ', updatedAt: 10, source: 'manual' },
      'not-a-key': { note: 'Dropped.', updatedAt: 20, source: 'manual' },
      'chapter:chrome%3A%2F%2Fextensions::ja::en': { note: 'Dropped.', updatedAt: 30, source: 'manual' },
      [buildStoryContextKey('https://example.com/chapter-2', 'ja', 'en')!]: { note: '   ', updatedAt: 40 },
    });
    expect(map).toEqual({
      [validKey]: { note: 'Hero.', updatedAt: 10, source: 'manual' },
    });
  });

  it('keeps only the newest MAX_STORY_CONTEXT_SESSION_ENTRIES entries', () => {
    const raw: Record<string, unknown> = {};
    for (let index = 0; index < MAX_STORY_CONTEXT_SESSION_ENTRIES + 5; index += 1) {
      const key = buildStoryContextKey(`https://example.com/chapter-${index}`, 'ja', 'en')!;
      raw[key] = { note: `Note ${index}`, updatedAt: index, source: 'manual' };
    }
    const map = normalizeStoryContextSessionMap(raw);
    expect(Object.keys(map)).toHaveLength(MAX_STORY_CONTEXT_SESSION_ENTRIES);
    expect(Object.values(map).some((entry) => entry.note === 'Note 0')).toBe(false);
    expect(Object.values(map).some((entry) => entry.note === `Note ${MAX_STORY_CONTEXT_SESSION_ENTRIES + 4}`)).toBe(true);
  });
});

describe('chapter page index helpers', () => {
  it('accepts only positive integers as chapter page indexes', () => {
    expect(normalizeChapterPageIndex(1)).toBe(1);
    expect(normalizeChapterPageIndex(12)).toBe(12);
    expect(normalizeChapterPageIndex(0)).toBeUndefined();
    expect(normalizeChapterPageIndex(-1)).toBeUndefined();
    expect(normalizeChapterPageIndex(1.5)).toBeUndefined();
    expect(normalizeChapterPageIndex('2')).toBeUndefined();
    expect(normalizeChapterPageIndex(Number.NaN)).toBeUndefined();
  });

  it('maps batch pages to page indexes with a urls-order fallback', () => {
    const urls = ['https://example.com/p1.png', 'https://example.com/p2.png', 'https://example.com/p3.png'];
    const explicit = buildBatchPageIndexMap(
      [
        { url: urls[0], pageIndex: 4 },
        { url: urls[1], pageIndex: 0 },
        { url: urls[2], pageIndex: 6 },
      ],
      urls,
    );
    expect([...explicit.entries()]).toEqual([
      [urls[0], 4],
      [urls[1], 2],
      [urls[2], 6],
    ]);
    expect([...buildBatchPageIndexMap(undefined, urls).entries()]).toEqual([
      [urls[0], 1],
      [urls[1], 2],
      [urls[2], 3],
    ]);
  });
});

describe('story-context session storage', () => {
  it('reads, writes, and serializes concurrent mutations', async () => {
    const { store } = installSessionStorage();
    const keyA = buildStoryContextKey('https://example.com/a', 'ja', 'en')!;
    const keyB = buildStoryContextKey('https://example.com/b', 'ja', 'en')!;
    expect(isStoryContextSessionAvailable()).toBe(true);
    expect(await readStoryContextSessionMap()).toEqual({});

    await mutateStoryContextSession((map) => {
      map[keyA] = { note: 'A', updatedAt: 1, source: 'manual' };
      return { map, result: undefined };
    });
    await Promise.all([
      mutateStoryContextSession((map) => {
        map[keyA] = { ...map[keyA], note: 'A2', updatedAt: 2 };
        return { map, result: undefined };
      }),
      mutateStoryContextSession((map) => {
        map[keyB] = { note: 'B', updatedAt: 3, source: 'manual' };
        return { map, result: undefined };
      }),
    ]);

    expect(await readStoryContextSessionMap()).toEqual({
      [keyA]: { note: 'A2', updatedAt: 2, source: 'manual' },
      [keyB]: { note: 'B', updatedAt: 3, source: 'manual' },
    });
    expect(store.get(SESSION_KEY)).toEqual(await readStoryContextSessionMap());
  });

  it('treats malformed stored values as an empty map', async () => {
    installSessionStorage('corrupt');
    expect(await readStoryContextSessionMap()).toEqual({});
  });

  it('disables the feature when chrome.storage.session is unavailable', async () => {
    (globalThis as any).chrome = { storage: {} };
    expect(isStoryContextSessionAvailable()).toBe(false);
    expect(await readStoryContextSessionMap()).toEqual({});
    expect(await writeStoryContextSessionMap({} as StoryContextSessionMap)).toBe(false);
  });
});

describe('chapterLikeByTab', () => {
  it('stores and clears the in-memory chapter-like flag per tab', () => {
    expect(getChapterLikeForTab(1)).toBeUndefined();
    setChapterLikeForTab(1, true);
    setChapterLikeForTab(2, false);
    expect(getChapterLikeForTab(1)).toBe(true);
    expect(getChapterLikeForTab(2)).toBe(false);
    clearChapterLikeForTab(1);
    expect(getChapterLikeForTab(1)).toBeUndefined();
  });
});

describe('registerChapterLikeTabCleanup', () => {
  it('clears the chapter-like flag when its tab is removed', () => {
    const addListener = vi.fn();
    expect(registerChapterLikeTabCleanup({ tabs: { onRemoved: { addListener } } })).toBe(true);
    expect(addListener).toHaveBeenCalledTimes(1);
    const listener = addListener.mock.calls[0][0] as (tabId: number) => void;

    setChapterLikeForTab(1, true);
    setChapterLikeForTab(2, false);
    listener(1);
    expect(getChapterLikeForTab(1)).toBeUndefined();
    expect(getChapterLikeForTab(2)).toBe(false);
  });

  it('returns false when tabs.onRemoved is unavailable', () => {
    expect(registerChapterLikeTabCleanup({})).toBe(false);
    expect(registerChapterLikeTabCleanup({ tabs: {} })).toBe(false);
  });
});
