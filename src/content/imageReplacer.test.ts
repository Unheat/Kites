// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  toggleImageDisplay,
  replaceImageWithTranslation,
  createSafeBlobUrlFromData,
  sanitizeImageAttributes,
  suppressParentBackgroundImage,
  activeObjectUrls,
  activeShieldObservers,
  IMAGE_DISPLAY_CHANGED_EVENT,
} from './imageReplacer';
import type { MediaTarget } from './mediaTargets';
import type { ChapterTranslationRecord } from './chapterZip';

describe('imageReplacer toggleImageDisplay', () => {
  let img: HTMLImageElement;
  let container: HTMLDivElement;
  let target: MediaTarget;
  let record: ChapterTranslationRecord;

  beforeEach(() => {
    document.body.innerHTML = '';
    container = document.createElement('div');
    img = document.createElement('img');
    img.src = 'https://example.com/original.jpg';
    container.appendChild(img);
    document.body.appendChild(container);

    target = {
      kind: 'img',
      imgElement: img,
      sourceElement: img,
      surfaceElement: container,
      anchorElement: container,
      srcUrl: 'https://example.com/original.jpg',
      hiddenBacking: false,
    };

    record = {
      originalUrl: 'https://example.com/original.jpg',
      translatedUrl: 'blob:https://example.com/translated-uuid',
      jobId: 101,
      showOriginal: false,
      sourcePage: 'https://example.com/chapter-1',
      documentPath: null,
      documentY: 100,
      sequence: 1,
      sourceElement: img,
      surfaceElement: container,
    };

    // Apply translation first
    replaceImageWithTranslation(target, record);
  });

  it('correctly toggles to original view and updates record.showOriginal', () => {
    const eventSpy = vi.fn();
    document.addEventListener(IMAGE_DISPLAY_CHANGED_EVENT, eventSpy);

    toggleImageDisplay(target, true, record);

    expect(record.showOriginal).toBe(true);
    expect(img.getAttribute('data-kites-show-original')).toBe('true');
    expect(container.getAttribute('data-kites-show-original')).toBe('true');
    expect(img.src).toBe('https://example.com/original.jpg');

    expect(eventSpy).toHaveBeenCalledTimes(1);
    const detail = eventSpy.mock.calls[0][0].detail;
    expect(detail.srcUrl).toBe(target.srcUrl);
    expect(detail.showOriginal).toBe(true);
  });

  it('correctly toggles back to translated view on second call', () => {
    // 1. Toggle to original
    toggleImageDisplay(target, true, record);
    expect(record.showOriginal).toBe(true);
    expect(img.src).toBe('https://example.com/original.jpg');

    // 2. Toggle back to translated
    toggleImageDisplay(target, false, record);
    expect(record.showOriginal).toBe(false);
    expect(img.hasAttribute('data-kites-show-original')).toBe(false);
    expect(container.hasAttribute('data-kites-show-original')).toBe(false);
    expect(img.src).toBe(record.translatedUrl);
  });

  it('falls back to the archived original when the translated img lost its backup attrs', () => {
    // Rapid toggling can resolve a backing/recycled img whose src is already the translated
    // blob and whose data-kites-orig-src was cleared. The record still knows the original.
    img.removeAttribute('data-kites-orig-src');
    target.srcUrl = 'blob:https://example.com/translated-uuid';
    toggleImageDisplay(target, true, record);
    expect(img.src).toBe('https://example.com/original.jpg');
    toggleImageDisplay(target, false, record);
    expect(img.src).toBe('blob:https://example.com/translated-uuid');
  });

  it('clears srcset when restoring translated view and restores origSrcset when showing original', () => {
    img.setAttribute('data-kites-orig-srcset', 'https://example.com/original.jpg 1x, https://example.com/high.jpg 2x');

    toggleImageDisplay(target, true, record);
    expect(img.srcset).toBe('https://example.com/original.jpg 1x, https://example.com/high.jpg 2x');

    toggleImageDisplay(target, false, record);
    expect(img.srcset).toBe('');
    expect(img.hasAttribute('srcset')).toBe(false);
  });

  it('toggles background kind media target', () => {
    const bgContainer = document.createElement('div');
    bgContainer.style.backgroundImage = 'url("https://example.com/bg-orig.png")';
    document.body.appendChild(bgContainer);

    const bgTarget: MediaTarget = {
      kind: 'background',
      sourceElement: bgContainer,
      surfaceElement: bgContainer,
      anchorElement: bgContainer,
      srcUrl: 'https://example.com/bg-orig.png',
      hiddenBacking: false,
    };

    const bgRecord: ChapterTranslationRecord = {
      originalUrl: 'https://example.com/bg-orig.png',
      translatedUrl: 'blob:https://example.com/bg-translated',
      showOriginal: false,
      sourcePage: 'https://example.com/chapter-1',
      documentPath: null,
      documentY: 200,
      sequence: 2,
    };

    replaceImageWithTranslation(bgTarget, bgRecord);
    expect(bgContainer.style.backgroundImage).toBe('url("blob:https://example.com/bg-translated")');

    toggleImageDisplay(bgTarget, true, bgRecord);
    expect(bgRecord.showOriginal).toBe(true);
    expect(bgContainer.style.backgroundImage).toBe('url("https://example.com/bg-orig.png")');

    toggleImageDisplay(bgTarget, false, bgRecord);
    expect(bgRecord.showOriginal).toBe(false);
    expect(bgContainer.style.backgroundImage).toBe('url("blob:https://example.com/bg-translated")');
  });

  it('toggles an SVG image href and xlink:href between original and translated', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const svgImage = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    svg.appendChild(svgImage);
    document.body.appendChild(svg);
    const svgTarget: MediaTarget = {
      kind: 'svg-image',
      sourceElement: svgImage,
      surfaceElement: svg as unknown as HTMLElement,
      anchorElement: svg as unknown as HTMLElement,
      srcUrl: 'https://example.com/svg-orig.png',
      hiddenBacking: false,
    };
    const svgRecord: ChapterTranslationRecord = {
      originalUrl: 'https://example.com/svg-orig.png',
      translatedUrl: 'blob:svg-translated',
      showOriginal: false,
      sourcePage: 'https://example.com/chapter-1',
      documentPath: null,
      documentY: 0,
      sequence: 3,
    };

    replaceImageWithTranslation(svgTarget, svgRecord);
    expect(svgImage.getAttribute('href')).toBe('blob:svg-translated');
    expect(svgImage.getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBe('blob:svg-translated');

    toggleImageDisplay(svgTarget, true, svgRecord);
    expect(svgImage.getAttribute('href')).toBe('https://example.com/svg-orig.png');
    expect(svgImage.getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBe('https://example.com/svg-orig.png');

    toggleImageDisplay(svgTarget, false, svgRecord);
    expect(svgImage.getAttribute('href')).toBe('blob:svg-translated');
    expect(svgImage.getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBe('blob:svg-translated');
  });

  it('toggles without a record', () => {
    toggleImageDisplay(target, true);

    expect(img.getAttribute('data-kites-show-original')).toBe('true');
    expect(container.getAttribute('data-kites-show-original')).toBe('true');
    expect(img.src).toBe('https://example.com/original.jpg');

    toggleImageDisplay(target, false);
    expect(img.hasAttribute('data-kites-show-original')).toBe(false);
    expect(container.hasAttribute('data-kites-show-original')).toBe(false);
  });

  it('does nothing when returning to translated view with no applied source', () => {
    const freshImg = document.createElement('img');
    freshImg.src = 'https://example.com/fresh.jpg';
    const freshContainer = document.createElement('div');
    freshContainer.appendChild(freshImg);
    document.body.appendChild(freshContainer);
    const freshTarget: MediaTarget = {
      kind: 'img',
      imgElement: freshImg,
      sourceElement: freshImg,
      surfaceElement: freshContainer,
      anchorElement: freshContainer,
      srcUrl: 'https://example.com/fresh.jpg',
      hiddenBacking: false,
    };

    toggleImageDisplay(freshTarget, false);

    expect(freshImg.src).toBe('https://example.com/fresh.jpg');
    expect(freshImg.hasAttribute('data-kites-show-original')).toBe(false);
    expect(freshContainer.hasAttribute('data-kites-show-original')).toBe(false);
  });
});

describe('imageReplacer DOM helpers', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('converts a data URL into a tracked blob URL', () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:safe-url');
    try {
      const result = createSafeBlobUrlFromData('data:image/png;base64,AAAA');

      expect(result).toBe('blob:safe-url');
      expect(activeObjectUrls.has('blob:safe-url')).toBe(true);
      const blob = createObjectURL.mock.calls[0][0] as Blob;
      expect(blob.type).toBe('image/png');
    } finally {
      activeObjectUrls.delete('blob:safe-url');
    }
  });

  it('passes non-data URLs through unchanged', () => {
    const createObjectURL = vi.spyOn(URL, 'createObjectURL');

    expect(createSafeBlobUrlFromData('https://example.com/image.png')).toBe('https://example.com/image.png');
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it('falls back to the raw data URL when base64 decoding fails', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const invalid = 'data:image/png;base64,!!!';

    expect(createSafeBlobUrlFromData(invalid)).toBe(invalid);
    expect(warn).toHaveBeenCalled();
  });

  it('backs up lazy attributes and srcset without overwriting an existing original src', () => {
    const img = document.createElement('img');
    img.src = 'https://example.com/original.jpg';
    img.srcset = 'https://example.com/original.jpg 1x';
    img.setAttribute('data-src', 'https://example.com/lazy.jpg');
    img.setAttribute('data-original', 'https://example.com/lazy2.jpg');

    sanitizeImageAttributes(img);

    expect(img.getAttribute('data-kites-orig-src')).toBe('https://example.com/original.jpg');
    expect(img.getAttribute('data-kites-orig-srcset')).toBe('https://example.com/original.jpg 1x');
    expect(img.getAttribute('data-kites-orig-data-src')).toBe('https://example.com/lazy.jpg');
    expect(img.getAttribute('data-kites-orig-data-original')).toBe('https://example.com/lazy2.jpg');
    expect(img.hasAttribute('data-src')).toBe(false);
    expect(img.hasAttribute('data-original')).toBe(false);
    expect(img.hasAttribute('srcset')).toBe(false);

    img.src = 'https://example.com/changed.jpg';
    img.setAttribute('data-src', 'https://example.com/lazy-new.jpg');
    sanitizeImageAttributes(img);

    expect(img.getAttribute('data-kites-orig-src')).toBe('https://example.com/original.jpg');
    expect(img.getAttribute('data-kites-orig-data-src')).toBe('https://example.com/lazy.jpg');
  });

  it('suppresses a matching parent background and saves the original value', () => {
    const parent = document.createElement('div');
    parent.style.backgroundImage = 'url("https://example.com/original.jpg")';
    const img = document.createElement('img');
    img.src = 'https://example.com/original.jpg';
    parent.appendChild(img);
    document.body.appendChild(parent);

    suppressParentBackgroundImage(img);

    expect(parent.getAttribute('data-kites-orig-bg')).toContain('original.jpg');
    expect(parent.getAttribute('data-kites-background-suppressed')).toBe('true');
    expect(parent.style.backgroundImage).toBe('none');
  });

  it('leaves a non-matching parent background untouched', () => {
    const parent = document.createElement('div');
    parent.style.backgroundImage = 'url("https://example.com/other.jpg")';
    const img = document.createElement('img');
    img.src = 'https://example.com/original.jpg';
    parent.appendChild(img);
    document.body.appendChild(parent);

    suppressParentBackgroundImage(img);

    expect(parent.style.backgroundImage).toContain('other.jpg');
    expect(parent.hasAttribute('data-kites-background-suppressed')).toBe(false);
  });

  it('stops searching for parent backgrounds after two levels', () => {
    const outer = document.createElement('div');
    outer.style.backgroundImage = 'url("https://example.com/original.jpg")';
    const middle = document.createElement('div');
    const inner = document.createElement('div');
    const img = document.createElement('img');
    img.src = 'https://example.com/original.jpg';
    inner.appendChild(img);
    middle.appendChild(inner);
    outer.appendChild(middle);
    document.body.appendChild(outer);

    suppressParentBackgroundImage(img);

    expect(outer.style.backgroundImage).toContain('original.jpg');
    expect(outer.hasAttribute('data-kites-background-suppressed')).toBe(false);
  });

  it('reveals a hidden backing image and records its original style', () => {
    const hiddenImg = document.createElement('img');
    hiddenImg.src = 'https://example.com/original.jpg';
    hiddenImg.setAttribute('style', 'opacity: 0;');
    const wrapper = document.createElement('div');
    wrapper.appendChild(hiddenImg);
    document.body.appendChild(wrapper);
    const hiddenTarget: MediaTarget = {
      kind: 'img',
      imgElement: hiddenImg,
      sourceElement: hiddenImg,
      surfaceElement: wrapper,
      anchorElement: wrapper,
      srcUrl: 'https://example.com/original.jpg',
      hiddenBacking: true,
    };
    const hiddenRecord: ChapterTranslationRecord = {
      originalUrl: 'https://example.com/original.jpg',
      translatedUrl: 'blob:hidden-translated',
      jobId: 101,
      showOriginal: false,
      sourcePage: 'https://example.com/chapter-1',
      documentPath: null,
      documentY: 0,
      sequence: 4,
    };

    replaceImageWithTranslation(hiddenTarget, hiddenRecord);

    expect(hiddenImg.getAttribute('data-kites-orig-style')).toContain('opacity: 0');
    expect(hiddenImg.getAttribute('data-kites-applied-opacity')).toBe('1');
    expect(hiddenImg.getAttribute('data-kites-applied-z-index')).toBe('1');
    expect(hiddenImg.getAttribute('data-kites-applied-pointer-events')).toBe('none');
    expect(hiddenImg.style.opacity).toBe('1');
    expect(hiddenImg.style.visibility).toBe('visible');
    expect(hiddenImg.style.zIndex).toBe('1');
    expect(hiddenImg.style.pointerEvents).toBe('none');
    expect(hiddenImg.getAttribute('data-kites-job-id')).toBe('101');
    expect(wrapper.getAttribute('data-kites-job-id')).toBe('101');
  });

  it('does not set data-kites-job-id when the record has no jobId', () => {
    const plainImg = document.createElement('img');
    plainImg.src = 'https://example.com/plain.jpg';
    const wrapper = document.createElement('div');
    wrapper.appendChild(plainImg);
    document.body.appendChild(wrapper);
    const plainTarget: MediaTarget = {
      kind: 'img',
      imgElement: plainImg,
      sourceElement: plainImg,
      surfaceElement: wrapper,
      anchorElement: wrapper,
      srcUrl: 'https://example.com/plain.jpg',
      hiddenBacking: false,
    };
    const plainRecord: ChapterTranslationRecord = {
      originalUrl: 'https://example.com/plain.jpg',
      translatedUrl: 'blob:plain-translated',
      showOriginal: false,
      sourcePage: 'https://example.com/chapter-1',
      documentPath: null,
      documentY: 0,
      sequence: 5,
    };

    replaceImageWithTranslation(plainTarget, plainRecord);

    expect(plainImg.hasAttribute('data-kites-job-id')).toBe(false);
    expect(wrapper.hasAttribute('data-kites-job-id')).toBe(false);
  });
});

describe('imageReplacer reversion shield', () => {
  let img: HTMLImageElement;
  let container: HTMLDivElement;
  let target: MediaTarget;
  let record: ChapterTranslationRecord;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
    container = document.createElement('div');
    img = document.createElement('img');
    img.src = 'https://example.com/original.jpg';
    container.appendChild(img);
    document.body.appendChild(container);
    target = {
      kind: 'img',
      imgElement: img,
      sourceElement: img,
      surfaceElement: container,
      anchorElement: container,
      srcUrl: 'https://example.com/original.jpg',
      hiddenBacking: false,
    };
    record = {
      originalUrl: 'https://example.com/original.jpg',
      translatedUrl: 'blob:https://example.com/translated-uuid',
      jobId: 101,
      showOriginal: false,
      sourcePage: 'https://example.com/chapter-1',
      documentPath: null,
      documentY: 100,
      sequence: 1,
      sourceElement: img,
      surfaceElement: container,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const flushMutations = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  it('restores the translated src after an SPA reset', async () => {
    replaceImageWithTranslation(target, record);
    vi.advanceTimersByTime(50);

    img.setAttribute('src', 'https://example.com/original.jpg');
    await flushMutations();

    expect(img.src).toBe(record.translatedUrl);
  });

  it('clears a srcset restored by the host', async () => {
    replaceImageWithTranslation(target, record);
    vi.advanceTimersByTime(50);

    img.setAttribute('srcset', 'https://example.com/original.jpg 2x');
    await flushMutations();

    expect(img.hasAttribute('srcset')).toBe(false);
  });

  it('reapplies hidden-backing styles after a style reset', async () => {
    const hiddenImg = document.createElement('img');
    hiddenImg.src = 'https://example.com/original.jpg';
    const wrapper = document.createElement('div');
    wrapper.appendChild(hiddenImg);
    document.body.appendChild(wrapper);
    const hiddenTarget: MediaTarget = {
      ...target,
      imgElement: hiddenImg,
      sourceElement: hiddenImg,
      surfaceElement: wrapper,
      anchorElement: wrapper,
      hiddenBacking: true,
    };
    replaceImageWithTranslation(hiddenTarget, record);
    vi.advanceTimersByTime(50);
    expect(hiddenImg.style.opacity).toBe('1');

    hiddenImg.style.opacity = '0';
    await flushMutations();

    expect(hiddenImg.style.opacity).toBe('1');
  });

  it('disconnects the shield and clears kites attributes when a new image is loaded', async () => {
    replaceImageWithTranslation(target, record);
    vi.advanceTimersByTime(50);

    img.src = 'https://example.com/new-page.jpg';
    await flushMutations();

    expect(activeShieldObservers.has(img)).toBe(false);
    expect(img.hasAttribute('data-kites-translated')).toBe(false);
    expect(img.hasAttribute('data-kites-applied-src')).toBe(false);
    expect(img.hasAttribute('data-kites-orig-src')).toBe(false);
    expect(img.hasAttribute('data-kites-job-id')).toBe(false);
    expect(container.hasAttribute('data-kites-translated')).toBe(false);
    expect(container.hasAttribute('data-kites-job-id')).toBe(false);

    img.src = 'https://example.com/original.jpg';
    await flushMutations();
    expect(img.src).toBe('https://example.com/original.jpg');
  });

  it('does not restore the translated src while the user is viewing the original', async () => {
    replaceImageWithTranslation(target, record);
    vi.advanceTimersByTime(50);
    toggleImageDisplay(target, true, record);
    vi.advanceTimersByTime(50);

    img.src = 'https://example.com/original.jpg?reset=1';
    await flushMutations();

    expect(img.src).toBe('https://example.com/original.jpg?reset=1');
  });
});
