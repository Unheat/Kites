/**
 * projectStoryContext.ts
 *
 * Studio project story-context resolution shared by background dispatch and the Studio UI:
 * engine gating, token budget selection, project span clamping, previous-pages window building,
 * and budgeted payload fitting.
 */

import { db } from '../db';
import type { CustomApiConfig } from './types';
import {
  STORY_CONTEXT_DEFAULT_TOKEN_BUDGET,
  clampStoryContextLinesPerPage,
  clampStoryContextMaxPages,
  clampStoryContextTokenBudget,
  estimateStoryContextPromptTokens,
  fitStoryContextToBudget,
  isStoryContextFeatureEnabled,
  normalizeStoryContextNote,
  type StoryContextFitResult,
  type StoryContextPageDialogue,
  type StoryContextPayload,
} from './storyContext';
import { engineSupportsStoryContext } from './translationEngines';

/** Minimal popup-state fields needed for story-context engine gating and budget selection. */
export interface StoryContextPopupState {
  /** Whether the opt-in Story context feature is enabled globally. */
  storyContextFeatureEnabled?: boolean;
  /** Active engine id. */
  activeEngineId?: string;
  /** Ordered fallback engine ids. */
  fallbackChain?: string[];
  /** Saved Custom API configurations. */
  customApis?: CustomApiConfig[];
}

/** Project fields that configure the story-context span and user-authored narrative note. */
export interface ProjectStoryContextSource {
  /** User-authored "Story so far" note. */
  storyContext?: string;
  /** Configured previous-page count (clamped 1..30; absent means 30). */
  storyContextMaxPages?: number;
  /** Configured lines per previous page (clamped 1..8; absent means 8). */
  storyContextLinesPerPage?: number;
}

/** Effective previous-pages span for one project. */
export interface ProjectStoryContextSpan {
  /** Maximum previous pages included (1..30). */
  maxPages: number;
  /** Maximum dialogue lines taken from each previous page (1..8). */
  linesPerPage: number;
}

/** Options for building a project's previous-pages dialogue window. */
export interface ProjectPreviousPagesOptions {
  /** Maximum pages kept (clamped 1..30; default 30). */
  maxPages?: number;
  /** Maximum lines per page (clamped 1..8; default 8). */
  linesPerPage?: number;
}

/** Options for resolving a project story-context preview. */
export interface ProjectStoryContextPreviewOptions {
  /** Job being translated or re-OCR'd; excluded from its own window. */
  currentJobId?: number;
  /** Configured story-context token budget (clamped 512..65536; default 8192). */
  tokenBudget?: number;
}

/** Budgeted project story-context payload and its prompt token estimate. */
export interface ResolvedProjectStoryContext {
  /** Fitted, frozen payload; absent when the project has no story context. */
  payload?: StoryContextPayload;
  /** Estimated prompt tokens for the fitted payload, including static rules. */
  tokens: number;
  /** Number of previous pages kept in the fitted payload. */
  previousPageCount: number;
  /** Effective token budget used for fitting. */
  budget: number;
  /** Deepest layer reduced in drop order, when the budget trimmed the payload. */
  dropped?: StoryContextFitResult['dropped'];
}

/**
 * Lists the engine ids in the configured waterfall order.
 *
 * @param popupState - Saved popup state.
 * @returns Active engine followed by the fallback chain, without blanks.
 */
function waterfallEngineIds(popupState: StoryContextPopupState | undefined): string[] {
  return [popupState?.activeEngineId, ...(popupState?.fallbackChain ?? [])].filter(
    (engineId): engineId is string => typeof engineId === 'string' && engineId.length > 0,
  );
}

/**
 * Checks whether any engine in the waterfall can receive story context.
 *
 * The global feature toggle must be on; when it is off no engine receives story context even if
 * a Custom API opted in.
 *
 * @param popupState - Saved popup state.
 * @returns True when the feature is enabled and at least one engine supports story context and opted in.
 */
export function anyEngineSupportsStoryContext(popupState: StoryContextPopupState | undefined): boolean {
  if (!isStoryContextFeatureEnabled(popupState)) return false;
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
export function resolveStoryContextTokenBudget(popupState: StoryContextPopupState | undefined): number {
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
 * Resolves a project's effective previous-pages span.
 *
 * @param project - Project story-context fields.
 * @returns Clamped page and lines-per-page counts, defaulting to the hard caps.
 */
export function resolveProjectStoryContextSpan(
  project: ProjectStoryContextSource,
): ProjectStoryContextSpan {
  return {
    maxPages: clampStoryContextMaxPages(project.storyContextMaxPages),
    linesPerPage: clampStoryContextLinesPerPage(project.storyContextLinesPerPage),
  };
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
 * @param options - Optional page and line caps (hard-capped at 30 pages and 8 lines per page).
 * @returns Pages oldest-first with 1-based project page numbers.
 */
export async function buildProjectPreviousPages(
  folderId: number,
  currentJobId?: number,
  options: ProjectPreviousPagesOptions = {},
): Promise<StoryContextPageDialogue[]> {
  const maxPages = clampStoryContextMaxPages(options.maxPages);
  const linesPerPage = clampStoryContextLinesPerPage(options.linesPerPage);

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
    const boundedLines = lines.slice(0, linesPerPage);
    if (boundedLines.length === 0) continue;
    const pageNumber = ordered.indexOf(job) + 1;
    pages.push({ page: pageNumber, lines: boundedLines });
  }
  return pages;
}

/**
 * Fits a project's story context into a token budget.
 *
 * Builds the raw payload from the project note and span-bounded previous pages, then applies
 * {@link fitStoryContextToBudget}. The returned token estimate counts the static prompt rules plus
 * the serialized `STORY_CONTEXT_JSON` block.
 *
 * @param source - Project note and span settings.
 * @param previousPages - Candidate previous pages, in any order.
 * @param tokenBudget - Configured story-context token budget (default 8192, clamped 512..65536).
 * @returns The fitted payload, token estimate, previous-page count, budget, and dropped layer.
 */
export function fitProjectStoryContext(
  source: ProjectStoryContextSource,
  previousPages: readonly StoryContextPageDialogue[],
  tokenBudget?: number,
): ResolvedProjectStoryContext {
  const span = resolveProjectStoryContextSpan(source);
  const manualNote = normalizeStoryContextNote(source.storyContext);
  const boundedPages = [...previousPages]
    .sort((a, b) => a.page - b.page)
    .slice(-span.maxPages)
    .map((entry) => ({ page: entry.page, lines: entry.lines.slice(0, span.linesPerPage) }));
  const raw: StoryContextPayload = {
    ...(manualNote ? { manualNote } : {}),
    ...(boundedPages.length > 0 ? { previousPages: boundedPages } : {}),
  };
  const budget = clampStoryContextTokenBudget(tokenBudget);
  const fitted = fitStoryContextToBudget(raw, { tokenBudget: budget });
  return {
    ...(fitted.payload ? { payload: fitted.payload } : {}),
    tokens: estimateStoryContextPromptTokens(fitted.payload),
    previousPageCount: fitted.payload?.previousPages?.length ?? 0,
    budget,
    ...(fitted.dropped ? { dropped: fitted.dropped } : {}),
  };
}

/**
 * Resolves a project's story-context payload from Dexie for one job or preview.
 *
 * Reads the project's previous pages with its configured span, then fits the note and previous
 * pages to the supplied token budget. Engine gating is the caller's responsibility.
 *
 * @param folderId - Studio project folder id.
 * @param source - Project note and span settings.
 * @param options - Optional current job id and token budget.
 * @returns The fitted payload and its token estimate.
 */
export async function resolveProjectStoryContextPreview(
  folderId: number,
  source: ProjectStoryContextSource,
  options: ProjectStoryContextPreviewOptions = {},
): Promise<ResolvedProjectStoryContext> {
  const span = resolveProjectStoryContextSpan(source);
  const previousPages = await buildProjectPreviousPages(folderId, options.currentJobId, span);
  return fitProjectStoryContext(source, previousPages, options.tokenBudget);
}
