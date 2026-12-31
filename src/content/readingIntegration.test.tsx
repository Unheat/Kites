// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Root } from 'react-dom/client';
import type { MediaTarget } from './mediaTargets';
import { STORAGE_KEYS } from '../shared/constants';

const media = vi.hoisted(() => ({
  targets: [] as MediaTarget[],
  underPointer: null as MediaTarget | null,
  resolve: vi.fn(),
  discover: vi.fn(),
}));
const sessionLimit = vi.hoisted(() => ({ maxSessionBytes: undefined as number | undefined }));
vi.mock('./captureArea', async (importOriginal) => ({
  ...await importOriginal<typeof import('./captureArea')>(),
  // Keep capture pending without animation frames, image decoding, or canvas scaffolding.
  waitForCleanFrames: () => new Promise<void>(() => undefined),
}));
vi.mock('./chapterZip', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./chapterZip')>();
  return {
    ...actual,
    createChapterTranslationRegistry: (options: Parameters<typeof actual.createChapterTranslationRegistry>[0]) =>
      actual.createChapterTranslationRegistry({
        ...options,
        ...(sessionLimit.maxSessionBytes !== undefined ? { maxSessionBytes: sessionLimit.maxSessionBytes } : {}),
      }),
  };
});
vi.mock('./mediaTargets', async (importOriginal) => ({
  ...await importOriginal<typeof import('./mediaTargets')>(),
  discoverMediaTargets: () => {
    media.discover();
    return media.targets;
  },
  resolveMediaTargetAtPoint: (x: number, y: number) => {
    media.resolve(x, y);
    return media.underPointer;
  },
}));

const messages = new Set<(...args: any[]) => unknown>();
let state: {
  manualMode: 'hover' | 'persistent';
  isExtensionEnabled: boolean;
  isAuto: boolean;
  showTranslateButton: boolean;
  translateButtonOpacity: number;
  showReaderPill: boolean;
  readerPillOpacity: number;
  storyContextFeatureEnabled: boolean;
};
let content: typeof import('./index');
let sendMessage: ReturnType<typeof vi.fn>;
let storageChangeListener: ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | null;

/** No-op observer prevents unrelated host mutation scans in this wiring test. */
class QuietObserver {
  /** Accepts the browser callback without scheduling host-page work. */
  constructor(_callback: unknown) {}
  /** Accepts an observation target; returns nothing. */
  observe(_target: unknown, _options?: unknown): void {}
  /** Disconnects this test observer; returns nothing. */
  disconnect(): void {}
  /** Returns no pending mutation records. */
  takeRecords(): MutationRecord[] { return []; }
}

/** Intersection observer that reports every observed surface immediately. */
class VisibleIntersectionObserver {
  private readonly callback: IntersectionObserverCallback;
  /** Stores the callback used to report visibility. */
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }
  /** Reports one visible target; returns nothing. */
  observe(target: Element): void {
    this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
  /** No-op teardown for the fixture. */
  disconnect(): void {}
  /** No-op unobserving for the fixture. */
  unobserve(): void {}
  /** Returns no queued records. */
  takeRecords(): IntersectionObserverEntry[] { return []; }
  /** Root bounds are not used by the auto queue. */
  readonly root = null;
  /** Root margin is not used by the auto queue. */
  readonly rootMargin = '0px';
  /** Thresholds are not used by the auto queue. */
  readonly thresholds = [0];
}

/** Creates a connected media fixture; returns its target with deterministic geometry. */
function image(url: string): MediaTarget {
  const element = document.createElement('img');
  element.src = url;
  element.getBoundingClientRect = () => ({ left: 20, top: 20, right: 420, bottom: 620, width: 400, height: 600 } as DOMRect);
  document.body.appendChild(element);
  return { kind: 'img', srcUrl: url, sourceElement: element, surfaceElement: element, anchorElement: element, imgElement: element, hiddenBacking: false } as MediaTarget;
}

/** Mounts the real content entry with chosen manual mode; resolves after React effects. */
async function mount(mode: 'hover' | 'persistent' = 'persistent'): Promise<void> {
  state.manualMode = mode;
  await act(async () => { content = await import('./index'); });
}

/** Delivers one runtime message to installed listeners; resolves after React effects. */
async function deliver(message: unknown): Promise<void> {
  await act(async () => {
    for (const listener of [...messages]) listener(message, {}, vi.fn());
  });
}

/** Moves the pointer over media; returns nothing. */
function move(): void {
  document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 80, clientY: 90 }));
}

/** Fires the boundary event that starts hover-mode tracking on one media surface. */
async function hover(target: MediaTarget): Promise<void> {
  await act(async () => {
    target.surfaceElement.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: 80, clientY: 90 }));
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

/** Pushes a popup state update through the content script's storage listener. */
async function pushState(next: Partial<typeof state>): Promise<void> {
  state = { ...state, ...next };
  await act(async () => {
    storageChangeListener?.({ [STORAGE_KEYS.POPUP_STATE]: { newValue: state } }, 'local');
  });
}

/** Seeds a finished image and presentation; returns nothing. */
function finish(target: MediaTarget): void {
  content.translatedRegistry.remember(target.srcUrl, target);
  content.translatedRegistry.complete(target.srcUrl, 'data:image/png;base64,AA==', 7, target);
  target.sourceElement.setAttribute('data-kites-orig-src', target.srcUrl);
  target.sourceElement.setAttribute('data-kites-applied-src', 'blob:translated');
  target.sourceElement.setAttribute('data-kites-translated', 'true');
  target.imgElement!.src = 'blob:translated';
}

beforeEach(() => {
  vi.resetModules();
  media.targets = [];
  media.underPointer = null;
  media.resolve.mockClear();
  media.discover.mockClear();
  messages.clear();
  sessionLimit.maxSessionBytes = undefined;
  document.body.innerHTML = '';
  sessionStorage.clear();
  state = {
    manualMode: 'persistent',
    isExtensionEnabled: true,
    isAuto: false,
    showTranslateButton: true,
    translateButtonOpacity: 100,
    showReaderPill: true,
    readerPillOpacity: 100,
    storyContextFeatureEnabled: true,
  };
  storageChangeListener = null;
  sendMessage = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('MutationObserver', QuietObserver);
  vi.stubGlobal('IntersectionObserver', QuietObserver);
  vi.stubGlobal('chrome', {
    runtime: { id: 'test-extension', sendMessage, onMessage: {
      addListener: (listener: (...args: any[]) => unknown) => messages.add(listener),
      removeListener: (listener: (...args: any[]) => unknown) => messages.delete(listener),
    } },
    storage: { local: { get: (_key: unknown, callback: (value: unknown) => void) => callback({ [STORAGE_KEYS.POPUP_STATE]: state }) },
      onChanged: {
        addListener: vi.fn((listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void) => {
          storageChangeListener = listener;
        }),
        removeListener: vi.fn(),
      } },
  });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:translated');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
});

afterEach(async () => {
  const root = (document.getElementById('kites-global-overlay') as (HTMLElement & { _reactRoot?: Root }) | null)?._reactRoot;
  if (root) await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('real content reading shortcut wiring', () => {
  it('resolves persistent target at command time, not the previous pointer target', async () => {
    const first = image('https://example.com/first.png');
    const second = image('https://example.com/second.png');
    media.targets = [first, second];
    media.underPointer = first;
    await mount();
    move();
    // Scrolling/replacement beneath a stationary pointer must target the new image.
    media.underPointer = second;
    await deliver({ type: 'TRANSLATE_HOVERED_IMAGE' });
    expect(media.resolve).toHaveBeenCalledWith(80, 90);
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'TRANSLATE_IMAGE', url: second.srcUrl }), expect.any(Function));
  });

  it('blocks area selection while a manual image translation is pending', async () => {
    const target = image('https://example.com/page.png');
    media.targets = [target];
    media.underPointer = target;
    await mount();
    move();
    await deliver({ type: 'TRANSLATE_HOVERED_IMAGE' });
    await deliver({ type: 'START_AREA_SELECTION' });
    expect(document.querySelector('.kites-snipper-backdrop')).toBeNull();
    expect(document.body.textContent).not.toContain('Drag to select');
  });

  it('uses a single area-selection path and blocks commands while capturing a crop', async () => {
    const target = image('https://example.com/page.png');
    media.targets = [target];
    media.underPointer = target;
    await mount();
    move();
    await deliver({ type: 'START_AREA_SELECTION' });
    expect(document.querySelectorAll('.kites-snipper-backdrop')).toHaveLength(1);
    const backdrop = document.querySelector('.kites-snipper-backdrop')!;
    await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 50 })); });
    await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 250, clientY: 250 })); });
    await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 250, clientY: 250 })); });
    const button = document.querySelector<HTMLButtonElement>('[title="Translate area"]')!;
    expect(button).not.toBeNull();
    await act(async () => button.click());
    expect(document.querySelector('.kites-crop-frozen')).not.toBeNull();
    await deliver({ type: 'START_AREA_SELECTION' });
    await deliver({ type: 'TRANSLATE_HOVERED_IMAGE' });
    expect(document.querySelector('.kites-snipper-backdrop')).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('does not re-register document shortcut listeners while dragging a crop', async () => {
    const target = image('https://example.com/page.png');
    media.targets = [target];
    media.underPointer = target;
    await mount();
    move();
    await deliver({ type: 'START_AREA_SELECTION' });
    const backdrop = document.querySelector('.kites-snipper-backdrop')!;
    await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 50 })); });
    await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 250, clientY: 250 })); });
    await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 250, clientY: 250 })); });
    const translateButton = document.querySelector<HTMLButtonElement>('[title="Translate area"]')!;
    await act(async () => translateButton.click());
    const overlay = document.querySelector<HTMLElement>('.kites-crop-overlay')!;
    expect(overlay).not.toBeNull();
    overlay.setPointerCapture = vi.fn();
    overlay.releasePointerCapture = vi.fn();

    const addListenerSpy = vi.spyOn(document, 'addEventListener');
    const removeListenerSpy = vi.spyOn(document, 'removeEventListener');
    await act(async () => {
      overlay.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }));
    });
    await act(async () => {
      overlay.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 130 }));
      overlay.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 180, clientY: 160 }));
    });
    await act(async () => {
      overlay.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 180, clientY: 160 }));
    });

    expect(addListenerSpy).not.toHaveBeenCalled();
    expect(removeListenerSpy).not.toHaveBeenCalled();
  });

  it('synchronizes finished control labels after keyboard toggle', async () => {
    const target = image('https://example.com/page.png');
    media.targets = [target];
    media.underPointer = target;
    await mount();
    finish(target);
    await deliver({ type: 'IMAGE_TRANSLATED', payload: { originalUrl: target.srcUrl, bakedBase64: 'data:image/png;base64,AA==', jobId: 7 } });
    move();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true })); });
    expect(target.imgElement!.src).toBe(target.srcUrl);
    expect(document.querySelector('[data-kites-toggle-btn]')?.getAttribute('aria-label')).toBe('Show Translated Image');

    // Press 'f' again to toggle back to translated
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true })); });
    expect(target.imgElement!.src).toBe('blob:translated');
    expect(document.querySelector('[data-kites-toggle-btn]')?.getAttribute('aria-label')).toBe('Show Original Image');
  });

  it('toggles repeatedly between original and translated presentation when clicking the eye button', async () => {
    const target = image('https://example.com/page.png');
    media.targets = [target];
    media.underPointer = target;
    await mount();
    finish(target);
    await deliver({ type: 'IMAGE_TRANSLATED', payload: { originalUrl: target.srcUrl, bakedBase64: 'data:image/png;base64,AA==', jobId: 7 } });
    move();

    const toggleBtn = document.querySelector<HTMLButtonElement>('[data-kites-toggle-btn]');
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn?.getAttribute('aria-label')).toBe('Show Original Image');
    expect(target.imgElement!.src).toBe('blob:translated');

    // First click: switch to original
    await act(async () => { toggleBtn!.click(); });
    expect(target.imgElement!.src).toBe(target.srcUrl);
    expect(target.sourceElement.getAttribute('data-kites-show-original')).toBe('true');
    expect(toggleBtn?.getAttribute('aria-label')).toBe('Show Translated Image');

    // Second click: switch back to translated
    await act(async () => { toggleBtn!.click(); });
    expect(target.imgElement!.src).toBe('blob:translated');
    expect(target.sourceElement.getAttribute('data-kites-show-original')).toBeNull();
    expect(toggleBtn?.getAttribute('aria-label')).toBe('Show Original Image');

    // Third click: switch to original again
    await act(async () => { toggleBtn!.click(); });
    expect(target.imgElement!.src).toBe(target.srcUrl);
    expect(target.sourceElement.getAttribute('data-kites-show-original')).toBe('true');
    expect(toggleBtn?.getAttribute('aria-label')).toBe('Show Translated Image');
  });

  it('shows a pinned spinner for an auto-translated visible image', async () => {
    const target = image('https://example.com/auto.png');
    media.targets = [target];
    state.isAuto = true;
    vi.stubGlobal('IntersectionObserver', VisibleIntersectionObserver);
    await mount('hover');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'TRANSLATE_IMAGE', url: target.srcUrl }), expect.any(Function));
    const control = document.querySelector<HTMLElement>('[data-kites-translate-control]');
    expect(control).not.toBeNull();
    expect(control?.dataset.kitesSrcUrl).toBe(target.srcUrl);
    expect(control?.querySelector('button')?.disabled).toBe(true);
  });

  it('keeps a pending spinner pinned to its image while the pointer hovers another', async () => {
    const first = image('https://example.com/first.png');
    const second = image('https://example.com/second.png');
    media.targets = [first, second];
    media.underPointer = first;
    await mount('hover');
    await hover(first);

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-kites-translate-button]')!.click();
    });
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'TRANSLATE_IMAGE', url: first.srcUrl }), expect.any(Function));
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(1);

    media.underPointer = second;
    await hover(second);
    const controls = [...document.querySelectorAll<HTMLElement>('[data-kites-translate-control]')];
    expect(controls).toHaveLength(2);
    const firstControl = controls.find((control) => control.dataset.kitesSrcUrl === first.srcUrl)!;
    const secondControl = controls.find((control) => control.dataset.kitesSrcUrl === second.srcUrl)!;
    expect(firstControl.querySelector('button')?.disabled).toBe(true);
    expect(secondControl.querySelector('button')?.disabled).toBe(false);

    await deliver({ type: 'IMAGE_TRANSLATED', payload: { originalUrl: first.srcUrl, bakedBase64: 'data:image/png;base64,AA==', jobId: 8 } });
    // Finished first image is no longer hovered: its control leaves; second stays hovered.
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(1);
    expect(document.querySelector<HTMLElement>('[data-kites-translate-control]')?.dataset.kitesSrcUrl).toBe(second.srcUrl);
  });

  it('keeps one spinner per queued image when several are started together', async () => {
    const targets = Array.from({ length: 5 }, (_, index) => image(`https://example.com/page-${index}.png`));
    media.targets = targets;
    await mount('persistent');
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(5);

    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-kites-translate-button]')];
    await act(async () => { for (const button of buttons) button.click(); });

    expect(sendMessage.mock.calls.filter(([message]) => message?.type === 'TRANSLATE_IMAGE')).toHaveLength(5);
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(5);
    for (const control of document.querySelectorAll<HTMLElement>('[data-kites-translate-control]')) {
      expect(control.querySelector('button')?.disabled).toBe(true);
    }
  });

  it('keeps the eye toggle working after leaving and re-entering a translated image', async () => {
    const first = image('https://example.com/first.png');
    const second = image('https://example.com/second.png');
    media.targets = [first, second];
    media.underPointer = first;
    await mount('hover');
    finish(first);
    await deliver({ type: 'IMAGE_TRANSLATED', payload: { originalUrl: first.srcUrl, bakedBase64: 'data:image/png;base64,AA==', jobId: 9 } });
    await hover(first);

    const toggle = (): HTMLButtonElement | null => document.querySelector<HTMLButtonElement>('[data-kites-toggle-btn]');
    await act(async () => { toggle()!.click(); });
    expect(first.imgElement!.src).toBe(first.srcUrl);

    media.underPointer = second;
    await hover(second);
    media.underPointer = first;
    await hover(first);

    // First click after re-entry shows the translated image; the second must return to original.
    await act(async () => { toggle()!.click(); });
    expect(first.imgElement!.src).toBe('blob:translated');
    await act(async () => { toggle()!.click(); });
    expect(first.imgElement!.src).toBe(first.srcUrl);
  });

  it.each(['persistent', 'hover'] as const)('clears the %s target when the pointer leaves the document', async (mode) => {
    const target = image('https://example.com/page.png');
    media.targets = [target];
    media.underPointer = target;
    await mount(mode);
    move();
    target.sourceElement.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, clientX: 80, clientY: 90, relatedTarget: null }));
    await deliver({ type: 'TRANSLATE_HOVERED_IMAGE' });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('replaces image on paginated manga readers (e.g. nhentai /g/123/1/) immediately upon IMAGE_TRANSLATED without requiring eye toggle', async () => {
    delete (window as any).location;
    window.location = new URL('https://nhentai.net/g/677759/1/') as any;
    const target = image('https://i7.nhentai.net/galleries/677759/1.webp');
    media.targets = [target];
    media.underPointer = target;
    await mount('hover');
    content.translatedRegistry.remember(target.srcUrl, target);
    await deliver({
      type: 'IMAGE_TRANSLATED',
      payload: {
        originalUrl: target.srcUrl,
        bakedBase64: 'data:image/png;base64,AA==',
        jobId: 42,
      },
    });
    expect(target.imgElement!.src).toBe('blob:translated');
    expect(target.sourceElement.getAttribute('data-kites-translated')).toBe('true');
  });

  it('skips persistent discovery while the translate button is off', async () => {
    const target = image('https://example.com/persistent-off.png');
    media.targets = [target];
    state.showTranslateButton = false;
    await mount('persistent');
    const callsWhileOff = media.discover.mock.calls.length;
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);

    // A resize would trigger the persistent observer's rescan if tracking were still active.
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(media.discover.mock.calls.length).toBe(callsWhileOff);

    await pushState({ showTranslateButton: true });
    expect(media.discover.mock.calls.length).toBeGreaterThan(callsWhileOff);
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(1);
  });

  it.each(['persistent', 'hover'] as const)(
    'hides the translate button when the switch is off in %s mode and restores it when turned on',
    async (mode) => {
      const first = image('https://example.com/first.png');
      const second = image('https://example.com/second.png');
      media.targets = mode === 'persistent' ? [first, second] : [first];
      media.underPointer = first;
      state.showTranslateButton = false;
      await mount(mode);
      if (mode === 'hover') await hover(first);
      expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);
      if (mode === 'hover') expect(media.resolve).not.toHaveBeenCalled();

      await pushState({ showTranslateButton: true });
      if (mode === 'hover') expect(media.resolve).toHaveBeenCalledWith(80, 90);
      expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(mode === 'persistent' ? 2 : 1);

      await pushState({ showTranslateButton: false });
      expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);
    }
  );

  it('applies translate button opacity and unmounts it at 0%', async () => {
    const target = image('https://example.com/opacity.png');
    media.targets = [target];
    media.underPointer = target;
    finish(target);
    state.translateButtonOpacity = 50;
    await mount('persistent');

    const control = document.querySelector<HTMLElement>('[data-kites-translate-control]');
    const button = document.querySelector<HTMLButtonElement>('[data-kites-translate-button]');
    const actionButtons = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[data-kites-toggle-btn], [data-kites-download-btn], [data-kites-edit-btn]'
      ),
    ];
    expect(control?.style.opacity).toBe('0.5');
    expect(control?.style.pointerEvents).toBe('auto');
    expect(button?.style.pointerEvents).toBe('auto');
    expect(button?.disabled).toBe(false);
    expect(actionButtons).toHaveLength(3);
    for (const actionButton of actionButtons) {
      expect(actionButton.disabled).toBe(false);
      expect(actionButton.tabIndex).not.toBe(-1);
    }

    await pushState({ translateButtonOpacity: 0 });
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);
  });

  it('hides the floating Open Reader pill when the switch is off and restores it when on', async () => {
    const first = image('https://example.com/page-1.png');
    const second = image('https://example.com/page-2.png');
    media.targets = [first, second];
    media.underPointer = first;
    state.showReaderPill = false;
    await mount('persistent');
    expect(document.querySelector('.kites-reader-pill')).toBeNull();

    await pushState({ showReaderPill: true });
    expect(document.querySelector('.kites-reader-pill')).not.toBeNull();

    await pushState({ showReaderPill: false });
    expect(document.querySelector('.kites-reader-pill')).toBeNull();
  });

  it('applies reader pill opacity and unmounts the pill at 0%', async () => {
    const first = image('https://example.com/page-1.png');
    const second = image('https://example.com/page-2.png');
    media.targets = [first, second];
    media.underPointer = first;
    state.readerPillOpacity = 50;
    await mount('persistent');
    expect(document.querySelector<HTMLElement>('.kites-reader-pill')?.style.opacity).toBe('0.5');

    await pushState({ readerPillOpacity: 0 });
    expect(document.querySelector('.kites-reader-pill')).toBeNull();
  });

  it('spins the mounted button when background reports a queued menu translation', async () => {
    const target = image('https://example.com/menu.png');
    media.targets = [target];
    media.underPointer = target;
    await mount('hover');

    await deliver({ type: 'TRANSLATION_STARTED', payload: { originalUrl: target.srcUrl } });
    const control = document.querySelector<HTMLElement>('[data-kites-translate-control]');
    expect(control?.dataset.kitesSrcUrl).toBe(target.srcUrl);
    expect(control?.querySelector('button')?.disabled).toBe(true);
    expect(sendMessage).not.toHaveBeenCalled();

    await deliver({
      type: 'IMAGE_TRANSLATED',
      payload: { originalUrl: target.srcUrl, bakedBase64: 'data:image/png;base64,AA==', jobId: 21 },
    });
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);
  });

  it('clears a menu-triggered spinner on TRANSLATION_ERROR', async () => {
    const target = image('https://example.com/menu-error.png');
    media.targets = [target];
    media.underPointer = target;
    await mount('hover');

    await deliver({ type: 'TRANSLATION_STARTED', payload: { originalUrl: target.srcUrl } });
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(1);

    await deliver({
      type: 'TRANSLATION_ERROR',
      payload: { originalUrl: target.srcUrl, error: 'boom' },
    });
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);
  });

  it('keeps menu-triggered translations silent when the translate button is off', async () => {
    const target = image('https://example.com/menu-off.png');
    media.targets = [target];
    media.underPointer = target;
    state.showTranslateButton = false;
    await mount('hover');

    await deliver({ type: 'TRANSLATION_STARTED', payload: { originalUrl: target.srcUrl } });
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);
  });

  it('counts a menu-triggered job toward busy and clears it on failure', async () => {
    const target = image('https://example.com/menu-busy.png');
    media.targets = [target];
    media.underPointer = target;
    state.showTranslateButton = false;
    await mount('hover');
    move();

    await deliver({ type: 'TRANSLATION_STARTED', payload: { originalUrl: target.srcUrl } });
    await deliver({ type: 'TRANSLATE_HOVERED_IMAGE' });
    expect(sendMessage).not.toHaveBeenCalled();

    await deliver({
      type: 'TRANSLATION_ERROR',
      payload: { originalUrl: target.srcUrl, error: 'boom' },
    });
    await deliver({ type: 'TRANSLATE_HOVERED_IMAGE' });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'TRANSLATE_IMAGE', url: target.srcUrl }),
      expect.any(Function)
    );
  });

  it('auto-translates silently when the translate button is off', async () => {
    const target = image('https://example.com/auto-off.png');
    media.targets = [target];
    state.isAuto = true;
    state.showTranslateButton = false;
    vi.stubGlobal('IntersectionObserver', VisibleIntersectionObserver);
    await mount('hover');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'TRANSLATE_IMAGE', url: target.srcUrl }),
      expect.any(Function)
    );
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);

    await deliver({
      type: 'IMAGE_TRANSLATED',
      payload: { originalUrl: target.srcUrl, bakedBase64: 'data:image/png;base64,AA==', jobId: 23 },
    });
    expect(target.imgElement!.src).toBe('blob:translated');
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);
  });

  it('reports chapter-like status to background when a chapter is detected', async () => {
    const first = image('https://example.com/chapter-page-1.png');
    const second = image('https://example.com/chapter-page-2.png');
    media.targets = [first, second];
    await mount('persistent');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(sendMessage).toHaveBeenCalledWith({
      type: 'STORY_CONTEXT_CHAPTER_ACTIVE',
      target: 'background',
      source: 'content',
      request: true,
      payload: { chapterLike: true },
    });
  });

  it('stays quiet about chapter-like status while the story-context feature toggle is off', async () => {
    state.storyContextFeatureEnabled = false;
    const first = image('https://example.com/chapter-off-1.png');
    const second = image('https://example.com/chapter-off-2.png');
    media.targets = [first, second];
    await mount('persistent');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    const storyCalls = () => sendMessage.mock.calls.filter((call: any[]) =>
      String(call[0]?.type ?? '').includes('STORY_CONTEXT')
    );
    expect(storyCalls()).toHaveLength(0);

    await pushState({ storyContextFeatureEnabled: true });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'STORY_CONTEXT_CHAPTER_ACTIVE',
      target: 'background',
      source: 'content',
      request: true,
      payload: { chapterLike: true },
    });
  });

  it('retries auto-translate on queue-full responses and stops after three retries', async () => {
    vi.useFakeTimers();
    try {
      const target = image('https://example.com/retry.png');
      media.targets = [target];
      state.isAuto = true;
      vi.stubGlobal('IntersectionObserver', VisibleIntersectionObserver);
      await mount('hover');
      expect(sendMessage).toHaveBeenCalledTimes(1);

      const queueFull = {
        status: 'error',
        error: 'Translation queue is full. Please wait for current images to finish.',
      };
      const respond = async (response: unknown) => {
        const callback = sendMessage.mock.calls[sendMessage.mock.calls.length - 1][1] as (res: unknown) => void;
        await act(async () => { callback(response); });
      };

      await respond(queueFull);
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(sendMessage).toHaveBeenCalledTimes(2);

      await respond(queueFull);
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(sendMessage).toHaveBeenCalledTimes(3);

      await respond(queueFull);
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(sendMessage).toHaveBeenCalledTimes(4);

      await respond(queueFull);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(sendMessage).toHaveBeenCalledTimes(4);
      expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry auto-translate after a non-queue failure', async () => {
    vi.useFakeTimers();
    try {
      const target = image('https://example.com/fail.png');
      media.targets = [target];
      state.isAuto = true;
      vi.stubGlobal('IntersectionObserver', VisibleIntersectionObserver);
      await mount('hover');
      const callback = sendMessage.mock.calls[0][1] as (res: unknown) => void;

      await act(async () => { callback({ status: 'error', error: 'boom' }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });

      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips already-translated targets in auto mode', async () => {
    const translated = image('https://example.com/already.png');
    translated.sourceElement.setAttribute('data-kites-translated', 'true');
    const fresh = image('https://example.com/fresh.png');
    media.targets = [translated, fresh];
    state.isAuto = true;
    vi.stubGlobal('IntersectionObserver', VisibleIntersectionObserver);
    await mount('hover');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    const translateCalls = sendMessage.mock.calls.filter(([message]) => message?.type === 'TRANSLATE_IMAGE');
    expect(translateCalls).toHaveLength(1);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'TRANSLATE_IMAGE', url: fresh.srcUrl }),
      expect.any(Function)
    );
  });

  it('marks a crop completed when CAPTURE_TRANSLATED arrives', async () => {
    const requestId = (0.5).toString(36).substring(2, 11);
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      await mount();
      await deliver({ type: 'START_AREA_SELECTION' });
      const backdrop = document.querySelector('.kites-snipper-backdrop')!;
      await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 50 })); });
      await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 250, clientY: 250 })); });
      await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 250, clientY: 250 })); });

      await deliver({
        type: 'CAPTURE_TRANSLATED',
        payload: { requestId, bakedBase64: 'data:image/png;base64,AA==', jobId: 55 },
      });

      expect(document.querySelector<HTMLImageElement>('.kites-crop-overlay-img')?.src).toBe('blob:translated');
      expect(document.querySelector('button[title="Reset crop"]')).not.toBeNull();
    } finally {
      randomSpy.mockRestore();
    }
  });

  it('marks a crop failed when CAPTURE_TRANSLATION_ERROR arrives', async () => {
    const requestId = (0.5).toString(36).substring(2, 11);
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      await mount();
      await deliver({ type: 'START_AREA_SELECTION' });
      const backdrop = document.querySelector('.kites-snipper-backdrop')!;
      await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 50, clientY: 50 })); });
      await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 250, clientY: 250 })); });
      await act(async () => { backdrop.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 250, clientY: 250 })); });

      await deliver({
        type: 'CAPTURE_TRANSLATION_ERROR',
        payload: { requestId, error: 'boom' },
      });

      expect(document.querySelector('.kites-crop-error-pill')?.textContent).toContain(
        'Translation failed. Click Translate area to retry.'
      );
    } finally {
      randomSpy.mockRestore();
    }
  });

  it('opens the chapter reader when the OPEN_CHAPTER_READER command arrives', async () => {
    await mount();

    await deliver({ type: 'OPEN_CHAPTER_READER' });

    expect(document.querySelector('.kites-reader-modal')).not.toBeNull();
  });

  it('clears the reader Translate all spinner when every batch page ends in error', async () => {
    const pages = [
      image('https://example.com/ch/page-1.png'),
      image('https://example.com/ch/page-2.png'),
      image('https://example.com/ch/page-3.png'),
    ];
    media.targets = pages;
    await mount();
    await deliver({ type: 'OPEN_CHAPTER_READER' });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    const translateAll = document.querySelector<HTMLButtonElement>('.kites-reader-btn-primary');
    expect(translateAll).not.toBeNull();
    await act(async () => { translateAll!.click(); });
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'BATCH_QUEUE_TRANSLATIONS' }));
    expect(document.querySelector('.kites-reader-modal')?.textContent).toContain('Translating 0/3');

    for (const page of pages) {
      await deliver({
        type: 'TRANSLATION_ERROR',
        payload: { originalUrl: page.srcUrl, error: 'pipeline failed' },
      });
    }

    const modalText = document.querySelector('.kites-reader-modal')?.textContent ?? '';
    expect(modalText).not.toContain('Translating 0/3');
    expect(document.querySelector('.kites-reader-btn-primary')).not.toBeNull();
  });

  it('clears the reader Translate all spinner when the batch response rejects every page', async () => {
    const pages = [
      image('https://example.com/ch/rejected-1.png'),
      image('https://example.com/ch/rejected-2.png'),
    ];
    media.targets = pages;
    await mount();
    await deliver({ type: 'OPEN_CHAPTER_READER' });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    sendMessage.mockImplementation((message: any) => {
      if (message?.type === 'BATCH_QUEUE_TRANSLATIONS') {
        return Promise.resolve({
          status: 'success',
          queuedCount: 0,
          total: pages.length,
          queuedUrls: [],
          rejected: pages.map((page) => ({ url: page.srcUrl, error: 'Translation queue is full.' })),
        });
      }
      return Promise.resolve(undefined);
    });

    const translateAll = document.querySelector<HTMLButtonElement>('.kites-reader-btn-primary');
    expect(translateAll).not.toBeNull();
    await act(async () => {
      translateAll!.click();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const modalText = document.querySelector('.kites-reader-modal')?.textContent ?? '';
    expect(modalText).not.toContain('Translating');
    expect(document.querySelector('.kites-reader-btn-primary')).not.toBeNull();
  });

  it('marks the page errored and clears the Translate all spinner when the session image limit rejects its result', async () => {
    sessionLimit.maxSessionBytes = 8;
    const page = image('https://example.com/ch/limit-page.png');
    media.targets = [page];
    await mount();
    await deliver({ type: 'OPEN_CHAPTER_READER' });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    const translateAll = document.querySelector<HTMLButtonElement>('.kites-reader-btn-primary');
    expect(translateAll).not.toBeNull();
    await act(async () => { translateAll!.click(); });
    expect(document.querySelector('.kites-reader-modal')?.textContent).toContain('Translating 0/1');

    await deliver({
      type: 'IMAGE_TRANSLATED',
      payload: { originalUrl: page.srcUrl, bakedBase64: 'data:image/png;base64,AAAAAAAAAAAAAAAA', jobId: 71 },
    });

    const modalText = document.querySelector('.kites-reader-modal')?.textContent ?? '';
    expect(modalText).not.toContain('Translating');
    expect(document.querySelector('.kites-reader-btn-primary')).not.toBeNull();
    expect(content.translatedRegistry.get(page.srcUrl)).toBeUndefined();
    expect(content.translatedRegistry.getCurrentSessionBytes()).toBe(0);
  });

  it('clears the Translate all spinner when a page finishes without baked bytes', async () => {
    const page = image('https://example.com/ch/missing-baked.png');
    media.targets = [page];
    await mount();
    await deliver({ type: 'OPEN_CHAPTER_READER' });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    const translateAll = document.querySelector<HTMLButtonElement>('.kites-reader-btn-primary');
    expect(translateAll).not.toBeNull();
    await act(async () => { translateAll!.click(); });
    expect(document.querySelector('.kites-reader-modal')?.textContent).toContain('Translating 0/1');

    await deliver({
      type: 'IMAGE_TRANSLATED',
      payload: { originalUrl: page.srcUrl, bakedBase64: '', jobId: 91 },
    });

    expect(document.querySelector('.kites-reader-modal')?.textContent ?? '').not.toContain('Translating');
    expect(document.querySelector('.kites-reader-btn-primary')).not.toBeNull();
  });

  it('reports a ZIP export failure instead of download success when every page fetch fails', async () => {
    const pages = [
      image('https://example.com/ch/zip-1.png'),
      image('https://example.com/ch/zip-2.png'),
    ];
    media.targets = pages;
    await mount();
    await deliver({ type: 'OPEN_CHAPTER_READER' });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    for (const [index, page] of pages.entries()) {
      await deliver({
        type: 'IMAGE_TRANSLATED',
        payload: { originalUrl: page.srcUrl, bakedBase64: 'data:image/png;base64,AA==', jobId: 80 + index },
      });
    }

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const exportBtn = document.querySelector<HTMLButtonElement>('button[title*="Download Chapter ZIP"]');
      expect(exportBtn).not.toBeNull();
      await act(async () => {
        exportBtn!.click();
        await new Promise((resolve) => setTimeout(resolve, 30));
      });

      expect(document.querySelector('.kites-reader-modal [role="alert"]')?.textContent).toContain(
        'No translated images could be loaded. Nothing downloaded.'
      );
      expect(document.querySelector('.kites-reader-modal [role="status"]')).toBeNull();
    } finally {
      errorSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it('repeats the last screen crop when the REPEAT_SCREEN_CROP command arrives', async () => {
    sessionStorage.setItem('kites_last_screen_crop', JSON.stringify({ left: 30, top: 40, width: 200, height: 150 }));
    await mount();

    await deliver({ type: 'REPEAT_SCREEN_CROP' });

    const overlay = document.querySelector<HTMLElement>('.kites-crop-overlay');
    expect(overlay).not.toBeNull();
    expect(overlay?.style.left).toBe('30px');
    expect(overlay?.style.top).toBe('40px');
    expect(overlay?.style.width).toBe('200px');
    expect(overlay?.style.height).toBe('150px');
  });

  it('removes controls and ignores commands when the extension is disabled', async () => {
    const target = image('https://example.com/disabled.png');
    media.targets = [target];
    media.underPointer = target;
    state.isExtensionEnabled = false;
    await mount();

    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);
    await deliver({ type: 'TRANSLATE_HOVERED_IMAGE' });
    expect(sendMessage).not.toHaveBeenCalled();

    await pushState({ isExtensionEnabled: true });
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(1);
  });

  it('starts auto-translating when storage enables isAuto', async () => {
    const target = image('https://example.com/auto-toggle.png');
    media.targets = [target];
    vi.stubGlobal('IntersectionObserver', VisibleIntersectionObserver);
    await mount('hover');
    expect(sendMessage).not.toHaveBeenCalled();

    await pushState({ isAuto: true });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'TRANSLATE_IMAGE', url: target.srcUrl }),
      expect.any(Function)
    );
  });

  it('switches from persistent to hover mode when storage changes manualMode', async () => {
    const first = image('https://example.com/mode-1.png');
    const second = image('https://example.com/mode-2.png');
    media.targets = [first, second];
    media.underPointer = first;
    await mount('persistent');
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(2);

    await pushState({ manualMode: 'hover' });
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(0);

    await hover(first);
    expect(document.querySelectorAll('[data-kites-translate-control]')).toHaveLength(1);
  });

  it.each([
    ['lastError', (runtime: any) => {
      runtime.lastError = { message: 'boom' };
      return undefined;
    }],
    ['an error response', () => ({ status: 'error', error: 'boom' })],
  ])('clears the spinner when TRANSLATE_IMAGE fails with %s', async (_label, makeFailure) => {
    const target = image('https://example.com/fail.png');
    media.targets = [target];
    media.underPointer = target;
    await mount('hover');
    await hover(target);
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-kites-translate-button]')!.click(); });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'TRANSLATE_IMAGE', url: target.srcUrl }),
      expect.any(Function)
    );

    const callback = sendMessage.mock.calls[sendMessage.mock.calls.length - 1][1] as (res: unknown) => void;
    const runtime = (globalThis as any).chrome.runtime;
    const response = makeFailure(runtime);
    await act(async () => { callback(response); });
    delete runtime.lastError;

    await deliver({ type: 'TRANSLATE_HOVERED_IMAGE' });
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });
});
