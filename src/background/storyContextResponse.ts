/**
 * storyContextResponse.ts
 *
 * Shared tab resolution, popup-state loading, response building, and tab notification helpers
 * for the background story-context handlers.
 */

import { db } from '../db';
import { STORAGE_KEYS } from '../shared/constants';
import { isStoryContextFeatureEnabled, normalizeStoryContextNote } from '../shared/storyContext';
import type { PopupState, StoryContextResponse } from '../shared/types';
import { engineSupportsStoryContext } from '../shared/translationEngines';
import { buildChapterPreviousPages } from './storyContextChapterWindow';
import { buildProjectPreviousPages, resolveProjectStoryContextSpan } from '../shared/projectStoryContext';
import { isStoryContextSessionAvailable, readStoryContextSessionMap } from './storyContextSession';
import { getChapterLikeForTab, resolveChapterScopeKey } from './storyContextScope';

/** Payload accepted by the story-context background message handlers. */
export interface StoryContextMessagePayload {
  /** Active tab id for popup-originated requests. */
  tabId?: number;
  /** Chapter note text for SET_STORY_CONTEXT. */
  note?: string;
  /** Linked Studio project id, or null to unlink. */
  projectId?: number | null;
  /** Optional project title for CREATE_PROJECT_FROM_CHAPTER. */
  title?: string;
  /** Chapter-like flag for STORY_CONTEXT_CHAPTER_ACTIVE. */
  chapterLike?: boolean;
}

/** Resolved tab identity for one message. */
export interface ResolvedTab {
  /** Tab id, when known. */
  tabId?: number;
  /** Top-level tab URL, never an iframe URL. */
  tabUrl?: string;
}

/**
 * Loads the saved popup state, degrading to undefined on storage failure.
 *
 * @returns Saved popup state, or undefined.
 */
export async function loadPopupState(): Promise<PopupState | undefined> {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
    return data?.[STORAGE_KEYS.POPUP_STATE] as PopupState | undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the tab id and top-level URL for a story-context message.
 *
 * Popup messages carry `payload.tabId` and resolve through `chrome.tabs.get`; that explicit id
 * wins even when the popup page itself is hosted in a tab (for example the side panel or a
 * popup opened as a tab), where `sender.tab` would point at the extension page. Content messages
 * carry no `tabId` and use `sender.tab`.
 *
 * @param payload - Message payload.
 * @param sender - Runtime message sender.
 * @returns Resolved tab identity.
 */
export async function resolveTabForMessage(
  payload: StoryContextMessagePayload | undefined,
  sender: any,
): Promise<ResolvedTab> {
  const payloadTabId = typeof payload?.tabId === 'number' && Number.isInteger(payload.tabId)
    ? payload.tabId
    : undefined;
  if (payloadTabId !== undefined) {
    try {
      const tab = await chrome.tabs.get(payloadTabId);
      return { tabId: payloadTabId, tabUrl: tab?.url };
    } catch {
      return { tabId: payloadTabId };
    }
  }
  const senderTab = sender?.tab;
  if (senderTab && typeof senderTab.id === 'number') {
    let tabUrl = typeof senderTab.url === 'string' ? senderTab.url : undefined;
    if (!tabUrl) {
      try {
        tabUrl = (await chrome.tabs.get(senderTab.id))?.url;
      } catch {
        tabUrl = undefined;
      }
    }
    return { tabId: senderTab.id, tabUrl };
  }
  return {};
}

/**
 * Notifies a tab's top frame that its live story context changed.
 *
 * @param tabId - Target tab id.
 * @param scopeKey - Chapter session key that changed.
 */
export function notifyStoryContextUpdated(tabId: number, scopeKey: string): void {
  try {
    Promise.resolve(chrome.tabs.sendMessage(
      tabId,
      {
        type: 'STORY_CONTEXT_UPDATED',
        target: 'content',
        source: 'background',
        request: true,
        payload: { scopeKey },
      },
      { frameId: 0 },
    )).catch(() => undefined);
  } catch {
    // Tab may be gone or have no content script; the update is best-effort.
  }
}

/**
 * Builds the current live story-context response for a tab.
 *
 * @param tabId - Tab id, when known.
 * @param tabUrl - Top-level tab URL.
 * @param popupState - Saved popup state.
 * @returns Story-context response with note, link, and previous-pages counts.
 */
export async function buildStoryContextResponse(
  tabId: number | undefined,
  tabUrl: string | undefined,
  popupState: PopupState | undefined,
): Promise<StoryContextResponse> {
  const supported = isStoryContextSessionAvailable();
  const activeEngineSupportsStoryContext = isStoryContextFeatureEnabled(popupState)
    && engineSupportsStoryContext(
      popupState?.activeEngineId ?? '',
      popupState?.customApis,
    );
  const chapterLike = tabId !== undefined ? getChapterLikeForTab(tabId) ?? false : false;
  const scopeKey = resolveChapterScopeKey(tabUrl, popupState);
  if (!scopeKey) {
    return {
      status: 'success',
      chapterLike,
      supported,
      activeEngineSupportsStoryContext,
      note: '',
      projectId: null,
      previousPagesCount: 0,
      previousLinesCount: 0,
    };
  }

  const sessionMap = await readStoryContextSessionMap();
  const entry = sessionMap[scopeKey];
  let projectId = entry?.projectId;
  let project = projectId !== undefined ? await db.projectFolders.get(projectId) : undefined;
  if (!project) {
    projectId = undefined;
    project = undefined;
  }
  const projectNote = project ? normalizeStoryContextNote(project.storyContext) : undefined;

  let previousPages = project?.id !== undefined
    ? await buildProjectPreviousPages(project.id, undefined, resolveProjectStoryContextSpan(project))
    : [];
  if (previousPages.length === 0) {
    previousPages = await buildChapterPreviousPages(scopeKey);
  }
  const previousLinesCount = previousPages.reduce((sum, page) => sum + page.lines.length, 0);

  return {
    status: 'success',
    scopeKey,
    chapterLike,
    note: entry?.note ?? '',
    projectId: projectId ?? null,
    ...(project ? { projectTitle: project.title, projectNote } : {}),
    previousPagesCount: previousPages.length,
    previousLinesCount,
    supported,
    activeEngineSupportsStoryContext,
    ...(entry?.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
  };
}
