import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db';
import { DEFAULT_POPUP_STATE, type CustomApiConfig, type PopupState } from '../shared/types';
import { MAX_STORY_CONTEXT_CHARS, buildStoryContextKey } from '../shared/storyContext';
import {
  handleAddSelectionToStoryContext,
  handleStoryContextMessage,
} from './storyContextHandlers';
import { clearChapterLikeForTab } from './storyContextScope';

const SESSION_KEY = 'kites_story_context_session';
const NOW = 1729800000000;

const optedInApi: CustomApiConfig = {
  id: 'api-1',
  provider: 'openai',
  modelName: 'gpt-4o',
  apiKey: 'key',
  storyContextEnabled: true,
};

const state = {
  popupState: undefined as PopupState | undefined,
  sessionStore: new Map<string, unknown>(),
  tabs: new Map<number, { id: number; url?: string; title?: string }>(),
  sentToTabs: [] as Array<{ tabId: number; message: any; options?: any }>,
};

/**
 * Installs the minimal chrome surface used by the story-context handlers.
 */
function installChrome(): void {
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: vi.fn(async (key: string) => (key === 'popupState' ? { popupState: state.popupState } : {})),
      },
      session: {
        get: vi.fn(async (key: string) => ({ [key]: state.sessionStore.get(key) })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) state.sessionStore.set(key, value);
        }),
      },
    },
    tabs: {
      get: vi.fn(async (tabId: number) => {
        const tab = state.tabs.get(tabId);
        if (!tab) throw new Error('No tab');
        return tab;
      }),
      sendMessage: vi.fn(async (tabId: number, message: any, options?: any) => {
        state.sentToTabs.push({ tabId, message, options });
      }),
    },
    runtime: { lastError: undefined },
  };
}

/**
 * Clears every Kites table so each test starts in isolation.
 *
 * @returns Resolves after all table records are removed.
 */
async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

/**
 * Dispatches a story-context message through the background handler.
 *
 * @param message - Runtime message.
 * @param sender - Message sender.
 * @returns The response sent by the handler.
 */
function dispatch(message: any, sender: any = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const handled = handleStoryContextMessage(message, sender, resolve);
    if (!handled) reject(new Error('Message was not handled'));
  });
}

/**
 * Builds an addressed popup story-context message.
 *
 * @param type - Message type.
 * @param payload - Optional payload.
 * @returns Addressed runtime message.
 */
function popupMessage(type: string, payload?: Record<string, unknown>) {
  return { type, target: 'background', source: 'popup', request: true, payload };
}

/**
 * Builds an addressed content story-context message.
 *
 * @param type - Message type.
 * @param payload - Optional payload.
 * @returns Addressed runtime message.
 */
function contentMessage(type: string, payload?: Record<string, unknown>) {
  return { type, target: 'background', source: 'content', request: true, payload };
}

/**
 * Seeds the session storage map.
 *
 * @param map - Session map to store.
 */
function seedSession(map: Record<string, unknown>): void {
  state.sessionStore.set(SESSION_KEY, map);
}

/**
 * Reads the stored session map.
 *
 * @returns Stored session map or an empty object.
 */
function storedSession(): Record<string, any> {
  return (state.sessionStore.get(SESSION_KEY) as Record<string, any> | undefined) ?? {};
}

/**
 * Adds a project folder row.
 *
 * @param title - Project title.
 * @param storyContext - Optional project note.
 * @param updatedAt - Optional updated timestamp.
 * @returns Inserted project id.
 */
async function addProject(title: string, storyContext?: string, updatedAt = NOW): Promise<number> {
  return (await db.projectFolders.add({
    title,
    timestamp: NOW,
    updatedAt,
    isFavorite: false,
    storyContext,
  }))!;
}

/**
 * Adds a chapter job with one image and translated text blocks.
 *
 * @param scopeKey - Chapter scope key.
 * @param pageIndex - 1-based chapter page index.
 * @param lines - Translated dialogue lines.
 * @param status - Job status.
 * @returns Inserted job id.
 */
async function addChapterJob(
  scopeKey: string,
  pageIndex: number,
  lines: string[],
  status: 'completed' | 'processing' | 'error' = 'completed',
): Promise<number> {
  const jobId = (await db.translationJobs.add({
    timestamp: NOW + pageIndex,
    completedAt: status === 'completed' ? NOW + pageIndex : undefined,
    status,
    chapterScopeKey: scopeKey,
    chapterPageIndex: pageIndex,
  }))!;
  const imageId = (await db.images.add({ jobId, rawImageBlob: new Blob(['raw']) }))!;
  for (const line of lines) {
    await db.textBlocks.add({
      imageId,
      originalText: 'source',
      translatedText: line,
      posX: 0,
      posY: 0,
      width: 10,
      height: 10,
      fontSize: 12,
      fontFamily: 'sans-serif',
      color: '#000000',
    });
  }
  return jobId;
}

beforeEach(async () => {
  state.popupState = {
    ...DEFAULT_POPUP_STATE,
    storyContextFeatureEnabled: true,
    sourceLang: 'ja',
    targetLang: 'en',
    activeEngineId: 'api-1',
    customApis: [optedInApi],
  };
  state.sessionStore.clear();
  state.tabs.clear();
  state.sentToTabs = [];
  clearChapterLikeForTab(5);
  clearChapterLikeForTab(9);
  installChrome();
  await clearDatabase();
});

afterEach(async () => {
  await clearDatabase();
});

describe('story-context message routing', () => {
  it('ignores unaddressed messages and rejects unknown sources', async () => {
    expect(handleStoryContextMessage({ type: 'GET_STORY_CONTEXT' }, {}, vi.fn())).toBe(false);
    const response = await dispatch({
      type: 'GET_STORY_CONTEXT',
      target: 'background',
      source: 'offscreen',
      request: true,
    });
    expect(response.status).toBe('error');
  });

  it('rejects content messages from iframes', async () => {
    const response = await dispatch(
      contentMessage('SET_STORY_CONTEXT', { note: 'From iframe' }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 1 },
    );
    expect(response.status).toBe('error');
    expect(response.error).toContain('top frame');
    expect(storedSession()).toEqual({});
  });
});

describe('GET_STORY_CONTEXT', () => {
  it('computes the key from the top-level tab URL and languages and reports counts', async () => {
    const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    seedSession({ [scopeKey]: { note: 'Hero is a knight.', updatedAt: NOW, source: 'manual' } });
    await addChapterJob(scopeKey, 1, ['Earlier dialogue.']);

    const response = await dispatch(
      contentMessage('GET_STORY_CONTEXT'),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );

    expect(response).toMatchObject({
      status: 'success',
      scopeKey,
      chapterLike: false,
      note: 'Hero is a knight.',
      projectId: null,
      previousPagesCount: 1,
      previousLinesCount: 1,
      supported: true,
      activeEngineSupportsStoryContext: true,
      updatedAt: NOW,
    });
  });

  it('resolves popup requests through chrome.tabs.get(tabId)', async () => {
    state.tabs.set(9, { id: 9, url: 'https://example.com/chapter-1' });
    const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    seedSession({ [scopeKey]: { note: 'Popup note.', updatedAt: NOW, source: 'manual' } });

    const response = await dispatch(popupMessage('GET_STORY_CONTEXT', { tabId: 9 }));

    expect(response.status).toBe('success');
    expect(response.scopeKey).toBe(scopeKey);
    expect(response.note).toBe('Popup note.');
  });

  it('prefers payload.tabId over a popup page hosted in a tab', async () => {
    state.tabs.set(9, { id: 9, url: 'https://example.com/chapter-1' });
    const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    seedSession({ [scopeKey]: { note: 'Popup note.', updatedAt: NOW, source: 'manual' } });

    const response = await dispatch(
      popupMessage('GET_STORY_CONTEXT', { tabId: 9 }),
      { tab: { id: 42, url: 'chrome-extension://abc/popup.html' }, frameId: 0 },
    );

    expect(response.status).toBe('success');
    expect(response.scopeKey).toBe(scopeKey);
    expect(response.note).toBe('Popup note.');
  });

  it('returns a scope-less response for non-http pages', async () => {
    const response = await dispatch(
      contentMessage('GET_STORY_CONTEXT'),
      { tab: { id: 5, url: 'chrome://extensions' }, frameId: 0 },
    );
    expect(response.status).toBe('success');
    expect(response.scopeKey).toBeUndefined();
    expect(response.note).toBe('');
    expect(response.previousPagesCount).toBe(0);
  });
});

describe('SET_STORY_CONTEXT and CLEAR_STORY_CONTEXT_SESSION', () => {
  it('normalizes, caps, persists, and broadcasts the chapter note', async () => {
    const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    const response = await dispatch(
      contentMessage('SET_STORY_CONTEXT', { note: '  Hero\u0000 is a knight.  ' }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );

    expect(response.status).toBe('success');
    expect(response.note).toBe('Hero is a knight.');
    expect(storedSession()[scopeKey]).toMatchObject({ note: 'Hero is a knight.', source: 'manual' });
    expect(state.sentToTabs).toContainEqual({
      tabId: 5,
      message: {
        type: 'STORY_CONTEXT_UPDATED',
        target: 'content',
        source: 'background',
        request: true,
        payload: { scopeKey },
      },
      options: { frameId: 0 },
    });

    const capped = await dispatch(
      contentMessage('SET_STORY_CONTEXT', { note: 'a'.repeat(MAX_STORY_CONTEXT_CHARS + 50) }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(capped.note).toHaveLength(MAX_STORY_CONTEXT_CHARS);
  });

  it('deletes an empty unlinked entry and clears linked sessions', async () => {
    const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    const projectId = await addProject('Chapter 1', 'Project note.');
    seedSession({
      [scopeKey]: { note: 'Chapter note.', updatedAt: NOW, source: 'manual', projectId },
    });

    const cleared = await dispatch(
      contentMessage('CLEAR_STORY_CONTEXT_SESSION'),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(cleared.status).toBe('success');
    expect(cleared.note).toBe('');
    expect(cleared.projectId).toBeNull();
    expect(storedSession()[scopeKey]).toBeUndefined();

    await dispatch(
      contentMessage('SET_STORY_CONTEXT', { note: '   ' }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(storedSession()[scopeKey]).toBeUndefined();
  });
});

describe('GET_STORY_CONTEXT_PROJECTS and SET_CHAPTER_PROJECT', () => {
  it('lists projects with story-context flags newest first', async () => {
    await addProject('Older', 'Note', NOW);
    await addProject('Newer', undefined, NOW + 10);

    const response = await dispatch(popupMessage('GET_STORY_CONTEXT_PROJECTS'));
    expect(response.status).toBe('success');
    expect(response.projects.map((project: any) => project.title)).toEqual(['Newer', 'Older']);
    expect(response.projects.map((project: any) => project.hasStoryContext)).toEqual([false, true]);
  });

  it('links, validates, and unlinks a Studio project for the chapter', async () => {
    const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    const projectId = await addProject('Chapter 1', 'Project note.');

    const linked = await dispatch(
      contentMessage('SET_CHAPTER_PROJECT', { projectId }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(linked).toMatchObject({
      status: 'success',
      projectId,
      projectTitle: 'Chapter 1',
      projectNote: 'Project note.',
    });
    expect(storedSession()[scopeKey].projectId).toBe(projectId);

    const missing = await dispatch(
      contentMessage('SET_CHAPTER_PROJECT', { projectId: 999 }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(missing.status).toBe('error');
    expect(missing.error).toContain('Project not found');

    const unlinked = await dispatch(
      contentMessage('SET_CHAPTER_PROJECT', { projectId: null }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(unlinked.status).toBe('success');
    expect(unlinked.projectId).toBeNull();
    expect(storedSession()[scopeKey]).toBeUndefined();
  });
});

describe('CREATE_PROJECT_FROM_CHAPTER', () => {
  it('creates a project, adopts chapter jobs in page order, and moves the note', async () => {
    const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    const otherScopeKey = buildStoryContextKey('https://example.com/chapter-2', 'ja', 'en')!;
    state.tabs.set(9, { id: 9, url: 'https://example.com/chapter-1', title: 'Chapter 1' });
    seedSession({ [scopeKey]: { note: 'Hero is a knight.', updatedAt: NOW, source: 'manual' } });
    const page2 = await addChapterJob(scopeKey, 2, ['Page two.']);
    const page1 = await addChapterJob(scopeKey, 1, ['Page one.']);
    const page3 = await addChapterJob(scopeKey, 3, [], 'error');
    const other = await addChapterJob(otherScopeKey, 1, ['Other chapter.']);

    const response = await dispatch(popupMessage('CREATE_PROJECT_FROM_CHAPTER', { tabId: 9, title: 'My Chapter' }));

    expect(response).toMatchObject({
      status: 'success',
      title: 'My Chapter',
      adoptedJobCount: 3,
    });
    expect(response.alreadyLinked).toBeUndefined();
    const project = await db.projectFolders.get(response.projectId);
    expect(project?.storyContext).toBe('Hero is a knight.');
    const adopted = await db.translationJobs.where('folderId').equals(response.projectId).toArray();
    expect(adopted.map((job) => job.id).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([page1, page2, page3].sort((a, b) => a - b));
    expect(adopted.find((job) => job.id === page1)?.projectOrder).toBe(0);
    expect(adopted.find((job) => job.id === page2)?.projectOrder).toBe(1);
    expect(adopted.find((job) => job.id === page3)?.projectOrder).toBe(2);
    expect((await db.translationJobs.get(other))?.folderId).toBeUndefined();
    expect(storedSession()[scopeKey]).toMatchObject({ note: '', projectId: response.projectId });

    const again = await dispatch(popupMessage('CREATE_PROJECT_FROM_CHAPTER', { tabId: 9, title: 'Another' }));
    expect(again).toMatchObject({
      status: 'success',
      projectId: response.projectId,
      title: 'My Chapter',
      adoptedJobCount: 0,
      alreadyLinked: true,
    });
    expect(await db.projectFolders.count()).toBe(1);
  });

  it('falls back to the chapter URL for the project title', async () => {
    const scopeKey = buildStoryContextKey('https://example.com/manga/chapter-7', 'ja', 'en')!;
    state.tabs.set(9, { id: 9, url: 'https://example.com/manga/chapter-7' });
    seedSession({ [scopeKey]: { note: 'Note.', updatedAt: NOW, source: 'manual' } });

    const response = await dispatch(popupMessage('CREATE_PROJECT_FROM_CHAPTER', { tabId: 9 }));
    expect(response.status).toBe('success');
    expect(response.title).toBe('example.com/manga/chapter-7');
  });
});

describe('STORY_CONTEXT_CHAPTER_ACTIVE', () => {
  it('records chapter-like status from the top frame only', async () => {
    const active = await dispatch(
      contentMessage('STORY_CONTEXT_CHAPTER_ACTIVE', { chapterLike: true }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(active.status).toBe('success');

    const rejected = await dispatch(
      contentMessage('STORY_CONTEXT_CHAPTER_ACTIVE', { chapterLike: false }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 1 },
    );
    expect(rejected.status).toBe('error');

    const response = await dispatch(
      contentMessage('GET_STORY_CONTEXT'),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(response.chapterLike).toBe(true);
  });
});

describe('context-menu select-to-add', () => {
  it('appends selected text to the chapter note, dedupes, and broadcasts', async () => {
    const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    seedSession({ [scopeKey]: { note: 'Hero is a knight.', updatedAt: NOW, source: 'manual' } });
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const changed = await handleAddSelectionToStoryContext(
      { selectionText: '  Captain Aoi is her teacher.  ' },
      { id: 5, url: 'https://example.com/chapter-1' },
    );
    expect(changed).toBe(true);
    expect(storedSession()[scopeKey].note).toBe('Hero is a knight.\nCaptain Aoi is her teacher.');
    expect(state.sentToTabs.some((entry) => entry.message.type === 'STORY_CONTEXT_UPDATED')).toBe(true);
    expect(logSpy.mock.calls.flat().join(' ')).not.toContain('Captain Aoi');

    const duplicate = await handleAddSelectionToStoryContext(
      { selectionText: 'Captain Aoi is her teacher.' },
      { id: 5, url: 'https://example.com/chapter-1' },
    );
    expect(duplicate).toBe(false);
    expect(storedSession()[scopeKey].note).toBe('Hero is a knight.\nCaptain Aoi is her teacher.');
    logSpy.mockRestore();
  });

  it('caps the appended note and respects disabled domains and empty selections', async () => {
    const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    seedSession({ [scopeKey]: { note: 'a'.repeat(MAX_STORY_CONTEXT_CHARS - 5), updatedAt: NOW, source: 'manual' } });

    await handleAddSelectionToStoryContext(
      { selectionText: 'b'.repeat(100) },
      { id: 5, url: 'https://example.com/chapter-1' },
    );
    expect(storedSession()[scopeKey].note).toHaveLength(MAX_STORY_CONTEXT_CHARS);

    expect(await handleAddSelectionToStoryContext({ selectionText: '   ' }, { id: 5, url: 'https://example.com/chapter-1' })).toBe(false);

    state.popupState = { ...state.popupState!, disabledDomains: ['example.com'] };
    expect(await handleAddSelectionToStoryContext({ selectionText: 'Ignored.' }, { id: 5, url: 'https://example.com/chapter-1' })).toBe(false);
  });
});

describe('session storage unavailable', () => {
  it('reports supported false and rejects writes', async () => {
    delete (globalThis as any).chrome.storage.session;
    const read = await dispatch(
      contentMessage('GET_STORY_CONTEXT'),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(read.status).toBe('success');
    expect(read.supported).toBe(false);

    const write = await dispatch(
      contentMessage('SET_STORY_CONTEXT', { note: 'Note.' }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(write.status).toBe('error');
    expect(write.supported).toBe(false);
  });
});

describe('feature toggle off', () => {
  it('rejects story-context messages, promotion, and selection appends when the feature is disabled', async () => {
    state.popupState = {
      ...DEFAULT_POPUP_STATE,
      sourceLang: 'ja',
      targetLang: 'en',
      activeEngineId: 'api-1',
      customApis: [optedInApi],
      storyContextFeatureEnabled: false,
    };
    const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;
    seedSession({ [scopeKey]: { note: 'Hero is a knight.', updatedAt: NOW, source: 'manual' } });

    const read = await dispatch(
      contentMessage('GET_STORY_CONTEXT'),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(read.status).toBe('error');
    expect(read.error).toContain('disabled');

    const write = await dispatch(
      contentMessage('SET_STORY_CONTEXT', { note: 'Changed.' }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(write.status).toBe('error');
    expect(storedSession()[scopeKey].note).toBe('Hero is a knight.');

    const active = await dispatch(
      contentMessage('STORY_CONTEXT_CHAPTER_ACTIVE', { chapterLike: true }),
      { tab: { id: 5, url: 'https://example.com/chapter-1' }, frameId: 0 },
    );
    expect(active.status).toBe('error');

    const promote = await dispatch(popupMessage('CREATE_PROJECT_FROM_CHAPTER', { tabId: 9, title: 'Blocked' }));
    expect(promote.status).toBe('error');
    expect(await db.projectFolders.count()).toBe(0);

    expect(await handleAddSelectionToStoryContext(
      { selectionText: 'Ignored.' },
      { id: 5, url: 'https://example.com/chapter-1' },
    )).toBe(false);
    expect(storedSession()[scopeKey].note).toBe('Hero is a knight.');
  });
});
