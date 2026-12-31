import { describe, it, expect, vi } from 'vitest';
import JSZip from 'jszip';
import {
  captureChapterPosition,
  createChapterTranslationRegistry,
  estimateDataUrlBytes,
  orderChapterImages,
  createChapterExporter,
  downloadLocalBlob,
  type ChapterImageRecord,
} from './chapterZip';

describe('chapterZip', () => {
  describe('position capture and reading order', () => {
    it('captures DOM path and vertical scroll position for connected elements', () => {
      const container = document.createElement('div');
      const page1 = document.createElement('div');
      const page2 = document.createElement('div');
      container.appendChild(page1);
      container.appendChild(page2);
      document.body.appendChild(container);

      // In jsdom getBoundingClientRect returns zeros unless mocked or rect specified
      page2.getBoundingClientRect = () => ({
        top: 450,
        bottom: 950,
        left: 0,
        right: 800,
        width: 800,
        height: 500,
        x: 0,
        y: 450,
        toJSON: () => {},
      });

      const position = captureChapterPosition(page2, 'https://example.com/ch/1', 2);
      expect(position.sourcePage).toBe('https://example.com/ch/1');
      expect(position.sequence).toBe(2);
      expect(position.documentPath).toBeDefined();
      expect(position.documentY).toBe(450);

      document.body.removeChild(container);
    });

    it('orders images by DOM path and Y, not completion order', () => {
      const sourcePage = 'https://example.com/reader?ch=1';
      // Page 2 completed before Page 1
      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/page2.jpg',
          translatedUrl: 'blob:https://example.com/page2-baked',
          sourcePage,
          documentPath: [0, 1],
          documentY: 1200,
          sequence: 2,
        },
        {
          originalUrl: 'https://example.com/page1.jpg',
          translatedUrl: 'blob:https://example.com/page1-baked',
          sourcePage,
          documentPath: [0, 0],
          documentY: 200,
          sequence: 1,
        },
      ];

      const ordered = orderChapterImages(records, sourcePage);
      expect(ordered.map((r) => r.originalUrl)).toEqual([
        'https://example.com/page1.jpg',
        'https://example.com/page2.jpg',
      ]);
    });

    it('interleaves reused slots across navigation sequences (ordered slot pattern)', () => {
      const sourcePage = 'https://example.com/reader?ch=1';
      // Single reusable canvas/viewer slot [0, 0] receiving page after page
      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/slide2.jpg',
          translatedUrl: 'blob:https://example.com/slide2-baked',
          sourcePage,
          documentPath: [0, 0],
          documentY: 0,
          sequence: 2,
        },
        {
          originalUrl: 'https://example.com/slide1.jpg',
          translatedUrl: 'blob:https://example.com/slide1-baked',
          sourcePage,
          documentPath: [0, 0],
          documentY: 0,
          sequence: 1,
        },
      ];

      const ordered = orderChapterImages(records, sourcePage);
      expect(ordered.map((r) => r.originalUrl)).toEqual([
        'https://example.com/slide1.jpg',
        'https://example.com/slide2.jpg',
      ]);
    });

    it('interleaves alternating slots and keeps archived positions when a connected slot is recycled', () => {
      const sourcePage = 'https://example.com/ch';
      const surface = document.createElement('img');
      document.body.append(surface);
      surface.setAttribute('data-kites-applied-src', 'blob:new');
      const records = [4, 2, 3, 1].map((sequence): ChapterImageRecord => ({
        originalUrl: `page-${sequence}`, translatedUrl: `blob:${sequence}`, sourcePage,
        documentPath: [0, sequence % 2 === 0 ? 1 : 0], documentY: 0, sequence,
        surfaceElement: surface, sourceElement: surface,
      }));
      expect(orderChapterImages(records, sourcePage).map((record) => record.sequence)).toEqual([1, 2, 3, 4]);
      expect(orderChapterImages(records, sourcePage)[0].documentPath).toEqual([0, 0]);
      surface.remove();
    });

    it('distinguishes sibling shadow-root slots instead of treating them as one reused slot', () => {
      const host = document.createElement('div');
      const root = host.attachShadow({ mode: 'open' });
      const first = document.createElement('img');
      const second = document.createElement('img');
      root.append(first, second);
      document.body.append(host);
      const sourcePage = 'https://example.com/ch';
      const records = [second, first].map((surfaceElement, index): ChapterImageRecord => ({
        originalUrl: String(index), translatedUrl: `blob:${index}`, ...captureChapterPosition(surfaceElement, sourcePage, index + 1),
      }));
      expect(orderChapterImages(records, sourcePage).map((record) => record.originalUrl)).toEqual(['1', '0']);
      host.remove();
    });

    it('filters out records from other chapters or query/hash navigations', () => {
      const currentChapter = 'https://example.com/reader#ch2';
      const prevChapter = 'https://example.com/reader#ch1';

      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/ch1-p1.jpg',
          translatedUrl: 'blob:https://example.com/ch1-p1-baked',
          sourcePage: prevChapter,
          documentPath: [0, 0],
          documentY: 100,
          sequence: 1,
        },
        {
          originalUrl: 'https://example.com/ch2-p1.jpg',
          translatedUrl: 'blob:https://example.com/ch2-p1-baked',
          sourcePage: currentChapter,
          documentPath: [0, 0],
          documentY: 100,
          sequence: 2,
        },
      ];

      const ordered = orderChapterImages(records, currentChapter);
      expect(ordered.length).toBe(1);
      expect(ordered[0].originalUrl).toBe('https://example.com/ch2-p1.jpg');
    });

    it('preserves detached records whose elements were removed from the DOM', () => {
      const sourcePage = 'https://example.com/infinite-scroll';
      // A detached page has no live element or unmeasurable element
      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/detached-p1.jpg',
          translatedUrl: 'blob:https://example.com/detached-p1-baked',
          sourcePage,
          documentPath: [0, 0],
          documentY: 100,
          sequence: 1,
          surfaceElement: undefined,
        },
      ];

      const ordered = orderChapterImages(records, sourcePage);
      expect(ordered.length).toBe(1);
      expect(ordered[0].originalUrl).toBe('https://example.com/detached-p1.jpg');
    });

    it('captures null path and Y for a detached element', () => {
      const detached = document.createElement('img');

      const position = captureChapterPosition(detached, 'https://example.com/ch/1', 1);

      expect(position.documentPath).toBeNull();
      expect(position.documentY).toBeNull();
    });

    it('dedupes records that share the same original URL', () => {
      const sourcePage = 'https://example.com/ch';
      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/page1.jpg',
          translatedUrl: 'blob:first',
          sourcePage,
          documentPath: [0, 0],
          documentY: 100,
          sequence: 1,
        },
        {
          originalUrl: 'https://example.com/page1.jpg',
          translatedUrl: 'blob:second',
          sourcePage,
          documentPath: [0, 0],
          documentY: 100,
          sequence: 2,
        },
      ];

      const ordered = orderChapterImages(records, sourcePage);

      expect(ordered).toHaveLength(1);
      expect(ordered[0].translatedUrl).toBe('blob:second');
    });
  });

  describe('queue-time registry lifecycle', () => {
    it('archives detached completion in its queued chapter, reuses duplicate blob, and scopes lookup', () => {
      let sourcePage = 'https://example.com/reader#one';
      const createTranslatedUrl = vi.fn().mockReturnValue('blob:first');
      const revokeTranslatedUrl = vi.fn();
      const registry = createChapterTranslationRegistry({ getSourcePage: () => sourcePage, createTranslatedUrl, revokeTranslatedUrl });
      const surface = document.createElement('img');
      document.body.append(surface);
      registry.remember('https://cdn/page.png', { surfaceElement: surface, sourceElement: surface });
      const queuedPath = captureChapterPosition(surface, sourcePage, 1).documentPath;
      surface.remove();
      sourcePage = 'https://example.com/reader#two';
      const record = registry.complete('https://cdn/page.png', 'data:first', 101)!;
      expect(record.sourcePage).toBe('https://example.com/reader#one');
      expect(record.documentPath).toEqual(queuedPath);
      expect(registry.get(record.originalUrl)).toBeUndefined();
      expect(orderChapterImages(registry.getRecords(), sourcePage)).toEqual([]);
      expect(registry.complete(record.originalUrl, 'data:first', 101)).toBe(record);
      expect(createTranslatedUrl).toHaveBeenCalledTimes(1);
      expect(revokeTranslatedUrl).not.toHaveBeenCalled();
    });

    it('clears failed queue context and replaces only the current chapter version without stale aliases', () => {
      let sourcePage = 'https://example.com/one';
      const createTranslatedUrl = vi.fn().mockReturnValueOnce('blob:two').mockReturnValueOnce('blob:one').mockReturnValueOnce('blob:two-new');
      const revokeTranslatedUrl = vi.fn();
      const registry = createChapterTranslationRegistry({ getSourcePage: () => sourcePage, createTranslatedUrl, revokeTranslatedUrl });
      const url = 'https://cdn/shared.png';
      registry.remember(url);
      registry.forget(url);
      sourcePage = 'https://example.com/two';
      registry.remember(url);
      const two = registry.complete(url, 'data:two', 2)!;
      expect(two.sourcePage).toBe(sourcePage);
      sourcePage = 'https://example.com/one';
      registry.remember(url);
      registry.complete(url, 'data:one', 3);
      sourcePage = 'https://example.com/two';
      registry.remember(url);
      const updated = registry.complete(url, 'data:two-new', 4)!;
      expect(updated.sequence).toBe(two.sequence);
      expect(registry.get(url)).toBe(updated);
      expect([...registry.getRecords()]).toHaveLength(2);
      expect(orderChapterImages(registry.getRecords(), sourcePage)[0].translatedUrl).toBe('blob:two-new');
      expect(revokeTranslatedUrl).toHaveBeenCalledExactlyOnceWith('blob:two');
      expect(registry.complete(url, 'data:old-event', 2)).toBeUndefined();
      expect(createTranslatedUrl).toHaveBeenCalledTimes(3);
    });

    it('captures native context-menu detachment but does not let an unrelated menu override a real queue', () => {
      let sourcePage = 'https://example.com/one';
      const registry = createChapterTranslationRegistry({ getSourcePage: () => sourcePage, createTranslatedUrl: () => 'blob:result', revokeTranslatedUrl: vi.fn() });
      const surface = document.createElement('img');
      document.body.append(surface);
      registry.rememberContextMenu('context', { surfaceElement: surface });
      surface.remove();
      sourcePage = 'https://example.com/two';
      expect(registry.complete('context', 'data:result', 1)?.sourcePage).toBe('https://example.com/one');
      registry.rememberContextMenu('overlay', { surfaceElement: surface });
      sourcePage = 'https://example.com/three';
      registry.remember('overlay');
      expect(registry.complete('overlay', 'data:result', 2)?.sourcePage).toBe(sourcePage);
      expect(registry.complete('untracked', 'data:result', 3)).toBeUndefined();
    });

    it.each([
      ['data:image/png;base64,AAAA', 3],
      ['data:image/png;base64,AAA=', 2],
      ['data:image/png;base64,AA==', 1],
      ['', 0],
      ['blob:http://example.com/xyz', 0],
    ])('estimates %j as %i bytes', (dataUrl, expected) => {
      expect(estimateDataUrlBytes(dataUrl)).toBe(expected);
    });

    it('enforces bounded session image retention budget and rejects overflowing admissions', () => {
      const sourcePage = 'https://example.com/read';
      const revokeTranslatedUrl = vi.fn();
      // Set a small 10-byte budget for testing
      const registry = createChapterTranslationRegistry({
        getSourcePage: () => sourcePage,
        createTranslatedUrl: (data) => `blob:${data}`,
        revokeTranslatedUrl,
        maxSessionBytes: 10,
      });

      expect(registry.getSessionByteLimit()).toBe(10);
      expect(registry.getCurrentSessionBytes()).toBe(0);

      // 6 bytes payload ("AAAA" is 3 bytes, "AAAAAAAA" is 6 bytes)
      registry.remember('https://example.com/p1.png');
      const rec1 = registry.complete('https://example.com/p1.png', 'data:image/png;base64,AAAAAAAA', 1);
      expect(rec1).toBeDefined();
      expect(registry.getCurrentSessionBytes()).toBe(6);

      // Attempt to add another 6 bytes: 6 + 6 = 12 > 10, should reject!
      registry.remember('https://example.com/p2.png');
      const rec2 = registry.completeWithOutcome('https://example.com/p2.png', 'data:image/png;base64,AAAAAAAA', 2);
      expect(rec2).toEqual({ record: undefined, rejection: 'limit' });
      expect(registry.isLimitReached()).toBe(false); // Current 6 <= 10
      expect(registry.isLimitReached(6)).toBe(true);  // Candidate +6 > 10
      expect(registry.getCurrentSessionBytes()).toBe(6);

      // Replacing p1 with another 6 bytes should succeed (net change 0)
      registry.remember('https://example.com/p1.png');
      const rec1New = registry.complete('https://example.com/p1.png', 'data:image/png;base64,BBBBBBBB', 3);
      expect(rec1New).toBeDefined();
      expect(registry.getCurrentSessionBytes()).toBe(6);
      expect(revokeTranslatedUrl).toHaveBeenCalledWith('blob:data:image/png;base64,AAAAAAAA');
    });

    it('reports why a completion was not retained so the caller can mark limit failures', () => {
      const registry = createChapterTranslationRegistry({
        getSourcePage: () => 'https://example.com/read',
        createTranslatedUrl: (data) => `blob:${data}`,
        revokeTranslatedUrl: vi.fn(),
        maxSessionBytes: 6,
      });

      expect(registry.completeWithOutcome('untracked', 'data:image/png;base64,AA==', 1))
        .toEqual({ record: undefined, rejection: 'untracked' });

      registry.remember('https://example.com/p1.png');
      const retained = registry.completeWithOutcome('https://example.com/p1.png', 'data:image/png;base64,AAAAAAAA', 2);
      expect(retained.rejection).toBeUndefined();
      expect(retained.record?.originalUrl).toBe('https://example.com/p1.png');

      registry.remember('https://example.com/p2.png');
      expect(registry.completeWithOutcome('https://example.com/p2.png', 'data:image/png;base64,AAAAAAAA', 3))
        .toEqual({ record: undefined, rejection: 'limit' });

      registry.remember('https://example.com/p1.png');
      const replaced = registry.completeWithOutcome('https://example.com/p1.png', 'data:image/png;base64,BBBBBBBB', 4);
      expect(replaced.record).toBeDefined();
      expect(registry.completeWithOutcome('https://example.com/p1.png', 'data:image/png;base64,BBBBBBBB', 2))
        .toEqual({ record: undefined, rejection: 'superseded' });
    });

    it('clears earlier chapter records and reclaims memory when requested', () => {
      let sourcePage = 'https://example.com/ch1';
      const revokeTranslatedUrl = vi.fn();
      const registry = createChapterTranslationRegistry({
        getSourcePage: () => sourcePage,
        createTranslatedUrl: (data) => `blob:${data}`,
        revokeTranslatedUrl,
        maxSessionBytes: 20,
      });

      registry.remember('https://example.com/p1.png');
      registry.complete('https://example.com/p1.png', 'data:image/png;base64,AAAAAAAA', 1); // 6 bytes
      expect(registry.getCurrentSessionBytes()).toBe(6);

      sourcePage = 'https://example.com/ch2';
      registry.remember('https://example.com/p2.png');
      registry.complete('https://example.com/p2.png', 'data:image/png;base64,AAAAAAAA', 2); // 6 bytes
      expect(registry.getCurrentSessionBytes()).toBe(12);

      // Clear ch1 (earlier chapter)
      const freed = registry.clearEarlierChapters('https://example.com/ch2');
      expect(freed).toBe(6);
      expect(registry.getCurrentSessionBytes()).toBe(6);
      expect(revokeTranslatedUrl).toHaveBeenCalledWith('blob:data:image/png;base64,AAAAAAAA');
    });

    it('clears a named chapter directly and returns 0 for an unknown chapter', () => {
      const sourcePage = 'https://example.com/ch1';
      const revokeTranslatedUrl = vi.fn();
      const registry = createChapterTranslationRegistry({
        getSourcePage: () => sourcePage,
        createTranslatedUrl: (data) => `blob:${data}`,
        revokeTranslatedUrl,
      });
      registry.remember('https://example.com/p1.png');
      registry.complete('https://example.com/p1.png', 'data:image/png;base64,AAAAAAAA', 1);

      expect(registry.clearChapter('https://example.com/unknown')).toBe(0);
      expect(registry.clearChapter(sourcePage)).toBe(6);
      expect(registry.getCurrentSessionBytes()).toBe(0);
      expect([...registry.getRecords()]).toEqual([]);
      expect(revokeTranslatedUrl).toHaveBeenCalledWith('blob:data:image/png;base64,AAAAAAAA');
    });

    it('does not relabel a pending request when remembered again in another chapter', () => {
      let sourcePage = 'https://example.com/ch1';
      const registry = createChapterTranslationRegistry({
        getSourcePage: () => sourcePage,
        createTranslatedUrl: (data) => `blob:${data}`,
        revokeTranslatedUrl: vi.fn(),
      });
      const first = document.createElement('img');
      const second = document.createElement('img');
      document.body.append(first, second);
      try {
        registry.remember('https://cdn/page.png', { surfaceElement: first, sourceElement: first });
        const queuedPath = captureChapterPosition(first, sourcePage, 1).documentPath;
        sourcePage = 'https://example.com/ch2';
        registry.remember('https://cdn/page.png', { surfaceElement: second, sourceElement: second });

        const record = registry.complete('https://cdn/page.png', 'data:image/png;base64,AAAA', 1)!;

        expect(record.sourcePage).toBe('https://example.com/ch1');
        expect(record.documentPath).toEqual(queuedPath);
      } finally {
        first.remove();
        second.remove();
      }
    });

    it('allows a completion that exactly fills the session byte budget', () => {
      const registry = createChapterTranslationRegistry({
        getSourcePage: () => 'https://example.com/ch',
        createTranslatedUrl: (data) => `blob:${data}`,
        revokeTranslatedUrl: vi.fn(),
        maxSessionBytes: 6,
      });
      registry.remember('https://example.com/p1.png');

      const record = registry.complete('https://example.com/p1.png', 'data:image/png;base64,AAAAAAAA', 1);

      expect(record).toBeDefined();
      expect(registry.getCurrentSessionBytes()).toBe(6);
    });

    it('rejects a larger replacement that would overflow the session byte budget', () => {
      const revokeTranslatedUrl = vi.fn();
      const registry = createChapterTranslationRegistry({
        getSourcePage: () => 'https://example.com/ch',
        createTranslatedUrl: (data) => `blob:${data}`,
        revokeTranslatedUrl,
        maxSessionBytes: 10,
      });
      registry.remember('https://example.com/p1.png');
      const original = registry.complete('https://example.com/p1.png', 'data:image/png;base64,AAAAAAAA', 1)!;

      registry.remember('https://example.com/p1.png');
      const replacement = registry.complete('https://example.com/p1.png', 'data:image/png;base64,AAAAAAAAAAAAAAAA', 2);

      expect(replacement).toBeUndefined();
      expect(registry.getCurrentSessionBytes()).toBe(6);
      expect(registry.get('https://example.com/p1.png')).toBe(original);
      expect(revokeTranslatedUrl).not.toHaveBeenCalled();
    });
  });

  describe('createChapterExporter', () => {
    it('generates a valid STORE ZIP, asserts contents, byte count, zero-padded names and order', async () => {
      const sourcePage = 'https://example.com/ch1';
      const samplePngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
      const sampleJpgBytes = new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70]);

      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/raw/page02.png',
          translatedUrl: 'blob:page2',
          sourcePage,
          documentPath: [0, 1],
          documentY: 500,
          sequence: 2,
        },
        {
          originalUrl: 'https://example.com/raw/page01.jpg',
          translatedUrl: 'blob:page1',
          sourcePage,
          documentPath: [0, 0],
          documentY: 100,
          sequence: 1,
        },
      ];

      const mockFetcher = vi.fn().mockImplementation((url: string) => {
        if (url === 'blob:page1') {
          return Promise.resolve(
            new Response(sampleJpgBytes, {
              status: 200,
              headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(sampleJpgBytes.byteLength) },
            })
          );
        }
        if (url === 'blob:page2') {
          return Promise.resolve(
            new Response(samplePngBytes, {
              status: 200,
              headers: { 'Content-Type': 'image/png', 'Content-Length': String(samplePngBytes.byteLength) },
            })
          );
        }
        return Promise.reject(new Error('not found'));
      });

      let downloadedBlob: Blob | null = null;
      let downloadedFilename: string | null = null;

      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'My Manga Chapter 1',
        fetcher: mockFetcher,
        download: (blob, filename) => {
          downloadedBlob = blob;
          downloadedFilename = filename;
        },
      });

      const initialStatus = exporter.getStatus();
      expect(initialStatus.total).toBe(2);
      expect(initialStatus.phase).toBe('idle');

      const result = await exporter.exportChapter();
      expect(result.phase).toBe('success');
      expect(result.included).toBe(2);
      expect(result.failed).toBe(0);
      expect(downloadedFilename).toBe('My-Manga-Chapter-1-translated.zip');
      expect(downloadedBlob).toBeInstanceOf(Blob);

      // Unpack and assert ZIP entries
      const zip = await JSZip.loadAsync(await downloadedBlob!.arrayBuffer());
      const fileNames = Object.keys(zip.files);
      expect(fileNames).toEqual(['001_page01.jpg', '002_page02.png']);

      // Check extracted content
      const file1 = zip.file('001_page01.jpg');
      const file2 = zip.file('002_page02.png');
      expect(file1).not.toBeNull();
      expect(file2).not.toBeNull();

      const content1 = await file1!.async('uint8array');
      const content2 = await file2!.async('uint8array');
      expect(content1).toEqual(sampleJpgBytes);
      expect(content2).toEqual(samplePngBytes);
    });

    it('reports partial success and skips failed fetches without failing the whole archive', async () => {
      const sourcePage = 'https://example.com/ch1';
      const validBytes = new Uint8Array([1, 2, 3, 4, 5]);

      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/p1.png',
          translatedUrl: 'blob:p1',
          sourcePage,
          documentPath: [0, 0],
          documentY: 10,
          sequence: 1,
        },
        {
          originalUrl: 'https://example.com/p2.png',
          translatedUrl: 'blob:p2',
          sourcePage,
          documentPath: [0, 1],
          documentY: 20,
          sequence: 2,
        },
      ];

      const mockFetcher = vi.fn().mockImplementation((url: string) => {
        if (url === 'blob:p1') {
          return Promise.resolve(
            new Response(validBytes, {
              status: 200,
              headers: { 'Content-Type': 'image/png' },
            })
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      });

      let downloadedBlob: Blob | null = null;
      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'Partial Chapter',
        fetcher: mockFetcher,
        download: (blob) => {
          downloadedBlob = blob;
        },
      });

      const result = await exporter.exportChapter();
      expect(result.phase).toBe('partial');
      expect(result.included).toBe(1);
      expect(result.failed).toBe(1);
      expect(result.errors.length).toBe(1);
      expect(downloadedBlob).not.toBeNull();

      const zip = await JSZip.loadAsync(await downloadedBlob!.arrayBuffer());
      expect(Object.keys(zip.files)).toEqual(['001_p1.png']);
    });

    it('fails gracefully with phase error when all fetches fail; nothing downloaded', async () => {
      const sourcePage = 'https://example.com/ch1';
      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/p1.png',
          translatedUrl: 'blob:p1',
          sourcePage,
          documentPath: [0, 0],
          documentY: 10,
          sequence: 1,
        },
      ];

      const mockFetcher = vi.fn().mockRejectedValue(new Error('Network error'));
      let downloaded = false;

      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'Failed Chapter',
        fetcher: mockFetcher,
        download: () => {
          downloaded = true;
        },
      });

      const result = await exporter.exportChapter();
      expect(result.phase).toBe('error');
      expect(result.included).toBe(0);
      expect(downloaded).toBe(false);
      expect(result.message).toContain('No translated images could be loaded');
    });

    it('returns empty phase when no records match current page; no download occurs', async () => {
      let downloaded = false;
      const exporter = createChapterExporter({
        getRecords: () => [],
        getSourcePage: () => 'https://example.com/empty',
        getTitle: () => 'Empty Chapter',
        download: () => {
          downloaded = true;
        },
      });

      const result = await exporter.exportChapter();
      expect(result.phase).toBe('empty');
      expect(downloaded).toBe(false);
      expect(result.message).toContain('No translated pages');
    });

    it('enforces byte limit cap and prevents oversized downloads', async () => {
      const sourcePage = 'https://example.com/ch1';
      const bigPayload = new Uint8Array(2000);

      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/p1.png',
          translatedUrl: 'blob:p1',
          sourcePage,
          documentPath: [0, 0],
          documentY: 10,
          sequence: 1,
        },
      ];

      const mockFetcher = vi.fn().mockResolvedValue(
        new Response(bigPayload, {
          status: 200,
          headers: { 'Content-Type': 'image/png', 'Content-Length': '2000' },
        })
      );

      let downloaded = false;
      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'Oversized Chapter',
        fetcher: mockFetcher,
        byteLimit: 1000, // Small limit
        download: () => {
          downloaded = true;
        },
      });

      const result = await exporter.exportChapter();
      expect(result.phase).toBe('error');
      expect(result.message).toContain('256 MiB ZIP limit');
      expect(downloaded).toBe(false);
    });

    it('bounds unknown-length streams cumulatively and cancels before downloading an arbitrary subset', async () => {
      const sourcePage = 'https://example.com/ch';
      const records = [1, 2].map((sequence): ChapterImageRecord => ({
        originalUrl: `page-${sequence}`, translatedUrl: `blob:${sequence}`, sourcePage,
        documentPath: [sequence], documentY: sequence, sequence,
      }));
      const cancel = vi.fn();
      const fetcher = vi.fn().mockResolvedValueOnce(new Response(new Uint8Array(500), { headers: { 'content-type': 'image/png' } }))
        .mockResolvedValueOnce(new Response(new ReadableStream({
          start(controller) { controller.enqueue(new Uint8Array(500)); }, cancel,
        }), { headers: { 'content-type': 'image/png' } }));
      const download = vi.fn();
      const exporter = createChapterExporter({ getRecords: () => records, getSourcePage: () => sourcePage, getTitle: () => 'ch', fetcher, download, byteLimit: 2800 });
      const result = await exporter.exportChapter();
      expect(result.phase).toBe('error');
      expect(result.message).toContain('256 MiB ZIP limit');
      expect(result.included).toBe(1);
      expect(cancel).toHaveBeenCalledOnce();
      expect(download).not.toHaveBeenCalled();
    });

    it('snapshots title, context and page list before an SPA navigation during export', async () => {
      let sourcePage = 'https://example.com/ch1';
      let title = 'Chapter One';
      const records: ChapterImageRecord[] = [{ originalUrl: 'https://cdn/one.jpg', translatedUrl: 'blob:one', sourcePage, documentPath: [0], documentY: 1, sequence: 1 }];
      let resolveFetch!: (response: Response) => void;
      const fetcher = vi.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve; }));
      const download = vi.fn();
      const exporter = createChapterExporter({ getRecords: () => records, getSourcePage: () => sourcePage, getTitle: () => title, fetcher, download });
      const result = exporter.exportChapter();
      sourcePage = 'https://example.com/ch2';
      title = 'Chapter Two';
      records.push({ ...records[0], originalUrl: 'two', sourcePage, translatedUrl: 'blob:two' });
      resolveFetch(new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } }));
      expect((await result).total).toBe(1);
      expect(download.mock.calls[0][1]).toBe('Chapter-One-translated.zip');
      expect(fetcher).toHaveBeenCalledOnce();
      expect(exporter.getStatus()).toMatchObject({ phase: 'idle', total: 1, included: 0 });
    });

    it('skips remote, empty and non-image translations and never downloads an empty ZIP', async () => {
      const sourcePage = 'https://example.com/ch';
      const records = ['https://remote/image.png', 'blob:empty', 'blob:html'].map((translatedUrl, sequence): ChapterImageRecord => ({
        originalUrl: `page-${sequence}`, translatedUrl, sourcePage, documentPath: [sequence], documentY: 0, sequence,
      }));
      const fetcher = vi.fn().mockResolvedValueOnce(new Response(new Uint8Array(), { headers: { 'content-type': 'image/png' } }))
        .mockResolvedValueOnce(new Response('not an image', { headers: { 'content-type': 'text/html' } }));
      const download = vi.fn();
      const exporter = createChapterExporter({ getRecords: () => records, getSourcePage: () => sourcePage, getTitle: () => 'ch', fetcher, download });
      expect(await exporter.exportChapter()).toMatchObject({ phase: 'error', included: 0, failed: 3 });
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(download).not.toHaveBeenCalled();
    });

    it('guards against concurrent re-entry while export is in progress', async () => {
      const sourcePage = 'https://example.com/ch1';
      let resolveFirstFetch!: (res: Response) => void;
      const firstFetchPromise = new Promise<Response>((resolve) => {
        resolveFirstFetch = resolve;
      });

      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/p1.png',
          translatedUrl: 'blob:p1',
          sourcePage,
          documentPath: [0, 0],
          documentY: 10,
          sequence: 1,
        },
      ];

      const mockFetcher = vi.fn().mockReturnValue(firstFetchPromise);
      let downloadCount = 0;

      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'Concurrent Test',
        fetcher: mockFetcher,
        download: () => {
          downloadCount++;
        },
      });

      // Launch first export
      const p1 = exporter.exportChapter();
      expect(exporter.getStatus().busy).toBe(true);

      // Re-entry call while busy
      const p2 = exporter.exportChapter();
      expect(exporter.getStatus().busy).toBe(true);

      resolveFirstFetch(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        })
      );

      const [res1, res2] = await Promise.all([p1, p2]);
      expect(downloadCount).toBe(1);
      expect(res1.phase).toBe('success');
      expect(res2.busy).toBe(true); // second call returned snapshot of busy state
    });

    it('resolves popup-owned history pages through the background resolver once per job id', async () => {
      const sourcePage = 'https://example.com/ch1';
      const bytes = new Uint8Array([137, 80, 78, 71]);
      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/history-1.jpg',
          translatedUrl: 'blob:chrome-extension://abcdef/popup-1',
          jobId: 41,
          sourcePage: 'history',
          documentPath: null,
          documentY: 0,
          sequence: 1,
        },
        {
          originalUrl: 'https://example.com/history-2.jpg',
          translatedUrl: 'blob:chrome-extension://abcdef/popup-2',
          jobId: 41,
          sourcePage: 'history',
          documentPath: null,
          documentY: 1000,
          sequence: 2,
        },
      ];
      const resolveJobImage = vi.fn(async () => 'blob:resolved-41');
      const fetcher = vi.fn().mockImplementation(async (url: string) => {
        if (url !== 'blob:resolved-41') throw new Error(`unexpected fetch ${url}`);
        return new Response(bytes, { status: 200, headers: { 'Content-Type': 'image/png' } });
      });
      const download = vi.fn();
      const exporter = createChapterExporter({
        getRecords: () => [],
        getSourcePage: () => sourcePage,
        getTitle: () => 'History',
        fetcher,
        download,
        resolveJobImage,
      });

      const result = await exporter.exportChapter(records);

      expect(result.phase).toBe('success');
      expect(result.included).toBe(2);
      expect(result.failed).toBe(0);
      expect(resolveJobImage).toHaveBeenCalledTimes(1);
      expect(resolveJobImage).toHaveBeenCalledWith(41);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(fetcher).toHaveBeenCalledWith('blob:resolved-41', expect.any(Object));
      expect(download).toHaveBeenCalledTimes(1);
    });

    it('exports a mixed page and history selection, resolving only the history page', async () => {
      const bytes = new Uint8Array([1, 2, 3]);
      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/page-1.png',
          translatedUrl: 'blob:content-page-1',
          sourcePage: 'https://example.com/ch1',
          documentPath: null,
          documentY: 0,
          sequence: 1,
        },
        {
          originalUrl: 'https://example.com/history-1.png',
          translatedUrl: 'blob:chrome-extension://abcdef/popup-1',
          jobId: 9,
          sourcePage: 'history',
          documentPath: null,
          documentY: 1000,
          sequence: 2,
        },
      ];
      const resolveJobImage = vi.fn(async () => 'blob:resolved-9');
      const fetchedUrls: string[] = [];
      const fetcher = vi.fn().mockImplementation(async (url: string) => {
        fetchedUrls.push(url);
        return new Response(bytes, { status: 200, headers: { 'Content-Type': 'image/png' } });
      });
      const exporter = createChapterExporter({
        getRecords: () => [],
        getSourcePage: () => 'https://example.com/ch1',
        getTitle: () => 'Mixed',
        fetcher,
        download: vi.fn(),
        resolveJobImage,
      });

      const result = await exporter.exportChapter(records);

      expect(result.phase).toBe('success');
      expect(result.included).toBe(2);
      expect(resolveJobImage).toHaveBeenCalledTimes(1);
      expect(fetchedUrls).toEqual(['blob:content-page-1', 'blob:resolved-9']);
    });

    it('counts a history page as failed when it cannot be resolved into a content-owned URL', async () => {
      const records: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/page-1.png',
          translatedUrl: 'blob:content-page-1',
          sourcePage: 'https://example.com/ch1',
          documentPath: null,
          documentY: 0,
          sequence: 1,
        },
        {
          originalUrl: 'https://example.com/history-1.png',
          translatedUrl: 'blob:chrome-extension://abcdef/popup-1',
          jobId: 12,
          sourcePage: 'history',
          documentPath: null,
          documentY: 1000,
          sequence: 2,
        },
      ];
      const fetcher = vi.fn().mockImplementation(async (url: string) => {
        if (url === 'blob:content-page-1') {
          return new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          });
        }
        throw new Error(`unexpected fetch ${url}`);
      });
      const resolveJobImage = vi.fn(async () => undefined);
      const exporter = createChapterExporter({
        getRecords: () => [],
        getSourcePage: () => 'https://example.com/ch1',
        getTitle: () => 'Partial',
        fetcher,
        download: vi.fn(),
        resolveJobImage,
      });

      const result = await exporter.exportChapter(records);

      expect(result).toMatchObject({ phase: 'partial', included: 1, failed: 1 });
      expect(resolveJobImage).toHaveBeenCalledWith(12);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledWith('blob:content-page-1', expect.any(Object));
    });

    it('exports explicit records passed to exportChapter even when they are not in the registry', async () => {
      const specificRecords: ChapterImageRecord[] = [
        {
          originalUrl: 'https://example.com/explicit.png',
          translatedUrl: 'blob:explicit',
          sourcePage: 'https://example.com/other',
          documentPath: [0],
          documentY: 0,
          sequence: 1,
        },
      ];
      const fetcher = vi.fn().mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } })
      );
      let downloadedBlob: Blob | null = null;
      const exporter = createChapterExporter({
        getRecords: () => [],
        getSourcePage: () => 'https://example.com/current',
        getTitle: () => 'Explicit',
        fetcher,
        download: (blob) => {
          downloadedBlob = blob;
        },
      });

      const result = await exporter.exportChapter(specificRecords);

      expect(result.phase).toBe('success');
      expect(result.included).toBe(1);
      const zip = await JSZip.loadAsync(await downloadedBlob!.arrayBuffer());
      expect(Object.keys(zip.files)).toEqual(['001_explicit.png']);
    });

    it('resets processed, included, failed, and errors when the source page changes while idle', async () => {
      let sourcePage = 'https://example.com/ch1';
      const records: ChapterImageRecord[] = [
        { originalUrl: 'https://example.com/p1.png', translatedUrl: 'blob:p1', sourcePage, documentPath: [0], documentY: 0, sequence: 1 },
        { originalUrl: 'https://example.com/p2.png', translatedUrl: 'blob:p2', sourcePage, documentPath: [1], documentY: 1, sequence: 2 },
      ];
      const fetcher = vi.fn()
        .mockResolvedValueOnce(new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }));
      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'Reset',
        fetcher,
        download: vi.fn(),
      });
      const partial = await exporter.exportChapter();
      expect(partial).toMatchObject({ phase: 'partial', processed: 2, included: 1, failed: 1 });
      expect(partial.errors).toHaveLength(1);

      sourcePage = 'https://example.com/ch2';
      const status = exporter.getStatus();

      expect(status).toMatchObject({
        phase: 'idle',
        processed: 0,
        included: 0,
        failed: 0,
        percent: 0,
        errors: [],
        total: 0,
        message: 'Translate pages in this chapter to export them.',
      });
    });

    it.each([22, Number.NaN])('rejects a byteLimit of %s with the ZIP limit error', async (byteLimit) => {
      const sourcePage = 'https://example.com/ch';
      const records: ChapterImageRecord[] = [
        { originalUrl: 'https://example.com/p1.png', translatedUrl: 'blob:p1', sourcePage, documentPath: [0], documentY: 0, sequence: 1 },
      ];
      const download = vi.fn();
      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'Limit',
        fetcher: vi.fn(),
        byteLimit,
        download,
      });

      const result = await exporter.exportChapter();

      expect(result.phase).toBe('error');
      expect(result.message).toContain('256 MiB ZIP limit');
      expect(download).not.toHaveBeenCalled();
    });

    it('rejects chapters above the ZIP entry count limit before fetching', async () => {
      const sourcePage = 'https://example.com/ch';
      const records: ChapterImageRecord[] = Array.from({ length: 65_536 }, (_, index) => ({
        originalUrl: `https://example.com/p${index}.png`,
        translatedUrl: `blob:${index}`,
        sourcePage,
        documentPath: [index],
        documentY: index,
        sequence: index,
      }));
      const fetcher = vi.fn();
      const download = vi.fn();
      const exporter = createChapterExporter({
        getRecords: () => [],
        getSourcePage: () => sourcePage,
        getTitle: () => 'Too Many',
        fetcher,
        download,
      });

      const result = await exporter.exportChapter(records);

      expect(result.phase).toBe('error');
      expect(result.message).toContain('ZIP entry count limit');
      expect(fetcher).not.toHaveBeenCalled();
      expect(download).not.toHaveBeenCalled();
    });

    it('aborts an image fetch after the 30s timeout', async () => {
      vi.useFakeTimers();
      try {
        const sourcePage = 'https://example.com/ch';
        const records: ChapterImageRecord[] = [
          { originalUrl: 'https://example.com/p1.png', translatedUrl: 'blob:p1', sourcePage, documentPath: [0], documentY: 0, sequence: 1 },
        ];
        const fetcher = vi.fn((_url: URL | RequestInfo, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }));
        const exporter = createChapterExporter({
          getRecords: () => records,
          getSourcePage: () => sourcePage,
          getTitle: () => 'Timeout',
          fetcher,
          download: vi.fn(),
        });

        const pending = exporter.exportChapter();
        await vi.advanceTimersByTimeAsync(30_000);
        const result = await pending;

        expect(result.phase).toBe('error');
        expect(result.errors[0]).toContain('aborted');
      } finally {
        vi.useRealTimers();
      }
    });

    it('reports an error when the image response has no readable body', async () => {
      const sourcePage = 'https://example.com/ch';
      const records: ChapterImageRecord[] = [
        { originalUrl: 'https://example.com/p1.png', translatedUrl: 'blob:p1', sourcePage, documentPath: [0], documentY: 0, sequence: 1 },
      ];
      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'No Body',
        fetcher: vi.fn().mockResolvedValue(new Response(null, { status: 200, headers: { 'content-type': 'image/png' } })),
        download: vi.fn(),
      });

      const result = await exporter.exportChapter();

      expect(result.phase).toBe('error');
      expect(result.errors[0]).toContain('no readable body');
    });

    it('aborts when the remaining byte budget is zero', async () => {
      const sourcePage = 'https://example.com/ch';
      const records: ChapterImageRecord[] = [
        { originalUrl: 'https://example.com/p1.png', translatedUrl: 'blob:p1', sourcePage, documentPath: [0], documentY: 0, sequence: 1 },
      ];
      const fetcher = vi.fn();
      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'Zero Remaining',
        fetcher,
        byteLimit: 22 + 1024,
        download: vi.fn(),
      });

      const result = await exporter.exportChapter();

      expect(result.phase).toBe('error');
      expect(result.message).toContain('256 MiB ZIP limit');
      expect(fetcher).not.toHaveBeenCalled();
    });

    it('allows a declared Content-Length exactly equal to the remaining budget', async () => {
      const sourcePage = 'https://example.com/ch';
      const records: ChapterImageRecord[] = [
        { originalUrl: 'https://example.com/p1.png', translatedUrl: 'blob:p1', sourcePage, documentPath: [0], documentY: 0, sequence: 1 },
      ];
      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'Exact Boundary',
        fetcher: vi.fn().mockResolvedValue(
          new Response(new Uint8Array(5), {
            headers: { 'content-type': 'image/png', 'content-length': '5' },
          })
        ),
        byteLimit: 22 + 1024 + 5,
        download: vi.fn(),
      });

      const result = await exporter.exportChapter();

      expect(result.phase).toBe('success');
      expect(result.included).toBe(1);
    });

    it('rejects a declared Content-Length one byte over the remaining budget', async () => {
      const sourcePage = 'https://example.com/ch';
      const records: ChapterImageRecord[] = [
        { originalUrl: 'https://example.com/p1.png', translatedUrl: 'blob:p1', sourcePage, documentPath: [0], documentY: 0, sequence: 1 },
      ];
      const exporter = createChapterExporter({
        getRecords: () => records,
        getSourcePage: () => sourcePage,
        getTitle: () => 'Over Boundary',
        fetcher: vi.fn().mockResolvedValue(
          new Response(new Uint8Array(6), {
            headers: { 'content-type': 'image/png', 'content-length': '6' },
          })
        ),
        byteLimit: 22 + 1024 + 5,
        download: vi.fn(),
      });

      const result = await exporter.exportChapter();

      expect(result.phase).toBe('error');
      expect(result.message).toContain('256 MiB ZIP limit');
    });
  });

  describe('downloadLocalBlob', () => {
    it('creates object URL, triggers anchor click, and revokes after delay', () => {
      vi.useFakeTimers();
      try {
        const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-zip');
        const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        const blob = new Blob(['mock data'], { type: 'application/zip' });
        downloadLocalBlob(blob, 'test.zip');
        expect(click).toHaveBeenCalledOnce();
        expect(document.querySelector('a[download="test.zip"]')).toBeNull();
        click.mockRestore();

        expect(createObjectURL).toHaveBeenCalledWith(blob);
        expect(revokeObjectURL).not.toHaveBeenCalled();

        // Advance timers by 60s
        vi.advanceTimersByTime(60_000);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-zip');

        createObjectURL.mockRestore();
        revokeObjectURL.mockRestore();
      } finally {
        vi.useRealTimers();
      }
    });

    it('removes the link and still revokes the URL when click throws', () => {
      vi.useFakeTimers();
      try {
        const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-zip');
        const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
          throw new Error('click failed');
        });
        const blob = new Blob(['mock data'], { type: 'application/zip' });

        expect(() => downloadLocalBlob(blob, 'test.zip')).toThrow('click failed');
        expect(document.querySelector('a[download="test.zip"]')).toBeNull();

        vi.advanceTimersByTime(60_000);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-zip');

        click.mockRestore();
        createObjectURL.mockRestore();
        revokeObjectURL.mockRestore();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
