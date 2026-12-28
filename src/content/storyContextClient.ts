/**
 * storyContextClient.ts
 *
 * Content-script client for live chapter story-context messages. Keeps all story-context
 * messaging out of the content entry point.
 */

import type {
  CreateProjectFromChapterResponse,
  StoryContextResponse,
} from '../shared/types';

/** Addressed story-context message sent from the content script to background. */
export interface StoryContextClientMessage {
  /** Message discriminator. */
  type:
    | 'GET_STORY_CONTEXT'
    | 'SET_STORY_CONTEXT'
    | 'CREATE_PROJECT_FROM_CHAPTER'
    | 'STORY_CONTEXT_CHAPTER_ACTIVE';
  /** Background route target. */
  target: 'background';
  /** Message source. */
  source: 'content';
  /** Request flag required by the background route guard. */
  request: true;
  /** Optional payload. */
  payload?: Record<string, unknown>;
}

/**
 * Sends one addressed story-context request and resolves its response.
 *
 * @param message - Addressed content message.
 * @returns Response, or null when the runtime reports an error or throws.
 */
export function sendStoryContextMessage<T>(message: StoryContextClientMessage): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response: T) => {
        if (chrome.runtime?.lastError) {
          resolve(null);
          return;
        }
        resolve(response ?? null);
      });
    } catch {
      resolve(null);
    }
  });
}

/**
 * Fetches the live chapter story-context state for the current tab.
 *
 * @returns Story-context response, or null on failure.
 */
export function fetchStoryContext(): Promise<StoryContextResponse | null> {
  return sendStoryContextMessage<StoryContextResponse>({
    type: 'GET_STORY_CONTEXT',
    target: 'background',
    source: 'content',
    request: true,
  });
}

/**
 * Saves the chapter note for the current tab.
 *
 * @param note - Chapter note text.
 * @returns Updated story-context response, or null on failure.
 */
export function saveStoryContext(note: string): Promise<StoryContextResponse | null> {
  return sendStoryContextMessage<StoryContextResponse>({
    type: 'SET_STORY_CONTEXT',
    target: 'background',
    source: 'content',
    request: true,
    payload: { note },
  });
}

/**
 * Promotes the current live chapter session into a Studio project.
 *
 * @param title - Optional project title (usually `document.title`).
 * @returns Promotion response, or null on failure.
 */
export function createProjectFromChapter(title?: string): Promise<CreateProjectFromChapterResponse | null> {
  return sendStoryContextMessage<CreateProjectFromChapterResponse>({
    type: 'CREATE_PROJECT_FROM_CHAPTER',
    target: 'background',
    source: 'content',
    request: true,
    payload: title ? { title } : {},
  });
}

/**
 * Reports whether the top-frame page looks like a chapter reader.
 *
 * @param chapterLike - Chapter-like flag.
 */
export function reportChapterLike(chapterLike: boolean): void {
  try {
    Promise.resolve(chrome.runtime.sendMessage({
      type: 'STORY_CONTEXT_CHAPTER_ACTIVE',
      target: 'background',
      source: 'content',
      request: true,
      payload: { chapterLike },
    })).catch(() => undefined);
  } catch {
    // Extension context may be invalidated while the page is open.
  }
}

/**
 * Subscribes to background `STORY_CONTEXT_UPDATED` notifications.
 *
 * @param listener - Called with the changed scope key when present.
 * @returns Unsubscribe function.
 */
export function subscribeStoryContextUpdated(listener: (scopeKey?: string) => void): () => void {
  const onMessage = (message: any): void => {
    if (!message || typeof message !== 'object') return;
    if (message.type !== 'STORY_CONTEXT_UPDATED') return;
    if (message.target !== 'content' || message.source !== 'background' || message.request !== true) return;
    const scopeKey = typeof message.payload?.scopeKey === 'string' ? message.payload.scopeKey : undefined;
    listener(scopeKey);
  };
  try {
    chrome.runtime.onMessage.addListener(onMessage);
    return () => {
      try {
        chrome.runtime.onMessage.removeListener(onMessage);
      } catch {
        // Listener removal is best-effort during teardown.
      }
    };
  } catch {
    return () => undefined;
  }
}
