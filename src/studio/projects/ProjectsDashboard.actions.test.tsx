import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';

const storeMock = vi.hoisted(() => ({
  createProject: vi.fn(),
  renameProject: vi.fn(),
  deleteProject: vi.fn(),
}));
vi.mock('../state/projectStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../state/projectStore')>();
  return {
    ...actual,
    createProject: (...args: Parameters<typeof actual.createProject>) => storeMock.createProject(...args),
    renameProject: (...args: Parameters<typeof actual.renameProject>) => storeMock.renameProject(...args),
    deleteProject: (...args: Parameters<typeof actual.deleteProject>) => storeMock.deleteProject(...args),
  };
});

import { ProjectsDashboard } from './ProjectsDashboard';

let container: HTMLDivElement;
let root: Root;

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
 * Polls until the predicate holds.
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
  throw new Error('Timed out waiting for dashboard state');
}

/**
 * Finds a button inside a scope by its trimmed visible label.
 *
 * @param scope - Element tree to search.
 * @param text - Visible button text.
 * @returns Matching button.
 */
function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const button = Array.from(scope.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === text
  );
  if (!button) throw new Error(`Missing button ${text}`);
  return button as HTMLButtonElement;
}

/**
 * Renders the dashboard with stub navigation callbacks.
 *
 * @returns Resolves after the render commits.
 */
async function renderDashboard(): Promise<void> {
  await act(async () => {
    root.render(<ProjectsDashboard onOpenProject={vi.fn()} onOpenAddFromLibrary={vi.fn()} />);
  });
}

/**
 * Waits for a seeded project card and selects it.
 *
 * @param title - Project title shown on the card.
 * @returns Resolves once the card is selected.
 */
async function selectProject(title: string): Promise<void> {
  await waitFor(() => container.querySelector(`[aria-label="Project ${title}"]`) !== null);
  const card = container.querySelector<HTMLElement>(`[aria-label="Project ${title}"]`)!;
  await act(async () => {
    card.click();
  });
}

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  await clearDatabase();
  storeMock.createProject.mockReset();
  storeMock.renameProject.mockReset();
  storeMock.deleteProject.mockReset();
  storeMock.createProject.mockResolvedValue(99);
  storeMock.renameProject.mockResolvedValue(undefined);
  storeMock.deleteProject.mockResolvedValue(undefined);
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

describe('ProjectsDashboard action error reporting', () => {
  it('shows a dismissible alert when creating a project fails', async () => {
    storeMock.createProject.mockRejectedValueOnce(new Error('create denied'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderDashboard();
    await waitFor(() => container.querySelector('button') !== null);

    await act(async () => {
      buttonByText(container, 'New').click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('create denied');
    expect(consoleError).toHaveBeenCalledWith(
      '[ProjectsDashboard] Failed creating project:',
      expect.any(Error)
    );

    act(() => alert!.querySelector('button')!.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    consoleError.mockRestore();
  });

  it('shows an alert and keeps the rename dialog open when renaming fails', async () => {
    await db.projectFolders.add({ title: 'Alpha', timestamp: 1, isFavorite: false });
    storeMock.renameProject.mockRejectedValueOnce(new Error('rename denied'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderDashboard();
    await selectProject('Alpha');

    await act(async () => {
      buttonByText(container, 'Rename').click();
    });
    const dialogInput = container.querySelector<HTMLInputElement>('form input[type="text"]');
    expect(dialogInput).not.toBeNull();

    await act(async () => {
      buttonByText(container, 'Save').click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('rename denied');
    expect(container.querySelector('form input[type="text"]')).not.toBeNull();
    expect(consoleError).toHaveBeenCalledWith(
      '[ProjectsDashboard] Failed renaming project:',
      expect.any(Error)
    );
    consoleError.mockRestore();
  });

  it('shows an alert and keeps the delete dialog open when deleting fails', async () => {
    await db.projectFolders.add({ title: 'Alpha', timestamp: 1, isFavorite: false });
    storeMock.deleteProject.mockRejectedValueOnce(new Error('delete denied'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderDashboard();
    await selectProject('Alpha');

    await act(async () => {
      buttonByText(container, 'Delete').click();
    });
    expect(container.textContent).toContain('Unlink Pages (Keep in Library)');

    await act(async () => {
      buttonByText(container, 'Unlink Pages (Keep in Library)').click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('delete denied');
    expect(container.textContent).toContain('Unlink Pages (Keep in Library)');
    expect(consoleError).toHaveBeenCalledWith(
      '[ProjectsDashboard] Failed deleting project:',
      expect.any(Error)
    );
    consoleError.mockRestore();
  });
});
