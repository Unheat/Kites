// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMediaTarget,
  createStyleRevealedTarget,
  discoverAddedMediaTargets,
  discoverMediaTargets,
  getBackgroundUrls,
  reapplyMediaTargetStyles,
  resolveHoverMediaTarget,
  resolveImageSource,
  resolveMediaTargetAtPoint,
} from './mediaTargets';

const LARGE_RECT = { x: 0, y: 0, top: 0, left: 0, right: 400, bottom: 300, width: 400, height: 300, toJSON: () => ({}) };
const SMALL_RECT = { ...LARGE_RECT, right: 40, bottom: 30, width: 40, height: 30 };

/**
 * Assigns a deterministic rendered rectangle to a jsdom element.
 *
 * @param element - Element receiving mocked geometry.
 * @param rect - Rectangle returned by getBoundingClientRect.
 * @returns Nothing.
 */
function setRect(element: Element, rect: DOMRect | typeof LARGE_RECT): void {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
}

/**
 * Creates a mouse event with a controlled composed path for hover resolution.
 *
 * @param target - Direct event target.
 * @param path - Elements exposed through composedPath.
 * @returns Mouse event suitable for resolver tests.
 */
function createHoverEvent(target: Element, path: EventTarget[]): MouseEvent {
  const event = new MouseEvent('mouseover', { clientX: 10, clientY: 10 });
  Object.defineProperty(event, 'target', { value: target });
  vi.spyOn(event, 'composedPath').mockReturnValue(path);
  return event;
}

beforeEach(() => {
  document.body.innerHTML = '';
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => []) });
});

describe('media target source resolution', () => {
  it('prefers currentSrc/src and falls back to srcset then lazy attributes', () => {
    const normal = document.createElement('img');
    normal.src = '/normal.jpg';
    expect(resolveImageSource(normal)).toContain('/normal.jpg');

    const responsive = document.createElement('img');
    responsive.setAttribute('srcset', '/medium.jpg 800w, /large.jpg 1600w, /small.jpg 400w');
    expect(resolveImageSource(responsive)).toBe('/large.jpg');

    const density = document.createElement('img');
    density.setAttribute('srcset', '/retina.jpg 3x, /standard.jpg 1x, /high.jpg 2x');
    expect(resolveImageSource(density)).toBe('/retina.jpg');

    const lazy = document.createElement('img');
    lazy.setAttribute('data-lazy-src', '/lazy.jpg');
    expect(resolveImageSource(lazy)).toBe('/lazy.jpg');

    const lazyWithPlaceholder = document.createElement('img');
    lazyWithPlaceholder.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    lazyWithPlaceholder.setAttribute('data-src', 'https://i7.nhentai.net/galleries/123/1.jpg');
    expect(resolveImageSource(lazyWithPlaceholder)).toBe('https://i7.nhentai.net/galleries/123/1.jpg');

    const customLazy = document.createElement('img');
    customLazy.src = '/placeholder-1x1.gif';
    customLazy.setAttribute('data-runner-src', '/custom-lazy.webp');
    expect(resolveImageSource(customLazy)).toBe('/custom-lazy.webp');
  });

  it('skips long inline SVG lazy placeholders in favor of data-src (roliascan.com)', () => {
    // Reproduces issue #2: manga readers lazy-load with a long Lucide-icon SVG data URL
    // (over the 300-char placeholder heuristic) plus data-src holding the real page URL.
    const longSvgPlaceholder = 'data:image/svg+xml;base64,'
      + 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCI+'
      .repeat(4);
    const lazyPage = document.createElement('img');
    lazyPage.src = longSvgPlaceholder;
    lazyPage.setAttribute('data-src', 'https://roliascan.org/storage/chapters/manhwa_1/page_002.webp');
    expect(resolveImageSource(lazyPage))
      .toBe('https://roliascan.org/storage/chapters/manhwa_1/page_002.webp');

    // A genuine inline SVG image with no other source remains usable via the last fallback.
    const inlineSvgOnly = document.createElement('img');
    inlineSvgOnly.src = longSvgPlaceholder;
    expect(resolveImageSource(inlineSvgOnly)).toBe(longSvgPlaceholder);
  });

  it('falls back to a picture source srcset when the image has no direct source', () => {
    const picture = document.createElement('picture');
    const source = document.createElement('source');
    source.setAttribute('srcset', '/pic-small.jpg 400w, /pic-large.jpg 1600w');
    const img = document.createElement('img');
    picture.append(source, img);
    document.body.append(picture);

    expect(resolveImageSource(img)).toBe('/pic-large.jpg');
  });

  it('normalizes protocol-relative lazy sources', () => {
    const img = document.createElement('img');
    img.setAttribute('data-src', '//cdn.example.com/page.jpg');

    expect(resolveImageSource(img)).toBe('http://cdn.example.com/page.jpg');
  });

  it('resolves the best candidate from a lazy data-srcset attribute', () => {
    const img = document.createElement('img');
    img.setAttribute('data-srcset', '/lazy-small.jpg 400w, /lazy-large.jpg 1600w');

    expect(resolveImageSource(img)).toBe('/lazy-large.jpg');
  });

  it('restores data-kites-orig-src while the translated blob is applied', () => {
    const img = document.createElement('img');
    img.setAttribute('data-kites-orig-src', 'https://cdn.example.com/orig.jpg');
    img.setAttribute('data-kites-applied-src', 'blob:translated');
    img.src = 'blob:translated';

    expect(resolveImageSource(img)).toBe('https://cdn.example.com/orig.jpg');
  });

  it('returns an empty string when the image has no source at all', () => {
    const img = document.createElement('img');

    expect(resolveImageSource(img)).toBe('');
  });
});

describe('point-based media target resolution', () => {
  it('resolves the target at a raw viewport point without a mouse event', () => {
    const img = document.createElement('img');
    img.src = 'https://roliascan.org/storage/chapters/manhwa_1/page_001.webp';
    setRect(img, LARGE_RECT);
    document.body.appendChild(img);
    vi.mocked(document.elementsFromPoint).mockReturnValue([img]);

    const target = resolveMediaTargetAtPoint(200, 150);
    expect(target).not.toBeNull();
    expect(target?.surfaceElement).toBe(img);
    expect(target?.srcUrl).toBe('https://roliascan.org/storage/chapters/manhwa_1/page_001.webp');
  });

  it('returns null when the point has no eligible media (scrolling into a gap)', () => {
    vi.mocked(document.elementsFromPoint).mockReturnValue([]);
    expect(resolveMediaTargetAtPoint(200, 150)).toBeNull();
  });

  it('filters point targets using custom selector when provided', () => {
    const reader = document.createElement('div');
    reader.id = 'readerarea';
    const readerImg = document.createElement('img');
    readerImg.src = '/chapter1.jpg';
    setRect(readerImg, LARGE_RECT);
    reader.append(readerImg);
    const sidebar = document.createElement('div');
    sidebar.id = 'sidebar';
    const sidebarImg = document.createElement('img');
    sidebarImg.src = '/ad.jpg';
    setRect(sidebarImg, LARGE_RECT);
    sidebar.append(sidebarImg);
    document.body.append(reader, sidebar);

    vi.mocked(document.elementsFromPoint).mockReturnValue([readerImg]);
    expect(resolveMediaTargetAtPoint(10, 10, '#readerarea img')?.imgElement).toBe(readerImg);

    vi.mocked(document.elementsFromPoint).mockReturnValue([sidebarImg]);
    expect(resolveMediaTargetAtPoint(10, 10, '#readerarea img')).toBeNull();
  });

  it('searches descendants when the top hit is a wrapper', () => {
    const wrapper = document.createElement('div');
    const img = document.createElement('img');
    img.src = '/wrapped.jpg';
    setRect(img, LARGE_RECT);
    wrapper.append(img);
    document.body.append(wrapper);
    vi.mocked(document.elementsFromPoint).mockReturnValue([wrapper]);

    expect(resolveMediaTargetAtPoint(10, 10)?.imgElement).toBe(img);
  });

  it('skips the descendant fallback when a container holds more than 12 media elements', () => {
    const wrapper = document.createElement('div');
    for (let index = 0; index < 13; index += 1) {
      const img = document.createElement('img');
      img.src = `/page-${index}.jpg`;
      setRect(img, LARGE_RECT);
      wrapper.append(img);
    }
    document.body.append(wrapper);
    vi.mocked(document.elementsFromPoint).mockReturnValue([wrapper]);

    expect(resolveMediaTargetAtPoint(10, 10)).toBeNull();
  });

  it('returns null when elementsFromPoint is unavailable', () => {
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: undefined });

    expect(resolveMediaTargetAtPoint(10, 10)).toBeNull();
  });
});

describe('stacked page resolution', () => {
  const createStackedPages = () => {
    // Manga viewer overlay pattern: the visible page sits in a fixed reader above the artwork
    // page's own <img>, whose aspect-ratio rounding makes it a fraction of a pixel wider.
    const coveredPage = document.createElement('img');
    coveredPage.src = '/artwork-page-1.jpg';
    setRect(coveredPage, { ...LARGE_RECT, right: 400.1, width: 400.1 });

    const viewer = document.createElement('div');
    const visiblePage = document.createElement('img');
    visiblePage.src = '/viewer-page-2.jpg';
    setRect(visiblePage, LARGE_RECT);
    viewer.append(visiblePage);
    document.body.append(coveredPage, viewer);

    vi.mocked(document.elementsFromPoint).mockReturnValue([visiblePage, viewer, coveredPage, document.body]);
    return { visiblePage, viewer };
  };

  it.each([
    ['resolveMediaTargetAtPoint', () => resolveMediaTargetAtPoint(200, 150)],
    ['resolveHoverMediaTarget', ({ visiblePage, viewer }: { visiblePage: HTMLImageElement; viewer: HTMLDivElement }) =>
      resolveHoverMediaTarget(createHoverEvent(visiblePage, [visiblePage, viewer, document.body, document]))],
  ])('resolves the topmost stacked page via %s, not a covered page image 0.1px larger', (_label, resolve) => {
    const fixture = createStackedPages();

    expect(resolve(fixture)?.imgElement).toBe(fixture.visiblePage);
  });
});

describe('CSS background source resolution', () => {
  it('extracts image URLs from gradient and multiple-background declarations', () => {
    expect(getBackgroundUrls('linear-gradient(#0008, #0008), url("/page.webp")'))
      .toEqual(['http://localhost:3000/page.webp']);
    expect(getBackgroundUrls('url("https://cdn.example/a.webp"), url(https://cdn.example/b.webp)'))
      .toEqual(['https://cdn.example/a.webp', 'https://cdn.example/b.webp']);
  });

  it('filters inline SVG placeholder backgrounds so lazy containers never win hover (roliascan.com)', () => {
    // Reproduces issue #2's second layer: lazy-container ::before pseudo-elements carry a
    // 500+ char SVG loading icon as background-image; the container (larger than the img)
    // won hover resolution and queued the icon instead of the real page URL.
    const placeholderBg = 'url("data:image/svg+xml;base64,' + 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmci'.repeat(6) + '")';
    expect(getBackgroundUrls(placeholderBg)).toEqual([]);
    expect(getBackgroundUrls('url("https://roliascan.org/storage/chapters/manhwa_1/page_002.webp")'))
      .toEqual(['https://roliascan.org/storage/chapters/manhwa_1/page_002.webp']);
  });
});

describe('media target discovery', () => {
  it('keeps ordinary visible images on the unchanged image surface path', () => {
    const img = document.createElement('img');
    img.src = '/page.jpg';
    setRect(img, LARGE_RECT);
    document.body.append(img);

    expect(createMediaTarget(img)).toMatchObject({ imgElement: img, surfaceElement: img, hiddenBacking: false });
  });

  it('accepts a hidden backing image only with an associated visible background surface', () => {
    const surface = document.createElement('div');
    surface.style.backgroundImage = 'url("/page.jpg")';
    const img = document.createElement('img');
    img.src = '/page.jpg';
    img.style.opacity = '0';
    setRect(surface, LARGE_RECT);
    setRect(img, SMALL_RECT);
    surface.append(img);
    document.body.append(surface);

    expect(createMediaTarget(img)).toMatchObject({ imgElement: img, surfaceElement: surface, hiddenBacking: true });

    surface.style.backgroundImage = 'url("/different.jpg")';
    expect(createMediaTarget(img)).toBeNull();
  });

  it('discovers a CSS background without a backing image', () => {
    const surface = document.createElement('div');
    surface.style.backgroundImage = 'url("/background-page.webp")';
    setRect(surface, LARGE_RECT);
    document.body.append(surface);

    expect(discoverMediaTargets()).toContainEqual(expect.objectContaining({
      kind: 'background',
      sourceElement: surface,
      surfaceElement: surface,
    }));
  });

  it('discovers images inside an open Shadow DOM and anchors to its host', () => {
    const host = document.createElement('div');
    setRect(host, LARGE_RECT);
    const shadow = host.attachShadow({ mode: 'open' });
    const image = document.createElement('img');
    image.src = '/shadow-page.webp';
    setRect(image, LARGE_RECT);
    shadow.append(image);
    document.body.append(host);

    expect(discoverMediaTargets()).toContainEqual(expect.objectContaining({
      imgElement: image,
      surfaceElement: image,
      anchorElement: host,
    }));
  });

  it('deduplicates multiple backing images sharing one visible surface', () => {
    const surface = document.createElement('div');
    surface.style.backgroundImage = 'url("/page.jpg")';
    setRect(surface, LARGE_RECT);
    for (let index = 0; index < 2; index += 1) {
      const img = document.createElement('img');
      img.src = '/page.jpg';
      img.style.opacity = '0';
      setRect(img, SMALL_RECT);
      surface.append(img);
    }
    document.body.append(surface);

    expect(discoverMediaTargets()).toHaveLength(1);
  });

  it('returns null for an image with no source', () => {
    const img = document.createElement('img');
    setRect(img, LARGE_RECT);

    expect(createMediaTarget(img)).toBeNull();
  });

  it('returns null for a too-small image with no associated surface', () => {
    const img = document.createElement('img');
    img.src = '/tiny.jpg';
    setRect(img, SMALL_RECT);
    document.body.append(img);

    expect(createMediaTarget(img)).toBeNull();
  });

  it('matches a hidden backing image to a similarly sized surface without a matching background', () => {
    const surface = document.createElement('div');
    setRect(surface, LARGE_RECT);
    const img = document.createElement('img');
    img.src = '/page.jpg';
    img.style.opacity = '0';
    setRect(img, LARGE_RECT);
    surface.append(img);
    document.body.append(surface);

    expect(createMediaTarget(img)).toMatchObject({
      imgElement: img,
      surfaceElement: surface,
      hiddenBacking: true,
    });
  });

  it('discovers an SVG image target anchored through its owner SVG', () => {
    const wrapper = document.createElement('div');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const image = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    image.setAttribute('href', '/svg-page.png');
    setRect(image, LARGE_RECT);
    svg.append(image);
    wrapper.append(svg);
    document.body.append(wrapper);

    expect(discoverMediaTargets()).toContainEqual(expect.objectContaining({
      kind: 'svg-image',
      sourceElement: image,
      surfaceElement: wrapper,
      anchorElement: wrapper,
      srcUrl: '/svg-page.png',
    }));
  });

  it('returns null for a canvas whose toDataURL throws', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    setRect(canvas, LARGE_RECT);
    vi.spyOn(canvas, 'toDataURL').mockImplementation(() => {
      throw new Error('tainted canvas');
    });
    document.body.append(canvas);
    vi.mocked(document.elementsFromPoint).mockReturnValue([canvas]);

    expect(resolveMediaTargetAtPoint(10, 10)).toBeNull();
  });

  it('uses a custom selector override even inside noise containers', () => {
    const aside = document.createElement('aside');
    aside.className = 'sidebar';
    const img = document.createElement('img');
    img.src = '/custom.jpg';
    setRect(img, LARGE_RECT);
    aside.append(img);
    document.body.append(aside);

    expect(discoverMediaTargets()).toEqual([]);
    expect(discoverMediaTargets(document, 'aside img')).toContainEqual(
      expect.objectContaining({ imgElement: img })
    );
  });

  it('falls back to the default scan when the custom selector is invalid', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const img = document.createElement('img');
    img.src = '/default.jpg';
    setRect(img, LARGE_RECT);
    document.body.append(img);

    expect(discoverMediaTargets(document, '[')).toContainEqual(expect.objectContaining({ imgElement: img }));
    expect(warn).toHaveBeenCalled();
  });

  it('excludes noise containers from the default scan', () => {
    const aside = document.createElement('aside');
    aside.className = 'sidebar';
    const img = document.createElement('img');
    img.src = '/banner.jpg';
    setRect(img, LARGE_RECT);
    aside.append(img);
    document.body.append(aside);

    expect(discoverMediaTargets()).toEqual([]);
  });

  it('scans only the provided subtree root', () => {
    const container = document.createElement('div');
    const inside = document.createElement('img');
    inside.src = '/inside.jpg';
    setRect(inside, LARGE_RECT);
    container.append(inside);
    const outside = document.createElement('img');
    outside.src = '/outside.jpg';
    setRect(outside, LARGE_RECT);
    document.body.append(container, outside);

    const targets = discoverMediaTargets(container);

    expect(targets).toHaveLength(1);
    expect(targets[0].imgElement).toBe(inside);
  });
});

describe('translated media state', () => {
  it('reapplies hidden backing visibility and suppressed surface background', () => {
    const surface = document.createElement('div');
    const img = document.createElement('img');
    surface.append(img);
    surface.setAttribute('data-kites-background-suppressed', 'true');
    img.setAttribute('data-kites-applied-opacity', '1');
    img.setAttribute('data-kites-applied-z-index', '1');
    img.setAttribute('data-kites-applied-pointer-events', 'none');
    img.style.opacity = '0';
    img.style.visibility = 'hidden';
    img.style.zIndex = '-1';
    img.style.pointerEvents = 'auto';
    surface.style.backgroundImage = 'url("/original.jpg")';

    reapplyMediaTargetStyles(img, surface);

    expect(img.style.opacity).toBe('1');
    expect(img.style.visibility).toBe('visible');
    expect(img.style.zIndex).toBe('1');
    expect(img.style.pointerEvents).toBe('none');
    expect(surface.style.backgroundImage).toBe('none');
  });
});

describe('hover media resolution', () => {
  it('rejects candidates whose surface does not contain the pointer', () => {
    const img = document.createElement('img');
    img.src = '/outside.jpg';
    setRect(img, { ...LARGE_RECT, x: 100, y: 100, top: 100, left: 100, right: 500, bottom: 400 });
    document.body.append(img);

    expect(resolveHoverMediaTarget(createHoverEvent(img, [img, document.body, document]))).toBeNull();
  });

  it('uses a narrow wrapper fallback and prefers the largest eligible surface', () => {
    const wrapper = document.createElement('div');
    const small = document.createElement('img');
    const large = document.createElement('img');
    small.src = '/small.jpg';
    large.src = '/large.jpg';
    setRect(small, { ...LARGE_RECT, right: 200, bottom: 180, width: 200, height: 180 });
    setRect(large, LARGE_RECT);
    wrapper.append(small, large);
    document.body.append(wrapper);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [large]) });

    expect(resolveHoverMediaTarget(createHoverEvent(wrapper, [wrapper, document.body, document])))
      .toMatchObject({ imgElement: large, surfaceElement: large });
  });

  it('filters hover targets using custom selector when provided', () => {
    const reader = document.createElement('div');
    reader.id = 'readerarea';
    const readerImg = document.createElement('img');
    readerImg.src = '/chapter1.jpg';
    setRect(readerImg, LARGE_RECT);
    reader.append(readerImg);

    const sidebar = document.createElement('div');
    sidebar.id = 'sidebar';
    const sidebarImg = document.createElement('img');
    sidebarImg.src = '/ad.jpg';
    setRect(sidebarImg, LARGE_RECT);
    sidebar.append(sidebarImg);

    document.body.append(reader, sidebar);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [readerImg]) });

    // Matches custom selector
    expect(
      resolveHoverMediaTarget(createHoverEvent(readerImg, [readerImg, reader, document.body, document]), '#readerarea img')
    ).toMatchObject({ imgElement: readerImg });

    // Does not match custom selector
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [sidebarImg]) });
    expect(
      resolveHoverMediaTarget(createHoverEvent(sidebarImg, [sidebarImg, sidebar, document.body, document]), '#readerarea img')
    ).toBeNull();
  });

  it('drops hover targets in noise containers when no custom selector is set', () => {
    const aside = document.createElement('aside');
    aside.className = 'sidebar';
    const adImg = document.createElement('img');
    adImg.src = '/banner.jpg';
    setRect(adImg, LARGE_RECT);
    aside.append(adImg);
    document.body.append(aside);

    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [adImg]) });
    expect(resolveHoverMediaTarget(createHoverEvent(adImg, [adImg, aside, document.body, document]))).toBeNull();
  });

  it('resolves images behind anti-scrape overlays via elementsFromPoint without querying outer feed containers (X.com pattern)', () => {
    // Mimic X.com (Twitter) timeline structure:
    // div#react-root -> main -> div[data-testid="primaryColumn"] -> article[data-testid="tweet"] -> overlay + img
    const reactRoot = document.createElement('div');
    reactRoot.id = 'react-root';
    const main = document.createElement('main');
    const primaryColumn = document.createElement('div');
    primaryColumn.setAttribute('data-testid', 'primaryColumn');
    const tweet = document.createElement('article');
    tweet.setAttribute('data-testid', 'tweet');

    const photoWrapper = document.createElement('div');
    photoWrapper.setAttribute('data-testid', 'tweetPhoto');

    const img = document.createElement('img');
    img.src = 'https://pbs.twimg.com/media/tweet_image.jpg';
    setRect(img, LARGE_RECT);

    // X.com transparent overlay that sits on top of the image to intercept pointer events
    const overlay = document.createElement('div');
    overlay.className = 'css-175oi2r transparent-overlay';
    setRect(overlay, LARGE_RECT);

    photoWrapper.append(img, overlay);
    tweet.append(photoWrapper);
    primaryColumn.append(tweet);
    main.append(primaryColumn);
    reactRoot.append(main);
    document.body.append(reactRoot);

    // Spy on high-level feed containers to guarantee no feed-wide querySelectorAll thrashing
    const mainQuerySpy = vi.spyOn(main, 'querySelectorAll');
    const rootQuerySpy = vi.spyOn(reactRoot, 'querySelectorAll');
    const columnQuerySpy = vi.spyOn(primaryColumn, 'querySelectorAll');

    // Native C++ elementsFromPoint returns the overlay on top and the image beneath it
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: vi.fn(() => [overlay, photoWrapper, img, tweet, primaryColumn, main, reactRoot, document.body]),
    });

    const event = createHoverEvent(overlay, [
      overlay,
      photoWrapper,
      tweet,
      primaryColumn,
      main,
      reactRoot,
      document.body,
      document,
    ]);

    const target = resolveHoverMediaTarget(event);

    expect(target).not.toBeNull();
    expect(target?.imgElement).toBe(img);
    expect(target?.srcUrl).toBe('https://pbs.twimg.com/media/tweet_image.jpg');

    // High-level feed containers must NOT be queried on hover
    expect(mainQuerySpy).not.toHaveBeenCalled();
    expect(rootQuerySpy).not.toHaveBeenCalled();
    expect(columnQuerySpy).not.toHaveBeenCalled();
  });

  it('stops descendant query traversal at card container boundaries during fallback search', () => {
    const feed = document.createElement('div');
    feed.id = 'feed-column';

    const card = document.createElement('article');
    card.setAttribute('role', 'article');

    const wrapper = document.createElement('div');
    const img = document.createElement('img');
    img.src = '/card-image.jpg';
    setRect(img, LARGE_RECT);
    wrapper.append(img);
    card.append(wrapper);
    feed.append(card);
    document.body.append(feed);

    const feedQuerySpy = vi.spyOn(feed, 'querySelectorAll');

    // Simulate elementsFromPoint returning only the wrapper (fallback search needed)
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: vi.fn(() => [wrapper]),
    });

    const event = createHoverEvent(wrapper, [wrapper, card, feed, document.body, document]);
    const target = resolveHoverMediaTarget(event);

    expect(target).not.toBeNull();
    expect(target?.imgElement).toBe(img);
    // Boundary guard: the query must never bubble past the article boundary to query the entire feed
    expect(feedQuerySpy).not.toHaveBeenCalled();
  });

  it('caches canvas dataURL across repeated hover checks to avoid synchronous toDataURL GPU stalls', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    setRect(canvas, LARGE_RECT);
    document.body.append(canvas);

    const toDataUrlSpy = vi.spyOn(canvas, 'toDataURL').mockReturnValue('data:image/png;base64,mockedCanvasData');
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: vi.fn(() => [canvas]),
    });

    const event = createHoverEvent(canvas, [canvas, document.body, document]);

    const first = resolveHoverMediaTarget(event);
    expect(first).not.toBeNull();
    expect(first?.kind).toBe('canvas');
    expect(toDataUrlSpy).toHaveBeenCalledTimes(1);

    // Second hover immediately after must use the cached data URL
    const second = resolveHoverMediaTarget(event);
    expect(second).not.toBeNull();
    expect(second?.srcUrl).toBe('data:image/png;base64,mockedCanvasData');
    expect(toDataUrlSpy).toHaveBeenCalledTimes(1);
  });

  it('returns null when the custom selector is invalid', () => {
    const img = document.createElement('img');
    img.src = '/page.jpg';
    setRect(img, LARGE_RECT);
    document.body.append(img);
    vi.mocked(document.elementsFromPoint).mockReturnValue([img]);

    const event = createHoverEvent(img, [img, document.body, document]);
    expect(resolveHoverMediaTarget(event, '[')).toBeNull();
  });

  it('skips the descendant fallback when a container holds more than 12 media elements', () => {
    const wrapper = document.createElement('div');
    for (let index = 0; index < 13; index += 1) {
      const img = document.createElement('img');
      img.src = `/page-${index}.jpg`;
      setRect(img, LARGE_RECT);
      wrapper.append(img);
    }
    document.body.append(wrapper);
    vi.mocked(document.elementsFromPoint).mockReturnValue([wrapper]);

    const event = createHoverEvent(wrapper, [wrapper, document.body, document]);
    expect(resolveHoverMediaTarget(event)).toBeNull();
  });

  it('expires the canvas cache after 2000ms and when canvas dimensions change', () => {
    let now = 1_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 300;
      setRect(canvas, LARGE_RECT);
      document.body.append(canvas);
      const toDataUrlSpy = vi.spyOn(canvas, 'toDataURL')
        .mockReturnValueOnce('data:image/png;base64,first')
        .mockReturnValueOnce('data:image/png;base64,second')
        .mockReturnValueOnce('data:image/png;base64,third');
      vi.mocked(document.elementsFromPoint).mockReturnValue([canvas]);
      const event = createHoverEvent(canvas, [canvas, document.body, document]);

      expect(resolveHoverMediaTarget(event)?.srcUrl).toBe('data:image/png;base64,first');
      expect(resolveHoverMediaTarget(event)?.srcUrl).toBe('data:image/png;base64,first');
      expect(toDataUrlSpy).toHaveBeenCalledTimes(1);

      now += 2_001;
      expect(resolveHoverMediaTarget(event)?.srcUrl).toBe('data:image/png;base64,second');
      expect(toDataUrlSpy).toHaveBeenCalledTimes(2);

      canvas.width = 500;
      expect(resolveHoverMediaTarget(event)?.srcUrl).toBe('data:image/png;base64,third');
      expect(toDataUrlSpy).toHaveBeenCalledTimes(3);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('searches up to two ancestor levels in the hover fallback', () => {
    const outer = document.createElement('div');
    const middle = document.createElement('div');
    const inner = document.createElement('div');
    const target = document.createElement('div');
    const img = document.createElement('img');
    img.src = '/deep.jpg';
    setRect(img, LARGE_RECT);
    middle.append(img, inner);
    inner.append(target);
    outer.append(middle);
    document.body.append(outer);
    vi.mocked(document.elementsFromPoint).mockReturnValue([]);

    const event = createHoverEvent(target, [target, inner, middle, outer, document.body, document]);
    expect(resolveHoverMediaTarget(event)?.imgElement).toBe(img);
  });

  it('stops the hover fallback before a third ancestor level', () => {
    const outer = document.createElement('div');
    const middle = document.createElement('div');
    const inner = document.createElement('div');
    const target = document.createElement('div');
    const img = document.createElement('img');
    img.src = '/too-deep.jpg';
    setRect(img, LARGE_RECT);
    outer.append(img);
    middle.append(inner);
    inner.append(target);
    outer.append(middle);
    document.body.append(outer);
    vi.mocked(document.elementsFromPoint).mockReturnValue([]);

    const event = createHoverEvent(target, [target, inner, middle, outer, document.body, document]);
    expect(resolveHoverMediaTarget(event)).toBeNull();
  });
});

describe('incremental mutation scan helpers', () => {
  it('discovers a bare img added without a wrapper element (self inclusion)', () => {
    const img = document.createElement('img');
    img.src = '/bare-page.jpg';
    setRect(img, LARGE_RECT);

    const targets = discoverAddedMediaTargets(img);

    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ imgElement: img, surfaceElement: img });
  });

  it('discovers descendants of an inserted container and deduplicates shared surfaces', () => {
    const container = document.createElement('article');
    const surface = document.createElement('div');
    surface.style.backgroundImage = 'url("/wrapped.jpg")';
    setRect(surface, LARGE_RECT);
    const img = document.createElement('img');
    img.src = '/wrapped.jpg';
    img.style.opacity = '0';
    setRect(img, SMALL_RECT);
    surface.append(img);
    container.append(surface);
    document.body.append(container);

    const targets = discoverAddedMediaTargets(container);

    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ kind: 'img', surfaceElement: surface, hiddenBacking: true });
  });

  it('honors custom selector overrides inside inserted subtrees', () => {
    const container = document.createElement('div');
    const custom = document.createElement('div');
    custom.setAttribute('data-page', 'true');
    custom.style.backgroundImage = 'url("/custom-rule.jpg")';
    setRect(custom, LARGE_RECT);
    container.append(custom);
    document.body.append(container);

    const targets = discoverAddedMediaTargets(container, '[data-page="true"]');

    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ kind: 'background', sourceElement: custom });
  });

  it('resolves a style mutation that reveals a background image on the element itself', () => {
    const surface = document.createElement('div');
    surface.style.backgroundImage = 'url("/style-revealed.jpg")';
    setRect(surface, LARGE_RECT);
    document.body.append(surface);

    expect(createStyleRevealedTarget(surface)).toMatchObject({
      kind: 'background',
      sourceElement: surface,
      surfaceElement: surface,
    });
  });

  it('never triggers canvas toDataURL from a style mutation', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    setRect(canvas, LARGE_RECT);
    const toDataUrlSpy = vi.spyOn(canvas, 'toDataURL').mockReturnValue('data:image/png;base64,unused');

    expect(createStyleRevealedTarget(canvas)).toBeNull();
    expect(toDataUrlSpy).not.toHaveBeenCalled();
  });

  it('ignores style mutations on images and plain elements without backgrounds', () => {
    const img = document.createElement('img');
    img.src = '/plain.jpg';
    setRect(img, LARGE_RECT);
    const plain = document.createElement('div');
    setRect(plain, LARGE_RECT);

    expect(createStyleRevealedTarget(img)).toBeNull();
    expect(createStyleRevealedTarget(plain)).toBeNull();
  });

  it('warns and still returns default targets when the custom selector is invalid', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const container = document.createElement('div');
    const img = document.createElement('img');
    img.src = '/inside.jpg';
    setRect(img, LARGE_RECT);
    container.append(img);

    const targets = discoverAddedMediaTargets(container, '[');

    expect(targets).toHaveLength(1);
    expect(targets[0].imgElement).toBe(img);
    expect(warn).toHaveBeenCalled();
  });

  it('discovers a bare canvas node', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    setRect(canvas, LARGE_RECT);
    vi.spyOn(canvas, 'toDataURL').mockReturnValue('data:image/png;base64,bareCanvas');

    const targets = discoverAddedMediaTargets(canvas);

    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ kind: 'canvas', sourceElement: canvas, srcUrl: 'data:image/png;base64,bareCanvas' });
  });

  it('discovers a bare SVG image node', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const image = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    image.setAttribute('href', '/bare-svg.png');
    setRect(image, LARGE_RECT);
    svg.append(image);
    document.body.append(svg);

    const targets = discoverAddedMediaTargets(image);

    expect(targets).toHaveLength(1);
    expect(targets[0]).toMatchObject({ kind: 'svg-image', sourceElement: image, srcUrl: '/bare-svg.png' });
  });

  it('ignores style-revealed targets inside noise containers', () => {
    const aside = document.createElement('aside');
    aside.className = 'sidebar';
    aside.style.backgroundImage = 'url("/noise.jpg")';
    setRect(aside, LARGE_RECT);

    expect(createStyleRevealedTarget(aside)).toBeNull();
  });

  it('ignores style-revealed SVG elements', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    setRect(svg, LARGE_RECT);

    expect(createStyleRevealedTarget(svg)).toBeNull();
  });

  it('ignores style-revealed elements below the eligible rect size', () => {
    const small = document.createElement('div');
    small.style.backgroundImage = 'url("/small.jpg")';
    setRect(small, SMALL_RECT);

    expect(createStyleRevealedTarget(small)).toBeNull();
  });
});
