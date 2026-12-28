/**
 * storyContextSessionHandlers.ts
 *
 * Background handlers for reading, editing, clearing, and linking live chapter story-context
 * sessions, plus listing Studio projects and recording chapter-like status.
 */

import { db } from '../db';
import { normalizeStoryContextNote } from '../shared/storyContext';
import type { StoryContextProjectsResponse, StoryContextResponse } from '../shared/types';
import {
  buildStoryContextResponse,
  loadPopupState,
  notifyStoryContextUpdated,
  resolveTabForMessage,
  type StoryContextMessagePayload,
} from './storyContextResponse';
import {
  isStoryContextSessionAvailable,
  mutateStoryContextSession,
} from './storyContextSession';
import { resolveChapterScopeKey, setChapterLikeForTab } from './storyContextScope';

/**
 * Handles GET_STORY_CONTEXT.
 *
 * @param payload - Message payload.
 * @param sender - Runtime message sender.
 * @returns Story-context response.
 */
export async function handleGetStoryContext(
  payload: StoryContextMessagePayload,
  sender: any,
): Promise<StoryContextResponse> {
  const popupState = await loadPopupState();
  const { tabId, tabUrl } = await resolveTabForMessage(payload, sender);
  return buildStoryContextResponse(tabId, tabUrl, popupState);
}

/**
 * Handles SET_STORY_CONTEXT.
 *
 * @param payload - Message payload carrying the note.
 * @param sender - Runtime message sender.
 * @returns Updated story-context response.
 */
export async function handleSetStoryContext(
  payload: StoryContextMessagePayload,
  sender: any,
): Promise<StoryContextResponse> {
  const popupState = await loadPopupState();
  const { tabId, tabUrl } = await resolveTabForMessage(payload, sender);
  const scopeKey = resolveChapterScopeKey(tabUrl, popupState);
  if (!scopeKey) return { status: 'error', error: 'No chapter scope for this page.' };
  if (!isStoryContextSessionAvailable()) {
    return { status: 'error', supported: false, error: 'Live story context is unavailable in this browser.' };
  }
  const note = normalizeStoryContextNote(payload?.note);
  const now = Date.now();
  await mutateStoryContextSession((map) => {
    const existing = map[scopeKey];
    if (!note && !existing?.projectId && !existing?.summary) {
      delete map[scopeKey];
      return { map, result: undefined };
    }
    map[scopeKey] = existing
      ? { ...existing, note, updatedAt: now, source: 'manual' }
      : { note, updatedAt: now, source: 'manual' };
    return { map, result: undefined };
  });
  if (tabId !== undefined) notifyStoryContextUpdated(tabId, scopeKey);
  return buildStoryContextResponse(tabId, tabUrl, popupState);
}

/**
 * Handles CLEAR_STORY_CONTEXT_SESSION.
 *
 * @param payload - Message payload.
 * @param sender - Runtime message sender.
 * @returns Updated story-context response.
 */
export async function handleClearStoryContextSession(
  payload: StoryContextMessagePayload,
  sender: any,
): Promise<StoryContextResponse> {
  const popupState = await loadPopupState();
  const { tabId, tabUrl } = await resolveTabForMessage(payload, sender);
  const scopeKey = resolveChapterScopeKey(tabUrl, popupState);
  if (!scopeKey) return { status: 'error', error: 'No chapter scope for this page.' };
  if (!isStoryContextSessionAvailable()) {
    return { status: 'error', supported: false, error: 'Live story context is unavailable in this browser.' };
  }
  await mutateStoryContextSession((map) => {
    delete map[scopeKey];
    return { map, result: undefined };
  });
  if (tabId !== undefined) notifyStoryContextUpdated(tabId, scopeKey);
  return buildStoryContextResponse(tabId, tabUrl, popupState);
}

/**
 * Handles GET_STORY_CONTEXT_PROJECTS.
 *
 * @returns Studio projects available for explicit chapter linking.
 */
export async function handleGetStoryContextProjects(): Promise<StoryContextProjectsResponse> {
  try {
    const projects = await db.projectFolders.toArray();
    const list = projects
      .filter((project) => project.id !== undefined)
      .sort((a, b) => (b.updatedAt ?? b.timestamp) - (a.updatedAt ?? a.timestamp))
      .map((project) => ({
        id: project.id as number,
        title: project.title,
        hasStoryContext: Boolean(normalizeStoryContextNote(project.storyContext)),
      }));
    return { status: 'success', projects: list };
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Handles SET_CHAPTER_PROJECT.
 *
 * @param payload - Message payload carrying the project id or null.
 * @param sender - Runtime message sender.
 * @returns Updated story-context response.
 */
export async function handleSetChapterProject(
  payload: StoryContextMessagePayload,
  sender: any,
): Promise<StoryContextResponse> {
  const popupState = await loadPopupState();
  const { tabId, tabUrl } = await resolveTabForMessage(payload, sender);
  const scopeKey = resolveChapterScopeKey(tabUrl, popupState);
  if (!scopeKey) return { status: 'error', error: 'No chapter scope for this page.' };
  if (!isStoryContextSessionAvailable()) {
    return { status: 'error', supported: false, error: 'Live story context is unavailable in this browser.' };
  }

  const rawProjectId = payload?.projectId;
  let projectId: number | null = null;
  if (rawProjectId !== null && rawProjectId !== undefined) {
    if (typeof rawProjectId !== 'number' || !Number.isInteger(rawProjectId) || rawProjectId < 1) {
      return { status: 'error', error: 'Project not found.' };
    }
    const project = await db.projectFolders.get(rawProjectId);
    if (!project) return { status: 'error', error: 'Project not found.' };
    projectId = rawProjectId;
  }

  const now = Date.now();
  await mutateStoryContextSession((map) => {
    const existing = map[scopeKey];
    if (projectId === null) {
      if (existing) {
        const next = { ...existing, updatedAt: now };
        delete next.projectId;
        if (!next.note && !next.summary) delete map[scopeKey];
        else map[scopeKey] = next;
      }
      return { map, result: undefined };
    }
    map[scopeKey] = existing
      ? { ...existing, projectId, updatedAt: now }
      : { note: '', updatedAt: now, source: 'manual', projectId };
    return { map, result: undefined };
  });
  if (tabId !== undefined) notifyStoryContextUpdated(tabId, scopeKey);
  return buildStoryContextResponse(tabId, tabUrl, popupState);
}

/**
 * Handles STORY_CONTEXT_CHAPTER_ACTIVE from the top frame.
 *
 * @param payload - Message payload carrying `chapterLike`.
 * @param sender - Runtime message sender.
 * @returns Success or error response.
 */
export function handleChapterActive(
  payload: StoryContextMessagePayload,
  sender: any,
): { status: 'success' | 'error'; error?: string } {
  const tabId = sender?.tab?.id;
  if (typeof tabId !== 'number') return { status: 'error', error: 'No tab for chapter status.' };
  setChapterLikeForTab(tabId, payload?.chapterLike === true);
  return { status: 'success' };
}
