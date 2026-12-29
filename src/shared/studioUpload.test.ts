import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db';
import {
  BatchUploadError,
  StudioUploadError,
  collectFolderUploadFiles,
  compareNaturalPaths,
  formatStudioUploadError,
  getUploadDisplayName,
  isSupportedStudioImage,
  uploadStudioPage,
  uploadStudioPagesBatch,
  type BatchUploadProgress,
} from './studioUpload';

const sendMessage = vi.fn();

/**
 * Builds a File carrying a folder-relative path, matching `<input webkitdirectory>` output.
 * @param relativePath Path including the selected root folder.
 * @param type MIME type; defaults to PNG.
 * @param content File contents; defaults to non-empty pixels.
 * @returns File whose `webkitRelativePath` is set.
 */
function folderFile(relativePath: string, type = 'image/png', content = 'pixels'): File {
  const name = relativePath.split('/').pop() ?? relativePath;
  const file = new File([content], name, { type });
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
  return file;
}

/**
 * Removes upload records between tests.
 * @returns Resolves when the two upload tables are empty.
 */
async function clearUploads(): Promise<void> {
  await db.transaction('rw', db.translationJobs, db.images, async () => {
    await db.images.clear();
    await db.translationJobs.clear();
  });
}

beforeEach(async () => {
  await clearUploads();
  sendMessage.mockReset();
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await clearUploads();
});

describe('uploadStudioPage', () => {
  it('commits job and raw image before sending one addressed queue request', async () => {
    const file = new File(['page pixels'], 'page.png', { type: 'image/png' });
    sendMessage.mockImplementation(async (message) => {
      expect(await db.translationJobs.get(message.payload.jobId)).toMatchObject({ status: 'queued', srcUrl: file.name });
      expect(await db.images.where({ jobId: message.payload.jobId }).count()).toBe(1);
      return { status: 'queued' };
    });

    const jobId = await uploadStudioPage(file);

    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
      target: 'background', source: 'dashboard', request: true,
      type: 'ENQUEUE_STUDIO_JOB', payload: { jobId },
    });
    expect((await db.images.where({ jobId }).first())?.rawImageBlob).toBeDefined();
    expect((await db.translationJobs.get(jobId))?.status).toBe('queued');
  });

  it('waits for queue acknowledgement before resolving', async () => {
    let acknowledge!: (value: { status: string }) => void;
    sendMessage.mockReturnValue(new Promise((resolve) => { acknowledge = resolve; }));
    let resolved = false;
    const upload = uploadStudioPage(new File(['pixels'], 'page.png', { type: 'image/png' })).then((id) => {
      resolved = true;
      return id;
    });
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(resolved).toBe(false);
    acknowledge({ status: 'queued' });
    await upload;
    expect(resolved).toBe(true);
  });

  it('rolls back job creation when storing the raw image fails and never queues', async () => {
    vi.spyOn(db.images, 'add').mockRejectedValueOnce(new Error('Image write failed'));
    await expect(uploadStudioPage(new File(['pixels'], 'page.png', { type: 'image/png' }))).rejects.toThrow('Image write failed');
    expect(await db.translationJobs.count()).toBe(0);
    expect(await db.images.count()).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['missing acknowledgement', undefined, undefined],
    ['worker error', { status: 'error', error: 'Queue unavailable' }, 'Queue unavailable'],
  ])('retains raw page and marks job errored on %s', async (_label, response, reason) => {
    sendMessage.mockResolvedValueOnce(response);
    const error = await uploadStudioPage(new File(['pixels'], 'page.png', { type: 'image/png' })).catch((err) => err);
    expect(error).toBeInstanceOf(StudioUploadError);
    expect(error.code).toBe('queue-rejected');
    expect(error.params).toEqual({ reason });
    expect((await db.translationJobs.toArray())[0].status).toBe('error');
    expect(await db.images.count()).toBe(1);
  });

  it('surfaces rejected runtime messages and keeps failed upload retryable', async () => {
    sendMessage.mockRejectedValueOnce(new Error('Message port closed'));
    const error = await uploadStudioPage(new File(['pixels'], 'page.png', { type: 'image/png' })).catch((err) => err);
    expect(error).toBeInstanceOf(StudioUploadError);
    expect(error.code).toBe('queue-rejected');
    expect(error.params).toEqual({ reason: 'Message port closed' });
    expect((await db.translationJobs.toArray())[0].status).toBe('error');
    expect(await db.images.count()).toBe(1);
  });

  it('rejects an unsupported format before persistence or messaging', async () => {
    const error = await uploadStudioPage(
      new File(['<svg/>'], 'vector.svg', { type: 'image/svg+xml' })
    ).catch((err) => err);
    expect(error).toBeInstanceOf(StudioUploadError);
    expect(error.code).toBe('unsupported-format');
    expect(error.params).toEqual({ fileName: 'vector.svg' });
    expect(await db.translationJobs.count()).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    new File(['not image'], 'page.txt', { type: 'text/plain' }),
    new File([], 'empty.png', { type: 'image/png' }),
  ])('rejects invalid input before persistence or messaging', async (file) => {
    const error = await uploadStudioPage(file).catch((err) => err);
    expect(error).toBeInstanceOf(StudioUploadError);
    expect(error.code).toBe('invalid-file');
    expect(await db.translationJobs.count()).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe('isSupportedStudioImage', () => {
  it.each([
    ['PNG MIME', new File(['x'], 'p.png', { type: 'image/png' })],
    ['JPEG MIME', new File(['x'], 'p.jpg', { type: 'image/jpeg' })],
    ['WebP MIME', new File(['x'], 'p.webp', { type: 'image/webp' })],
    ['AVIF MIME', new File(['x'], 'p.avif', { type: 'image/avif' })],
    ['empty MIME with valid .png ext', new File(['x'], 'page.png', { type: '' })],
    ['empty MIME with valid .jpeg ext', new File(['x'], 'page.jpeg', { type: '' })],
    ['empty MIME with valid .webp ext', new File(['x'], 'page.webp', { type: '' })],
    ['empty MIME with valid .avif ext', new File(['x'], 'page.avif', { type: '' })],
    ['uppercase .JPG ext', new File(['x'], 'PAGE.JPG', { type: '' })],
    ['uppercase MIME', new File(['x'], 'p.png', { type: 'IMAGE/PNG' })],
  ])('accepts supported format: %s', (_label, file) => {
    expect(isSupportedStudioImage(file)).toBe(true);
  });

  it.each([
    ['SVG MIME', new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' })],
    ['SVG ext with image/xml', new File(['<svg/>'], 'icon.svg', { type: 'image/xml' })],
    ['SVG MIME with .png name', new File(['<svg/>'], 'page.png', { type: 'image/svg+xml' })],
    ['GIF MIME', new File(['GIF89a'], 'anim.gif', { type: 'image/gif' })],
    ['GIF MIME with .png name', new File(['GIF89a'], 'page.png', { type: 'image/gif' })],
    ['GIF ext with empty MIME', new File(['GIF89a'], 'anim.gif', { type: '' })],
    ['BMP MIME', new File(['BM'], 'pic.bmp', { type: 'image/bmp' })],
    ['Text file', new File(['hello'], 'doc.txt', { type: 'text/plain' })],
    ['Zero-byte PNG', new File([], 'empty.png', { type: 'image/png' })],
    ['Null file', null],
  ])('rejects unsupported format: %s', (_label, file) => {
    expect(isSupportedStudioImage(file as File)).toBe(false);
  });
});

describe('compareNaturalPaths', () => {
  it.each([
    ['page2.png', 'page10.png', -1],
    ['page10.png', 'page2.png', 1],
    ['Chapter 2/page1.png', 'Chapter 10/page1.png', -1],
    ['Chapter 1/page2.png', 'Chapter 1/page10.png', -1],
    ['Page2.png', 'page10.png', -1],
    ['page01.png', 'page1.png', 1],
    ['page1.png', 'page1.png', 0],
    ['page1.png', 'pageA.png', -1],
    ['page1', 'page1/extra', -1],
    ['Page.png', 'page.png', -1],
    ['', '', 0],
    ['', 'a', -1],
  ])('orders %s against %s as %i', (a, b, expected) => {
    expect(Math.sign(compareNaturalPaths(a, b))).toBe(expected);
  });
});

describe('getUploadDisplayName', () => {
  it('prefers the folder-relative path and falls back to the file name', () => {
    expect(getUploadDisplayName(folderFile('Chapter 1/page1.png'))).toBe('Chapter 1/page1.png');
    expect(getUploadDisplayName(new File(['pixels'], 'page1.png', { type: 'image/png' }))).toBe('page1.png');
  });
});

describe('collectFolderUploadFiles', () => {
  it('filters unsupported files and sorts supported images by natural relative path', () => {
    const files = [
      folderFile('Chapter 10/page1.png'),
      folderFile('Chapter 2/page10.png'),
      folderFile('Chapter 2/notes.txt', 'text/plain'),
      folderFile('Chapter 2/page2.png'),
      folderFile('Chapter 2/cover.svg', 'image/svg+xml'),
      folderFile('Chapter 2/page1.png'),
      folderFile('Chapter 2/.DS_Store', ''),
      folderFile('Chapter 2/page3.webp', 'image/webp'),
    ];

    const selection = collectFolderUploadFiles(files);

    expect(selection.files.map((file) => file.webkitRelativePath)).toEqual([
      'Chapter 2/page1.png',
      'Chapter 2/page2.png',
      'Chapter 2/page3.webp',
      'Chapter 2/page10.png',
      'Chapter 10/page1.png',
    ]);
    expect(selection.skippedCount).toBe(3);
  });

  it('orders nested directories by path before file name', () => {
    const files = [
      folderFile('ch2/page1.png'),
      folderFile('ch1/page1.png'),
      folderFile('ch1/extra/page1.png'),
      folderFile('ch10/page1.png'),
    ];

    expect(collectFolderUploadFiles(files).files.map((file) => file.webkitRelativePath)).toEqual([
      'ch1/extra/page1.png',
      'ch1/page1.png',
      'ch2/page1.png',
      'ch10/page1.png',
    ]);
  });

  it('falls back to file name order for multi-file selections without relative paths', () => {
    const files = [
      new File(['p'], 'page10.png', { type: 'image/png' }),
      new File(['p'], 'page2.png', { type: 'image/png' }),
      new File(['p'], 'page1.png', { type: 'image/png' }),
    ];

    expect(collectFolderUploadFiles(files).files.map((file) => file.name)).toEqual([
      'page1.png',
      'page2.png',
      'page10.png',
    ]);
  });

  it.each([
    ['no supported images', [
      folderFile('Chapter 1/readme.txt', 'text/plain'),
      folderFile('Chapter 1/cover.svg', 'image/svg+xml'),
      folderFile('Chapter 1/empty.png', 'image/png', ''),
    ], 3],
    ['an empty selection', [], 0],
  ])('returns an empty selection for %s', (_label, files, skippedCount) => {
    expect(collectFolderUploadFiles(files)).toEqual({ files: [], skippedCount });
  });
});

describe('uploadStudioPagesBatch', () => {
  it('rejects empty file list', async () => {
    for (const input of [[], null]) {
      const error = await uploadStudioPagesBatch(input as any).catch((err) => err);
      expect(error).toBeInstanceOf(StudioUploadError);
      expect(error.code).toBe('empty-selection');
    }
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['zero-byte file', new File([], 'empty.png', { type: 'image/png' })],
    ['non-image file', new File(['hello'], 'doc.txt', { type: 'text/plain' })],
  ])('rejects batch with a %s before persisting', async (_label, file) => {
    const error = await uploadStudioPagesBatch([file]).catch((err) => err);
    expect(error).toBeInstanceOf(StudioUploadError);
    expect(error.code).toBe('invalid-file');
    expect(await db.translationJobs.count()).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('rejects batch before persisting if any file format is unsupported', async () => {
    const files = [
      new File(['data1'], 'p1.png', { type: 'image/png' }),
      new File(['<svg/>'], 'vector.svg', { type: 'image/svg+xml' }),
      new File(['data2'], 'p2.jpg', { type: 'image/jpeg' }),
    ];

    const error = await uploadStudioPagesBatch(files).catch((err) => err);
    expect(error).toBeInstanceOf(StudioUploadError);
    expect(error.code).toBe('unsupported-format');
    expect(error.params).toEqual({ fileName: 'vector.svg' });
    expect(await db.translationJobs.count()).toBe(0);
    expect(await db.images.count()).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('uploads multiple pages sequentially, notifying progress for each', async () => {
    const files = [
      new File(['data1'], 'page1.png', { type: 'image/png' }),
      new File(['data2'], 'page2.webp', { type: 'image/webp' }),
      new File(['data3'], 'page3.jpg', { type: 'image/jpeg' }),
    ];

    sendMessage.mockResolvedValue({ status: 'queued' });
    const progressLog: BatchUploadProgress[] = [];

    const jobIds = await uploadStudioPagesBatch(files, (p) => progressLog.push(p));

    expect(jobIds).toHaveLength(3);
    expect(progressLog).toEqual([
      { current: 1, total: 3, currentFileName: 'page1.png' },
      { current: 2, total: 3, currentFileName: 'page2.webp' },
      { current: 3, total: 3, currentFileName: 'page3.jpg' },
    ]);

    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(await db.translationJobs.count()).toBe(3);
    expect(await db.images.count()).toBe(3);
  });

  it('preserves already queued jobs in BatchUploadError when a later page fails', async () => {
    const files = [
      new File(['data1'], 'page1.png', { type: 'image/png' }),
      new File(['data2'], 'page2.png', { type: 'image/png' }),
    ];

    sendMessage
      .mockResolvedValueOnce({ status: 'queued' })
      .mockRejectedValueOnce(new Error('Port disconnected'));

    let caughtError: unknown;
    try {
      await uploadStudioPagesBatch(files);
    } catch (err) {
      caughtError = err;
    }

    expect(caughtError).toBeInstanceOf(BatchUploadError);
    const batchErr = caughtError as BatchUploadError;
    expect(batchErr.code).toBe('queue-failed');
    expect(batchErr.params).toEqual({
      fileName: 'page2.png',
      reason: 'Port disconnected',
      queuedCount: 1,
      totalCount: 2,
    });
    expect(batchErr.queuedJobIds).toHaveLength(1);

    // Page 1 is queued in DB; Page 2 errored in DB
    const jobs = await db.translationJobs.toArray();
    expect(jobs).toHaveLength(2);
    expect(jobs[0].status).toBe('queued');
    expect(jobs[1].status).toBe('error');
  });

  it('associates uploaded pages with project folder, projectOrder, and folder-relative paths', async () => {
    sendMessage.mockResolvedValue({ status: 'queued' });
    const files = [
      folderFile('Chapter 2/page1.png'),
      folderFile('Chapter 2/page2.png'),
    ];
    const progressLog: BatchUploadProgress[] = [];

    const jobIds = await uploadStudioPagesBatch(files, (p) => progressLog.push(p), { folderId: 42 });

    expect(jobIds).toHaveLength(2);
    const jobs = await db.translationJobs.toArray();
    expect(jobs.map((job) => job.folderId)).toEqual([42, 42]);
    expect(jobs.map((job) => job.projectOrder)).toEqual([0, 1]);
    expect(jobs.map((job) => job.srcUrl)).toEqual(['Chapter 2/page1.png', 'Chapter 2/page2.png']);
    expect(progressLog.map((p) => p.currentFileName)).toEqual([
      'Chapter 2/page1.png',
      'Chapter 2/page2.png',
    ]);
  });

  it('appends projectOrder after existing folder members and accepts folderId 0', async () => {
    sendMessage.mockResolvedValue({ status: 'queued' });
    await db.translationJobs.add({
      timestamp: Date.now(), status: 'completed', srcUrl: 'existing.png', folderId: 7, projectOrder: 0,
    });
    await uploadStudioPagesBatch([new File(['p1'], 'page1.png', { type: 'image/png' })], undefined, { folderId: 7 });
    const folderJobs = await db.translationJobs.where('folderId').equals(7).toArray();
    expect(folderJobs.map((job) => job.projectOrder)).toEqual([0, 1]);

    await uploadStudioPagesBatch([new File(['p2'], 'page2.png', { type: 'image/png' })], undefined, { folderId: 0 });
    const zeroJobs = await db.translationJobs.where('folderId').equals(0).toArray();
    expect(zeroJobs.map((job) => job.projectOrder)).toEqual([0]);
  });

  it('omits the queued-count suffix when the first page of a batch fails', async () => {
    sendMessage.mockRejectedValueOnce(new Error('Port disconnected'));
    const error = await uploadStudioPagesBatch([
      new File(['data1'], 'page1.png', { type: 'image/png' }),
      new File(['data2'], 'page2.png', { type: 'image/png' }),
    ]).catch((err) => err);
    expect(error).toBeInstanceOf(StudioUploadError);
    expect(error).not.toBeInstanceOf(BatchUploadError);
    expect(error.code).toBe('queue-rejected');
    expect(error.params).toEqual({ reason: 'Port disconnected' });
  });

  it('wraps a non-Error rejection message in StudioUploadError', async () => {
    sendMessage.mockRejectedValueOnce('plain string failure');
    const error = await uploadStudioPagesBatch([
      new File(['data1'], 'page1.png', { type: 'image/png' }),
    ]).catch((err) => err);
    expect(error).toBeInstanceOf(StudioUploadError);
    expect(error.code).toBe('queue-rejected');
    expect(error.params).toEqual({ reason: 'plain string failure' });
  });
});

describe('formatStudioUploadError', () => {
  const t = vi.fn((key: string, options?: Record<string, unknown>) => {
    if (options && Object.keys(options).length > 0) return `${key}:${JSON.stringify(options)}`;
    return key;
  });

  beforeEach(() => {
    t.mockClear();
  });

  it.each([
    ['empty-selection', new StudioUploadError('empty-selection'), 'studio.upload.errors.invalidFile'],
    ['invalid-file', new StudioUploadError('invalid-file'), 'studio.upload.errors.invalidFile'],
    [
      'unsupported-format',
      new StudioUploadError('unsupported-format', { fileName: 'vector.svg' }),
      'studio.upload.errors.unsupportedFormat:{"fileName":"vector.svg"}',
    ],
    ['queue-rejected without reason', new StudioUploadError('queue-rejected'), 'studio.upload.errors.queueRejected'],
  ])('translates %s through the catalog', (_label, error, expected) => {
    expect(formatStudioUploadError(error, t)).toBe(expected);
  });

  it('passes a background rejection reason through verbatim', () => {
    const error = new StudioUploadError('queue-rejected', { reason: 'Queue unavailable' });
    expect(formatStudioUploadError(error, t)).toBe('Queue unavailable');
    expect(t).not.toHaveBeenCalled();
  });

  it('translates partial batch failures with the file name, reason, and counts', () => {
    const error = new BatchUploadError(
      { fileName: 'page2.png', reason: 'Port disconnected', queuedCount: 1, totalCount: 2 },
      [1],
    );
    expect(formatStudioUploadError(error, t)).toBe(
      'studio.upload.errors.queueFailed:{"fileName":"page2.png","reason":"Port disconnected","queued":1,"total":2}',
    );
  });

  it('falls back to the translated reason when a partial batch failure has no reason', () => {
    const error = new BatchUploadError(
      { fileName: 'page2.png', reason: '', queuedCount: 1, totalCount: 2 },
      [1],
    );
    expect(formatStudioUploadError(error, t)).toBe(
      'studio.upload.errors.queueFailed:{"fileName":"page2.png","reason":"studio.upload.errors.queueRejected","queued":1,"total":2}',
    );
  });

  it('falls back to the error message or upload fallback key for unknown errors', () => {
    expect(formatStudioUploadError(new Error('boom'), t)).toBe('boom');
    expect(formatStudioUploadError('not an error', t)).toBe('studio.app.uploadErrorFallback');
  });
});

