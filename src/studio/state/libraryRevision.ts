import { useSyncExternalStore } from 'react';

/**
 * Monotonic revision of the project library: the project records and the pages that belong to them.
 *
 * IndexedDB stays the source of truth. Every view that shows project pages keeps a derived snapshot,
 * so a write must invalidate all of them; without it a page added from the library stays invisible
 * until the extension reloads and remounts every view.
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

/**
 * React binding for the project library revision.
 *
 * Include the returned value in the dependency list of any effect that snapshots project pages or
 * project records from IndexedDB. The effect then re-reads after every library write instead of
 * holding the snapshot it took on mount.
 *
 * @returns Current project library revision.
 */
export function useProjectLibraryRevision(): number {
  return useSyncExternalStore(
    subscribeToProjectLibrary,
    getProjectLibraryRevision,
    getProjectLibraryRevision
  );
}
