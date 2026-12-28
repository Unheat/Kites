// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  sortScannedImages,
  filterOutlierThumbnails,
  filterResolutionOutliers,
  scanChapterPages,
  forcePromoteLazyAttributes,
  fastScrollPreload,
  type ScannedPageImage,
} from './scanner';

describe('scanner unit tests', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('sorts images spatially by top coordinate first, then left, with numeric tiebreaker', () => {
    const raw: ScannedPageImage[] = [
      { id: '3', url: 'https://example.com/p10.jpg', width: 800, height: 1200, top: 1500, left: 0, isTranslated: false },
      { id: '1', url: 'https://example.com/p2.jpg', width: 800, height: 1200, top: 100, left: 10, isTranslated: false },
      { id: '2', url: 'https://example.com/p1.jpg', width: 800, height: 1200, top: 100, left: 0, isTranslated: false },
      { id: '4', url: 'https://example.com/p3.jpg', width: 800, height: 1200, top: 800, left: 0, isTranslated: false },
    ];

    const sorted = sortScannedImages(raw);
    expect(sorted.map((s) => s.url)).toEqual([
      'https://example.com/p1.jpg',
      'https://example.com/p2.jpg',
      'https://example.com/p3.jpg',
      'https://example.com/p10.jpg',
    ]);
  });

  it('filters outlier recommendation thumbnails when full-sized manga panels dominate chapter reader', () => {
    const images: ScannedPageImage[] = [
      { id: '1', url: 'https://example.com/p1.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
      { id: '2', url: 'https://example.com/p2.jpg', width: 800, height: 1200, top: 1200, left: 0, isTranslated: false },
      { id: '3', url: 'https://example.com/p3.jpg', width: 800, height: 1200, top: 2400, left: 0, isTranslated: false },
      { id: 'thumb', url: 'https://example.com/rec-thumb.jpg', width: 180, height: 240, top: 3600, left: 0, isTranslated: false },
    ];

    const filtered = filterOutlierThumbnails(images);
    expect(filtered).toHaveLength(3);
    expect(filtered.map((f) => f.id)).toEqual(['1', '2', '3']);
  });

  it('preserves all manga covers on gallery and artist catalog pages', () => {
    const galleryCovers: ScannedPageImage[] = [
      { id: '1', url: 'https://t.nhentai.net/1.jpg', width: 250, height: 350, top: 0, left: 0, isTranslated: false },
      { id: '2', url: 'https://t.nhentai.net/2.jpg', width: 250, height: 350, top: 0, left: 260, isTranslated: false },
      { id: '3', url: 'https://t.nhentai.net/3.jpg', width: 250, height: 350, top: 360, left: 0, isTranslated: false },
      { id: '4', url: 'https://t.nhentai.net/4.jpg', width: 250, height: 350, top: 360, left: 260, isTranslated: false },
    ];

    const filtered = filterOutlierThumbnails(galleryCovers);
    expect(filtered).toHaveLength(4);
    expect(filtered.map((f) => f.id)).toEqual(['1', '2', '3', '4']);
  });

  it('filters resolution outliers (short wide banner ads)', () => {
    const images: ScannedPageImage[] = [
      { id: '1', url: 'https://example.com/p1.jpg', width: 800, height: 1200, top: 0, left: 0, isTranslated: false },
      { id: 'banner', url: 'https://example.com/banner.jpg', width: 728, height: 90, top: 1250, left: 0, isTranslated: false },
      { id: '2', url: 'https://example.com/p2.jpg', width: 800, height: 1200, top: 1400, left: 0, isTranslated: false },
    ];

    const filtered = filterResolutionOutliers(images);
    expect(filtered).toHaveLength(2);
    expect(filtered.map((f) => f.id)).toEqual(['1', '2']);
  });

  it('scans DOM, deduplicates, and marks already-translated pages', () => {
    const img1 = document.createElement('img');
    img1.src = 'https://example.com/chapter/1.jpg';
    vi.spyOn(img1, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}),
    } as DOMRect);

    const img2 = document.createElement('img');
    img2.src = 'https://example.com/chapter/2.jpg';
    img2.setAttribute('data-kites-translated', 'true');
    vi.spyOn(img2, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 1200, top: 1200, left: 0, right: 800, bottom: 2400, width: 800, height: 1200, toJSON: () => ({}),
    } as DOMRect);

    document.body.appendChild(img1);
    document.body.appendChild(img2);

    const checkTranslated = (url: string) => {
      if (url.includes('2.jpg')) {
        return { isTranslated: true, translatedUrl: 'blob:translated-2' };
      }
      return { isTranslated: false };
    };

    const scanned = scanChapterPages(document, undefined, checkTranslated);
    expect(scanned).toHaveLength(2);
    expect(scanned[0].url).toBe('https://example.com/chapter/1.jpg');
    expect(scanned[0].isTranslated).toBe(false);
    expect(scanned[1].url).toBe('https://example.com/chapter/2.jpg');
    expect(scanned[1].isTranslated).toBe(true);
    expect(scanned[1].translatedUrl).toBe('blob:translated-2');
  });

  it('deduplicates pages whose URLs differ only by query or hash', () => {
    for (const src of ['https://example.com/p1.jpg?v=1', 'https://example.com/p1.jpg?v=2']) {
      const img = document.createElement('img');
      img.src = src;
      vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
        x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}),
      } as DOMRect);
      document.body.appendChild(img);
    }

    expect(scanChapterPages(document)).toHaveLength(1);
  });

  it('filters placeholder images out of the scan', () => {
    const img = document.createElement('img');
    img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}),
    } as DOMRect);
    document.body.appendChild(img);

    expect(scanChapterPages(document)).toEqual([]);
  });

  it('uses a custom selector override when scanning', () => {
    const aside = document.createElement('aside');
    aside.className = 'sidebar';
    const img = document.createElement('img');
    img.src = 'https://example.com/custom.jpg';
    vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}),
    } as DOMRect);
    aside.appendChild(img);
    document.body.appendChild(aside);

    expect(scanChapterPages(document)).toEqual([]);
    expect(scanChapterPages(document, 'aside img')).toHaveLength(1);
  });

  it('adds window scroll offsets to page coordinates', () => {
    const originalScrollX = Object.getOwnPropertyDescriptor(window, 'scrollX');
    const originalScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY');
    Object.defineProperty(window, 'scrollX', { configurable: true, value: 30 });
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 100 });
    try {
      const img = document.createElement('img');
      img.src = 'https://example.com/scrolled.jpg';
      vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
        x: 20, y: 50, top: 50, left: 20, right: 820, bottom: 1250, width: 800, height: 1200, toJSON: () => ({}),
      } as DOMRect);
      document.body.appendChild(img);

      const [page] = scanChapterPages(document);

      expect(page.top).toBe(150);
      expect(page.left).toBe(50);
    } finally {
      if (originalScrollX) Object.defineProperty(window, 'scrollX', originalScrollX);
      if (originalScrollY) Object.defineProperty(window, 'scrollY', originalScrollY);
    }
  });

  it('prefers natural image dimensions over the rendered rect', () => {
    const img = document.createElement('img');
    img.src = 'https://example.com/natural.jpg';
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 400 });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 600 });
    vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}),
    } as DOMRect);
    document.body.appendChild(img);

    const [page] = scanChapterPages(document);

    expect(page.width).toBe(400);
    expect(page.height).toBe(600);
  });

  it('marks a page translated from the DOM marker without a callback', () => {
    const img = document.createElement('img');
    img.src = 'https://example.com/dom-translated.jpg';
    img.setAttribute('data-kites-translated', 'true');
    vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}),
    } as DOMRect);
    document.body.appendChild(img);

    const [page] = scanChapterPages(document);

    expect(page.isTranslated).toBe(true);
  });
});

describe('scanner filtering boundaries', () => {
  const page = (id: string, width: number, height: number): ScannedPageImage => ({
    id,
    url: `https://example.com/${id}.jpg`,
    width,
    height,
    top: 0,
    left: 0,
    isTranslated: false,
  });

  it('returns fewer than three images unchanged', () => {
    const images = [page('panel', 800, 1200), page('thumb', 180, 240)];

    expect(filterOutlierThumbnails(images)).toBe(images);
    expect(filterResolutionOutliers(images)).toBe(images);
  });

  it('keeps thumbnails when they outnumber large panels', () => {
    const images = [
      page('p1', 800, 1200),
      page('p2', 800, 1200),
      page('p3', 800, 1200),
      page('t1', 180, 240),
      page('t2', 180, 240),
      page('t3', 180, 240),
      page('t4', 180, 240),
    ];

    expect(filterOutlierThumbnails(images)).toHaveLength(7);
  });

  it('applies the large-panel and thumbnail size boundaries', () => {
    const images = [
      page('p1', 800, 1200),
      page('p2', 800, 1200),
      page('p3', 800, 1200),
      page('wide', 500, 100),
      page('tall', 100, 600),
      page('thumb-boundary', 320, 450),
      page('wide-thumb', 321, 450),
      page('tall-thumb', 320, 451),
      page('zero', 0, 0),
    ];

    const filtered = filterOutlierThumbnails(images);

    expect(filtered.map((image) => image.id)).toEqual([
      'p1', 'p2', 'p3', 'wide', 'tall', 'wide-thumb', 'tall-thumb', 'zero',
    ]);
  });

  it('applies the resolution outlier boundaries', () => {
    const images = [
      page('p1', 800, 1200),
      page('p2', 800, 1200),
      page('p3', 800, 1200),
      page('tall-600', 100, 600),
      page('ratio-boundary', 650, 260),
      page('ratio-below', 647, 260),
      page('short-50', 100, 50),
      page('short-51', 100, 51),
      page('zero', 0, 0),
    ];

    const filtered = filterResolutionOutliers(images);

    expect(filtered.map((image) => image.id)).toEqual([
      'p1', 'p2', 'p3', 'tall-600', 'ratio-below', 'short-51', 'zero',
    ]);
  });

  it('treats top and left differences of 20px as ties and falls back to the URL tiebreaker', () => {
    const images: ScannedPageImage[] = [
      { ...page('p10', 800, 1200), url: 'https://example.com/p10.jpg', top: 100, left: 100 },
      { ...page('p2', 800, 1200), url: 'https://example.com/p2.jpg', top: 120, left: 120 },
    ];

    const sorted = sortScannedImages(images);

    expect(sorted.map((image) => image.id)).toEqual(['p2', 'p10']);
  });

  it('uses a numeric URL tiebreaker when top and left match', () => {
    const images: ScannedPageImage[] = [
      { ...page('p10', 800, 1200), url: 'https://example.com/p10.jpg', top: 100, left: 100 },
      { ...page('p2', 800, 1200), url: 'https://example.com/p2.jpg', top: 100, left: 100 },
    ];

    expect(sortScannedImages(images).map((image) => image.url)).toEqual([
      'https://example.com/p2.jpg',
      'https://example.com/p10.jpg',
    ]);
  });
});

describe('scanner lazy-load helpers', () => {
  const originalScrollTo = window.scrollTo;

  beforeEach(() => {
    document.body.innerHTML = '';
    (window as any).scrollTo = vi.fn();
  });

  afterEach(() => {
    (window as any).scrollTo = originalScrollTo;
  });

  it('promotes lazy attributes on images without a real source', () => {
    const lazy = document.createElement('img');
    lazy.setAttribute('data-src', '/lazy.jpg');
    const placeholder = document.createElement('img');
    placeholder.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    placeholder.setAttribute('data-original', '/lazy-from-gif.jpg');
    const placeholderAttr = document.createElement('img');
    placeholderAttr.setAttribute('data-src', 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7');
    const loaded = document.createElement('img');
    loaded.src = '/already.jpg';
    loaded.setAttribute('data-src', '/ignored.jpg');
    document.body.append(lazy, placeholder, placeholderAttr, loaded);

    const promoted = forcePromoteLazyAttributes(document);

    expect(promoted).toBe(2);
    expect(lazy.src).toBe('http://localhost:3000/lazy.jpg');
    expect(placeholder.src).toBe('http://localhost:3000/lazy-from-gif.jpg');
    expect(placeholderAttr.hasAttribute('src')).toBe(false);
    expect(loaded.src).toBe('http://localhost:3000/already.jpg');
  });

  it('scrolls the window, promotes lazy images, restores scroll, and returns scanned pages', async () => {
    const scrollTo = vi.fn();
    (window as any).scrollTo = scrollTo;
    const originalScrollHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'scrollHeight');
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 2400 });
    try {
      const img = document.createElement('img');
      img.setAttribute('data-src', '/fast-scroll.jpg');
      vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
        x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}),
      } as DOMRect);
      document.body.appendChild(img);

      const pages = await fastScrollPreload(document);

      expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'instant' });
      expect(scrollTo).toHaveBeenCalledWith({ top: 2400, behavior: 'instant' });
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' });
      expect(img.src).toBe('http://localhost:3000/fast-scroll.jpg');
      expect(pages).toHaveLength(1);
      expect(pages[0].url).toBe('http://localhost:3000/fast-scroll.jpg');
    } finally {
      if (originalScrollHeight) Object.defineProperty(document.documentElement, 'scrollHeight', originalScrollHeight);
      else delete (document.documentElement as any).scrollHeight;
    }
  });

  it('scrolls an inner reader container and restores its scroll position', async () => {
    const reader = document.createElement('div');
    reader.className = 'reader';
    reader.style.overflowY = 'auto';
    Object.defineProperty(reader, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(reader, 'clientHeight', { configurable: true, value: 100 });
    const scrollEvents = vi.fn();
    reader.addEventListener('scroll', scrollEvents);
    const img = document.createElement('img');
    img.src = 'https://example.com/inner.jpg';
    vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}),
    } as DOMRect);
    reader.appendChild(img);
    document.body.appendChild(reader);

    const pages = await fastScrollPreload(document);

    expect(scrollEvents).toHaveBeenCalled();
    expect(reader.scrollTop).toBe(0);
    expect(pages).toHaveLength(1);
  });

  it('passes the custom selector and translated check through to the scan', async () => {
    const aside = document.createElement('aside');
    const img = document.createElement('img');
    img.src = 'https://example.com/custom-fast.jpg';
    vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1200, width: 800, height: 1200, toJSON: () => ({}),
    } as DOMRect);
    aside.appendChild(img);
    document.body.appendChild(aside);

    const pages = await fastScrollPreload(document, 'aside img', () => ({
      isTranslated: true,
      translatedUrl: 'blob:custom',
    }));

    expect(pages).toHaveLength(1);
    expect(pages[0].isTranslated).toBe(true);
    expect(pages[0].translatedUrl).toBe('blob:custom');
  });
});
