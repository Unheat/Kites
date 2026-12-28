/**
 * storyContextHandlers.ts
 *
 * Background routing for live story-context messages, promote-to-project, and context-menu
 * selection append.
 */

import { isDomainDisabled } from '../shared/siteRules';
import { appendStoryContextNote, isStoryContextFeatureEnabled } from '../shared/storyContext';
import type { CreateProjectFromChapterResponse } from '../shared/types';
import { createProjectFromChapter } from './storyContextPromote';
import {
  loadPopupState,
  notifyStoryContextUpdated,
  resolveTabForMessage,
  type StoryContextMessagePayload,
} from './storyContextResponse';
import {
  handleChapterActive,
  handleClearStoryContextSession,
  handleGetStoryContext,
  handleGetStoryContextProjects,
  handleSetChapterProject,
  handleSetStoryContext,
} from './storyContextSessionHandlers';
import { isStoryContextSessionAvailable, mutateStoryContextSession } from './storyContextSession';
import { resolveChapterScopeKey } from './storyContextScope';

const STORY_CONTEXT_MESSAGE_TYPES = new Set([
  'GET_STORY_CONTEXT',
  'SET_STORY_CONTEXT',
  'GET_STORY_CONTEXT_PROJECTS',
  'SET_CHAPTER_PROJECT',
  'CREATE_PROJECT_FROM_CHAPTER',
  'CLEAR_STORY_CONTEXT_SESSION',
  'STORY_CONTEXT_CHAPTER_ACTIVE',
]);

/**
 * Handles CREATE_PROJECT_FROM_CHAPTER.
 *
 * @param payload - Message payload carrying an optional title.
 * @param sender - Runtime message sender.
 * @returns Promotion response.
 */
async function handleCreateProjectFromChapter(
  payload: StoryContextMessagePayload,
  sender: any,
): Promise<CreateProjectFromChapterResponse> {
  const popupState = await loadPopupState();
  if (!isStoryContextFeatureEnabled(popupState)) {
    return { status: 'error', error: 'Story context is disabled.' };
  }
  const { tabId, tabUrl } = await resolveTabForMessage(payload, sender);
  const scopeKey = resolveChapterScopeKey(tabUrl, popupState);
  if (!scopeKey) return { status: 'error', error: 'No chapter scope for this page.' };
  if (!isStoryContextSessionAvailable()) {
    return { status: 'error', error: 'Live story context is unavailable in this browser.' };
  }
  const response = await createProjectFromChapter(scopeKey, payload?.title);
  if (response.status === 'success' && tabId !== undefined) {
    notifyStoryContextUpdated(tabId, scopeKey);
  }
  return response;
}

/**
 * Appends a context-menu text selection to the chapter note.
 *
 * Respects the extension/domain disabled checks, skips empty selections and exact duplicate
 * lines, never logs the selected text, and notifies the tab when the note changed.
 *
 * @param info - Context-menu click info.
 * @param tab - Tab where the selection was made.
 * @returns True when the stored note changed.
 */
export async function handleAddSelectionToStoryContext(
  info: { selectionText?: string } | undefined,
  tab: { id?: number; url?: string } | undefined,
): Promise<boolean> {
  const selection = typeof info?.selectionText === 'string' ? info.selectionText.trim() : '';
  if (!selection) return false;
  const popupState = await loadPopupState();
  if (!isStoryContextFeatureEnabled(popupState)) return false;
  if (popupState && (popupState.isExtensionEnabled === false || isDomainDisabled(tab?.url || '', popupState.disabledDomains))) {
    console.log('[Background] Context menu ignored: Kites extension is disabled on this domain.');
    return false;
  }
  const scopeKey = resolveChapterScopeKey(tab?.url, popupState);
  if (!scopeKey) return false;
  if (!isStoryContextSessionAvailable()) return false;

  const now = Date.now();
  const changed = await mutateStoryContextSession((map) => {
    const existing = map[scopeKey];
    const currentNote = existing?.note ?? '';
    const nextNote = appendStoryContextNote(currentNote, selection);
    if (existing && nextNote === currentNote) return { map, result: false };
    map[scopeKey] = existing
      ? { ...existing, note: nextNote, updatedAt: now, source: 'manual' }
      : { note: nextNote, updatedAt: now, source: 'manual' };
    return { map, result: true };
  });
  if (changed && typeof tab?.id === 'number') notifyStoryContextUpdated(tab.id, scopeKey);
  return changed;
}

/**
 * Routes story-context runtime messages to their background handlers.
 *
 * Returns false for any message that is not an addressed story-context request so the main
 * background listener can continue routing it.
 *
 * @param message - Runtime message.
 * @param sender - Runtime message sender.
 * @param sendResponse - Response callback.
 * @returns True when the message was handled (response will be sent asynchronously).
 */
export function handleStoryContextMessage(
  message: any,
  sender: any,
  sendResponse: (response: any) => void,
): boolean {
  if (!message || typeof message !== 'object') return false;
  if (message.target !== 'background' || message.request !== true) return false;
  if (!STORY_CONTEXT_MESSAGE_TYPES.has(message.type)) return false;
  if (message.source !== 'popup' && message.source !== 'content') {
    sendResponse({ status: 'error', error: 'Unsupported story-context message source.' });
    return true;
  }
  if (message.source === 'content' && typeof sender?.frameId === 'number' && sender.frameId !== 0) {
    sendResponse({ status: 'error', error: 'Story context is only available in the top frame.' });
    return true;
  }

  const payload = (message.payload ?? {}) as StoryContextMessagePayload;
  void (async () => {
    try {
      const popupState = await loadPopupState();
      if (!isStoryContextFeatureEnabled(popupState)) {
        sendResponse({ status: 'error', error: 'Story context is disabled.' });
        return;
      }
      let response: unknown;
      switch (message.type) {
        case 'GET_STORY_CONTEXT':
          response = await handleGetStoryContext(payload, sender);
          break;
        case 'SET_STORY_CONTEXT':
          response = await handleSetStoryContext(payload, sender);
          break;
        case 'CLEAR_STORY_CONTEXT_SESSION':
          response = await handleClearStoryContextSession(payload, sender);
          break;
        case 'GET_STORY_CONTEXT_PROJECTS':
          response = await handleGetStoryContextProjects();
          break;
        case 'SET_CHAPTER_PROJECT':
          response = await handleSetChapterProject(payload, sender);
          break;
        case 'CREATE_PROJECT_FROM_CHAPTER':
          response = await handleCreateProjectFromChapter(payload, sender);
          break;
        case 'STORY_CONTEXT_CHAPTER_ACTIVE':
          response = handleChapterActive(payload, sender);
          break;
        default:
          response = { status: 'error', error: 'Unknown story-context message.' };
      }
      sendResponse(response);
    } catch (error) {
      sendResponse({ status: 'error', error: error instanceof Error ? error.message : String(error) });
    }
  })();
  return true;
}
