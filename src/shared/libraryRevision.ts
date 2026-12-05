/**
 * Monotonic revision of the project library: project records and the pages that belong to them.
 * IndexedDB stays the source of truth and views hold derived snapshots, so every write that changes
 * project records or page membership must invalidate them; otherwise a page added from the library
 * stays invisible until the extension is reloaded. Page status updates are intentionally not part of
 * this contract. React-free: writers notify, only views subscribe (`useProjectLibraryRevision`).
 */
let libraryRevision = 0;

/** Listeners awaiting the next project library write. */
const listeners = new Set<() => void>();

/**
 * Marks the project library as changed and wakes every subscribed view.
 *
 * Call this after the IndexedDB write commits, never inside the transaction: subscribers re-read the
 * database immediately, so notifying first would hand them the pre-write rows.
 */
export function notifyProjectLibraryChanged(): void {
  libraryRevision += 1;
  for (const listener of listeners) listener();
}

/**
 * Reads the current project library revision.
 *
 * @returns Monotonic counter; a higher value means at least one project or membership write committed.
 */
export function getProjectLibraryRevision(): number {
  return libraryRevision;
}

/**
 * Subscribes a listener to project library changes.
 *
 * @param listener - Callback invoked once per committed project or page-membership write.
 * @returns Unsubscribe function.
 */
export function subscribeToProjectLibrary(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
