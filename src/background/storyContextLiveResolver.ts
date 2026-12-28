/**
 * storyContextLiveResolver.ts
 *
 * Resolves story context for live chapter jobs: the chapter session note, an explicitly linked
 * Studio project note/directive/span/window, and the chapter previous-pages window.
 */

import { db, type ProjectFolder } from '../db';
import type { PopupState } from '../shared/types';
import {
  fitProjectStoryContext,
  buildProjectPreviousPages,
  resolveProjectStoryContextSpan,
  resolveStoryContextTokenBudget,
} from '../shared/projectStoryContext';
import { normalizeStoryContextNote, type StoryContextPayload } from '../shared/storyContext';
import { buildChapterPreviousPages } from './storyContextChapterWindow';
import { readStoryContextSessionMap } from './storyContextSession';

/** Minimal live job fields needed to resolve chapter story context. */
export interface LiveStoryContextJobRef {
  /** Job being translated; excluded from its own previous-pages window. */
  id?: number;
  /** Live chapter session key captured at queue time. */
  chapterScopeKey?: string;
}

/**
 * Resolves story context for a live chapter job.
 *
 * A linked Studio project contributes its note first, then the chapter note, plus its directive and
 * span; its previous-pages window is preferred, falling back to the chapter window when the
 * project has no completed pages. Without a link, only the chapter note and chapter window apply.
 *
 * @param job - Job reference carrying a live chapter scope key.
 * @param popupState - Saved popup state used for budget selection.
 * @returns Fitted, frozen story-context payload, or undefined.
 */
export async function resolveLiveChapterStoryContext(
  job: LiveStoryContextJobRef,
  popupState: PopupState | undefined,
): Promise<StoryContextPayload | undefined> {
  const scopeKey = job.chapterScopeKey;
  if (!scopeKey) return undefined;
  const sessionMap = await readStoryContextSessionMap();
  const entry = sessionMap[scopeKey];

  let project: ProjectFolder | undefined;
  if (entry?.projectId !== undefined) {
    project = await db.projectFolders.get(entry.projectId);
  }

  const chapterNote = normalizeStoryContextNote(entry?.note);
  const projectNote = project ? normalizeStoryContextNote(project.storyContext) : '';
  const manualNote = normalizeStoryContextNote([projectNote, chapterNote].filter(Boolean).join('\n\n'));

  let previousPages = project?.id !== undefined
    ? await buildProjectPreviousPages(project.id, job.id, resolveProjectStoryContextSpan(project))
    : [];
  if (previousPages.length === 0) {
    previousPages = await buildChapterPreviousPages(scopeKey, job.id);
  }
  if (!manualNote && !project?.storyContextDirective && previousPages.length === 0) return undefined;

  const fitted = fitProjectStoryContext(
    {
      storyContext: manualNote,
      ...(project
        ? {
            storyContextDirective: project.storyContextDirective,
            storyContextMaxPages: project.storyContextMaxPages,
            storyContextLinesPerPage: project.storyContextLinesPerPage,
          }
        : {}),
    },
    previousPages,
    resolveStoryContextTokenBudget(popupState),
  );
  return fitted.payload;
}
