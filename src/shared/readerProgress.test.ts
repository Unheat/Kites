import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from './constants';
import {
  READER_PROGRESS_MAX_AGE_MS,
  READER_PROGRESS_MAX_ENTRIES,
  clampReaderPageIndex,
  getReaderProgressPageIndex,
  loadReaderProgress,
  normalizeReaderProgress,
  pruneReaderProgress,
  saveReaderProgress,
  type ReaderProgressEntry,
  type ReaderProgressMap,
} from './readerProgress';

/** Builds one valid progress entry for table-driven pruning tests. */
function entry(scopeId: string, updatedAt: number, pageIndex = 0): ReaderProgressEntry {
  return { scopeId, pageIndex, updatedAt };
}

describe('normalizeReaderProgress', () => {
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['array', []],
    ['string', 'corrupt'],
    ['number', 42],
  ])('returns an empty map for %s payloads', (_label, raw) => {
    expect(normalizeReaderProgress(raw)).toEqual({});
  });

  it('keeps valid entries, floors fractional indexes, and drops invalid entries', () => {
    const normalized = normalizeReaderProgress({
      'https://example.com/ch1/': { scopeId: 'https://example.com/ch1/', pageIndex: 2.9, updatedAt: 1000 },
      'https://example.com/ch2/': { scopeId: 'https://example.com/ch2/', pageIndex: 0, updatedAt: 2000 },
      negative: { scopeId: 'https://example.com/neg/', pageIndex: -1, updatedAt: 3000 },
      nan: { scopeId: 'https://example.com/nan/', pageIndex: Number.NaN, updatedAt: 3000 },
      infinite: { scopeId: 'https://example.com/inf/', pageIndex: Number.POSITIVE_INFINITY, updatedAt: 3000 },
      badTime: { scopeId: 'https://example.com/time/', pageIndex: 1, updatedAt: 'yesterday' },
      missingScope: { pageIndex: 1, updatedAt: 3000 },
      notObject: 'nope',
    });

    expect(normalized).toEqual({
      'https://example.com/ch1/': { scopeId: 'https://example.com/ch1/', pageIndex: 2, updatedAt: 1000 },
      'https://example.com/ch2/': { scopeId: 'https://example.com/ch2/', pageIndex: 0, updatedAt: 2000 },
    });
  });
});

describe('pruneReaderProgress', () => {
  const now = 10 * READER_PROGRESS_MAX_AGE_MS;

  it('drops entries older than the max age and keeps the exact cutoff entry', () => {
    const entries: ReaderProgressMap = {
      fresh: entry('fresh', now - 1),
      boundary: entry('boundary', now - READER_PROGRESS_MAX_AGE_MS),
      stale: entry('stale', now - READER_PROGRESS_MAX_AGE_MS - 1),
    };

    expect(pruneReaderProgress(entries, now)).toEqual({
      fresh: entries.fresh,
      boundary: entries.boundary,
    });
  });

  it('keeps only the most recently updated entries up to the cap', () => {
    const entries: ReaderProgressMap = {};
    for (let i = 0; i < READER_PROGRESS_MAX_ENTRIES + 3; i += 1) {
      entries[`scope-${i}`] = entry(`scope-${i}`, now - i, i);
    }

    const pruned = pruneReaderProgress(entries, now);

    expect(Object.keys(pruned)).toHaveLength(READER_PROGRESS_MAX_ENTRIES);
    expect(pruned['scope-0']).toBeDefined();
    expect(pruned[`scope-${READER_PROGRESS_MAX_ENTRIES - 1}`]).toBeDefined();
    expect(pruned[`scope-${READER_PROGRESS_MAX_ENTRIES}`]).toBeUndefined();
  });
});

describe('clampReaderPageIndex', () => {
  it.each([
    [5, 3, 2],
    [2, 3, 2],
    [1, 3, 1],
    [0, 3, 0],
    [-4, 3, 0],
    [Number.NaN, 3, 0],
    [2.9, 3, 2],
    [5, 0, 0],
    [5, -1, 0],
  ])('clamps pageIndex %s against pageCount %s to %s', (pageIndex, pageCount, expected) => {
    expect(clampReaderPageIndex(pageIndex, pageCount)).toBe(expected);
  });
});

describe('getReaderProgressPageIndex', () => {
  const entries: ReaderProgressMap = {
    'https://example.com/ch1/': entry('https://example.com/ch1/', 1000, 4),
  };

  it('returns the clamped saved index for a known chapter', () => {
    expect(getReaderProgressPageIndex(entries, 'https://example.com/ch1/', 3)).toBe(2);
    expect(getReaderProgressPageIndex(entries, 'https://example.com/ch1/', 10)).toBe(4);
  });

  it('returns null when the chapter has no progress, no pages, or no scope id', () => {
    expect(getReaderProgressPageIndex(entries, 'https://example.com/ch1/', 0)).toBeNull();
    expect(getReaderProgressPageIndex(entries, 'https://example.com/other/', 3)).toBeNull();
    expect(getReaderProgressPageIndex(entries, '', 3)).toBeNull();
  });
});

describe('reader progress storage', () => {
  let stored: Record<string, unknown>;
  let get: ReturnType<typeof vi.fn>;
  let set: ReturnType<typeof vi.fn>;
  let remove: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    stored = {};
    get = vi.fn(async (keys?: string | string[] | null) => {
      if (keys == null) return structuredClone(stored);
      const keyList = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of keyList) {
        if (key in stored) result[key] = structuredClone(stored[key]);
      }
      return result;
    });
    set = vi.fn(async (patch: Record<string, unknown>) => {
      Object.assign(stored, structuredClone(patch));
    });
    remove = vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key];
    });
    vi.stubGlobal('chrome', { storage: { local: { get, set, remove } } });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('saves an entry under its own scope key and merges it with existing chapters', async () => {
    const ch1 = 'https://example.com/ch1/';
    const ch2 = 'https://example.com/ch2/';
    stored[`${STORAGE_KEYS.READER_PROGRESS}:${ch1}`] = entry(ch1, 1000, 1);

    await saveReaderProgress(ch2, 3, 5000);

    expect(stored[`${STORAGE_KEYS.READER_PROGRESS}:${ch2}`]).toEqual(entry(ch2, 5000, 3));
    await expect(loadReaderProgress()).resolves.toEqual({
      [ch1]: entry(ch1, 1000, 1),
      [ch2]: entry(ch2, 5000, 3),
    });
  });

  it('prunes stale entries and caps stored chapters when saving', async () => {
    const now = 100 * READER_PROGRESS_MAX_AGE_MS;
    for (let i = 0; i < READER_PROGRESS_MAX_ENTRIES; i += 1) {
      stored[`${STORAGE_KEYS.READER_PROGRESS}:scope-${i}`] = entry(`scope-${i}`, now - 10 - i, 0);
    }
    stored[`${STORAGE_KEYS.READER_PROGRESS}:stale`] = entry(
      'stale',
      now - READER_PROGRESS_MAX_AGE_MS - 1,
      1,
    );

    await saveReaderProgress('new-scope', 2, now);

    const saved = await loadReaderProgress();
    expect(saved.stale).toBeUndefined();
    expect(saved['new-scope']).toEqual(entry('new-scope', now, 2));
    expect(Object.keys(saved)).toHaveLength(READER_PROGRESS_MAX_ENTRIES);
    expect(saved[`scope-${READER_PROGRESS_MAX_ENTRIES - 1}`]).toBeUndefined();
    expect(stored[`${STORAGE_KEYS.READER_PROGRESS}:stale`]).toBeUndefined();
    expect(stored[`${STORAGE_KEYS.READER_PROGRESS}:scope-${READER_PROGRESS_MAX_ENTRIES - 1}`]).toBeUndefined();
  });

  it('keeps concurrent saves from different tabs without losing either chapter', async () => {
    const scopeA = 'https://example.com/ch1/';
    const scopeB = 'https://example.com/ch2/';
    const pendingWrites: Array<() => void> = [];
    set.mockImplementation((patch: Record<string, unknown>) => new Promise<void>((resolve) => {
      pendingWrites.push(() => {
        Object.assign(stored, structuredClone(patch));
        resolve();
      });
    }));

    const saveA = saveReaderProgress(scopeA, 1, 5000);
    const saveB = saveReaderProgress(scopeB, 2, 5001);
    await vi.waitFor(() => expect(pendingWrites).toHaveLength(2));
    pendingWrites[1]();
    pendingWrites[0]();
    await Promise.all([saveA, saveB]);

    await expect(loadReaderProgress()).resolves.toEqual({
      [scopeA]: entry(scopeA, 5000, 1),
      [scopeB]: entry(scopeB, 5001, 2),
    });
  });

  it('prefers per-scope entries over the legacy map and drops shadowed legacy entries on save', async () => {
    const scopeId = 'https://example.com/ch1/';
    const legacyScopeId = 'https://example.com/legacy/';
    stored[STORAGE_KEYS.READER_PROGRESS] = {
      [scopeId]: entry(scopeId, 1000, 1),
      [legacyScopeId]: entry(legacyScopeId, 1000, 4),
    };
    stored[`${STORAGE_KEYS.READER_PROGRESS}:${scopeId}`] = entry(scopeId, 2000, 3);

    await expect(loadReaderProgress()).resolves.toEqual({
      [scopeId]: entry(scopeId, 2000, 3),
      [legacyScopeId]: entry(legacyScopeId, 1000, 4),
    });

    await saveReaderProgress(scopeId, 5, 3000);

    await expect(loadReaderProgress()).resolves.toEqual({
      [scopeId]: entry(scopeId, 3000, 5),
      [legacyScopeId]: entry(legacyScopeId, 1000, 4),
    });
    expect(stored[STORAGE_KEYS.READER_PROGRESS]).toEqual({
      [legacyScopeId]: entry(legacyScopeId, 1000, 4),
    });
  });

  it('ignores saves without a scope id', async () => {
    await saveReaderProgress('', 2, 5000);

    expect(set).not.toHaveBeenCalled();
  });

  it('normalizes corrupt stored payloads on load', async () => {
    stored[STORAGE_KEYS.READER_PROGRESS] = {
      bad: { scopeId: 'bad', pageIndex: 'x', updatedAt: 1 },
    };

    await expect(loadReaderProgress()).resolves.toEqual({});
  });

  it('degrades to an empty map and logs when storage read fails', async () => {
    const error = new Error('storage unavailable');
    get.mockRejectedValueOnce(error);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(loadReaderProgress()).resolves.toEqual({});
    expect(consoleError).toHaveBeenCalledWith('[Kites] Failed to load reader progress:', error);
  });

  it('does not throw when storage write fails', async () => {
    const error = new Error('quota exceeded');
    set.mockRejectedValueOnce(error);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(saveReaderProgress('scope', 1, 5000)).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalledWith('[Kites] Failed to save reader progress:', error);
  });
});
