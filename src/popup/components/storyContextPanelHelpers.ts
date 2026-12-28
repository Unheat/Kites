/**
 * storyContextPanelHelpers.ts
 *
 * Messaging and label helpers for the popup Settings story-context panel.
 */
import type { CustomApiConfig } from '../../shared/types';
import { resolveTranslationEngineKind, type TranslationEngineKindId } from '../../shared/translationEngines';
import { t as defaultTranslate, type TranslateFn } from '../../shared/i18n';

/** Resolved story-context delivery status for the active translation engine. */
export type StoryContextEngineStatus =
  | { kind: 'sent'; apiId: string; apiLabel: string }
  | { kind: 'api-off'; apiId: string; apiLabel: string }
  | {
      kind: 'unsupported';
      engineId: string;
      engineLabel: string;
      optedInApi?: { id: string; label: string };
    };

/**
 * Formats a saved Custom API's display label.
 *
 * @param api - Saved Custom API configuration.
 * @returns `provider/modelName` label matching the engine picker.
 */
export function formatCustomApiLabel(api: Pick<CustomApiConfig, 'provider' | 'modelName'>): string {
  return `${api.provider}/${api.modelName}`;
}

/**
 * Resolves the display label for a non-Custom-API engine.
 *
 * @param engineId - Active translation engine id.
 * @param kind - Canonical engine kind, when recognized.
 * @param t - Translator function.
 * @returns Translated catalog label for hosted engines, the model id for WebLLM, or the id/unknown fallback.
 */
function formatEngineLabel(
  engineId: string,
  kind: TranslationEngineKindId | undefined,
  t: TranslateFn,
): string {
  if (kind === 'gg-translate' || kind === 'cloudflare-translate') {
    return t(`catalog.engines.${kind}`);
  }
  return engineId || t('popup.storyContext.unknownEngine');
}

/**
 * Resolves the active engine's story-context delivery status for the popup panel.
 *
 * Custom APIs are supported only when their saved `storyContextEnabled` flag is true. Built-in
 * engines (WebLLM, Google Translate, Cloud Shared Pool) are never supported and report their
 * display label; an opted-in Custom API is offered as a one-click switch target.
 *
 * @param activeEngineId - Active translation engine id.
 * @param customApis - Saved Custom API configurations.
 * @param t - Translator function; defaults to the shared i18n helper.
 * @returns Discriminated status describing whether story context reaches the active engine.
 */
export function resolveStoryContextEngineStatus(
  activeEngineId: string,
  customApis: readonly CustomApiConfig[] | undefined,
  t: TranslateFn = defaultTranslate,
): StoryContextEngineStatus {
  const apis = customApis ?? [];
  const activeApi = apis.find((api) => api.id === activeEngineId);
  if (activeApi) {
    const apiLabel = formatCustomApiLabel(activeApi);
    return activeApi.storyContextEnabled === true
      ? { kind: 'sent', apiId: activeApi.id, apiLabel }
      : { kind: 'api-off', apiId: activeApi.id, apiLabel };
  }
  const kind = resolveTranslationEngineKind(activeEngineId, apis);
  const optedInApi = apis.find((api) => api.storyContextEnabled === true);
  return {
    kind: 'unsupported',
    engineId: activeEngineId,
    engineLabel: formatEngineLabel(activeEngineId, kind, t),
    ...(optedInApi
      ? { optedInApi: { id: optedInApi.id, label: formatCustomApiLabel(optedInApi) } }
      : {}),
  };
}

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
