/**
 * storyContextDialogue.ts
 *
 * Reads translated dialogue lines from Dexie `images` and `textBlocks` for completed jobs.
 * Shared by the Studio project and live chapter previous-pages window builders.
 */

import { db } from '../db';

/**
 * Reads translated, non-skipped, non-artwork dialogue lines for each job.
 *
 * Lines are returned in image order, then text-block order. Source text is never included.
 *
 * @param jobIds - Translation job ids to read.
 * @returns Map of job id to translated lines (empty array when a job has no usable lines).
 */
export async function readTranslatedLinesByJob(jobIds: readonly number[]): Promise<Map<number, string[]>> {
  const result = new Map<number, string[]>();
  if (jobIds.length === 0) return result;

  const images = await db.images.where('jobId').anyOf([...jobIds]).toArray();
  const imageIds = images.flatMap((image) => (image.id === undefined ? [] : [image.id]));
  const blocks = imageIds.length > 0
    ? await db.textBlocks.where('imageId').anyOf(imageIds).toArray()
    : [];

  const blocksByImage = new Map<number, typeof blocks>();
  for (const block of blocks) {
    const list = blocksByImage.get(block.imageId) ?? [];
    list.push(block);
    blocksByImage.set(block.imageId, list);
  }
  for (const list of blocksByImage.values()) {
    list.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  }

  const imagesByJob = new Map<number, typeof images>();
  for (const image of images) {
    const list = imagesByJob.get(image.jobId) ?? [];
    list.push(image);
    imagesByJob.set(image.jobId, list);
  }
  for (const list of imagesByJob.values()) {
    list.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  }

  for (const jobId of jobIds) {
    const lines: string[] = [];
    for (const image of imagesByJob.get(jobId) ?? []) {
      for (const block of blocksByImage.get(image.id as number) ?? []) {
        if (block.isSkipped || block.isArtwork) continue;
        const line = block.translatedText?.trim();
        if (line) lines.push(line);
      }
    }
    result.set(jobId, lines);
  }
  return result;
}
