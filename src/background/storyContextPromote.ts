/**
 * storyContextPromote.ts
 *
 * Promotes a live chapter session into a Studio project: creates the project, adopts the
 * chapter's translation jobs in page order, moves the chapter note into the project, and links
 * the session to the new project.
 */

import { db, type TranslationJob } from '../db';
import { t } from '../shared/i18n';
import {
  addJobsToProject,
  createProject,
  updateProjectStoryContext,
} from '../studio/state/projectStore';
import { normalizeStoryContextNote } from '../shared/storyContext';
import type { CreateProjectFromChapterResponse } from '../shared/types';
import { mutateStoryContextSession, readStoryContextSessionMap } from './storyContextSession';
import { parseStoryContextKey } from './storyContextScope';

/**
 * Builds a fallback project title from the chapter scope URL.
 *
 * @param scopeKey - Live chapter session key.
 * @returns `hostname + path` title, or undefined when the key cannot be parsed.
 */
export function buildChapterProjectTitle(scopeKey: string): string | undefined {
  const parsed = parseStoryContextKey(scopeKey);
  if (!parsed) return undefined;
  try {
    const url = new URL(parsed.scopeId);
    const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
    const title = `${url.hostname}${path}`;
    return title || undefined;
  } catch {
    return undefined;
  }
}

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
 * Promotes the live chapter session for `scopeKey` into a Studio project.
 *
 * When the session is already linked to an existing project, returns that project without
 * creating a duplicate. Otherwise creates a project, adopts every job with the same
 * `chapterScopeKey` in page order, moves the chapter note into `ProjectFolder.storyContext`, and
 * links the session to the new project with an empty chapter note.
 *
 * @param scopeKey - Live chapter session key.
 * @param requestedTitle - Optional user-supplied project title.
 * @returns Promotion response with the project id, title, adopted job count, and link state.
 */
export async function createProjectFromChapter(
  scopeKey: string,
  requestedTitle?: string,
): Promise<CreateProjectFromChapterResponse> {
  const sessionMap = await readStoryContextSessionMap();
  const entry = sessionMap[scopeKey];

  if (entry?.projectId !== undefined) {
    const existing = await db.projectFolders.get(entry.projectId);
    if (existing?.id !== undefined) {
      return {
        status: 'success',
        projectId: existing.id,
        title: existing.title,
        adoptedJobCount: 0,
        alreadyLinked: true,
      };
    }
  }

  const trimmedTitle = typeof requestedTitle === 'string' ? requestedTitle.trim() : '';
  const fallbackTitle = buildChapterProjectTitle(scopeKey);
  const projectId = await createProject(trimmedTitle || fallbackTitle || undefined, undefined);
  const created = await db.projectFolders.get(projectId);
  const title = created?.title ?? trimmedTitle ?? fallbackTitle ?? t('studio.projects.untitledManga');

  const jobs = await db.translationJobs
    .filter((job) => job.chapterScopeKey === scopeKey)
    .toArray();
  const orderedJobs = jobs.filter((job) => job.id !== undefined).sort(compareChapterJobs);
  const jobIds = orderedJobs.flatMap((job) => (job.id === undefined ? [] : [job.id]));
  await addJobsToProject(projectId, jobIds);

  const note = normalizeStoryContextNote(entry?.note);
  await updateProjectStoryContext(projectId, note);

  const now = Date.now();
  await mutateStoryContextSession((map) => {
    const existing = map[scopeKey] ?? { note: '', updatedAt: now, source: 'manual' as const };
    map[scopeKey] = { ...existing, note: '', projectId, updatedAt: now };
    return { map, result: undefined };
  });

  return {
    status: 'success',
    projectId,
    title,
    adoptedJobCount: jobIds.length,
  };
}
