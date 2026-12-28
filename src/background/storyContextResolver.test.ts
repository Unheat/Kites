import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db';
import { DEFAULT_POPUP_STATE, type CustomApiConfig, type PopupState } from '../shared/types';
import {
  STORY_CONTEXT_DEFAULT_TOKEN_BUDGET,
  buildStoryContextKey,
  buildStoryContextPrompt,
} from '../shared/storyContext';
import { estimateTokenCount } from '../shared/translation/tokenEstimation';
import {
  anyEngineSupportsStoryContext,
  buildProjectPreviousPages,
  resolveStoryContextForJob,
  resolveStoryContextForStudioOcr,
  resolveStoryContextTokenBudget,
} from './storyContextResolver';
import { buildChapterPreviousPages } from './storyContextChapterWindow';

const NOW = 1729800000000;
const SESSION_KEY = 'kites_story_context_session';
const originalChrome = (globalThis as any).chrome;

/**
 * Installs an in-memory `chrome.storage.session` fake for live chapter resolution tests.
 *
 * @param map - Session map to store.
 */
function installSessionStorage(map: Record<string, unknown> = {}): void {
  (globalThis as any).chrome = {
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: key === SESSION_KEY ? map : undefined })),
        set: vi.fn(async () => undefined),
      },
    },
  };
}

/**
 * Adds a chapter job with one image and translated text blocks.
 *
 * @param scopeKey - Chapter scope key.
 * @param pageIndex - 1-based chapter page index.
 * @param blocks - Text block rows to persist.
 * @param status - Job status; defaults to completed.
 * @returns The created job id.
 */
async function addChapterJob(
  scopeKey: string,
  pageIndex: number,
  blocks: Array<{ translatedText: string; isSkipped?: boolean; isArtwork?: boolean }>,
  status: 'completed' | 'processing' | 'error' = 'completed',
): Promise<number> {
  const jobId = await addJob({
    timestamp: NOW + pageIndex,
    completedAt: status === 'completed' ? NOW + pageIndex : undefined,
    status,
    chapterScopeKey: scopeKey,
    chapterPageIndex: pageIndex,
  });
  const imageId = await addImage({ jobId, rawImageBlob: new Blob(['raw']) });
  for (const block of blocks) {
    await db.textBlocks.add({
      imageId,
      originalText: 'source',
      translatedText: block.translatedText,
      posX: 0,
      posY: 0,
      width: 10,
      height: 10,
      fontSize: 12,
      fontFamily: 'sans-serif',
      color: '#000000',
      isSkipped: block.isSkipped,
      isArtwork: block.isArtwork,
    });
  }
  return jobId;
}

/**
 * Adds a project folder and returns its numeric id.
 *
 * @param folder - Project folder row to persist.
 * @returns Inserted folder id.
 */
async function addFolder(folder: Parameters<typeof db.projectFolders.add>[0]): Promise<number> {
  return (await db.projectFolders.add(folder))!;
}

/**
 * Adds a translation job and returns its numeric id.
 *
 * @param job - Translation job row to persist.
 * @returns Inserted job id.
 */
async function addJob(job: Parameters<typeof db.translationJobs.add>[0]): Promise<number> {
  return (await db.translationJobs.add(job))!;
}

/**
 * Adds an image record and returns its numeric id.
 *
 * @param image - Image row to persist.
 * @returns Inserted image id.
 */
async function addImage(image: { jobId: number; rawImageBlob: Blob }): Promise<number> {
  return (await db.images.add(image))!;
}


const optedInApi: CustomApiConfig = {
  id: 'api-1',
  provider: 'openai',
  modelName: 'gpt-4o',
  apiKey: 'key',
  storyContextEnabled: true,
};

const optedOutApi: CustomApiConfig = {
  id: 'api-2',
  provider: 'openai',
  modelName: 'gpt-4o',
  apiKey: 'key',
};

/**
 * Builds popup state with the supplied engine waterfall and custom APIs.
 *
 * @param activeEngineId - Primary engine id.
 * @param fallbackChain - Ordered fallback engine ids.
 * @param customApis - Saved custom API configurations.
 * @returns Popup state fixture.
 */
function popupState(
  activeEngineId: string,
  fallbackChain: string[] = [],
  customApis: CustomApiConfig[] = [],
): PopupState {
  return { ...DEFAULT_POPUP_STATE, activeEngineId, fallbackChain, customApis };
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
 * Adds a completed project job with one image and text blocks.
 *
 * @param folderId - Owning project id.
 * @param projectOrder - Page order inside the project.
 * @param blocks - Text block rows to persist for the job's image.
 * @param status - Job status; defaults to completed.
 * @returns The created job id.
 */
async function addProjectJob(
  folderId: number,
  projectOrder: number,
  blocks: Array<{ translatedText: string; isSkipped?: boolean; isArtwork?: boolean }>,
  status: 'completed' | 'processing' | 'error' = 'completed',
): Promise<number> {
  const jobId = await addJob({
    timestamp: NOW + projectOrder,
    completedAt: NOW + projectOrder,
    status,
    folderId,
    projectOrder,
  });
  const imageId = await addImage({
    jobId,
    rawImageBlob: new Blob(['raw']),
  });
  for (const block of blocks) {
    await db.textBlocks.add({
      imageId,
      originalText: 'source',
      translatedText: block.translatedText,
      posX: 0,
      posY: 0,
      width: 10,
      height: 10,
      fontSize: 12,
      fontFamily: 'sans-serif',
      color: '#000000',
      isSkipped: block.isSkipped,
      isArtwork: block.isArtwork,
    });
  }
  return jobId;
}

beforeEach(async () => {
  installSessionStorage();
  await clearDatabase();
});

afterEach(async () => {
  (globalThis as any).chrome = originalChrome;
  await clearDatabase();
});

describe('story context engine gating and budget', () => {
  it('detects whether any waterfall engine supports story context', () => {
    expect(anyEngineSupportsStoryContext(undefined)).toBe(false);
    expect(anyEngineSupportsStoryContext(popupState('gg-translate'))).toBe(false);
    expect(anyEngineSupportsStoryContext(popupState('api-1', [], [optedOutApi]))).toBe(false);
    expect(anyEngineSupportsStoryContext(popupState('api-1', [], [optedInApi]))).toBe(true);
    // A story-context-capable fallback still counts even when the primary engine cannot use it.
    expect(anyEngineSupportsStoryContext(popupState('gg-translate', ['api-1'], [optedInApi]))).toBe(true);
  });

  it('resolves the largest configured budget among supporting engines', () => {
    expect(resolveStoryContextTokenBudget(undefined)).toBe(STORY_CONTEXT_DEFAULT_TOKEN_BUDGET);
    expect(resolveStoryContextTokenBudget(popupState('gg-translate'))).toBe(STORY_CONTEXT_DEFAULT_TOKEN_BUDGET);
    expect(resolveStoryContextTokenBudget(popupState('api-1', [], [{ ...optedInApi, storyContextTokenBudget: 4096 }])))
      .toBe(4096);
    expect(resolveStoryContextTokenBudget(popupState('api-1', ['api-3'], [
      { ...optedInApi, storyContextTokenBudget: 4096 },
      { ...optedInApi, id: 'api-3', storyContextTokenBudget: 12288 },
    ]))).toBe(12288);
    // Opted-out APIs never contribute their budget.
    expect(resolveStoryContextTokenBudget(popupState('api-2', [], [{ ...optedOutApi, storyContextTokenBudget: 12288 }])))
      .toBe(STORY_CONTEXT_DEFAULT_TOKEN_BUDGET);
  });
});

describe('buildProjectPreviousPages', () => {
  it('orders completed pages by projectOrder and excludes the current job', async () => {
    const folderId = await addFolder({ title: 'Chapter 1', timestamp: NOW, isFavorite: false });
    await addProjectJob(folderId, 0, [{ translatedText: 'Page one line.' }]);
    await addProjectJob(folderId, 1, [{ translatedText: 'Page two line.' }]);
    const currentJobId = await addProjectJob(folderId, 2, [{ translatedText: 'Current page line.' }]);

    const pages = await buildProjectPreviousPages(folderId, currentJobId);

    expect(pages).toEqual([
      { page: 1, lines: ['Page one line.'] },
      { page: 2, lines: ['Page two line.'] },
    ]);
  });

  it('keeps only pages before the current job when it sits mid-project', async () => {
    const folderId = await addFolder({ title: 'Chapter 1', timestamp: NOW, isFavorite: false });
    await addProjectJob(folderId, 0, [{ translatedText: 'Page one line.' }]);
    const currentJobId = await addProjectJob(folderId, 1, [{ translatedText: 'Current page line.' }]);
    await addProjectJob(folderId, 2, [{ translatedText: 'Later page line.' }]);

    const pages = await buildProjectPreviousPages(folderId, currentJobId);

    expect(pages).toEqual([{ page: 1, lines: ['Page one line.'] }]);
  });

  it('excludes skipped, artwork, blank, and non-completed pages', async () => {
    const folderId = await addFolder({ title: 'Chapter 1', timestamp: NOW, isFavorite: false });
    await addProjectJob(folderId, 0, [
      { translatedText: 'Kept line.' },
      { translatedText: 'Skipped line.', isSkipped: true },
      { translatedText: 'Artwork line.', isArtwork: true },
      { translatedText: '   ' },
    ]);
    await addProjectJob(folderId, 1, [{ translatedText: 'Failed page line.' }], 'error');
    await addProjectJob(folderId, 2, [{ translatedText: 'Processing page line.' }], 'processing');
    const currentJobId = await addProjectJob(folderId, 3, [{ translatedText: 'Current page line.' }]);

    const pages = await buildProjectPreviousPages(folderId, currentJobId);

    expect(pages).toEqual([{ page: 1, lines: ['Kept line.'] }]);
  });

  it('caps the window to the newest pages before the current job', async () => {
    const folderId = await addFolder({ title: 'Chapter 1', timestamp: NOW, isFavorite: false });
    for (let order = 0; order < 5; order += 1) {
      await addProjectJob(folderId, order, [{ translatedText: `Page ${order + 1} line.` }]);
    }
    const currentJobId = await addProjectJob(folderId, 5, [{ translatedText: 'Current page line.' }]);

    const pages = await buildProjectPreviousPages(folderId, currentJobId, { maxPages: 2 });

    expect(pages.map((entry) => entry.page)).toEqual([4, 5]);
    expect(pages.map((entry) => entry.lines[0])).toEqual(['Page 4 line.', 'Page 5 line.']);
  });

  it('falls back to completion order when the current job has no projectOrder', async () => {
    const folderId = await addFolder({ title: 'Chapter 1', timestamp: NOW, isFavorite: false });
    const firstId = await addJob({
      timestamp: NOW + 1,
      completedAt: NOW + 1,
      status: 'completed',
      folderId,
    });
    await addImage({ jobId: firstId, rawImageBlob: new Blob(['raw']) });
    const firstImage = await db.images.where('jobId').equals(firstId).first();
    await db.textBlocks.add({
      imageId: firstImage!.id!,
      originalText: 'source',
      translatedText: 'First completed line.',
      posX: 0,
      posY: 0,
      width: 10,
      height: 10,
      fontSize: 12,
      fontFamily: 'sans-serif',
      color: '#000000',
    });
    const secondId = await addJob({
      timestamp: NOW + 2,
      completedAt: NOW + 2,
      status: 'completed',
      folderId,
    });
    await addImage({ jobId: secondId, rawImageBlob: new Blob(['raw']) });
    const secondImage = await db.images.where('jobId').equals(secondId).first();
    await db.textBlocks.add({
      imageId: secondImage!.id!,
      originalText: 'source',
      translatedText: 'Second completed line.',
      posX: 0,
      posY: 0,
      width: 10,
      height: 10,
      fontSize: 12,
      fontFamily: 'sans-serif',
      color: '#000000',
    });
    const currentId = await addJob({
      timestamp: NOW + 3,
      completedAt: NOW + 3,
      status: 'processing',
      folderId,
    });

    const pages = await buildProjectPreviousPages(folderId, currentId);

    expect(pages).toEqual([
      { page: 1, lines: ['First completed line.'] },
      { page: 2, lines: ['Second completed line.'] },
    ]);
  });

  it('excludes jobs without projectOrder when the current job has a known order', async () => {
    const folderId = await addFolder({ title: 'Chapter 1', timestamp: NOW, isFavorite: false });
    const orderedJobId = await addProjectJob(folderId, 0, [{ translatedText: 'Ordered page line.' }]);
    const unorderedJobId = await addJob({
      timestamp: NOW + 1,
      completedAt: NOW + 1,
      status: 'completed',
      folderId,
    });
    await addImage({ jobId: unorderedJobId, rawImageBlob: new Blob(['raw']) });
    const unorderedImage = await db.images.where('jobId').equals(unorderedJobId).first();
    await db.textBlocks.add({
      imageId: unorderedImage!.id!,
      originalText: 'source',
      translatedText: 'Unordered page line.',
      posX: 0,
      posY: 0,
      width: 10,
      height: 10,
      fontSize: 12,
      fontFamily: 'sans-serif',
      color: '#000000',
    });
    const currentJobId = await addProjectJob(folderId, 1, [{ translatedText: 'Current page line.' }]);

    const pages = await buildProjectPreviousPages(folderId, currentJobId);

    expect(pages).toEqual([{ page: 1, lines: ['Ordered page line.'] }]);
    expect(orderedJobId).toBeDefined();
  });
});

describe('resolveStoryContextForJob', () => {
  it('returns the project note and previous-pages window for an opted-in Custom API', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: '  Hero is a knight.  ',
    });
    await addProjectJob(folderId, 0, [{ translatedText: 'Earlier dialogue.' }]);
    const currentJobId = await addProjectJob(folderId, 1, [{ translatedText: 'Current dialogue.' }]);

    const payload = await resolveStoryContextForJob(
      { id: currentJobId, folderId, projectOrder: 1 },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({
      manualNote: 'Hero is a knight.',
      previousPages: [{ page: 1, lines: ['Earlier dialogue.'] }],
    });
  });

  it('returns undefined when no engine supports story context, the job is unassigned, or the project is empty', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
    });
    const currentJobId = await addProjectJob(folderId, 0, [{ translatedText: 'Current dialogue.' }]);

    expect(await resolveStoryContextForJob(
      { id: currentJobId, folderId, projectOrder: 0 },
      popupState('gg-translate'),
    )).toBeUndefined();
    expect(await resolveStoryContextForJob(
      { id: currentJobId, folderId: undefined, projectOrder: 0 },
      popupState('api-1', [], [optedInApi]),
    )).toBeUndefined();

    const emptyFolderId = await addFolder({ title: 'Empty', timestamp: NOW, isFavorite: false });
    const emptyJobId = await addProjectJob(emptyFolderId, 0, [{ translatedText: 'Current dialogue.' }]);
    expect(await resolveStoryContextForJob(
      { id: emptyJobId, folderId: emptyFolderId, projectOrder: 0 },
      popupState('api-1', [], [optedInApi]),
    )).toBeUndefined();
  });

  it('applies the project directive and context span', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
      storyContextDirective: '  Keep a formal tone.  ',
      storyContextMaxPages: 2,
      storyContextLinesPerPage: 1,
    });
    for (let order = 0; order < 4; order += 1) {
      await addProjectJob(folderId, order, [
        { translatedText: `Page ${order + 1} line one.` },
        { translatedText: `Page ${order + 1} line two.` },
      ]);
    }
    const currentJobId = await addProjectJob(folderId, 4, [{ translatedText: 'Current dialogue.' }]);

    const payload = await resolveStoryContextForJob(
      { id: currentJobId, folderId, projectOrder: 4 },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({
      manualNote: 'Hero is a knight.',
      directive: 'Keep a formal tone.',
      previousPages: [
        { page: 3, lines: ['Page 3 line one.'] },
        { page: 4, lines: ['Page 4 line one.'] },
      ],
    });
  });

  it('resolves a directive-only project and clamps out-of-range stored span values', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContextDirective: 'Keep a formal tone.',
      storyContextMaxPages: 999,
      storyContextLinesPerPage: 0,
    });
    await addProjectJob(folderId, 0, [
      { translatedText: 'Page 1 line one.' },
      { translatedText: 'Page 1 line two.' },
    ]);
    const currentJobId = await addProjectJob(folderId, 1, [{ translatedText: 'Current dialogue.' }]);

    const payload = await resolveStoryContextForJob(
      { id: currentJobId, folderId, projectOrder: 1 },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({
      directive: 'Keep a formal tone.',
      previousPages: [{ page: 1, lines: ['Page 1 line one.'] }],
    });
  });

  it('returns a directive-only payload when the project has no note or previous pages', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContextDirective: 'Keep a formal tone.',
    });
    const currentJobId = await addProjectJob(folderId, 0, [{ translatedText: 'Current dialogue.' }]);

    const payload = await resolveStoryContextForJob(
      { id: currentJobId, folderId, projectOrder: 0 },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({ directive: 'Keep a formal tone.' });
  });

  it('bounds the resolved payload by the configured story-context budget', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'word '.repeat(1200).trim(),
    });
    for (let order = 0; order < 12; order += 1) {
      await addProjectJob(folderId, order, [
        { translatedText: `Page ${order + 1} dialogue line one.` },
        { translatedText: `Page ${order + 1} dialogue line two.` },
      ]);
    }
    const currentJobId = await addProjectJob(folderId, 12, [{ translatedText: 'Current dialogue.' }]);

    const payload = await resolveStoryContextForJob(
      { id: currentJobId, folderId, projectOrder: 12 },
      popupState('api-1', [], [{ ...optedInApi, storyContextTokenBudget: 512 }]),
    );

    expect(payload).toBeDefined();
    expect(estimateTokenCount(payload!.manualNote!)).toBeLessThanOrEqual(Math.floor(512 / 4));
    expect(estimateTokenCount(buildStoryContextPrompt(payload))).toBeLessThanOrEqual(512);
  });
});

describe('resolveStoryContextForStudioOcr', () => {
  it('resolves project context from projectId and excludes the current job', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
    });
    await addProjectJob(folderId, 0, [{ translatedText: 'Earlier dialogue.' }]);
    const currentJobId = await addProjectJob(folderId, 1, [{ translatedText: 'Current dialogue.' }]);

    const payload = await resolveStoryContextForStudioOcr(
      { projectId: folderId, jobId: currentJobId },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({
      manualNote: 'Hero is a knight.',
      previousPages: [{ page: 1, lines: ['Earlier dialogue.'] }],
    });
  });

  it('looks up the project from jobId when projectId is omitted', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
    });
    const currentJobId = await addProjectJob(folderId, 0, [{ translatedText: 'Current dialogue.' }]);

    const payload = await resolveStoryContextForStudioOcr(
      { jobId: currentJobId },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({ manualNote: 'Hero is a knight.' });
  });

  it('returns undefined without project identity or without a supporting engine', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
    });

    expect(await resolveStoryContextForStudioOcr({}, popupState('api-1', [], [optedInApi]))).toBeUndefined();
    expect(await resolveStoryContextForStudioOcr(
      { projectId: folderId },
      popupState('gg-translate'),
    )).toBeUndefined();
  });

  it('forwards the project directive and span through Studio OCR resolution', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
      storyContextDirective: 'Keep a formal tone.',
      storyContextMaxPages: 1,
      storyContextLinesPerPage: 1,
    });
    await addProjectJob(folderId, 0, [
      { translatedText: 'Page 1 line one.' },
      { translatedText: 'Page 1 line two.' },
    ]);
    await addProjectJob(folderId, 1, [
      { translatedText: 'Page 2 line one.' },
      { translatedText: 'Page 2 line two.' },
    ]);
    const currentJobId = await addProjectJob(folderId, 2, [{ translatedText: 'Current dialogue.' }]);

    const payload = await resolveStoryContextForStudioOcr(
      { projectId: folderId, jobId: currentJobId },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({
      manualNote: 'Hero is a knight.',
      directive: 'Keep a formal tone.',
      previousPages: [{ page: 2, lines: ['Page 2 line one.'] }],
    });
  });

  it('gates on the Studio-selected engine when the global active engine is unsupported', async () => {
    const folderId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
    });
    const currentJobId = await addProjectJob(folderId, 0, [{ translatedText: 'Current dialogue.' }]);
    const globalUnsupported = popupState('gg-translate', [], [{ ...optedInApi, storyContextTokenBudget: 512 }]);

    const payload = await resolveStoryContextForStudioOcr(
      { projectId: folderId, jobId: currentJobId, translationEngineId: 'api-1' },
      globalUnsupported,
    );

    expect(payload).toEqual({ manualNote: 'Hero is a knight.' });
    // An opted-out Studio engine still gets nothing even when another API opted in.
    expect(await resolveStoryContextForStudioOcr(
      { projectId: folderId, jobId: currentJobId, translationEngineId: 'api-2' },
      popupState('gg-translate', [], [optedInApi, optedOutApi]),
    )).toBeUndefined();
  });
});

describe('buildChapterPreviousPages', () => {
  const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;

  it('orders completed chapter pages by chapterPageIndex and excludes the current job', async () => {
    await addChapterJob(scopeKey, 1, [{ translatedText: 'Page one line.' }]);
    await addChapterJob(scopeKey, 2, [{ translatedText: 'Page two line.' }]);
    const currentJobId = await addChapterJob(scopeKey, 3, [{ translatedText: 'Current page line.' }], 'processing');

    const pages = await buildChapterPreviousPages(scopeKey, currentJobId);

    expect(pages).toEqual([
      { page: 1, lines: ['Page one line.'] },
      { page: 2, lines: ['Page two line.'] },
    ]);
  });

  it('excludes other chapters, non-completed jobs, skipped, artwork, and blank lines', async () => {
    const otherScopeKey = buildStoryContextKey('https://example.com/chapter-2', 'ja', 'en')!;
    await addChapterJob(scopeKey, 1, [
      { translatedText: 'Kept line.' },
      { translatedText: 'Skipped line.', isSkipped: true },
      { translatedText: 'Artwork line.', isArtwork: true },
      { translatedText: '   ' },
    ]);
    await addChapterJob(scopeKey, 2, [{ translatedText: 'Failed page line.' }], 'error');
    await addChapterJob(scopeKey, 3, [{ translatedText: 'Processing page line.' }], 'processing');
    await addChapterJob(otherScopeKey, 1, [{ translatedText: 'Other chapter line.' }]);
    const currentJobId = await addChapterJob(scopeKey, 4, [{ translatedText: 'Current page line.' }], 'processing');

    const pages = await buildChapterPreviousPages(scopeKey, currentJobId);

    expect(pages).toEqual([{ page: 1, lines: ['Kept line.'] }]);
  });

  it('caps the window to the newest pages before the current job', async () => {
    for (let pageIndex = 1; pageIndex <= 5; pageIndex += 1) {
      await addChapterJob(scopeKey, pageIndex, [{ translatedText: `Page ${pageIndex} line.` }]);
    }
    const currentJobId = await addChapterJob(scopeKey, 6, [{ translatedText: 'Current page line.' }], 'processing');

    const pages = await buildChapterPreviousPages(scopeKey, currentJobId, { maxPages: 2 });

    expect(pages.map((entry) => entry.page)).toEqual([4, 5]);
    expect(pages.map((entry) => entry.lines[0])).toEqual(['Page 4 line.', 'Page 5 line.']);
  });

  it('falls back to completion order when chapterPageIndex is absent', async () => {
    const firstId = await addJob({ timestamp: NOW + 1, completedAt: NOW + 1, status: 'completed', chapterScopeKey: scopeKey });
    const firstImage = await addImage({ jobId: firstId, rawImageBlob: new Blob(['raw']) });
    await db.textBlocks.add({
      imageId: firstImage,
      originalText: 'source',
      translatedText: 'First completed line.',
      posX: 0,
      posY: 0,
      width: 10,
      height: 10,
      fontSize: 12,
      fontFamily: 'sans-serif',
      color: '#000000',
    });
    const secondId = await addJob({ timestamp: NOW + 2, completedAt: NOW + 2, status: 'completed', chapterScopeKey: scopeKey });
    const secondImage = await addImage({ jobId: secondId, rawImageBlob: new Blob(['raw']) });
    await db.textBlocks.add({
      imageId: secondImage,
      originalText: 'source',
      translatedText: 'Second completed line.',
      posX: 0,
      posY: 0,
      width: 10,
      height: 10,
      fontSize: 12,
      fontFamily: 'sans-serif',
      color: '#000000',
    });
    const currentId = await addJob({ timestamp: NOW + 3, status: 'processing', chapterScopeKey: scopeKey });

    const pages = await buildChapterPreviousPages(scopeKey, currentId);

    expect(pages).toEqual([
      { page: 1, lines: ['First completed line.'] },
      { page: 2, lines: ['Second completed line.'] },
    ]);
  });
});

describe('resolveStoryContextForJob live chapter sessions', () => {
  const scopeKey = buildStoryContextKey('https://example.com/chapter-1', 'ja', 'en')!;

  it('resolves the live chapter note and chapter previous pages', async () => {
    installSessionStorage({
      [scopeKey]: { note: 'Hero is a knight.', updatedAt: NOW, source: 'manual' },
    });
    await addChapterJob(scopeKey, 1, [{ translatedText: 'Earlier dialogue.' }]);
    const currentJobId = await addChapterJob(scopeKey, 2, [{ translatedText: 'Current dialogue.' }], 'processing');

    const payload = await resolveStoryContextForJob(
      { id: currentJobId, chapterScopeKey: scopeKey, chapterPageIndex: 2 },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({
      manualNote: 'Hero is a knight.',
      previousPages: [{ page: 1, lines: ['Earlier dialogue.'] }],
    });
  });

  it('merges a linked project note first and prefers the project window', async () => {
    const projectId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Project note.',
    });
    await addProjectJob(projectId, 0, [{ translatedText: 'Project page line.' }]);
    installSessionStorage({
      [scopeKey]: { note: 'Chapter note.', updatedAt: NOW, source: 'manual', projectId },
    });
    await addChapterJob(scopeKey, 1, [{ translatedText: 'Chapter page line.' }]);
    const currentJobId = await addChapterJob(scopeKey, 2, [{ translatedText: 'Current dialogue.' }], 'processing');

    const payload = await resolveStoryContextForJob(
      { id: currentJobId, chapterScopeKey: scopeKey, chapterPageIndex: 2 },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({
      manualNote: 'Project note.\n\nChapter note.',
      previousPages: [{ page: 1, lines: ['Project page line.'] }],
    });
  });

  it('forwards a linked project directive and span to live resolution', async () => {
    const projectId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Project note.',
      storyContextDirective: 'Keep a formal tone.',
      storyContextMaxPages: 1,
      storyContextLinesPerPage: 1,
    });
    await addProjectJob(projectId, 0, [
      { translatedText: 'Page 1 line 1.' },
      { translatedText: 'Page 1 line 2.' },
    ]);
    await addProjectJob(projectId, 1, [{ translatedText: 'Page 2 line 1.' }]);
    installSessionStorage({
      [scopeKey]: { note: 'Chapter note.', updatedAt: NOW, source: 'manual', projectId },
    });
    const currentJobId = await addChapterJob(scopeKey, 3, [{ translatedText: 'Current dialogue.' }], 'processing');

    const payload = await resolveStoryContextForJob(
      { id: currentJobId, chapterScopeKey: scopeKey, chapterPageIndex: 3 },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({
      manualNote: 'Project note.\n\nChapter note.',
      directive: 'Keep a formal tone.',
      previousPages: [{ page: 2, lines: ['Page 2 line 1.'] }],
    });
  });

  it('falls back to the chapter window when the linked project has no completed pages', async () => {
    const projectId = await addFolder({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Project note.',
    });
    installSessionStorage({
      [scopeKey]: { note: 'Chapter note.', updatedAt: NOW, source: 'manual', projectId },
    });
    await addChapterJob(scopeKey, 1, [{ translatedText: 'Chapter page line.' }]);
    const currentJobId = await addChapterJob(scopeKey, 2, [{ translatedText: 'Current dialogue.' }], 'processing');

    const payload = await resolveStoryContextForJob(
      { id: currentJobId, chapterScopeKey: scopeKey, chapterPageIndex: 2 },
      popupState('api-1', [], [optedInApi]),
    );

    expect(payload).toEqual({
      manualNote: 'Project note.\n\nChapter note.',
      previousPages: [{ page: 1, lines: ['Chapter page line.'] }],
    });
  });

  it('returns undefined without a session note, chapter pages, or a supporting engine', async () => {
    const currentJobId = await addChapterJob(scopeKey, 1, [{ translatedText: 'Current dialogue.' }], 'processing');
    expect(await resolveStoryContextForJob(
      { id: currentJobId, chapterScopeKey: scopeKey, chapterPageIndex: 1 },
      popupState('api-1', [], [optedInApi]),
    )).toBeUndefined();

    installSessionStorage({ [scopeKey]: { note: 'Hero is a knight.', updatedAt: NOW, source: 'manual' } });
    expect(await resolveStoryContextForJob(
      { id: currentJobId, chapterScopeKey: scopeKey, chapterPageIndex: 1 },
      popupState('gg-translate'),
    )).toBeUndefined();
  });

  it('bounds the live payload by the configured story-context budget', async () => {
    installSessionStorage({
      [scopeKey]: { note: 'word '.repeat(1200).trim(), updatedAt: NOW, source: 'manual' },
    });
    for (let pageIndex = 1; pageIndex <= 12; pageIndex += 1) {
      await addChapterJob(scopeKey, pageIndex, [
        { translatedText: `Page ${pageIndex} dialogue line one.` },
        { translatedText: `Page ${pageIndex} dialogue line two.` },
      ]);
    }
    const currentJobId = await addChapterJob(scopeKey, 13, [{ translatedText: 'Current dialogue.' }], 'processing');

    const payload = await resolveStoryContextForJob(
      { id: currentJobId, chapterScopeKey: scopeKey, chapterPageIndex: 13 },
      popupState('api-1', [], [{ ...optedInApi, storyContextTokenBudget: 512 }]),
    );

    expect(payload).toBeDefined();
    expect(estimateTokenCount(payload!.manualNote!)).toBeLessThanOrEqual(Math.floor(512 / 4));
    expect(estimateTokenCount(buildStoryContextPrompt(payload))).toBeLessThanOrEqual(512);
  });
});

describe('story context feature toggle', () => {
  it('omits the removed directive from resolved project payloads', async () => {
    const folderId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
      storyContextDirective: 'Keep a formal tone.',
    }))!;
    const payload = await resolveStoryContextForJob(
      { id: 1, folderId },
      { ...popupState('api-1', [], [optedInApi]), storyContextFeatureEnabled: true },
    );
    expect(payload).toEqual({ manualNote: 'Hero is a knight.' });
  });

  it('disables engine gating and resolution when the global feature toggle is off', async () => {
    const disabled = { ...popupState('api-1', [], [optedInApi]), storyContextFeatureEnabled: false };
    expect(anyEngineSupportsStoryContext(disabled)).toBe(false);

    const folderId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
    }))!;
    const jobId = await addProjectJob(folderId, 0, [{ translatedText: 'Earlier dialogue.' }]);
    expect(await resolveStoryContextForJob({ id: jobId, folderId }, disabled)).toBeUndefined();
  });
});
