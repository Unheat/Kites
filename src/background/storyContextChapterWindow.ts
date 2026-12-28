/**
 * storyContextChapterWindow.ts
 *
 * Builds the live chapter previous-pages dialogue window from Dexie `textBlocks` of completed
 * jobs sharing one `chapterScopeKey`.
 */

import { db, type TranslationJob } from '../db';
import {
  PREVIOUS_PAGES_WINDOW_MAX,
  type StoryContextPageDialogue,
} from '../shared/storyContext';
import { readTranslatedLinesByJob } from './storyContextDialogue';

/**
 * Orders chapter jobs by page index when known, then completion time and id.
 *
 * @param a - First job.
 * @param b - Second job.
 * @returns Sort order.
 */
function compareChapterJobs(a: TranslationJob, b: TranslationJob): number {
  const indexA = a.chapterPageIndex ?? Number.MAX_SAFE_INTEGER;
  const indexB = b.chapterPageIndex ?? Number.MAX_SAFE_INTEGER;
  if (indexA !== indexB) return indexA - indexB;
  const timeA = a.completedAt ?? a.timestamp;
  const timeB = b.completedAt ?? b.timestamp;
  if (timeA !== timeB) return timeA - timeB;
  return (a.id ?? 0) - (b.id ?? 0);
}

/**
 * Builds the previous-pages dialogue window for a live chapter session.
 *
 * Completed jobs with the same `chapterScopeKey` are ordered by `chapterPageIndex` (falling back
 * to completion time and id), limited to pages before the current job, and read from Dexie
 * `textBlocks`. Only translated, non-skipped, non-artwork lines contribute; source text is never
 * included. When the current job's `chapterPageIndex` is known, jobs without one sort after it
 * and are excluded; when it is unknown, the fallback is completion order.
 *
 * @param scopeKey - Live chapter session key.
 * @param currentJobId - Job being translated; excluded from its own window.
 * @param options - Optional page cap (hard-capped at {@link PREVIOUS_PAGES_WINDOW_MAX}).
 * @returns Pages oldest-first with 1-based page numbers.
 */
export async function buildChapterPreviousPages(
  scopeKey: string,
  currentJobId?: number,
  options: { maxPages?: number } = {},
): Promise<StoryContextPageDialogue[]> {
  if (!scopeKey) return [];
  const requestedMax = options.maxPages ?? PREVIOUS_PAGES_WINDOW_MAX;
  const maxPages = Math.min(
    PREVIOUS_PAGES_WINDOW_MAX,
    Math.max(1, Number.isFinite(requestedMax) ? Math.floor(requestedMax) : PREVIOUS_PAGES_WINDOW_MAX),
  );

  const jobs = await db.translationJobs
    .filter((job) => job.chapterScopeKey === scopeKey)
    .toArray();
  const ordered = jobs
    .filter((job) => job.id !== undefined)
    .sort(compareChapterJobs);

  const currentIndex = currentJobId === undefined ? -1 : ordered.findIndex((job) => job.id === currentJobId);
  const currentJob = currentIndex >= 0 ? ordered[currentIndex] : undefined;
  const completedBefore = ordered.filter((job) => {
    if (job.id === currentJobId) return false;
    if (job.status !== 'completed') return false;
    if (currentJob && currentJob.chapterPageIndex !== undefined && job.chapterPageIndex !== undefined) {
      return job.chapterPageIndex < currentJob.chapterPageIndex;
    }
    if (currentIndex >= 0) return ordered.indexOf(job) < currentIndex;
    return true;
  });
  const selected = completedBefore.slice(-maxPages);
  if (selected.length === 0) return [];

  const linesByJob = await readTranslatedLinesByJob(selected.map((job) => job.id as number));
  const pages: StoryContextPageDialogue[] = [];
  for (const job of selected) {
    const lines = linesByJob.get(job.id as number) ?? [];
    if (lines.length === 0) continue;
    const pageNumber = job.chapterPageIndex ?? (ordered.indexOf(job) + 1);
    pages.push({ page: pageNumber, lines });
  }
  return pages;
}
