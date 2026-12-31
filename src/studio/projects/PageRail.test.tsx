import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The rail reads Dexie directly; the mock records each page query so the test can
// prove a refresh token re-runs the load instead of keeping the mounted list.
const dbMock = vi.hoisted(() => {
  const sortBy = vi.fn(async () => [] as unknown[]);
  const equals = vi.fn(() => ({ sortBy }));
  const where = vi.fn(() => ({ equals }));
  return { sortBy, equals, where };
});
const thumbnailMock = vi.hoisted(() => vi.fn(async () => null as string | null));
const exportMock = vi.hoisted(() => ({
  exportProjectBundle: vi.fn(async (_projectId: number, _format: string) => {}),
}));

vi.mock('../../db', () => ({
  db: { translationJobs: { where: dbMock.where } },
}));

vi.mock('../canvas/thumbnailRenderer', () => ({
  getTranslatedPageThumbnailUrl: thumbnailMock,
}));

vi.mock('../export/batchExport', () => ({
  exportProjectBundle: exportMock.exportProjectBundle,
}));

import { PageRail } from './PageRail';
import { notifyProjectLibraryChanged } from '../../shared/libraryRevision';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  dbMock.where.mockClear();
  dbMock.equals.mockClear();
  dbMock.sortBy.mockReset();
  dbMock.sortBy.mockResolvedValue([]);
  thumbnailMock.mockClear();
  exportMock.exportProjectBundle.mockReset();
  exportMock.exportProjectBundle.mockResolvedValue(undefined);
});

afterEach(async () => {
  if (container.isConnected) {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  }
});

const rail = (
  refreshToken: number,
  projectId = 1,
  onOpenAddFromLibrary: () => void = () => {},
) => (
  <PageRail
    projectId={projectId}
    refreshToken={refreshToken}
    onSelectPage={() => {}}
    onOpenAddFromLibrary={onOpenAddFromLibrary}
  />
);

async function renderRail(refreshToken: number, projectId = 1, onOpenAddFromLibrary?: () => void): Promise<void> {
  await act(async () => {
    root.render(rail(refreshToken, projectId, onOpenAddFromLibrary));
  });
}

async function waitForQueryCount(expected: number): Promise<void> {
  const start = Date.now();
  while (dbMock.where.mock.calls.length !== expected) {
    if (Date.now() - start > 1_000) {
      throw new Error(`expected ${expected} page queries, received ${dbMock.where.mock.calls.length}`);
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

describe('PageRail freshness', () => {
  it('reloads the page list when the refresh token changes', async () => {
    await renderRail(0);
    await waitForQueryCount(1);

    await renderRail(1);
    await waitForQueryCount(2);
  });

  it('does not reload while the token is unchanged', async () => {
    await renderRail(2);
    await waitForQueryCount(1);

    await act(async () => {
      root.render(rail(2));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(dbMock.where).toHaveBeenCalledTimes(1);
  });

  it('reloads and clears pages when projectId changes', async () => {
    dbMock.sortBy
      .mockResolvedValueOnce([{ id: 11, timestamp: 0, pageName: 'Cover', status: 'completed' }])
      .mockResolvedValueOnce([]);
    await renderRail(0, 1);
    await waitForQueryCount(1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(container.textContent).toContain('Pages (1)');
    expect(container.textContent).toContain('Cover');

    await renderRail(0, 2);
    await waitForQueryCount(2);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(dbMock.equals).toHaveBeenLastCalledWith(2);
    expect(container.textContent).toContain('Pages (0)');
    expect(container.textContent).toContain('No pages in this project.');
    expect(container.textContent).not.toContain('Cover');
  });

  it('reloads when the project library revision changes', async () => {
    await renderRail(0);
    await waitForQueryCount(1);

    act(() => {
      notifyProjectLibraryChanged();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(dbMock.where).toHaveBeenCalledTimes(2);
  });

  it('logs a read error and leaves the loading state', async () => {
    const error = new Error('db down');
    dbMock.sortBy.mockRejectedValueOnce(error);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderRail(0);
    await waitForQueryCount(1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(consoleError).toHaveBeenCalledWith('[PageRail] Failed to load pages:', error);
    expect(container.textContent).toContain('No pages in this project.');
    consoleError.mockRestore();
  });

  it('shows the empty state and opens the library picker from Add pages', async () => {
    const onOpenAddFromLibrary = vi.fn();
    await renderRail(0, 1, onOpenAddFromLibrary);
    await waitForQueryCount(1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(container.textContent).toContain('No pages in this project.');
    const addButton = Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.includes('Add pages'))!;
    act(() => addButton.click());
    expect(onOpenAddFromLibrary).toHaveBeenCalledTimes(1);
  });

  it('shows a dismissible alert when Export All fails', async () => {
    dbMock.sortBy.mockResolvedValueOnce([
      { id: 11, timestamp: 0, pageName: 'Cover', status: 'completed' },
    ]);
    exportMock.exportProjectBundle.mockRejectedValueOnce(new Error('disk full'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderRail(0);
    await waitForQueryCount(1);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const exportButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Export All'
    )!;
    act(() => exportButton.click());
    const zipButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Standard ZIP'
    )!;
    await act(async () => {
      zipButton.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('disk full');
    expect(consoleError).toHaveBeenCalledWith('[PageRail] Export failed:', expect.any(Error));

    act(() => alert!.querySelector('button')!.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    consoleError.mockRestore();
  });

  it('cancels an in-flight load on unmount', async () => {
    let resolveJobs: (jobs: unknown[]) => void = () => {};
    dbMock.sortBy.mockImplementationOnce(() => new Promise((resolve) => { resolveJobs = resolve; }));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderRail(0);
    await waitForQueryCount(1);

    act(() => {
      root.unmount();
    });
    container.remove();
    await act(async () => {
      resolveJobs([{ id: 11, timestamp: 0, pageName: 'Cover', status: 'completed' }]);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(thumbnailMock).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
