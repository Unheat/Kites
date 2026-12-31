// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { db, type ProjectFolder } from '../../db';
import { DEFAULT_POPUP_STATE, type PopupState } from '../../shared/types';
import { MAX_STORY_CONTEXT_CHARS } from '../../shared/storyContext';

const thumbnailMock = vi.hoisted(() =>
  vi.fn(async (jobId: number, _size?: number): Promise<string | null> => `blob:cover-${jobId}`)
);
vi.mock('../canvas/thumbnailRenderer', () => ({
  getTranslatedPageThumbnailUrl: thumbnailMock,
}));

const storeMock = vi.hoisted(() => ({ updateProjectStoryContext: vi.fn() }));
vi.mock('../state/projectStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../state/projectStore')>();
  return {
    ...actual,
    updateProjectStoryContext: (...args: Parameters<typeof actual.updateProjectStoryContext>) =>
      storeMock.updateProjectStoryContext(...args),
  };
});

import { ProjectDetailsPane } from './ProjectDetailsPane';

const NOW = 1729800000000;

let container: HTMLDivElement;
let root: Root;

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
 * Polls the rendered pane until the predicate holds.
 *
 * @param predicate - Condition to wait for.
 * @param timeoutMs - Maximum wait in milliseconds.
 * @returns Resolves once the condition is true.
 */
async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error('Timed out waiting for pane state');
}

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
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

/**
 * Seeds a project row with optional cover and story-context fields.
 *
 * @param title - Project title.
 * @param overrides - Optional fields such as coverJobId or storyContext.
 * @returns The stored ProjectFolder row.
 */
async function seedProject(title: string, overrides: Partial<ProjectFolder> = {}): Promise<ProjectFolder> {
  const id = (await db.projectFolders.add({
    title,
    timestamp: NOW,
    isFavorite: false,
    ...overrides,
  }))!;
  return (await db.projectFolders.get(id))!;
}

/**
 * Seeds a project member job so cover fallback can find it.
 *
 * @param folderId - Owning project id.
 * @param projectOrder - Page order inside the project.
 * @returns The created job id.
 */
async function seedMember(folderId: number, projectOrder: number): Promise<number> {
  return (await db.translationJobs.add({
    timestamp: NOW + projectOrder,
    status: 'completed',
    folderId,
    projectOrder,
  }))!;
}

/**
 * Renders the details pane for one project.
 *
 * @param project - Project row to display.
 * @returns Resolves after the render commits.
 */
async function renderPane(project: ProjectFolder): Promise<void> {
  await act(async () => {
    root.render(
      <ProjectDetailsPane
        project={project}
        onOpenStudio={vi.fn()}
        onAddFromLibrary={vi.fn()}
        onBatchExport={vi.fn()}
      />
    );
  });
}

/**
 * Reads the rendered cover image URL, if any.
 *
 * @returns Cover image src or null when the placeholder is shown.
 */
function coverSrc(): string | null {
  return container.querySelector('img[alt="Cover"]')?.getAttribute('src') ?? null;
}

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  await clearDatabase();
  thumbnailMock.mockClear();
  thumbnailMock.mockImplementation(async (jobId: number) => `blob:cover-${jobId}`);
  storeMock.updateProjectStoryContext.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  delete (globalThis as any).chrome;
  await clearDatabase();
});

describe('ProjectDetailsPane cover loading', () => {
  it('clears the previous cover when switching to a project with no pages', async () => {
    const alpha = await seedProject('Alpha');
    const jobId = await seedMember(alpha.id!, 0);
    alpha.coverJobId = jobId;
    await db.projectFolders.update(alpha.id!, { coverJobId: jobId });
    const beta = await seedProject('Beta');

    await renderPane(alpha);
    await waitFor(() => coverSrc() === `blob:cover-${jobId}`);

    await renderPane(beta);
    await waitFor(() => container.textContent?.includes('0 pages') === true);
    await flush();

    expect(coverSrc()).toBeNull();
    expect(container.textContent).toContain('No cover page');
  });

  it('ignores a coverJobId that belongs to another project and uses a member page', async () => {
    const alpha = await seedProject('Alpha');
    const foreignJob = await seedMember(alpha.id!, 0);
    const beta = await seedProject('Beta');
    const memberJob = await seedMember(beta.id!, 0);
    await db.projectFolders.update(beta.id!, { coverJobId: foreignJob });

    await renderPane((await db.projectFolders.get(beta.id!))!);
    await waitFor(() => coverSrc() === `blob:cover-${memberJob}`);

    expect(thumbnailMock).not.toHaveBeenCalledWith(foreignJob, expect.anything());
  });

  it('shows no cover when the pinned cover job is no longer a member and the project is empty', async () => {
    const alpha = await seedProject('Alpha');
    const movedJob = await seedMember(alpha.id!, 0);
    const beta = await seedProject('Beta', { coverJobId: movedJob });

    await renderPane(beta);
    await waitFor(() => container.textContent?.includes('0 pages') === true);
    await flush();

    expect(coverSrc()).toBeNull();
    expect(container.textContent).toContain('No cover page');
    expect(thumbnailMock).not.toHaveBeenCalled();
  });
});

describe('ProjectDetailsPane story context save failure', () => {
  it('shows an alert and re-enables Save when the story context write fails', async () => {
    const project = await seedProject('Chapter 1', { storyContext: 'Old note.' });
    const sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      const state: Partial<PopupState> = {
        ...DEFAULT_POPUP_STATE,
        storyContextFeatureEnabled: true,
      };
      callback(state);
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };
    storeMock.updateProjectStoryContext.mockRejectedValueOnce(new Error('quota exceeded'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await renderPane(project);
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Story so far"]')!;
    expect(textarea.value).toBe('Old note.');

    await act(async () => {
      typeInto(textarea, 'Hero is a knight.');
    });
    expect(container.textContent).toContain(`17/${MAX_STORY_CONTEXT_CHARS}`);

    const saveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Save story context'
    )!;
    await act(async () => {
      saveButton.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('quota exceeded');
    expect(container.textContent).not.toContain('Saved');
    const retryButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Save story context'
    )!;
    expect(retryButton.disabled).toBe(false);
    expect(consoleError).toHaveBeenCalledWith(
      '[ProjectDetailsPane] Failed saving story context:',
      expect.any(Error)
    );
    consoleError.mockRestore();
  });
});
