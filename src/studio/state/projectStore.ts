import { db, deleteJobs, type ProjectFolder, type TranslationJob } from '../../db';
import { t } from '../../shared/i18n';
import { notifyProjectLibraryChanged } from '../../shared/libraryRevision';
import {
  clampStoryContextLinesPerPage,
  clampStoryContextMaxPages,
  normalizeStoryContextNote,
} from '../../shared/storyContext';

/** Bytes per megabyte used for human-readable quota math. */
const BYTES_PER_MB = 1024 * 1024;

/** High storage usage percentage threshold triggering warning indicators. */
export const HIGH_STORAGE_WARNING_THRESHOLD_PERCENT = 80;

export interface ProjectStats {
  pageCount: number;
  translatedCount: number;
  pendingCount: number;
  errorCount: number;
  totalBytes: number;
  totalTextBlocks: number;
  languages: string[];
}

export interface StorageQuotaInfo {
  persisted: boolean;
  usedBytes: number;
  quotaBytes: number;
  usedMB: number;
  quotaMB: number;
  usagePercent: number;
}

/**
 * Creates a new manga project folder.
 *
 * @param title - Optional custom project title. When omitted, generates an incremented title.
 * @param description - Optional notes or summary for the project.
 * @param defaultTitle - Localized fallback title prefix for generated names.
 * @returns Resolves with the newly generated ProjectFolder primary key ID.
 */
export async function createProject(
  title?: string,
  description?: string,
  defaultTitle: string = t('studio.projects.untitledManga')
): Promise<number> {
  const existingCount = await db.projectFolders.count();
  const safeTitle = (title && title.trim()) || `${defaultTitle} ${existingCount + 1}`;
  const now = Date.now();

  const projectId = await db.projectFolders.add({
    title: safeTitle,
    timestamp: now,
    updatedAt: now,
    isFavorite: false,
    description: description?.trim() || '',
    customOrder: [],
  });

  notifyProjectLibraryChanged();
  return Number(projectId);
}

/**
 * Renames an existing project and stamps its updatedAt timestamp.
 *
 * @param projectId - Primary key ID of the project to rename.
 * @param title - New non-empty title string.
 * @returns Resolves once the title update has been committed.
 */
export async function renameProject(projectId: number, title: string): Promise<void> {
  const cleanTitle = title.trim();
  if (!cleanTitle) return;

  await db.projectFolders.update(projectId, {
    title: cleanTitle,
    updatedAt: Date.now(),
  });

  notifyProjectLibraryChanged();
}

/** Optional story-context span settings saved alongside the project note. */
export interface ProjectStoryContextUpdate {
  /** Maximum previous pages (clamped 1..30). */
  maxPages?: number;
  /** Maximum lines per previous page (clamped 1..8). */
  linesPerPage?: number;
}

/**
 * Persists the project's "Story so far" note, normalized and capped, plus optional context span
 * settings.
 *
 * When `options` omits a field, the stored value is left untouched.
 *
 * @param projectId - Target project ID.
 * @param text - Raw note text from the editor.
 * @param options - Optional span settings to save with the note.
 * @returns Resolves once the note, settings, and timestamps are committed.
 */
export async function updateProjectStoryContext(
  projectId: number,
  text: string,
  options: ProjectStoryContextUpdate = {},
): Promise<void> {
  const normalized = normalizeStoryContextNote(text);
  const now = Date.now();
  const update: Partial<ProjectFolder> = {
    storyContext: normalized,
    storyContextUpdatedAt: now,
    updatedAt: now,
  };
  if (options.maxPages !== undefined) {
    update.storyContextMaxPages = clampStoryContextMaxPages(options.maxPages);
  }
  if (options.linesPerPage !== undefined) {
    update.storyContextLinesPerPage = clampStoryContextLinesPerPage(options.linesPerPage);
  }
  await db.projectFolders.update(projectId, update);

  notifyProjectLibraryChanged();
}

/**
 * Assigns a specific job ID as the cover thumbnail for a project.
 *
 * @param projectId - Target project ID.
 * @param jobId - Job ID to pin as the visual cover.
 * @returns Resolves once updated.
 */
export async function setProjectCover(projectId: number, jobId: number): Promise<void> {
  await db.projectFolders.update(projectId, {
    coverJobId: jobId,
    updatedAt: Date.now(),
  });

  notifyProjectLibraryChanged();
}

/**
 * Deletes a project. Optionally cascades deletion to all member translation jobs and images.
 *
 * @param projectId - Target project ID to delete.
 * @param cascadeDeleteJobs - When true, permanently deletes member images. When false, unlinks them to library.
 * @returns Resolves once database operations complete.
 */
export async function deleteProject(projectId: number, cascadeDeleteJobs = false): Promise<void> {
  const memberJobs = await db.translationJobs.where('folderId').equals(projectId).toArray();
  const jobIds = memberJobs.flatMap((j) => (j.id !== undefined ? [j.id] : []));

  if (cascadeDeleteJobs && jobIds.length > 0) {
    await deleteJobs(jobIds);
  } else if (jobIds.length > 0) {
    await db.transaction('rw', db.translationJobs, async () => {
      for (const id of jobIds) {
        await db.translationJobs.update(id, {
          folderId: undefined,
          projectOrder: undefined,
        });
      }
    });
  }

  await db.projectFolders.delete(projectId);

  notifyProjectLibraryChanged();
}

/**
 * Chooses the cover job for a project after membership changed: keeps the pinned cover when it
 * is still a member, otherwise falls back to the first remaining member in custom order (then
 * the first remaining member row).
 *
 * @param project - Project row carrying the previous cover and custom order.
 * @param customOrder - Custom order after the membership change.
 * @param remainingMembers - Actual member job rows that remain in the project.
 * @returns Job ID to pin as cover, or undefined when the project has no members left.
 */
function resolveProjectCoverId(
  project: ProjectFolder,
  customOrder: number[],
  remainingMembers: TranslationJob[]
): number | undefined {
  const remainingIds = new Set(
    remainingMembers.map((member) => member.id).filter((id): id is number => id !== undefined)
  );
  if (project.coverJobId !== undefined && remainingIds.has(project.coverJobId)) {
    return project.coverJobId;
  }
  const orderedCover = customOrder.find((id) => remainingIds.has(id));
  if (orderedCover !== undefined) return orderedCover;
  return remainingMembers[0]?.id;
}

/**
 * Associates an array of translation jobs with a project folder.
 *
 * Existing members keep their order. New jobs are appended after the highest current
 * `projectOrder` so removals never cause order collisions, and jobs moved from another project
 * are also removed from that source project's custom order and cover.
 *
 * @param projectId - Target project ID.
 * @param jobIds - Array of job primary keys to adopt into this project.
 * @returns Resolves once jobs are linked.
 */
export async function addJobsToProject(projectId: number, jobIds: number[]): Promise<void> {
  if (jobIds.length === 0) return;

  const project = await db.projectFolders.get(projectId);
  if (!project) return;

  const currentMembers = await db.translationJobs.where('folderId').equals(projectId).toArray();
  const memberIds = new Set(
    currentMembers.map((member) => member.id).filter((id): id is number => id !== undefined)
  );
  const addedJobIds = Array.from(new Set(jobIds.filter((id) => !memberIds.has(id))));
  let nextOrder =
    currentMembers.reduce((max, member) => Math.max(max, member.projectOrder ?? -1), -1) + 1;

  const movedJobs = addedJobIds.length > 0
    ? await db.translationJobs.where('id').anyOf(addedJobIds).toArray()
    : [];
  const sourceProjectIds = new Set(
    movedJobs
      .map((job) => job.folderId)
      .filter((folderId): folderId is number => typeof folderId === 'number' && folderId !== projectId)
  );

  await db.transaction('rw', db.translationJobs, db.projectFolders, async () => {
    for (const jobId of addedJobIds) {
      await db.translationJobs.update(jobId, {
        folderId: projectId,
        projectOrder: nextOrder++,
      });
    }

    const movedSet = new Set(addedJobIds);
    for (const sourceProjectId of sourceProjectIds) {
      const source = await db.projectFolders.get(sourceProjectId);
      if (!source) continue;
      const remainingMembers = await db.translationJobs
        .where('folderId')
        .equals(sourceProjectId)
        .toArray();
      const remainingOrder = (source.customOrder ?? []).filter((id) => !movedSet.has(id));
      await db.projectFolders.update(sourceProjectId, {
        customOrder: remainingOrder,
        coverJobId: resolveProjectCoverId(source, remainingOrder, remainingMembers),
        updatedAt: Date.now(),
      });
    }

    const baseOrder = project.customOrder?.length
      ? project.customOrder
      : currentMembers.map((m) => m.id!).filter((id): id is number => id !== undefined);
    const newOrder = [...baseOrder, ...addedJobIds.filter((id) => !baseOrder.includes(id))];
    await db.projectFolders.update(projectId, {
      customOrder: newOrder,
      updatedAt: Date.now(),
      coverJobId: project.coverJobId ?? addedJobIds[0],
    });
  });

  notifyProjectLibraryChanged();
}

/**
 * Removes one or more jobs from a project, unlinking them back to unassigned library status.
 *
 * @param jobIds - Job IDs to detach.
 * @returns Resolves once jobs are unlinked.
 */
export async function removeJobsFromProject(jobIds: number[]): Promise<void> {
  if (jobIds.length === 0) return;

  const jobs = await db.translationJobs.where('id').anyOf(jobIds).toArray();
  const affectedProjects = new Set(jobs.map((j) => j.folderId).filter((f): f is number => typeof f === 'number'));

  await db.transaction('rw', db.translationJobs, db.projectFolders, async () => {
    for (const jobId of jobIds) {
      await db.translationJobs.update(jobId, {
        folderId: undefined,
        projectOrder: undefined,
      });
    }

    for (const projectId of affectedProjects) {
      const proj = await db.projectFolders.get(projectId);
      if (!proj) continue;
      const remainingMembers = await db.translationJobs
        .where('folderId')
        .equals(projectId)
        .toArray();
      const filteredOrder = (proj.customOrder ?? []).filter((id) => !jobIds.includes(id));
      await db.projectFolders.update(projectId, {
        customOrder: filteredOrder,
        coverJobId: resolveProjectCoverId(proj, filteredOrder, remainingMembers),
        updatedAt: Date.now(),
      });
    }
  });

  notifyProjectLibraryChanged();
}

/**
 * Persists custom visual ordering for pages inside a project.
 *
 * @param projectId - Target project ID.
 * @param orderedJobIds - Complete list of member job IDs in their desired sequence.
 * @returns Resolves once sequence indices are updated.
 */
export async function reorderProjectPages(projectId: number, orderedJobIds: number[]): Promise<void> {
  await db.transaction('rw', db.translationJobs, db.projectFolders, async () => {
    for (let index = 0; index < orderedJobIds.length; index++) {
      await db.translationJobs.update(orderedJobIds[index], {
        projectOrder: index,
      });
    }

    await db.projectFolders.update(projectId, {
      customOrder: orderedJobIds,
      updatedAt: Date.now(),
    });
  });

  notifyProjectLibraryChanged();
}

/**
 * Aggregates high-level translation metrics for a project.
 *
 * @param projectId - Primary key ID of the project.
 * @returns Aggregated progress counts, bubble statistics, and languages.
 */
export async function getProjectStats(projectId: number): Promise<ProjectStats> {
  const jobs = await db.translationJobs.where('folderId').equals(projectId).toArray();
  const jobIds = jobs.flatMap((j) => (j.id !== undefined ? [j.id] : []));

  let translatedCount = 0;
  let pendingCount = 0;
  let errorCount = 0;
  const langSet = new Set<string>();

  for (const job of jobs) {
    if (job.status === 'completed') translatedCount++;
    else if (job.status === 'error') errorCount++;
    else pendingCount++;

    if (job.targetLang) langSet.add(job.targetLang);
  }

  const images = jobIds.length > 0 ? await db.images.where('jobId').anyOf(jobIds).toArray() : [];
  let totalBytes = 0;
  const imageIds: number[] = [];

  for (const img of images) {
    if (img.id !== undefined) imageIds.push(img.id);
    if (img.rawImageBlob && typeof img.rawImageBlob.size === 'number') {
      totalBytes += img.rawImageBlob.size;
    }
    if (img.translatedImageBlob && typeof img.translatedImageBlob.size === 'number') {
      totalBytes += img.translatedImageBlob.size;
    }
    // The page delivered to the content script is stored too, and it is usually the largest of the
    // three because it is a lossless PNG of the whole page. Leaving it out made the meter report a
    // user's usage as roughly a third lower than it is.
    if (img.bakedImageBlob && typeof img.bakedImageBlob.size === 'number') {
      totalBytes += img.bakedImageBlob.size;
    }
  }

  const textBlockCount = imageIds.length > 0 ? await db.textBlocks.where('imageId').anyOf(imageIds).count() : 0;

  return {
    pageCount: jobs.length,
    translatedCount,
    pendingCount,
    errorCount,
    totalBytes,
    totalTextBlocks: textBlockCount,
    languages: Array.from(langSet),
  };
}

/**
 * Queries current browser disk usage and quota estimates.
 *
 * @returns Standardized usage statistics in bytes, megabytes, and percentage.
 */
export async function getStorageQuota(): Promise<StorageQuotaInfo> {
  let persisted = false;
  let usage = 0;
  let quota = 0;

  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      persisted = (await navigator.storage.persisted?.()) ?? false;
      const estimate = await navigator.storage.estimate?.();
      usage = estimate?.usage || 0;
      quota = estimate?.quota || 0;
    } catch (err) {
      console.warn('[ProjectStore] Failed to query storage estimate:', err);
    }
  }

  const usedMB = Math.round(usage / BYTES_PER_MB);
  const quotaMB = Math.round(quota / BYTES_PER_MB);
  const usagePercent = quota > 0 ? Math.min(100, Math.round((usage / quota) * 100)) : 0;

  return {
    persisted,
    usedBytes: usage,
    quotaBytes: quota,
    usedMB,
    quotaMB,
    usagePercent,
  };
}

/**
 * Requests persistent storage from the browser to safeguard manga projects from eviction.
 *
 * @returns True if the browser granted persistent storage.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    try {
      return await navigator.storage.persist();
    } catch (err) {
      console.warn('[ProjectStore] Failed to request persistent storage:', err);
    }
  }
  return false;
}
