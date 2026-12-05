import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db } from '../../db';
import {
  addJobsToProject,
  createProject,
  deleteProject,
  removeJobsFromProject,
  renameProject,
  reorderProjectPages,
  setProjectCover,
} from './projectStore';
import { getProjectLibraryRevision } from './libraryRevision';
import { ProjectsDashboard } from '../projects/ProjectsDashboard';
import { PageRail } from '../projects/PageRail';

// Thumbnail compositing needs a real canvas. These tests assert which rows a view re-reads,
// not how it paints them.
vi.mock('../canvas/thumbnailRenderer', () => ({
  getTranslatedPageThumbnailUrl: async () => null,
}));

/** Fixed epoch used by the fixtures so ordering assertions stay deterministic. */
const NOW = 1729800000000;

// React only flushes effects without a warning when the test tells it that it owns the act queue.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Empties every table the project surface reads between tests.
 *
 * @returns Resolves once all tables are cleared.
 */
async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.translationJobs, db.projectFolders, db.images, db.textBlocks, db.fonts, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

/**
 * Polls the rendered text until it contains the expected fragment, flushing React work between polls.
 *
 * @param container - Mounted DOM node to inspect.
 * @param expected - Text fragment the view must reach.
 * @returns Resolves when the text appears.
 */
async function waitForText(container: HTMLElement, expected: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!container.textContent?.includes(expected)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for "${expected}"; view still shows "${container.textContent}"`);
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

describe('project library revision', () => {
  let container: HTMLDivElement;
  let root: Root;

  /**
   * Mounts a React element into the shared container.
   *
   * @param element - Element to render.
   * @returns Resolves after React flushed the initial render and its effects.
   */
  const render = async (element: ReactElement): Promise<void> => {
    await act(async () => {
      root.render(element);
    });
  };

  beforeEach(async () => {
    await clearDatabase();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    await clearDatabase();
  });

  it('refreshes the projects dashboard after the library adds and removes pages', async () => {
    const projectId = await createProject('Chapter 1');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;

    await render(
      createElement(ProjectsDashboard, {
        onOpenProject: () => {},
        onOpenAddFromLibrary: () => {},
      })
    );
    await waitForText(container, '0 pages');

    // Exactly what AddFromLibraryModal runs when the user confirms "Add to Project".
    await act(async () => {
      await addJobsToProject(projectId, [jobId]);
    });
    await waitForText(container, '1 page');

    await act(async () => {
      await removeJobsFromProject([jobId]);
    });
    await waitForText(container, '0 pages');
  });

  it('refreshes the Studio page rail after the library adds pages', async () => {
    const projectId = await createProject('Chapter 1');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;

    await render(
      createElement(PageRail, {
        projectId,
        onSelectPage: () => {},
        onOpenAddFromLibrary: () => {},
      })
    );
    await waitForText(container, 'Pages (0)');

    await act(async () => {
      await addJobsToProject(projectId, [jobId]);
    });
    await waitForText(container, 'Pages (1)');
  });

  it('notifies after every project store mutation', async () => {
    let lastRevision = getProjectLibraryRevision();
    const expectBump = (): void => {
      const current = getProjectLibraryRevision();
      expect(current).toBeGreaterThan(lastRevision);
      lastRevision = current;
    };

    const projectId = await createProject('Chapter 1');
    expectBump();

    await renameProject(projectId, 'Chapter 1 Revised');
    expectBump();

    await setProjectCover(projectId, 7);
    expectBump();

    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [jobId]);
    expectBump();

    await reorderProjectPages(projectId, [jobId]);
    expectBump();

    await removeJobsFromProject([jobId]);
    expectBump();

    await deleteProject(projectId, false);
    expectBump();
  });
});
