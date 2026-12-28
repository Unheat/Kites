/**
 * storyContextResolver.ts
 *
 * Resolves story context (the "Story so far" note, per-project tone/style directive, and previous
 * pages' translated dialogue from Dexie) for background job dispatch, for both Studio projects and
 * live chapter sessions.
 */

import { db, type TranslationJob } from '../db';
import type { PopupState, StudioOcrPayload } from '../shared/types';
import type { StoryContextPayload } from '../shared/storyContext';
import {
  anyEngineSupportsStoryContext,
  resolveProjectStoryContextPreview,
  resolveStoryContextTokenBudget,
} from '../shared/projectStoryContext';
import { resolveLiveChapterStoryContext } from './storyContextLiveResolver';

export {
  anyEngineSupportsStoryContext,
  buildProjectPreviousPages,
  resolveStoryContextTokenBudget,
} from '../shared/projectStoryContext';

/** Minimal job fields needed to resolve project or live chapter story context. */
export type StoryContextJobRef = Pick<
  TranslationJob,
  'id' | 'folderId' | 'projectOrder' | 'chapterScopeKey' | 'chapterPageIndex'
>;

/**
 * Resolves story context for a translation job.
 *
 * Studio project jobs use the project note, directive, span, and project previous-pages window.
 * Live chapter jobs use the live chapter session (and its linked Studio project, when present).
 * Returns undefined when no engine in the waterfall supports story context or when nothing is
 * available to send.
 *
 * @param job - Job reference carrying folder or chapter identity.
 * @param popupState - Saved popup state used for engine gating and budget selection.
 * @returns Fitted, frozen story-context payload, or undefined.
 */
export async function resolveStoryContextForJob(
  job: StoryContextJobRef | undefined,
  popupState: PopupState | undefined,
): Promise<StoryContextPayload | undefined> {
  if (!job) return undefined;
  if (!anyEngineSupportsStoryContext(popupState)) return undefined;

  if (job.folderId !== undefined) {
    const project = await db.projectFolders.get(job.folderId);
    if (!project) return undefined;

    const resolved = await resolveProjectStoryContextPreview(job.folderId, project, {
      currentJobId: job.id,
      tokenBudget: resolveStoryContextTokenBudget(popupState),
    });
    return resolved.payload;
  }

  if (job.chapterScopeKey) {
    return resolveLiveChapterStoryContext(job, popupState);
  }
  return undefined;
}

/**
 * Resolves project story context for a Studio OCR/retranslate request.
 *
 * Studio can run a different engine than the global popup selection, so gating and budget
 * selection use the payload's `translationEngineId` as the effective active engine when present,
 * falling back to the saved popup active engine and its fallback chain.
 *
 * @param payload - Studio OCR payload carrying optional project, job, and engine identity.
 * @param popupState - Saved popup state used for engine gating and budget selection.
 * @returns Fitted, frozen story-context payload, or undefined.
 */
export async function resolveStoryContextForStudioOcr(
  payload: Pick<StudioOcrPayload, 'projectId' | 'jobId' | 'translationEngineId'> | undefined,
  popupState: PopupState | undefined,
): Promise<StoryContextPayload | undefined> {
  if (!payload) return undefined;
  const effectiveState = payload.translationEngineId && popupState
    ? { ...popupState, activeEngineId: payload.translationEngineId }
    : popupState;
  if (!anyEngineSupportsStoryContext(effectiveState)) return undefined;

  let projectId = payload.projectId;
  if (payload.jobId !== undefined) {
    const row = await db.translationJobs.get(payload.jobId);
    if (row && projectId === undefined) projectId = row.folderId;
  }
  if (projectId === undefined) return undefined;

  return resolveStoryContextForJob(
    { id: payload.jobId, folderId: projectId },
    effectiveState,
  );
}
