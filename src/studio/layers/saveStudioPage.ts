import type { TextObject } from '../types';
import { savePageRecords } from './persistence';
import type { PageLayerTree } from './types';

/**
 * Persists one Studio page through the page-record store, propagating missing-target
 * and database failures so the caller can report them instead of claiming success.
 *
 * @param imageId - Active image record id, if any.
 * @param savedImageBlob - Clean-plate raster blob.
 * @param updatedObjects - Current text objects.
 * @param savedLayerTree - Reconciled layer tree to persist, when provided.
 * @returns Resolves once the page transaction commits.
 */
export async function saveStudioPageToDb(
  imageId: number | undefined,
  savedImageBlob: Blob,
  updatedObjects: TextObject[],
  savedLayerTree?: PageLayerTree
): Promise<void> {
  if (!imageId) {
    throw new Error('No active page record to save');
  }

  try {
    await savePageRecords(imageId, savedImageBlob, updatedObjects, savedLayerTree);
  } catch (err) {
    console.error('[Studio] Failed saving to database:', err);
    throw err;
  }
}
