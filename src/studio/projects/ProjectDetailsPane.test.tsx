// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { db } from '../../db';
import { ProjectDetailsPane } from './ProjectDetailsPane';
import { MAX_STORY_CONTEXT_CHARS } from '../../shared/storyContext';
import type { PopupState } from '../../shared/types';
import { DEFAULT_POPUP_STATE } from '../../shared/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = 1729800000000;

/**
 * Writes through the native value setter so React's controlled-input tracker emits the change.
 *
 * @param element - The controlled textarea to update.
 * @param value - The next value.
 */
function typeInto(element: HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Clears every Kites table so each test starts in isolation.
 *
 * @returns Resolves after all table records are removed.
 */
async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.translationJobs, db.projectFolders, db.images, db.textBlocks, db.fonts, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

describe('ProjectDetailsPane story context', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(async () => {
    await clearDatabase();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = undefined;
    }
    container.remove();
    delete (globalThis as any).chrome;
    await clearDatabase();
  });

  it('saves the Story so far note to the project row and shows opted-in API names', async () => {
    const projectId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Old note.',
    }))!;
    const project = (await db.projectFolders.get(projectId))!;
    const sendMessage = vi.fn((message: any, callback: (response: unknown) => void) => {
      expect(message).toEqual({
        type: 'GET_POPUP_STATE',
        target: 'background',
        source: 'studio',
        request: true,
      });
      const state: Partial<PopupState> = {
        ...DEFAULT_POPUP_STATE,
        customApis: [
          { id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true },
          { id: 'api-2', provider: 'openai', modelName: 'gpt-4o-mini', apiKey: 'key' },
        ],
      };
      callback(state);
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <ProjectDetailsPane
          project={project}
          onOpenStudio={vi.fn()}
          onAddFromLibrary={vi.fn()}
          onBatchExport={vi.fn()}
        />,
      );
    });

    const textarea = container.querySelector('textarea[aria-label="Story so far"]') as HTMLTextAreaElement;
    expect(textarea.value).toBe('Old note.');
    expect(container.textContent).toContain('Story context will be sent to: gpt-4o.');

    await act(async () => {
      typeInto(textarea, '  Hero is a knight.\nVillain is a duke.  ');
    });
    expect(container.textContent).toContain(`${'  Hero is a knight.\nVillain is a duke.  '.length}/${MAX_STORY_CONTEXT_CHARS}`);

    const saveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Save story context',
    ) as HTMLButtonElement;
    await act(async () => {
      saveButton.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const saved = await db.projectFolders.get(projectId);
    expect(saved?.storyContext).toBe('Hero is a knight.\nVillain is a duke.');
    expect(saved?.storyContextUpdatedAt).toBeTypeOf('number');
    expect(container.textContent).toContain('Saved');
  });

  it('shows the disabled hint when no Custom API has story context enabled', async () => {
    const projectId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
    }))!;
    const project = (await db.projectFolders.get(projectId))!;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: vi.fn((_message: any, callback: (response: unknown) => void) => {
          callback({ ...DEFAULT_POPUP_STATE, customApis: [] });
        }),
      },
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <ProjectDetailsPane
          project={project}
          onOpenStudio={vi.fn()}
          onAddFromLibrary={vi.fn()}
          onBatchExport={vi.fn()}
        />,
      );
    });

    expect(container.textContent).toContain('No Custom API has story context enabled yet');
    const textarea = container.querySelector('textarea[aria-label="Story so far"]') as HTMLTextAreaElement;
    expect(textarea.value).toBe('');
  });
});
