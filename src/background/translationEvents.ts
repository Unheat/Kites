import type { TranslationStartedMessage } from '../shared/types';

/**
 * Tells a tab's content script that a non-batch translation job was admitted to the queue.
 *
 * Menu-triggered jobs bypass the content script's request path, so this notification is what
 * lets a mounted translate button spin. Delivery failures are swallowed because the tab may
 * have navigated away or closed before the message arrives.
 *
 * @param tabId - Tab whose content script should show the pending spinner.
 * @param srcUrl - Original image URL that entered the queue.
 * @returns Nothing.
 */
export function notifyTranslationStarted(tabId: number, srcUrl: string): void {
  const message: TranslationStartedMessage = {
    type: 'TRANSLATION_STARTED',
    payload: { originalUrl: srcUrl },
  };
  chrome.tabs.sendMessage(tabId, message).catch(() => {});
}
