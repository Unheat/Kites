import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslationJob } from '../../db';

const jobsMock = vi.hoisted(() => ({
  orderBy: vi.fn(),
}));
vi.mock('../../db', () => ({
  db: { translationJobs: { orderBy: jobsMock.orderBy } },
}));
const thumbnailMock = vi.hoisted(() => vi.fn(async () => null as string | null));
vi.mock('../canvas/thumbnailRenderer', () => ({
  getTranslatedPageThumbnailUrl: thumbnailMock,
}));
const storeMock = vi.hoisted(() => ({
  addJobsToProject: vi.fn(async (_projectId: number, _jobIds: number[]) => {}),
}));
vi.mock('../state/projectStore', () => ({
  addJobsToProject: storeMock.addJobsToProject,
}));

import { AddFromLibraryModal } from './AddFromLibraryModal';

const libraryJob: TranslationJob = { id: 7, timestamp: 1000, status: 'completed' };

let container: HTMLDivElement;
let root: Root;

/**
 * Waits for the modal to finish loading its library rows and pending state updates.
 *
 * @param predicate - Condition to wait for.
 * @returns Resolves once the condition holds.
 */
async function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error('Timed out waiting for modal state');
}

/**
 * Finds the rendered page card for a library job id.
 *
 * @param jobId - Job id shown in the card aria-label.
 * @returns The clickable card element.
 */
function pageCard(jobId: number): HTMLElement {
  const card = container.querySelector<HTMLElement>(`[aria-label="Select page ${jobId}"]`);
  if (!card) throw new Error(`Missing page card ${jobId}`);
  return card;
}

/**
 * Finds a button inside the modal by its trimmed visible label.
 *
 * @param text - Visible button text.
 * @returns Matching button.
 */
function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === text
  );
  if (!button) throw new Error(`Missing button ${text}`);
  return button;
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  jobsMock.orderBy.mockReset();
  jobsMock.orderBy.mockReturnValue({ reverse: () => ({ toArray: async () => [libraryJob] }) });
  thumbnailMock.mockClear();
  storeMock.addJobsToProject.mockReset();
  storeMock.addJobsToProject.mockResolvedValue(undefined);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('AddFromLibraryModal error reporting', () => {
  it('shows an alert and stays open when adding pages fails', async () => {
    const onClose = vi.fn();
    storeMock.addJobsToProject.mockRejectedValueOnce(new Error('quota exceeded'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await act(async () => {
      root.render(<AddFromLibraryModal isOpen projectId={1} onClose={onClose} />);
    });
    await waitFor(() => container.querySelector('[aria-label="Select page 7"]') !== null);

    act(() => pageCard(7).click());
    await act(async () => {
      buttonByText('Add to Project').click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('quota exceeded');
    expect(onClose).not.toHaveBeenCalled();
    expect(buttonByText('Add to Project').disabled).toBe(false);
    expect(consoleError).toHaveBeenCalledWith('[AddFromLibrary] Failed adding jobs:', expect.any(Error));

    act(() => alert!.querySelector('button')!.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    consoleError.mockRestore();
  });

  it('closes the modal after a retry succeeds', async () => {
    const onJobsAdded = vi.fn();
    const onClose = vi.fn();
    storeMock.addJobsToProject
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce(undefined);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await act(async () => {
      root.render(
        <AddFromLibraryModal isOpen projectId={1} onClose={onClose} onJobsAdded={onJobsAdded} />
      );
    });
    await waitFor(() => container.querySelector('[aria-label="Select page 7"]') !== null);
    act(() => pageCard(7).click());

    await act(async () => {
      buttonByText('Add to Project').click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('temporary failure');

    await act(async () => {
      buttonByText('Add to Project').click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(storeMock.addJobsToProject).toHaveBeenCalledTimes(2);
    expect(storeMock.addJobsToProject).toHaveBeenLastCalledWith(1, [7]);
    expect(onJobsAdded).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });
});
