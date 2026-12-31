import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../../db';
import {
  createProject,
  deleteProject,
  renameProject,
  setProjectCover,
  addJobsToProject,
  removeJobsFromProject,
  reorderProjectPages,
  getProjectStats,
  getStorageQuota,
  updateProjectStoryContext,
  requestPersistentStorage,
} from './projectStore';
import { getProjectLibraryRevision } from '../../shared/libraryRevision';
import { MAX_STORY_CONTEXT_CHARS } from '../../shared/storyContext';

const NOW = 1729800000000;

async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

beforeEach(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  await clearDatabase();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await clearDatabase();
});

describe('projectStore database operations', () => {
  it.each([
    {
      name: 'incremented default titles',
      titles: [undefined, undefined],
      expectedTitles: ['Untitled Manga 1', 'Untitled Manga 2'],
      description: undefined,
      expectedDescription: '',
    },
    {
      name: 'custom title and description',
      titles: ['Berserk Ch 375'],
      expectedTitles: ['Berserk Ch 375'],
      description: 'Dark fantasy manga chapter',
      expectedDescription: 'Dark fantasy manga chapter',
    },
    {
      name: 'whitespace-only title fallback',
      titles: ['   '],
      expectedTitles: ['Untitled Manga 1'],
      description: undefined,
      expectedDescription: '',
    },
    {
      name: 'trimmed title and description',
      titles: ['  Trimmed  '],
      expectedTitles: ['Trimmed'],
      description: '  Notes  ',
      expectedDescription: 'Notes',
    },
  ])('creates project with $name', async ({ titles, expectedTitles, description, expectedDescription }) => {
    const ids: number[] = [];
    for (const title of titles) {
      ids.push(await createProject(title, description));
    }

    for (let i = 0; i < ids.length; i++) {
      const project = await db.projectFolders.get(ids[i]);
      expect(project?.title).toBe(expectedTitles[i]);
      expect(project?.description).toBe(expectedDescription);
      expect(project?.isFavorite).toBe(false);
      expect(project?.timestamp).toBe(NOW);
      expect(project?.updatedAt).toBe(NOW);
      expect(project?.customOrder).toEqual([]);
    }
  });

  it('renames project and updates updatedAt timestamp', async () => {
    const id = await createProject('Draft Project');
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 5000);

    await renameProject(id, 'Final Chapter 1');
    const p = await db.projectFolders.get(id);

    expect(p?.title).toBe('Final Chapter 1');
    expect(p?.updatedAt).toBe(NOW + 5000);
  });

  it('sets explicit cover job on project', async () => {
    const id = await createProject('Solo Leveling');
    await setProjectCover(id, 42);

    const p = await db.projectFolders.get(id);
    expect(p?.coverJobId).toBe(42);
  });

  it('adds jobs to project with sequential projectOrder', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;

    await addJobsToProject(projectId, [j1, j2]);

    const updatedJ1 = await db.translationJobs.get(j1);
    const updatedJ2 = await db.translationJobs.get(j2);
    const proj = await db.projectFolders.get(projectId);

    expect(updatedJ1?.folderId).toBe(projectId);
    expect(updatedJ1?.projectOrder).toBe(0);
    expect(updatedJ2?.folderId).toBe(projectId);
    expect(updatedJ2?.projectOrder).toBe(1);
    expect(proj?.customOrder).toEqual([j1, j2]);
    expect(proj?.coverJobId).toBe(j1);
  });

  it('removes jobs from project unlinking them to library', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;

    await addJobsToProject(projectId, [j1, j2]);
    await removeJobsFromProject([j1]);

    const unlinkedJ1 = await db.translationJobs.get(j1);
    const keptJ2 = await db.translationJobs.get(j2);
    const proj = await db.projectFolders.get(projectId);

    expect(unlinkedJ1?.folderId).toBeUndefined();
    expect(unlinkedJ1?.projectOrder).toBeUndefined();
    expect(keptJ2?.folderId).toBe(projectId);
    expect(proj?.customOrder).toEqual([j2]);
    expect(proj?.coverJobId).toBe(j2);
  });

  it('reorders pages sequentially according to ordered array', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j3 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;

    await addJobsToProject(projectId, [j1, j2, j3]);
    await reorderProjectPages(projectId, [j3, j1, j2]);

    expect((await db.translationJobs.get(j3))?.projectOrder).toBe(0);
    expect((await db.translationJobs.get(j1))?.projectOrder).toBe(1);
    expect((await db.translationJobs.get(j2))?.projectOrder).toBe(2);
    expect((await db.projectFolders.get(projectId))?.customOrder).toEqual([j3, j1, j2]);
  });

  it.each([
    { name: 'unlinking a project with jobs', cascade: false, withJob: true },
    { name: 'cascading a project with jobs', cascade: true, withJob: true },
    { name: 'unlinking an empty project', cascade: false, withJob: false },
    { name: 'cascading an empty project', cascade: true, withJob: false },
  ])('deletes project by $name', async ({ cascade, withJob }) => {
    const projectId = await createProject('Project 1');
    let jobId: number | undefined;
    if (withJob) {
      jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
      await addJobsToProject(projectId, [jobId]);
    }

    await deleteProject(projectId, cascade);

    expect(await db.projectFolders.get(projectId)).toBeUndefined();
    if (jobId !== undefined) {
      const job = await db.translationJobs.get(jobId);
      if (cascade) {
        expect(job).toBeUndefined();
      } else {
        expect(job).toBeDefined();
        expect(job?.folderId).toBeUndefined();
      }
    }
  });

  it('computes accurate project statistics', async () => {
    const projectId = await createProject('One Piece');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed', targetLang: 'VI' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'error', targetLang: 'VI' }))!;
    const j3 = (await db.translationJobs.add({ timestamp: NOW, status: 'queued', targetLang: 'EN' }))!;

    await addJobsToProject(projectId, [j1, j2, j3]);

    const fakeBlob = { size: 5, type: 'image/png' } as unknown as Blob;
    const imgId = (await db.images.add({ jobId: j1, rawImageBlob: fakeBlob, translatedImageBlob: fakeBlob }))!;
    await db.textBlocks.add({
      imageId: imgId,
      originalText: 'Hello',
      translatedText: 'Xin chao',
      posX: 10,
      posY: 10,
      width: 100,
      height: 50,
      fontSize: 16,
      fontFamily: 'WildWords',
      color: '#000000',
    });

    const stats = await getProjectStats(projectId);

    expect(stats.pageCount).toBe(3);
    expect(stats.translatedCount).toBe(1);
    expect(stats.errorCount).toBe(1);
    expect(stats.pendingCount).toBe(1);
    expect(stats.totalTextBlocks).toBe(1);
    expect(stats.languages.sort()).toEqual(['EN', 'VI']);
    expect(stats.totalBytes).toBe(10);
  });

  it('counts the delivered page in the storage total', async () => {
    const projectId = await createProject('One Piece');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed', targetLang: 'VI' }))!;
    await addJobsToProject(projectId, [jobId]);

    // Three full-page images are stored per job: the source, the inpainted plate, and the page
    // delivered to the content script. The meter counted only the first two, so it under-reported a
    // user's real usage by one image per page - on a 40-page chapter that is the largest of the three.
    const blob = (size: number) => ({ size, type: 'image/png' }) as unknown as Blob;
    await db.images.add({
      jobId,
      rawImageBlob: blob(5),
      translatedImageBlob: blob(7),
      bakedImageBlob: blob(11),
    });

    const stats = await getProjectStats(projectId);

    expect(stats.totalBytes).toBe(23);
  });

  it('notifies project views after every mutation', async () => {
    let lastRevision = getProjectLibraryRevision();
    const expectBump = (): void => {
      const current = getProjectLibraryRevision();
      expect(current).toBeGreaterThan(lastRevision);
      lastRevision = current;
    };

    const projectId = await createProject('Chapter 1');
    expectBump();

    await renameProject(projectId, 'Chapter 1 Revised');
    expectBump();

    await setProjectCover(projectId, 7);
    expectBump();

    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [jobId]);
    expectBump();

    await reorderProjectPages(projectId, [jobId]);
    expectBump();

    await removeJobsFromProject([jobId]);
    expectBump();

    await deleteProject(projectId, false);
    expectBump();
  });

  it.each(['', '   '])('ignores rename with blank title %j without bumping the revision', async (title) => {
    const projectId = await createProject('Draft Project');
    const before = getProjectLibraryRevision();

    await renameProject(projectId, title);

    const project = await db.projectFolders.get(projectId);
    expect(project?.title).toBe('Draft Project');
    expect(project?.updatedAt).toBe(NOW);
    expect(getProjectLibraryRevision()).toBe(before);
  });

  it('ignores addJobsToProject with an empty job list', async () => {
    const projectId = await createProject('Chapter 1');
    const before = getProjectLibraryRevision();

    await addJobsToProject(projectId, []);

    expect(getProjectLibraryRevision()).toBe(before);
    expect((await db.projectFolders.get(projectId))?.customOrder).toEqual([]);
  });

  it('ignores addJobsToProject for a missing project', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const before = getProjectLibraryRevision();

    await addJobsToProject(999, [jobId]);

    expect(getProjectLibraryRevision()).toBe(before);
    expect((await db.translationJobs.get(jobId))?.folderId).toBeUndefined();
  });

  it('appends jobs to an existing project while preserving its cover and order', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j3 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [j1, j2]);
    await setProjectCover(projectId, j2);

    await addJobsToProject(projectId, [j3]);

    expect((await db.translationJobs.get(j3))?.projectOrder).toBe(2);
    const project = await db.projectFolders.get(projectId);
    expect(project?.customOrder).toEqual([j1, j2, j3]);
    expect(project?.coverJobId).toBe(j2);
  });

  it('preserves existing members when adding jobs to a project with an empty customOrder', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j3 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [j1, j2]);
    await reorderProjectPages(projectId, []);

    await addJobsToProject(projectId, [j3]);

    const project = await db.projectFolders.get(projectId);
    expect(project?.customOrder).toEqual([j1, j2, j3]);
    expect(project?.coverJobId).toBe(j1);
  });

  it('does not duplicate an existing member when adding it again', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [j1, j2]);

    await addJobsToProject(projectId, [j1]);

    expect((await db.projectFolders.get(projectId))?.customOrder).toEqual([j1, j2]);
    expect((await db.translationJobs.get(j1))?.projectOrder).toBe(0);
    expect((await db.translationJobs.get(j2))?.projectOrder).toBe(1);
  });

  it('appends a re-added page after existing members without colliding projectOrder', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [j1, j2]);

    await removeJobsFromProject([j1]);
    await addJobsToProject(projectId, [j1]);

    const first = await db.translationJobs.get(j1);
    const second = await db.translationJobs.get(j2);
    expect(second?.projectOrder).toBe(1);
    expect(first?.projectOrder).toBe(2);
    expect((await db.projectFolders.get(projectId))?.customOrder).toEqual([j2, j1]);
    const members = await db.translationJobs.where('folderId').equals(projectId).sortBy('projectOrder');
    expect(members.map((member) => member.id)).toEqual([j2, j1]);
  });

  it('removes a moved job from the source project custom order and cover', async () => {
    const sourceId = await createProject('Source');
    const targetId = await createProject('Target');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(sourceId, [j1]);

    await addJobsToProject(targetId, [j1]);

    const source = await db.projectFolders.get(sourceId);
    const target = await db.projectFolders.get(targetId);
    expect(source?.customOrder).toEqual([]);
    expect(source?.coverJobId).toBeUndefined();
    expect(target?.customOrder).toEqual([j1]);
    expect(target?.coverJobId).toBe(j1);
    expect((await db.translationJobs.get(j1))?.folderId).toBe(targetId);
  });

  it('replaces the source cover with a remaining member when the cover job moves', async () => {
    const sourceId = await createProject('Source');
    const targetId = await createProject('Target');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(sourceId, [j1, j2]);

    await addJobsToProject(targetId, [j1]);

    const source = await db.projectFolders.get(sourceId);
    expect(source?.customOrder).toEqual([j2]);
    expect(source?.coverJobId).toBe(j2);
    expect((await db.translationJobs.get(j2))?.folderId).toBe(sourceId);
  });

  it('resolves the cover fallback from remaining members when customOrder is missing', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [j1, j2]);
    await db.projectFolders.update(projectId, { coverJobId: j1, customOrder: undefined });

    await removeJobsFromProject([j1]);

    const project = await db.projectFolders.get(projectId);
    expect(project?.customOrder).toEqual([]);
    expect(project?.coverJobId).toBe(j2);
  });

  it('skips stale customOrder ids when falling back to a remaining cover member', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [j1, j2]);
    await db.projectFolders.update(projectId, { coverJobId: j1, customOrder: [9999, j1, j2] });

    await removeJobsFromProject([j1]);

    const project = await db.projectFolders.get(projectId);
    expect(project?.customOrder).toEqual([9999, j2]);
    expect(project?.coverJobId).toBe(j2);
  });

  it('ignores removeJobsFromProject with an empty job list', async () => {
    const before = getProjectLibraryRevision();
    await removeJobsFromProject([]);
    expect(getProjectLibraryRevision()).toBe(before);
  });

  it('keeps the cover when removing a non-cover job', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j3 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [j1, j2, j3]);

    await removeJobsFromProject([j2]);

    const project = await db.projectFolders.get(projectId);
    expect(project?.customOrder).toEqual([j1, j3]);
    expect(project?.coverJobId).toBe(j1);
  });

  it('clears the cover when removing every job from a project', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [j1, j2]);

    await removeJobsFromProject([j1, j2]);

    const project = await db.projectFolders.get(projectId);
    expect(project?.customOrder).toEqual([]);
    expect(project?.coverJobId).toBeUndefined();
  });

  it('leaves an unassigned job unlinked when removing it', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;

    await removeJobsFromProject([jobId]);

    const job = await db.translationJobs.get(jobId);
    expect(job?.folderId).toBeUndefined();
    expect(job?.projectOrder).toBeUndefined();
    expect(await db.projectFolders.count()).toBe(0);
  });

  it('clears customOrder when reordering with an empty list', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [j1, j2]);

    await reorderProjectPages(projectId, []);

    expect((await db.projectFolders.get(projectId))?.customOrder).toEqual([]);
    expect((await db.translationJobs.get(j1))?.projectOrder).toBe(0);
    expect((await db.translationJobs.get(j2))?.projectOrder).toBe(1);
  });

  it('reorders only the jobs listed in a partial order', async () => {
    const projectId = await createProject('Chapter 1');
    const j1 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j2 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    const j3 = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [j1, j2, j3]);

    await reorderProjectPages(projectId, [j3, j1]);

    expect((await db.translationJobs.get(j3))?.projectOrder).toBe(0);
    expect((await db.translationJobs.get(j1))?.projectOrder).toBe(1);
    expect((await db.translationJobs.get(j2))?.projectOrder).toBe(1);
    expect((await db.projectFolders.get(projectId))?.customOrder).toEqual([j3, j1]);
  });

  it('records a non-member job id in customOrder and projectOrder', async () => {
    const projectId = await createProject('Chapter 1');
    const outsideJob = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;

    await reorderProjectPages(projectId, [outsideJob]);

    expect((await db.projectFolders.get(projectId))?.customOrder).toEqual([outsideJob]);
    expect((await db.translationJobs.get(outsideJob))?.projectOrder).toBe(0);
  });

  it('returns zeroed statistics for an empty project', async () => {
    const projectId = await createProject('Empty');
    expect(await getProjectStats(projectId)).toEqual({
      pageCount: 0, translatedCount: 0, pendingCount: 0, errorCount: 0,
      totalBytes: 0, totalTextBlocks: 0, languages: [],
    });
  });

  it('counts jobs without targetLang as pending and omits languages', async () => {
    const projectId = await createProject('Chapter 1');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'processing' }))!;
    await addJobsToProject(projectId, [jobId]);

    const stats = await getProjectStats(projectId);

    expect(stats.pendingCount).toBe(1);
    expect(stats.languages).toEqual([]);
  });

  it('ignores images with missing blobs in statistics', async () => {
    const projectId = await createProject('Chapter 1');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [jobId]);
    await db.images.add({ jobId } as any);

    const stats = await getProjectStats(projectId);

    expect(stats.totalBytes).toBe(0);
    expect(stats.totalTextBlocks).toBe(0);
  });

  it('sums bytes and text blocks across multiple images per job', async () => {
    const projectId = await createProject('Chapter 1');
    const jobId = (await db.translationJobs.add({ timestamp: NOW, status: 'completed' }))!;
    await addJobsToProject(projectId, [jobId]);
    const blob = (size: number) => ({ size, type: 'image/png' }) as unknown as Blob;
    const img1 = (await db.images.add({ jobId, rawImageBlob: blob(5) }))!;
    const img2 = (await db.images.add({ jobId, rawImageBlob: blob(7) }))!;
    const block = {
      originalText: 'a', translatedText: 'b', posX: 0, posY: 0, width: 10, height: 10,
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    };
    await db.textBlocks.bulkAdd([
      { ...block, imageId: img1 },
      { ...block, imageId: img1 },
      { ...block, imageId: img2 },
    ]);

    const stats = await getProjectStats(projectId);

    expect(stats.totalBytes).toBe(12);
    expect(stats.totalTextBlocks).toBe(3);
  });

  it('returns persisted storage usage and quota estimates', async () => {
    const MB = 1024 * 1024;
    vi.stubGlobal('navigator', {
      storage: {
        persisted: vi.fn().mockResolvedValue(true),
        estimate: vi.fn().mockResolvedValue({ usage: 50 * MB, quota: 100 * MB }),
      },
    });

    expect(await getStorageQuota()).toEqual({
      persisted: true, usedBytes: 50 * MB, quotaBytes: 100 * MB,
      usedMB: 50, quotaMB: 100, usagePercent: 50,
    });
  });

  it('clamps storage usage percent at 100', async () => {
    const MB = 1024 * 1024;
    vi.stubGlobal('navigator', {
      storage: {
        persisted: vi.fn().mockResolvedValue(false),
        estimate: vi.fn().mockResolvedValue({ usage: 200 * MB, quota: 100 * MB }),
      },
    });

    expect((await getStorageQuota()).usagePercent).toBe(100);
  });

  it('warns and returns zeros when the storage query throws', async () => {
    const error = new Error('denied');
    vi.stubGlobal('navigator', {
      storage: {
        persisted: vi.fn().mockRejectedValue(error),
        estimate: vi.fn(),
      },
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await getStorageQuota()).toEqual({
      persisted: false, usedBytes: 0, quotaBytes: 0, usedMB: 0, quotaMB: 0, usagePercent: 0,
    });
    expect(warnSpy).toHaveBeenCalledWith('[ProjectStore] Failed to query storage estimate:', error);
  });

  it('returns zeros when navigator.storage is unavailable', async () => {
    vi.stubGlobal('navigator', {});
    expect(await getStorageQuota()).toEqual({
      persisted: false, usedBytes: 0, quotaBytes: 0, usedMB: 0, quotaMB: 0, usagePercent: 0,
    });
  });

  it.each([
    { name: 'granted', storage: () => ({ persist: vi.fn().mockResolvedValue(true) }), expected: true, warns: false },
    { name: 'denied', storage: () => ({ persist: vi.fn().mockResolvedValue(false) }), expected: false, warns: false },
    { name: 'the API is missing', storage: () => ({}), expected: false, warns: false },
    { name: 'the request rejects', storage: () => ({ persist: vi.fn().mockRejectedValue(new Error('nope')) }), expected: false, warns: true },
  ])('requestPersistentStorage returns $expected when $name', async ({ storage, expected, warns }) => {
    vi.stubGlobal('navigator', { storage: storage() });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await requestPersistentStorage()).toBe(expected);
    if (warns) {
      expect(warnSpy).toHaveBeenCalledWith('[ProjectStore] Failed to request persistent storage:', expect.any(Error));
    } else {
      expect(warnSpy).not.toHaveBeenCalled();
    }
  });

  it('updates the project story context with normalized text, timestamps, and a library notification', async () => {
    const projectId = await createProject('Chapter 1');
    const revisionBefore = getProjectLibraryRevision();

    await updateProjectStoryContext(projectId, '  Hero is a knight.\r\nVillain is a duke.  ');

    const project = await db.projectFolders.get(projectId);
    expect(project?.storyContext).toBe('Hero is a knight.\nVillain is a duke.');
    expect(project?.storyContextUpdatedAt).toBe(NOW);
    expect(project?.updatedAt).toBe(NOW);
    expect(getProjectLibraryRevision()).toBeGreaterThan(revisionBefore);
  });

  it('caps the stored story context at MAX_STORY_CONTEXT_CHARS', async () => {
    const projectId = await createProject('Chapter 1');

    await updateProjectStoryContext(projectId, 'a'.repeat(MAX_STORY_CONTEXT_CHARS + 500));

    const project = await db.projectFolders.get(projectId);
    expect(project?.storyContext).toHaveLength(MAX_STORY_CONTEXT_CHARS);
  });

  it('saves a clamped span alongside the note', async () => {
    const projectId = await createProject('Chapter 1');

    await updateProjectStoryContext(projectId, 'Hero is a knight.', {
      maxPages: 99,
      linesPerPage: 0,
    });

    const project = await db.projectFolders.get(projectId);
    expect(project?.storyContext).toBe('Hero is a knight.');
    expect(project?.storyContextMaxPages).toBe(30);
    expect(project?.storyContextLinesPerPage).toBe(1);
    expect(project?.storyContextUpdatedAt).toBe(NOW);
  });

  it('leaves the span untouched when only the note is updated', async () => {
    const projectId = await createProject('Chapter 1');
    await updateProjectStoryContext(projectId, 'Hero.', {
      maxPages: 5,
      linesPerPage: 3,
    });

    await updateProjectStoryContext(projectId, 'Updated note.');

    const project = await db.projectFolders.get(projectId);
    expect(project?.storyContext).toBe('Updated note.');
    expect(project?.storyContextMaxPages).toBe(5);
    expect(project?.storyContextLinesPerPage).toBe(3);
  });

  it('removes the story context with the deleted project row', async () => {
    const projectId = await createProject('Chapter 1');
    await updateProjectStoryContext(projectId, 'Hero is a knight.');

    await deleteProject(projectId, false);

    expect(await db.projectFolders.get(projectId)).toBeUndefined();
  });
});
