/**
 * storyContextPanelHelpers.ts
 *
 * Messaging and label helpers for the popup Home tab story-context panel.
 */
import { t as defaultTranslate, type TranslateFn } from '../../shared/i18n';

/** Addressed popup story-context message. */
export interface StoryContextPanelMessage {
  /** Message discriminator. */
  type:
    | 'GET_STORY_CONTEXT'
    | 'SET_STORY_CONTEXT'
    | 'CLEAR_STORY_CONTEXT_SESSION'
    | 'GET_STORY_CONTEXT_PROJECTS'
    | 'SET_CHAPTER_PROJECT'
    | 'CREATE_PROJECT_FROM_CHAPTER';
  /** Background route target. */
  target: 'background';
  /** Message source. */
  source: 'popup';
  /** Request flag required by the background route guard. */
  request: true;
  /** Optional payload. */
  payload?: Record<string, unknown>;
}

/**
 * Sends one addressed popup story-context message and resolves its response.
 *
 * @param message - Addressed popup message.
 * @returns Response, or null when the runtime reports an error or throws.
 */
export function sendStoryContextPanelMessage<T>(message: StoryContextPanelMessage): Promise<T | null> {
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
 * Formats a human-readable chapter scope label from a session key or URL.
 *
 * @param scopeKey - Live chapter session key, when known.
 * @param chapterLike - Whether the page was reported as chapter-like.
 * @param fallbackUrl - Active tab URL used when no key is available.
 * @param t - Translator function; defaults to the shared i18n helper.
 * @returns `hostname + path`, or the translated "Not a chapter page" label.
 */
export function formatStoryContextScopeLabel(
  scopeKey: string | undefined,
  chapterLike: boolean | undefined,
  fallbackUrl?: string,
  t: TranslateFn = defaultTranslate,
): string {
  const notChapterPage = () => t('popup.storyContext.notChapterPage');
  if (chapterLike === false) return notChapterPage();
  let scopeId: string | undefined;
  if (scopeKey && scopeKey.startsWith('chapter:')) {
    const encoded = scopeKey.slice('chapter:'.length).split('::')[0];
    try {
      scopeId = decodeURIComponent(encoded);
    } catch {
      scopeId = undefined;
    }
  }
  const target = scopeId ?? fallbackUrl;
  if (!target) return notChapterPage();
  try {
    const url = new URL(target);
    const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
    return `${url.hostname}${path}` || notChapterPage();
  } catch {
    return notChapterPage();
  }
}
