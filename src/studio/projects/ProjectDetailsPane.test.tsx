// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { db } from '../../db';
import { ProjectDetailsPane } from './ProjectDetailsPane';
import { MAX_STORY_CONTEXT_CHARS } from '../../shared/storyContext';
import { notifyProjectLibraryChanged } from '../../shared/libraryRevision';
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
 * Writes through the native value setter so React's controlled-select tracker emits the change.
 *
 * @param element - The controlled select to update.
 * @param value - The next option value.
 */
function selectValue(element: HTMLSelectElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Waits for pending effects and IndexedDB reads to settle inside act().
 *
 * @returns Resolves after a short timer tick.
 */
async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

/**
 * Polls the rendered pane until the expected text appears.
 *
 * @param container - Rendered pane container.
 * @param text - Text to wait for.
 * @param timeoutMs - Maximum wait in milliseconds.
 * @returns Resolves once the text is present.
 */
async function waitForText(container: HTMLElement, text: string, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (container.textContent?.includes(text)) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`Timed out waiting for "${text}"`);
}

/**
 * Reads the resolved story-context token estimate from the Story context header.
 *
 * @param container - Rendered pane container.
 * @returns The displayed token estimate.
 */
function getResolvedTokenCount(container: HTMLElement): number {
  const match = container.textContent?.match(/~(\d+) tokens/);
  if (!match) throw new Error('Resolved token estimate not found');
  return Number(match[1]);
}

/**
 * Adds a completed project job with one image and translated text blocks.
 *
 * @param folderId - Owning project id.
 * @param projectOrder - Page order inside the project.
 * @param lines - Translated dialogue lines to persist.
 * @returns The created job id.
 */
async function addProjectJob(folderId: number, projectOrder: number, lines: string[]): Promise<number> {
  const jobId = (await db.translationJobs.add({
    timestamp: NOW + projectOrder,
    completedAt: NOW + projectOrder,
    status: 'completed',
    folderId,
    projectOrder,
  }))!;
  const imageId = (await db.images.add({
    jobId,
    rawImageBlob: new Blob(['raw']),
  }))!;
  for (const line of lines) {
    await db.textBlocks.add({
      imageId,
      originalText: 'source',
      translatedText: line,
      posX: 0,
      posY: 0,
      width: 10,
      height: 10,
      fontSize: 12,
      fontFamily: 'sans-serif',
      color: '#000000',
    });
  }
  return jobId;
}

/**
 * Clears every Kites table so each test starts in isolation.
 *
 * @returns Resolves after all table records are removed.
 */
async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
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
        storyContextFeatureEnabled: true,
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
    });
    await waitForText(container, 'Saved');

    const saved = await db.projectFolders.get(projectId);
    expect(saved?.storyContext).toBe('Hero is a knight.\nVillain is a duke.');
    expect(saved?.storyContextUpdatedAt).toBeTypeOf('number');
    expect(container.textContent).toContain('Saved');
  });

  it('renders and saves the context span', async () => {
    const projectId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
      storyContextMaxPages: 5,
      storyContextLinesPerPage: 3,
    }))!;
    const project = (await db.projectFolders.get(projectId))!;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: vi.fn((_message: any, callback: (response: unknown) => void) => {
          callback({ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, customApis: [] });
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
    await flush();

    const maxPages = container.querySelector('select[aria-label="Previous pages"]') as HTMLSelectElement;
    const linesPerPage = container.querySelector('select[aria-label="Lines per page"]') as HTMLSelectElement;
    expect(maxPages.value).toBe('5');
    expect(linesPerPage.value).toBe('3');

    await act(async () => {
      selectValue(maxPages, '2');
      selectValue(linesPerPage, '1');
    });

    const saveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Save story context',
    ) as HTMLButtonElement;
    await act(async () => {
      saveButton.click();
    });
    await waitForText(container, 'Saved');

    const saved = await db.projectFolders.get(projectId);
    expect(saved?.storyContext).toBe('Hero is a knight.');
    expect(saved?.storyContextMaxPages).toBe(2);
    expect(saved?.storyContextLinesPerPage).toBe(1);
    expect(container.textContent).toContain('Saved');
  });

  it('shows the resolved token estimate including previous pages and updates with span and note', async () => {
    const projectId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
    }))!;
    for (let order = 0; order < 3; order += 1) {
      await addProjectJob(projectId, order, [`Page ${order + 1} line one.`, `Page ${order + 1} line two.`]);
    }
    const project = (await db.projectFolders.get(projectId))!;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: vi.fn((_message: any, callback: (response: unknown) => void) => {
          callback({ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, customApis: [] });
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
    await waitForText(container, '3 previous pages included');
    const threePageTokens = getResolvedTokenCount(container);
    expect(threePageTokens).toBeGreaterThan(0);

    const maxPages = container.querySelector('select[aria-label="Previous pages"]') as HTMLSelectElement;
    await act(async () => {
      selectValue(maxPages, '1');
    });
    await waitForText(container, '1 previous page included');
    const onePageTokens = getResolvedTokenCount(container);
    expect(onePageTokens).toBeLessThan(threePageTokens);

    const note = container.querySelector('textarea[aria-label="Story so far"]') as HTMLTextAreaElement;
    await act(async () => {
      typeInto(note, 'Hero is a knight and the villain is a duke from the northern kingdom.');
    });
    expect(getResolvedTokenCount(container)).toBeGreaterThan(onePageTokens);
  });

  it('reloads previous pages and the resolved estimate after a library revision bump', async () => {
    const projectId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
    }))!;
    const project = (await db.projectFolders.get(projectId))!;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: vi.fn((_message: any, callback: (response: unknown) => void) => {
          callback({ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, customApis: [] });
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
    await waitForText(container, '0 previous pages included');
    const beforeTokens = getResolvedTokenCount(container);

    await addProjectJob(projectId, 0, ['Earlier dialogue line.']);
    await act(async () => {
      notifyProjectLibraryChanged();
    });
    await waitForText(container, '1 previous page included');

    expect(getResolvedTokenCount(container)).toBeGreaterThan(beforeTokens);
  });

  it('shows a trimmed-to-fit hint when the configured budget trims the payload', async () => {
    const projectId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'word '.repeat(600).trim(),
    }))!;
    await addProjectJob(projectId, 0, ['Earlier dialogue line.']);
    const project = (await db.projectFolders.get(projectId))!;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: vi.fn((_message: any, callback: (response: unknown) => void) => {
          callback({
            ...DEFAULT_POPUP_STATE,
            storyContextFeatureEnabled: true,
            activeEngineId: 'api-1',
            customApis: [
              {
                id: 'api-1',
                provider: 'openai',
                modelName: 'gpt-4o',
                apiKey: 'key',
                storyContextEnabled: true,
                storyContextTokenBudget: 512,
              },
            ],
          });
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
    await waitForText(container, 'budget 512 tokens');
    expect(container.textContent).toContain('trimmed to fit budget');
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
          callback({ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, customApis: [] });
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

  it('does not render a tone/style directive editor', async () => {
    const projectId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
    }))!;
    const project = (await db.projectFolders.get(projectId))!;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: vi.fn((_message: any, callback: (response: unknown) => void) => {
          callback({ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, customApis: [] });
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
    await flush();

    expect(container.querySelector('textarea[aria-label="Tone / style directive"]')).toBeNull();
    expect(container.textContent).not.toContain('Tone / style directive');
  });

  it('keeps the Saved confirmation when the dashboard refreshes the project prop after save', async () => {
    const projectId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Old note.',
    }))!;
    const project = (await db.projectFolders.get(projectId))!;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: vi.fn((_message: any, callback: (response: unknown) => void) => {
          callback({ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, customApis: [] });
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
    await flush();

    const textarea = container.querySelector('textarea[aria-label="Story so far"]') as HTMLTextAreaElement;
    await act(async () => {
      typeInto(textarea, 'Hero is a knight.');
    });
    const saveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Save story context',
    ) as HTMLButtonElement;
    await act(async () => {
      saveButton.click();
    });
    await waitForText(container, 'Saved');

    const refreshedProject = (await db.projectFolders.get(projectId))!;
    expect(refreshedProject.storyContext).toBe('Hero is a knight.');
    await act(async () => {
      root!.render(
        <ProjectDetailsPane
          project={refreshedProject}
          onOpenStudio={vi.fn()}
          onAddFromLibrary={vi.fn()}
          onBatchExport={vi.fn()}
        />,
      );
    });
    await flush();

    expect(container.textContent).toContain('Saved');
    expect(container.textContent).not.toContain('Save story context');
  });

  it('clears the Saved confirmation when another writer changes the project story context', async () => {
    const projectId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Old note.',
    }))!;
    const project = (await db.projectFolders.get(projectId))!;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: vi.fn((_message: any, callback: (response: unknown) => void) => {
          callback({ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, customApis: [] });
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
    await flush();

    const textarea = container.querySelector('textarea[aria-label="Story so far"]') as HTMLTextAreaElement;
    await act(async () => {
      typeInto(textarea, 'Hero is a knight.');
    });
    const saveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Save story context',
    ) as HTMLButtonElement;
    await act(async () => {
      saveButton.click();
    });
    await waitForText(container, 'Saved');

    await act(async () => {
      root!.render(
        <ProjectDetailsPane
          project={{ ...project, storyContext: 'Villain is a duke.' }}
          onOpenStudio={vi.fn()}
          onAddFromLibrary={vi.fn()}
          onBatchExport={vi.fn()}
        />,
      );
    });
    await flush();

    const refreshedTextarea = container.querySelector('textarea[aria-label="Story so far"]') as HTMLTextAreaElement;
    expect(refreshedTextarea.value).toBe('Villain is a duke.');
    expect(container.textContent).not.toContain('Saved');
  });

  it('hides the Story context section when the feature toggle is off', async () => {
    const projectId = (await db.projectFolders.add({
      title: 'Chapter 1',
      timestamp: NOW,
      isFavorite: false,
      storyContext: 'Hero is a knight.',
    }))!;
    const project = (await db.projectFolders.get(projectId))!;
    (globalThis as any).chrome = {
      runtime: {
        sendMessage: vi.fn((_message: any, callback: (response: unknown) => void) => {
          callback({ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: false, customApis: [] });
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
    await flush();

    expect(container.textContent).not.toContain('Story context');
    expect(container.querySelector('textarea[aria-label="Story so far"]')).toBeNull();
  });
});
