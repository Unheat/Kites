/**
 * storyContextResolver.ts
 *
 * Resolves Studio project story context (the project's "Story so far" note, tone/style directive,
 * and previous pages' translated dialogue from Dexie) for background job dispatch. Live chapter
 * sessions are PR 2.
 */

import { db, type TranslationJob } from '../db';
import type { PopupState, StudioOcrPayload } from '../shared/types';
import type { StoryContextPayload } from '../shared/storyContext';
import {
  anyEngineSupportsStoryContext,
  resolveProjectStoryContextPreview,
  resolveStoryContextTokenBudget,
} from '../shared/projectStoryContext';

export {
  anyEngineSupportsStoryContext,
  buildProjectPreviousPages,
  resolveStoryContextTokenBudget,
} from '../shared/projectStoryContext';

/** Minimal job fields needed to resolve project story context. */
export type StoryContextJobRef = Pick<TranslationJob, 'id' | 'folderId' | 'projectOrder'>;

/**
 * Resolves project story context for a Studio job.
 *
 * Returns undefined when the job is not in a project, when no engine in the waterfall supports
 * story context, or when the project has no note, directive, or previous translated pages.
 *
 * @param job - Job reference carrying folder identity.
 * @param popupState - Saved popup state used for engine gating and budget selection.
 * @returns Fitted, frozen story-context payload, or undefined.
 */
export async function resolveStoryContextForJob(
  job: StoryContextJobRef | undefined,
  popupState: PopupState | undefined,
): Promise<StoryContextPayload | undefined> {
  if (!job || job.folderId === undefined) return undefined;
  if (!anyEngineSupportsStoryContext(popupState)) return undefined;

  const project = await db.projectFolders.get(job.folderId);
  if (!project) return undefined;

  const resolved = await resolveProjectStoryContextPreview(job.folderId, project, {
    currentJobId: job.id,
    tokenBudget: resolveStoryContextTokenBudget(popupState),
  });
  return resolved.payload;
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
