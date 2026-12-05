import { useSyncExternalStore } from 'react';
import { getProjectLibraryRevision, subscribeToProjectLibrary } from '../../shared/libraryRevision';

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
