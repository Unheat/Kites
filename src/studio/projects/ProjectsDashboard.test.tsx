import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';
import { ProjectsDashboard } from './ProjectsDashboard';

const exportMock = vi.hoisted(() => ({
  exportProjectBundle: vi.fn(async (_projectId: number, _format: string, _onProgress?: unknown) => {}),
}));
vi.mock('../export/batchExport', () => ({ exportProjectBundle: exportMock.exportProjectBundle }));

let container: HTMLDivElement;
let root: Root;
let alphaId: number;
let betaId: number;

async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error('Timed out waiting for dashboard state');
}

function projectCard(title: string): HTMLElement {
  const card = container.querySelector<HTMLElement>(`[aria-label="Project ${title}"]`);
  if (!card) throw new Error(`Missing project card ${title}`);
  return card;
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const button = Array.from(scope.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === text
  );
  if (!button) throw new Error(`Missing button ${text}`);
  return button as HTMLButtonElement;
}

async function clickCardExport(title: string): Promise<void> {
  const card = projectCard(title);
  const menuButton = card.querySelector<HTMLButtonElement>('button');
  if (!menuButton) throw new Error('Missing card menu button');
  await act(async () => {
    menuButton.click();
  });
  await act(async () => {
    buttonByText(card, 'Export ZIP').click();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  exportMock.exportProjectBundle.mockClear();
  await clearDatabase();
  alphaId = (await db.projectFolders.add({ title: 'Alpha', timestamp: 1, isFavorite: false }))!;
  betaId = (await db.projectFolders.add({ title: 'Beta', timestamp: 2, isFavorite: false }))!;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  await clearDatabase();
});

describe('ProjectsDashboard card export', () => {
  it('exports the card project when no project is selected', async () => {
    await act(async () => {
      root.render(<ProjectsDashboard onOpenProject={vi.fn()} onOpenAddFromLibrary={vi.fn()} />);
    });
    await waitFor(() => container.querySelector('[aria-label="Project Beta"]') !== null);

    await clickCardExport('Beta');

    expect(exportMock.exportProjectBundle).toHaveBeenCalledTimes(1);
    expect(exportMock.exportProjectBundle.mock.calls[0][0]).toBe(betaId);
    expect(exportMock.exportProjectBundle.mock.calls[0][1]).toBe('images');
  });

  it('exports the card project instead of the currently selected project', async () => {
    await act(async () => {
      root.render(<ProjectsDashboard onOpenProject={vi.fn()} onOpenAddFromLibrary={vi.fn()} />);
    });
    await waitFor(() => container.querySelector('[aria-label="Project Alpha"]') !== null);
    await act(async () => {
      projectCard('Alpha').click();
    });

    await clickCardExport('Beta');

    expect(exportMock.exportProjectBundle).toHaveBeenCalledTimes(1);
    expect(exportMock.exportProjectBundle.mock.calls[0][0]).toBe(betaId);
    expect(alphaId).not.toBe(betaId);
  });
});
