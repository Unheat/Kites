import { db, type TextBlock, type TranslationJob } from '../../db';
import type { PageLayerTree } from '../layers/types';
import type { UndoAction } from '../types';

/** Job metadata fields an auto-persisted AI page operation can rewrite. */
export type PersistedJobFields = Pick<
  TranslationJob,
  | 'status'
  | 'completedAt'
  | 'durationMs'
  | 'ocrEngineId'
  | 'inpaintTier'
  | 'translationEngineId'
  | 'colorTier'
>;

/** Persisted page state replaced by an auto-persisted AI operation. */
export interface PersistedPageState {
  image?: {
    translatedImageBlob: Blob | undefined;
    bakedImageBlob: Blob | undefined;
  };
  textBlocks?: TextBlock[];
  layerTree?: PageLayerTree | null;
  jobFields?: PersistedJobFields;
}

/** Persisted page state captured on both sides of an auto-persisted undo entry. */
export interface PersistedUndoState {
  before: PersistedPageState;
  after: PersistedPageState;
}

const persistedUndoStates = new WeakMap<UndoAction, PersistedUndoState>();

/**
 * Extracts the job metadata fields rewritten by retranslate/colorize into a plain snapshot.
 *
 * @param job - Job record before or after an operation.
 * @returns Snapshot containing every persisted metadata field.
 */
export function persistedJobFields(job: Partial<TranslationJob> | undefined): PersistedJobFields {
  return {
    status: job?.status,
    completedAt: job?.completedAt,
    durationMs: job?.durationMs,
    ocrEngineId: job?.ocrEngineId,
    inpaintTier: job?.inpaintTier,
    translationEngineId: job?.translationEngineId,
    colorTier: job?.colorTier,
  };
}

/**
 * Associates the database before/after snapshots with an undo entry so undo and redo can
 * rewrite the persisted page instead of only reverting in-memory canvas state.
 *
 * @param action - Undo entry pushed for the operation.
 * @param state - Persisted page state before and after the operation.
 * @returns Nothing.
 */
export function registerPersistedUndoState(action: UndoAction, state: PersistedUndoState): void {
  persistedUndoStates.set(action, state);
}

/**
 * Reads the persisted snapshot attached to an undo entry for one side of the action.
 *
 * @param action - Undo entry returned by the undo stack.
 * @param side - Snapshot side to restore (`before` for undo, `after` for redo).
 * @returns Persisted snapshot, or undefined for memory-only actions.
 */
export function getPersistedUndoState(
  action: UndoAction,
  side: 'before' | 'after'
): PersistedPageState | undefined {
  return persistedUndoStates.get(action)?.[side];
}

/**
 * Rewrites the stored raster, text blocks, layer tree and job metadata for one page to a
 * previously captured snapshot in a single Dexie transaction.
 *
 * @param jobId - Owning translation job id.
 * @param state - Snapshot to restore.
 * @returns Resolves once the transaction commits.
 */
export async function restorePersistedPageState(jobId: number, state: PersistedPageState): Promise<void> {
  await db.transaction('rw', db.translationJobs, db.images, db.textBlocks, db.pageLayers, async () => {
    if (state.jobFields) {
      await db.translationJobs.update(jobId, state.jobFields);
    }

    const imageRecord = await db.images.where({ jobId }).first();
    if (imageRecord?.id === undefined) return;

    if (state.image) {
      await db.images.update(imageRecord.id, {
        translatedImageBlob: state.image.translatedImageBlob,
        bakedImageBlob: state.image.bakedImageBlob,
      });
    }

    if (state.textBlocks) {
      await db.textBlocks.where({ imageId: imageRecord.id }).delete();
      if (state.textBlocks.length > 0) await db.textBlocks.bulkAdd(state.textBlocks);
    }

    if (state.layerTree === null) {
      await db.pageLayers.delete(imageRecord.id);
    } else if (state.layerTree) {
      await db.pageLayers.put({
        imageId: imageRecord.id,
        tree: state.layerTree,
        updatedAt: Date.now(),
      });
    }
  });
}
