import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db';
import {
  PREVIOUS_PAGES_LINES_PER_PAGE,
  PREVIOUS_PAGES_WINDOW_MAX,
  STORY_CONTEXT_DEFAULT_TOKEN_BUDGET,
  buildStoryContextPrompt,
} from './storyContext';
import { estimateTokenCount } from './translation/tokenEstimation';
import {
  buildProjectPreviousPages,
  fitProjectStoryContext,
  resolveProjectStoryContextPreview,
  resolveProjectStoryContextSpan,
} from './projectStoryContext';

const NOW = 1729800000000;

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
 * @param lines - Translated dialogue lines to persist for the job's image.
 * @param status - Job status; defaults to completed.
 * @returns The created job id.
 */
async function addProjectJob(
  folderId: number,
  projectOrder: number,
  lines: string[],
  status: 'completed' | 'processing' | 'error' = 'completed',
): Promise<number> {
  const jobId = (await db.translationJobs.add({
    timestamp: NOW + projectOrder,
    completedAt: NOW + projectOrder,
    status,
    folderId,
    projectOrder,
  }))!;
  const imageId = (await db.images.add({
    jobId,
    rawImageBlob: new Blob(['raw']),
  }))!;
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
  await clearDatabase();
});

afterEach(async () => {
  await clearDatabase();
});

describe('resolveProjectStoryContextSpan', () => {
  it('defaults to the hard caps and clamps stored values', () => {
    expect(resolveProjectStoryContextSpan({})).toEqual({
      maxPages: PREVIOUS_PAGES_WINDOW_MAX,
      linesPerPage: PREVIOUS_PAGES_LINES_PER_PAGE,
    });
    expect(resolveProjectStoryContextSpan({ storyContextMaxPages: 5, storyContextLinesPerPage: 3 })).toEqual({
      maxPages: 5,
      linesPerPage: 3,
    });
    expect(resolveProjectStoryContextSpan({ storyContextMaxPages: 999, storyContextLinesPerPage: 0 })).toEqual({
      maxPages: PREVIOUS_PAGES_WINDOW_MAX,
      linesPerPage: 1,
    });
  });
});

describe('fitProjectStoryContext', () => {
  it('omits the removed directive from fitted project payloads', () => {
    const result = fitProjectStoryContext(
      {
        storyContext: 'Hero is a knight.',
        storyContextDirective: 'Keep a formal tone.',
      } as any,
      [],
      8192,
    );
    expect(result.payload).toEqual({ manualNote: 'Hero is a knight.' });
  });

  it('builds a payload from the note, directive, and span-bounded previous pages', () => {
    const pages = [
      { page: 1, lines: ['One A', 'One B'] },
      { page: 2, lines: ['Two A', 'Two B'] },
      { page: 3, lines: ['Three A', 'Three B'] },
    ];
    const result = fitProjectStoryContext(
      {
        storyContext: '  Hero is a knight.  ',
        storyContextDirective: '  Keep a formal tone.  ',
        storyContextMaxPages: 2,
        storyContextLinesPerPage: 1,
      },
      pages,
    );

    expect(result.payload).toEqual({
      manualNote: 'Hero is a knight.',
      directive: 'Keep a formal tone.',
      previousPages: [
        { page: 2, lines: ['Two A'] },
        { page: 3, lines: ['Three A'] },
      ],
    });
    expect(result.previousPageCount).toBe(2);
    expect(result.budget).toBe(STORY_CONTEXT_DEFAULT_TOKEN_BUDGET);
    expect(result.tokens).toBeGreaterThan(0);
    expect(result.dropped).toBeUndefined();
  });

  it('returns zero tokens and no payload when the project has no story context', () => {
    expect(fitProjectStoryContext({}, [])).toEqual({
      tokens: 0,
      previousPageCount: 0,
      budget: STORY_CONTEXT_DEFAULT_TOKEN_BUDGET,
    });
  });

  it('fits the payload to the supplied token budget and reports the dropped layer', () => {
    const longNote = 'word '.repeat(600).trim();
    const result = fitProjectStoryContext(
      { storyContext: longNote, storyContextDirective: 'Keep a formal tone.' },
      [],
      512,
    );

    expect(result.budget).toBe(512);
    expect(result.dropped).toBeDefined();
    expect(result.payload?.manualNote).toBeDefined();
    expect(estimateTokenCount(buildStoryContextPrompt(result.payload))).toBeLessThanOrEqual(512);
  });
});

describe('buildProjectPreviousPages span options', () => {
  it('caps pages and lines per page to the requested span', async () => {
    const folderId = (await db.projectFolders.add({ title: 'Chapter 1', timestamp: NOW, isFavorite: false }))!;
    await addProjectJob(folderId, 0, ['Page 1 A', 'Page 1 B', 'Page 1 C']);
    await addProjectJob(folderId, 1, ['Page 2 A', 'Page 2 B', 'Page 2 C']);
    await addProjectJob(folderId, 2, ['Page 3 A', 'Page 3 B', 'Page 3 C']);
    const currentJobId = await addProjectJob(folderId, 3, ['Current']);

    const pages = await buildProjectPreviousPages(folderId, currentJobId, { maxPages: 2, linesPerPage: 2 });

    expect(pages).toEqual([
      { page: 2, lines: ['Page 2 A', 'Page 2 B'] },
      { page: 3, lines: ['Page 3 A', 'Page 3 B'] },
    ]);
  });

  it('clamps invalid span values to the hard bounds', async () => {
    const folderId = (await db.projectFolders.add({ title: 'Chapter 1', timestamp: NOW, isFavorite: false }))!;
    await addProjectJob(folderId, 0, ['Page 1 A', 'Page 1 B']);
    const currentJobId = await addProjectJob(folderId, 1, ['Current']);

    const pages = await buildProjectPreviousPages(folderId, currentJobId, { maxPages: 0, linesPerPage: 0 });

    expect(pages).toEqual([{ page: 1, lines: ['Page 1 A'] }]);
  });
});

describe('resolveProjectStoryContextPreview', () => {
  it('reads the project previous pages with the configured span and excludes the current job', async () => {
    const folderId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
      storyContextDirective: 'Keep a formal tone.',
      storyContextMaxPages: 2,
      storyContextLinesPerPage: 1,
    }))!;
    await addProjectJob(folderId, 0, ['Page 1 A', 'Page 1 B']);
    await addProjectJob(folderId, 1, ['Page 2 A', 'Page 2 B']);
    await addProjectJob(folderId, 2, ['Page 3 A', 'Page 3 B']);
    const currentJobId = await addProjectJob(folderId, 3, ['Current A']);

    const project = (await db.projectFolders.get(folderId))!;
    const result = await resolveProjectStoryContextPreview(folderId, project, {
      currentJobId,
      tokenBudget: 2048,
    });

    expect(result.payload).toEqual({
      manualNote: 'Hero is a knight.',
      directive: 'Keep a formal tone.',
      previousPages: [
        { page: 2, lines: ['Page 2 A'] },
        { page: 3, lines: ['Page 3 A'] },
      ],
    });
    expect(result.previousPageCount).toBe(2);
    expect(result.budget).toBe(2048);
  });
});
