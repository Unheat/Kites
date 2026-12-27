/**
 * storyContextResolver.ts
 *
 * Resolves Studio project story context (the project's "Story so far" note and previous pages'
 * translated dialogue from Dexie) for background job dispatch. Live chapter sessions are PR 2.
 */

import { db, type TranslationJob } from '../db';
import type { PopupState, StudioOcrPayload } from '../shared/types';
import {
  PREVIOUS_PAGES_WINDOW_MAX,
  STORY_CONTEXT_DEFAULT_TOKEN_BUDGET,
  clampStoryContextTokenBudget,
  fitStoryContextToBudget,
  normalizeStoryContextNote,
  type StoryContextPageDialogue,
  type StoryContextPayload,
} from '../shared/storyContext';
import { engineSupportsStoryContext } from '../shared/translationEngines';

/** Minimal job fields needed to resolve project story context. */
export type StoryContextJobRef = Pick<TranslationJob, 'id' | 'folderId' | 'projectOrder'>;

/**
 * Lists the engine ids in the configured waterfall order.
 *
 * @param popupState - Saved popup state.
 * @returns Active engine followed by the fallback chain, without blanks.
 */
function waterfallEngineIds(popupState: PopupState | undefined): string[] {
  return [popupState?.activeEngineId, ...(popupState?.fallbackChain ?? [])].filter(
    (engineId): engineId is string => typeof engineId === 'string' && engineId.length > 0,
  );
}

/**
 * Checks whether any engine in the waterfall can receive story context.
 *
 * @param popupState - Saved popup state.
 * @returns True when at least one engine supports story context and opted in.
 */
export function anyEngineSupportsStoryContext(popupState: PopupState | undefined): boolean {
  return waterfallEngineIds(popupState).some((engineId) =>
    engineSupportsStoryContext(engineId, popupState?.customApis),
  );
}

/**
 * Resolves the story-context token budget for a job.
 *
 * Uses the largest configured budget among the story-context-capable engines in the waterfall so a
 * larger-budget fallback is not truncated by a smaller primary; each engine still bounds the
 * payload by its own budget and input headroom when translating.
 *
 * @param popupState - Saved popup state.
 * @returns Token budget clamped to 512..65536, or the default 8192 when none is configured.
 */
export function resolveStoryContextTokenBudget(popupState: PopupState | undefined): number {
  let budget: number | undefined;
  for (const engineId of waterfallEngineIds(popupState)) {
    if (!engineSupportsStoryContext(engineId, popupState?.customApis)) continue;
    const api = popupState?.customApis?.find((candidate) => candidate.id === engineId);
    const candidateBudget = clampStoryContextTokenBudget(
      api?.storyContextTokenBudget ?? STORY_CONTEXT_DEFAULT_TOKEN_BUDGET,
    );
    budget = budget === undefined ? candidateBudget : Math.max(budget, candidateBudget);
  }
  return budget ?? STORY_CONTEXT_DEFAULT_TOKEN_BUDGET;
}

/**
 * Builds the previous-pages dialogue window for a Studio project.
 *
 * Completed jobs in the project are ordered by `projectOrder` (falling back to completion time and
 * id), limited to the pages before the current job, and read from Dexie `textBlocks`. Only
 * translated, non-skipped, non-artwork lines contribute; source text is never included.
 *
 * When the current job's `projectOrder` is unknown (undefined, or the job is not in the folder),
 * the fallback is the last N completed jobs in that same order: jobs with a known `projectOrder`
 * first, then jobs without one by `completedAt ?? timestamp` and id.
 *
 * @param folderId - Studio project folder id.
 * @param currentJobId - Job being translated or re-OCR'd; excluded from its own window.
 * @param options - Optional page cap (hard-capped at {@link PREVIOUS_PAGES_WINDOW_MAX}).
 * @returns Pages oldest-first with 1-based project page numbers.
 */
export async function buildProjectPreviousPages(
  folderId: number,
  currentJobId?: number,
  options: { maxPages?: number } = {},
): Promise<StoryContextPageDialogue[]> {
  const requestedMax = options.maxPages ?? PREVIOUS_PAGES_WINDOW_MAX;
  const maxPages = Math.min(
    PREVIOUS_PAGES_WINDOW_MAX,
    Math.max(1, Number.isFinite(requestedMax) ? Math.floor(requestedMax) : PREVIOUS_PAGES_WINDOW_MAX),
  );

  const jobs = await db.translationJobs.where('folderId').equals(folderId).toArray();
  const ordered = jobs
    .filter((job) => job.id !== undefined)
    .sort((a, b) => {
      const orderA = a.projectOrder ?? Number.MAX_SAFE_INTEGER;
      const orderB = b.projectOrder ?? Number.MAX_SAFE_INTEGER;
      if (orderA !== orderB) return orderA - orderB;
      const timeA = a.completedAt ?? a.timestamp;
      const timeB = b.completedAt ?? b.timestamp;
      if (timeA !== timeB) return timeA - timeB;
      return (a.id ?? 0) - (b.id ?? 0);
    });

  const currentIndex = currentJobId === undefined ? -1 : ordered.findIndex((job) => job.id === currentJobId);
  const currentJob = currentIndex >= 0 ? ordered[currentIndex] : undefined;
  const completedBefore = ordered.filter((job) => {
    if (job.id === currentJobId) return false;
    if (job.status !== 'completed') return false;
    if (currentJob && currentJob.projectOrder !== undefined && job.projectOrder !== undefined) {
      return job.projectOrder < currentJob.projectOrder;
    }
    if (currentIndex >= 0) return ordered.indexOf(job) < currentIndex;
    return true;
  });
  const selected = completedBefore.slice(-maxPages);
  if (selected.length === 0) return [];

  const jobIds = selected.map((job) => job.id as number);
  const images = await db.images.where('jobId').anyOf(jobIds).toArray();
  const imageIds = images.flatMap((image) => (image.id === undefined ? [] : [image.id]));
  const blocks = imageIds.length > 0
    ? await db.textBlocks.where('imageId').anyOf(imageIds).toArray()
    : [];

  const blocksByImage = new Map<number, typeof blocks>();
  for (const block of blocks) {
    const list = blocksByImage.get(block.imageId) ?? [];
    list.push(block);
    blocksByImage.set(block.imageId, list);
  }
  for (const list of blocksByImage.values()) {
    list.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  }

  const imagesByJob = new Map<number, typeof images>();
  for (const image of images) {
    const list = imagesByJob.get(image.jobId) ?? [];
    list.push(image);
    imagesByJob.set(image.jobId, list);
  }
  for (const list of imagesByJob.values()) {
    list.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  }

  const pages: StoryContextPageDialogue[] = [];
  for (const job of selected) {
    const lines: string[] = [];
    for (const image of imagesByJob.get(job.id as number) ?? []) {
      for (const block of blocksByImage.get(image.id as number) ?? []) {
        if (block.isSkipped || block.isArtwork) continue;
        const line = block.translatedText?.trim();
        if (line) lines.push(line);
      }
    }
    if (lines.length === 0) continue;
    const pageNumber = ordered.indexOf(job) + 1;
    pages.push({ page: pageNumber, lines });
  }
  return pages;
}

/**
 * Resolves project story context for a Studio job.
 *
 * Returns undefined when the job is not in a project, when no engine in the waterfall supports
 * story context, or when the project has neither a note nor previous translated pages.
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

  const manualNote = normalizeStoryContextNote(project.storyContext);
  const previousPages = await buildProjectPreviousPages(job.folderId, job.id);
  if (!manualNote && previousPages.length === 0) return undefined;

  const raw: StoryContextPayload = {
    ...(manualNote ? { manualNote } : {}),
    ...(previousPages.length > 0 ? { previousPages } : {}),
  };
  const budget = resolveStoryContextTokenBudget(popupState);
  return fitStoryContextToBudget(raw, { tokenBudget: budget }).payload;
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
