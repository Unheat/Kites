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

vi.mock('../../db', () => ({
  db: { translationJobs: { where: dbMock.where } },
}));

vi.mock('../canvas/thumbnailRenderer', () => ({
  getTranslatedPageThumbnailUrl: vi.fn(async () => null),
}));

import { PageRail } from './PageRail';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  dbMock.where.mockClear();
  dbMock.equals.mockClear();
  dbMock.sortBy.mockClear();
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

const rail = (refreshToken: string) => (
  <PageRail
    projectId={1}
    refreshToken={refreshToken}
    onSelectPage={() => {}}
    onOpenAddFromLibrary={() => {}}
  />
);

async function renderRail(refreshToken: string): Promise<void> {
  await act(async () => {
    root.render(rail(refreshToken));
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
    await renderRail('0:0');
    await waitForQueryCount(1);

    await renderRail('0:1');
    await waitForQueryCount(2);
  });

  it('does not reload while the token is unchanged', async () => {
    await renderRail('2:0');
    await waitForQueryCount(1);

    await act(async () => {
      root.render(rail('2:0'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(dbMock.where).toHaveBeenCalledTimes(1);
  });
});
