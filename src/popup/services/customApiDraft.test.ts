// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../shared/constants';
import {
  NEW_CUSTOM_API_DRAFT_TARGET,
  buildCustomApiSidePanelPath,
  clearCustomApiDraft,
  customApiDraftTarget,
  findLatestCustomApiDraft,
  isCustomApiDraftBlank,
  isSidePanelPath,
  normalizeCustomApiDraft,
  parseCustomApiPanelLink,
  readCustomApiDraft,
  readCustomApiDrafts,
  saveCustomApiDraft,
  type CustomApiFormDraftInput,
} from './customApiDraft';

/**
 * Installs an in-memory `chrome.storage.local` fake.
 *
 * @param initial - Optional persisted entries to seed the fake store with.
 * @returns The backing map and the mocked storage API.
 */
function installFakeChrome(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  const local = {
    get: vi.fn(async (keys?: string | string[] | null) => {
      if (keys == null) return Object.fromEntries(store);
      const list = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of list) {
        if (store.has(key)) result[key] = structuredClone(store.get(key));
      }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, structuredClone(value));
      }
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) store.delete(key);
    }),
  };
  (globalThis as any).chrome = { storage: { local } };
  return { store, local };
}

const BASE_DRAFT: CustomApiFormDraftInput = {
  provider: 'openai-compatible',
  modelName: 'deepseek-chat',
  apiKey: 'sk-draft-secret',
  baseUrl: 'https://api.deepseek.com/v1',
  customPrompt: 'Translate terse.',
  showAdvanced: true,
  outputModeOverride: 'json-object',
  storyContextEnabled: true,
  contextWindow: '16384',
  storyContextTokenBudget: '4096',
  maxInputTokens: '2048',
  maxOutputTokens: '1024',
};

describe('customApiDraft storage', () => {
  beforeEach(() => {
    installFakeChrome();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as any).chrome;
  });

  it('round-trips drafts per target without clobbering other targets', async () => {
    await saveCustomApiDraft(NEW_CUSTOM_API_DRAFT_TARGET, BASE_DRAFT);
    await saveCustomApiDraft('api_saved', {
      ...BASE_DRAFT,
      provider: 'claude',
      modelName: 'claude-3-5-sonnet',
      apiKey: '',
      baseUrl: '',
      outputModeOverride: null,
    });

    const newDraft = await readCustomApiDraft(NEW_CUSTOM_API_DRAFT_TARGET);
    const editDraft = await readCustomApiDraft('api_saved');
    expect(newDraft).toMatchObject(BASE_DRAFT);
    expect(newDraft?.updatedAt).toBeGreaterThan(0);
    expect(editDraft).toMatchObject({
      provider: 'claude',
      modelName: 'claude-3-5-sonnet',
      apiKey: '',
      baseUrl: '',
      outputModeOverride: null,
    });
    expect(await readCustomApiDraft('api_other')).toBeUndefined();
  });

  it('keeps the newer edit when a stale snapshot is saved later', async () => {
    const { store } = installFakeChrome();
    await saveCustomApiDraft('new', { ...BASE_DRAFT, modelName: 'newer' }, 200);
    await saveCustomApiDraft('new', { ...BASE_DRAFT, modelName: 'older' }, 100);

    const stored = (store.get(STORAGE_KEYS.CUSTOM_API_DRAFT) as Record<string, { modelName: string; updatedAt: number }>).new;
    expect(stored.modelName).toBe('newer');
    expect(stored.updatedAt).toBe(200);

    await saveCustomApiDraft('new', { ...BASE_DRAFT, modelName: 'newest' }, 300);
    expect((await readCustomApiDraft('new'))?.modelName).toBe('newest');
  });

  it('clears only the requested target and removes the storage key when the last draft is gone', async () => {
    const { store } = installFakeChrome();
    await saveCustomApiDraft(NEW_CUSTOM_API_DRAFT_TARGET, BASE_DRAFT);
    await saveCustomApiDraft('api_saved', BASE_DRAFT);

    await clearCustomApiDraft(NEW_CUSTOM_API_DRAFT_TARGET);
    expect(await readCustomApiDraft(NEW_CUSTOM_API_DRAFT_TARGET)).toBeUndefined();
    expect(await readCustomApiDraft('api_saved')).toBeDefined();
    expect(store.has(STORAGE_KEYS.CUSTOM_API_DRAFT)).toBe(true);

    await clearCustomApiDraft('api_saved');
    expect(store.has(STORAGE_KEYS.CUSTOM_API_DRAFT)).toBe(false);
    expect(await readCustomApiDrafts()).toEqual({});
  });

  it('drops malformed entries and normalizes persisted values at the storage boundary', async () => {
    installFakeChrome({
      [STORAGE_KEYS.CUSTOM_API_DRAFT]: {
        new: {
          provider: 'openai-compatible',
          modelName: 'm',
          apiKey: 'k',
          baseUrl: 'https://example.test/v1',
          customPrompt: 'x'.repeat(4500),
          showAdvanced: 'yes',
          outputModeOverride: 'json-schema',
          storyContextEnabled: 'yes',
          contextWindow: 4096,
          storyContextTokenBudget: '2048',
          updatedAt: 10,
        },
        'api_claude': {
          provider: 'claude',
          modelName: 'claude',
          apiKey: '',
          baseUrl: '',
          customPrompt: '',
          showAdvanced: false,
          outputModeOverride: 'json-schema',
          updatedAt: 20,
        },
        broken: { provider: 'unknown-provider', modelName: 'x' },
        '': { provider: 'openai' },
      },
    });

    const drafts = await readCustomApiDrafts();
    expect(Object.keys(drafts).sort()).toEqual(['api_claude', 'new']);
    expect(drafts.new.customPrompt).toHaveLength(4000);
    expect(drafts.new.showAdvanced).toBe(false);
    expect(drafts.new.outputModeOverride).toBe('json-schema');
    expect(drafts.new.storyContextEnabled).toBe(false);
    expect(drafts.new.contextWindow).toBe('');
    expect(drafts.new.storyContextTokenBudget).toBe('2048');
    expect(drafts.new.maxInputTokens).toBe('');
    expect(drafts.new.maxOutputTokens).toBe('');
    // Claude cannot carry a structured-output override, so it is dropped.
    expect(drafts.api_claude.outputModeOverride).toBeNull();
  });

  it('picks the newest draft that still maps to a valid target', async () => {
    installFakeChrome({
      [STORAGE_KEYS.CUSTOM_API_DRAFT]: {
        new: { ...BASE_DRAFT, updatedAt: 100 },
        api_saved: { ...BASE_DRAFT, updatedAt: 300 },
        api_deleted: { ...BASE_DRAFT, updatedAt: 900 },
      },
    });
    const drafts = await readCustomApiDrafts();

    expect(findLatestCustomApiDraft(drafts, [{ id: 'api_saved' }])?.target).toBe('api_saved');
    expect(findLatestCustomApiDraft(drafts, [])?.target).toBe('new');
    expect(findLatestCustomApiDraft({}, [])).toBeUndefined();
  });

  it('degrades to no-ops when chrome.storage.local is unavailable', async () => {
    delete (globalThis as any).chrome;
    await expect(saveCustomApiDraft('new', BASE_DRAFT)).resolves.toBeUndefined();
    await expect(clearCustomApiDraft('new')).resolves.toBeUndefined();
    expect(await readCustomApiDrafts()).toEqual({});
  });

  it('normalizes a single draft and rejects invalid providers', () => {
    expect(normalizeCustomApiDraft({ provider: 'gemini', modelName: 7 })).toEqual({
      provider: 'gemini',
      modelName: '',
      apiKey: '',
      baseUrl: '',
      customPrompt: '',
      showAdvanced: false,
      outputModeOverride: null,
      storyContextEnabled: false,
      contextWindow: '',
      storyContextTokenBudget: '',
      maxInputTokens: '',
      maxOutputTokens: '',
      updatedAt: 0,
    });
    expect(normalizeCustomApiDraft({ provider: 'bogus' })).toBeUndefined();
    expect(normalizeCustomApiDraft(null)).toBeUndefined();
  });

  it('returns an empty map when reading drafts rejects', async () => {
    const { local } = installFakeChrome();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    local.get.mockRejectedValueOnce(new Error('storage locked'));

    await expect(readCustomApiDrafts()).resolves.toEqual({});
    expect(warn).toHaveBeenCalled();
  });

  it('swallows a storage set rejection when saving a draft', async () => {
    const { local } = installFakeChrome();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    local.set.mockRejectedValueOnce(new Error('quota exceeded'));

    await expect(saveCustomApiDraft('new', BASE_DRAFT)).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
  });

  it('swallows a storage remove rejection when clearing the last draft', async () => {
    const { local } = installFakeChrome();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await saveCustomApiDraft('new', BASE_DRAFT);
    local.remove.mockRejectedValueOnce(new Error('quota exceeded'));

    await expect(clearCustomApiDraft('new')).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
  });

  it('swallows a storage set rejection when clearing one of several drafts', async () => {
    const { local } = installFakeChrome();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await saveCustomApiDraft('new', BASE_DRAFT);
    await saveCustomApiDraft('api_saved', BASE_DRAFT);
    local.set.mockRejectedValueOnce(new Error('quota exceeded'));

    await expect(clearCustomApiDraft('new')).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
  });

  it.each([[], 'bad', null])('returns an empty map when the raw draft map is %j', async (raw) => {
    installFakeChrome({ [STORAGE_KEYS.CUSTOM_API_DRAFT]: raw });

    await expect(readCustomApiDrafts()).resolves.toEqual({});
  });

  it('clears a target that does not exist without writing storage', async () => {
    const { local } = installFakeChrome();
    await saveCustomApiDraft('new', BASE_DRAFT);
    local.set.mockClear();
    local.remove.mockClear();

    await clearCustomApiDraft('missing');

    expect(local.set).not.toHaveBeenCalled();
    expect(local.remove).not.toHaveBeenCalled();
    expect(await readCustomApiDraft('new')).toBeDefined();
  });

  it('overwrites a draft when the new updatedAt equals the stored one', async () => {
    await saveCustomApiDraft('new', { ...BASE_DRAFT, modelName: 'first' }, 200);
    await saveCustomApiDraft('new', { ...BASE_DRAFT, modelName: 'second' }, 200);

    expect((await readCustomApiDraft('new'))?.modelName).toBe('second');
  });

  it('normalizes non-string fields and invalid output mode overrides', () => {
    expect(normalizeCustomApiDraft({
      provider: 'openai-compatible',
      modelName: 7,
      apiKey: 1,
      baseUrl: [],
      customPrompt: {},
      showAdvanced: 'yes',
      outputModeOverride: 'bogus',
      updatedAt: 10,
    })).toEqual({
      provider: 'openai-compatible',
      modelName: '',
      apiKey: '',
      baseUrl: '',
      customPrompt: '',
      showAdvanced: false,
      outputModeOverride: null,
      storyContextEnabled: false,
      contextWindow: '',
      storyContextTokenBudget: '',
      maxInputTokens: '',
      maxOutputTokens: '',
      updatedAt: 10,
    });
  });

  it.each([Number.POSITIVE_INFINITY, Number.NaN, -5])('normalizes updatedAt %s to 0', (updatedAt) => {
    expect(normalizeCustomApiDraft({ provider: 'openai', updatedAt })?.updatedAt).toBe(0);
  });
});

describe('customApiDraft helpers', () => {
  it('derives the draft target from the edited API id or new', () => {
    expect(customApiDraftTarget()).toBe('new');
    expect(customApiDraftTarget({ id: 'api_saved' })).toBe('api_saved');
  });

  it('treats only an untouched new-API form as blank', () => {
    const blank: CustomApiFormDraftInput = {
      provider: 'openai',
      modelName: '',
      apiKey: '',
      baseUrl: '',
      customPrompt: '',
      showAdvanced: false,
      outputModeOverride: null,
      storyContextEnabled: false,
      contextWindow: '',
      storyContextTokenBudget: '',
      maxInputTokens: '',
      maxOutputTokens: '',
    };
    expect(isCustomApiDraftBlank(blank)).toBe(true);
    expect(isCustomApiDraftBlank({ ...blank, modelName: '   ', apiKey: '  ', baseUrl: ' ', customPrompt: '\n' })).toBe(true);
    expect(isCustomApiDraftBlank({ ...blank, provider: 'claude' })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, modelName: 'gpt-4o' })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, apiKey: 'sk-1' })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, baseUrl: 'https://example.test/v1' })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, customPrompt: 'Translate terse.' })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, showAdvanced: true })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, outputModeOverride: 'prompt-only' })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, storyContextEnabled: true })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, contextWindow: '8192' })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, storyContextTokenBudget: '2048' })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, maxInputTokens: '2048' })).toBe(false);
    expect(isCustomApiDraftBlank({ ...blank, maxOutputTokens: '1024' })).toBe(false);
  });

  it('round-trips the side panel deep link and ignores unrelated queries', () => {
    expect(parseCustomApiPanelLink('')).toBeNull();
    expect(parseCustomApiPanelLink('?panel=other')).toBeNull();
    expect(parseCustomApiPanelLink('?panel=custom-api')).toEqual({ target: null });
    expect(parseCustomApiPanelLink('?panel=custom-api&draft=%20%20')).toEqual({ target: null });
    expect(parseCustomApiPanelLink('?panel=custom-api&draft=%20api_saved%20')).toEqual({ target: 'api_saved' });
    expect(parseCustomApiPanelLink(`?${buildCustomApiSidePanelPath('api_saved').split('?')[1]}`)).toEqual({
      target: 'api_saved',
    });
    expect(buildCustomApiSidePanelPath('new')).toBe('sidepanel.html?panel=custom-api&draft=new');
    expect(isSidePanelPath('/sidepanel.html')).toBe(true);
    expect(isSidePanelPath('/foo/sidepanel.html')).toBe(true);
    expect(isSidePanelPath('/popup.html')).toBe(false);
  });
});
