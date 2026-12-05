import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, Fragment, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { cleanupOldJobs, db, deleteJobs } from '../../db';
import {
  addJobsToProject,
  createProject,
  deleteProject,
  removeJobsFromProject,
  renameProject,
} from './projectStore';
import { getProjectLibraryRevision } from '../../shared/libraryRevision';
import { uploadStudioPagesBatch } from '../../shared/studioUpload';
import { ProjectsDashboard } from '../projects/ProjectsDashboard';
import { PageRail } from '../projects/PageRail';
import { AddFromLibraryModal } from '../modals/AddFromLibraryModal';

// Thumbnail compositing needs a real canvas. These tests assert which rows a view re-reads,
// not how it paints them.
vi.mock('../canvas/thumbnailRenderer', () => ({
  getTranslatedPageThumbnailUrl: async () => null,
}));

/** Fixed epoch used by the fixtures so ordering assertions stay deterministic. */
const NOW = 1729800000000;

/** Milliseconds in one day, used to age fixtures past a retention cutoff. */
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

/** Age applied to fixtures that must be eligible for retention cleanup. */
const RETENTION_AGE_MS = 40 * MILLISECONDS_PER_DAY;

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
 * Polls a node's text until it contains the expected fragment, flushing React work between polls.
 *
 * @param node - Mounted DOM node to inspect.
 * @param expected - Text fragment the view must reach.
 * @returns Resolves when the text appears.
 */
async function waitForText(node: { textContent: string | null }, expected: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!node.textContent?.includes(expected)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for "${expected}"; view still shows "${node.textContent}"`);
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

/**
 * Finds the first element matching a selector whose text contains a fragment.
 *
 * @param node - Subtree to search.
 * @param selector - CSS selector for the candidate elements.
 * @param text - Text fragment the element must contain.
 * @returns Matching element, or undefined when none matches.
 */
function findElement(node: ParentNode, selector: string, text: string): Element | undefined {
  return Array.from(node.querySelectorAll(selector)).find((el) => el.textContent?.includes(text));
}

/**
 * Dispatches a real bubbling click and lets React flush the resulting work.
 *
 * @param element - Target element; the test fails if the element was not found.
 * @returns Resolves after React handled the click.
 */
async function click(element: Element | undefined): Promise<void> {
  expect(element).toBeDefined();
  await act(async () => {
    element!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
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

  /**
   * Reads the selected project's details pane out of the dashboard layout.
   *
   * @returns The details aside, or undefined before it mounts.
   */
  const detailsPane = (): Element | undefined =>
    Array.from(container.querySelectorAll('aside')).find((el) => el.textContent?.includes('Details'));

  /**
   * Reads the project card that renders the fixture project, so assertions target the card's own
   * page count instead of any "N page" text elsewhere in the layout (e.g. the modal footer).
   *
   * @returns The card root, or undefined before the grid renders it.
   */
  const projectCard = (): Element | undefined =>
    findElement(container, 'h3', 'Chapter 1')?.closest('.rounded-xl') ?? undefined;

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
    vi.restoreAllMocks();
    await clearDatabase();
  });

  it('updates the card and details pane after adding a page from the library modal', async () => {
    const projectId = await createProject('Chapter 1');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;

    await render(
      createElement(
        Fragment,
        null,
        createElement(ProjectsDashboard, {
          onOpenProject: () => {},
          onOpenAddFromLibrary: () => {},
        }),
        createElement(AddFromLibraryModal, {
          isOpen: true,
          projectId,
          onClose: () => {},
          // Deliberately a no-op: the dashboard has to refresh from the library write itself, not
          // from the editor reload App performs inside this callback.
          onJobsAdded: () => {},
        })
      )
    );

    await waitForText(container, 'Chapter 1');
    await click(findElement(container, 'h3', 'Chapter 1'));
    await waitForText(detailsPane() ?? container, '0 pages');

    // Pick the library page, then confirm the add exactly as a user does.
    await waitForText(container, `#${jobId}`);
    await click(findElement(container, 'span', `#${jobId}`));
    await click(findElement(container, 'button', 'Add to Project'));

    const card = projectCard();
    expect(card, 'project card should be rendered').toBeDefined();
    await waitForText(card!, '1 page');
    expect(projectCard()?.textContent).not.toContain('0 pages');

    const pane = detailsPane();
    expect(pane, 'details pane should be rendered').toBeDefined();
    await waitForText(pane!, '1 page');

    // Removal has to move the pane back too, not only the rail.
    await act(async () => {
      await removeJobsFromProject([jobId]);
    });
    await waitForText(projectCard()!, '0 pages');
    await waitForText(detailsPane()!, '0 pages');
  });

  it('refreshes the Studio page rail after the library adds pages', async () => {
    const projectId = await createProject('Chapter 1');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;

    await render(
      createElement(
        Fragment,
        null,
        createElement(PageRail, {
          projectId,
          onSelectPage: () => {},
          onOpenAddFromLibrary: () => {},
        }),
        createElement(AddFromLibraryModal, {
          isOpen: true,
          projectId,
          onClose: () => {},
        })
      )
    );

    await waitForText(container, 'Pages (0)');
    await waitForText(container, `#${jobId}`);
    await click(findElement(container, 'span', `#${jobId}`));
    await click(findElement(container, 'button', 'Add to Project'));

    await waitForText(container, 'Pages (1)');
  });

  it('refreshes the Studio page rail after an upload into the project', async () => {
    const projectId = await createProject('Chapter 1');
    vi.spyOn(chrome.runtime, 'sendMessage').mockResolvedValue({ status: 'queued' } as never);

    await render(
      createElement(PageRail, {
        projectId,
        onSelectPage: () => {},
        onOpenAddFromLibrary: () => {},
      })
    );
    await waitForText(container, 'Pages (0)');

    await act(async () => {
      await uploadStudioPagesBatch(
        [new File(['page'], 'page.png', { type: 'image/png' })],
        undefined,
        { folderId: projectId }
      );
    });

    await waitForText(container, 'Pages (1)');
  });

  it('refreshes the dashboard after a project is renamed and deleted', async () => {
    const projectId = await createProject('Chapter 1');

    await render(
      createElement(ProjectsDashboard, {
        onOpenProject: () => {},
        onOpenAddFromLibrary: () => {},
      })
    );
    await waitForText(container, 'Chapter 1');

    await act(async () => {
      await renameProject(projectId, 'Chapter 2');
    });
    await waitForText(container, 'Chapter 2');

    await act(async () => {
      await deleteProject(projectId, false);
    });
    await waitForText(container, 'No manga projects found');
  });

  it('notifies project views after retention cleanup deletes old pages', async () => {
    await db.translationJobs.add({ timestamp: NOW - RETENTION_AGE_MS, status: 'completed' });
    const before = getProjectLibraryRevision();

    await cleanupOldJobs(1);

    expect(getProjectLibraryRevision()).toBeGreaterThan(before);
    expect(await db.translationJobs.count()).toBe(0);
  });

  it('refreshes the Studio page rail after a page is deleted', async () => {
    const projectId = await createProject('Chapter 1');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [jobId]);

    await render(
      createElement(PageRail, {
        projectId,
        onSelectPage: () => {},
        onOpenAddFromLibrary: () => {},
      })
    );
    await waitForText(container, 'Pages (1)');

    await act(async () => {
      await deleteJobs([jobId]);
    });

    await waitForText(container, 'Pages (0)');
  });
});
