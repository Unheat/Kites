import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { act, createElement, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { db } from '../../db';
import { addJobsToProject, createProject, removeJobsFromProject } from './projectStore';
import { useProjectLibraryRevision } from './libraryRevision';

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
 * Polls the rendered text until it matches, flushing React work between polls.
 *
 * @param container - Mounted DOM node to inspect.
 * @param expected - Exact text content the view must reach.
 * @returns Resolves when the text matches.
 */
async function waitForText(container: HTMLElement, expected: string): Promise<void> {
  const deadline = Date.now() + 2000;
  while (container.textContent !== expected) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for "${expected}"; view still shows "${container.textContent}"`);
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

/**
 * Minimal mounted project view: it snaps the project's page count from IndexedDB and re-reads
 * whenever the project library revision changes. This is the exact read/dependency shape used by
 * ProjectCard and PageRail, so it fails the same way they do when nothing invalidates the snapshot.
 *
 * @param props - Target project ID.
 * @returns Rendered page-count text.
 */
function PageCountProbe({ projectId }: { projectId: number }) {
  const revision = useProjectLibraryRevision();
  const [pageCount, setPageCount] = useState<number | null>(null);

  useEffect(() => {
    let isCancelled = false;
    void db.translationJobs
      .where('folderId')
      .equals(projectId)
      .count()
      .then((count) => {
        if (!isCancelled) setPageCount(count);
      });
    return () => {
      isCancelled = true;
    };
  }, [projectId, revision]);

  return createElement('span', null, pageCount === null ? 'loading' : String(pageCount));
}

describe('project library revision', () => {
  let container: HTMLDivElement;
  let root: Root;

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

  it('re-reads a mounted project view after the library adds pages to it', async () => {
    const projectId = await createProject('Chapter 1');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;

    await act(async () => {
      root.render(createElement(PageCountProbe, { projectId }));
    });
    await waitForText(container, '0');

    // Exactly what AddFromLibraryModal runs when the user confirms "Add to Project".
    await act(async () => {
      await addJobsToProject(projectId, [jobId]);
    });

    await waitForText(container, '1');
  });

  it('re-reads a mounted project view after pages leave the project', async () => {
    const projectId = await createProject('Chapter 1');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [jobId]);

    await act(async () => {
      root.render(createElement(PageCountProbe, { projectId }));
    });
    await waitForText(container, '1');

    await act(async () => {
      await removeJobsFromProject([jobId]);
    });

    await waitForText(container, '0');
  });
});
