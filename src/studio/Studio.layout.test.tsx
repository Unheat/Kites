import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Studio } from './Studio';
import { studioStore } from './state/studioStore';
import { studioUndoStack } from './state/undoStack';
import type { TextObject } from './types';

const layout = vi.hoisted(() => ({ prepare: vi.fn() }));
vi.mock('../db', () => ({
  db: {
    translationJobs: { get: vi.fn(async () => undefined) },
    fonts: { toArray: vi.fn(async () => []) },
  },
}));
vi.mock('./canvas/studioTypeset', () => ({ prepareInitialTextObject: layout.prepare }));
vi.mock('./canvas/StudioCanvas', () => ({ StudioCanvas: () => null }));
vi.mock('./tools/TypographySettings', () => ({ TypographySettings: () => null }));

const PANEL_STORAGE_KEY = 'kites_studio_panel_layout';
const DEFAULT_PANEL_LAYOUT = {
  leftWidth: 352,
  leftCollapsed: false,
  rightWidth: 256,
  rightCollapsed: false,
};

let root: Root;
let container: HTMLDivElement;
let storage: Storage;
let originalLocalStorageDescriptor: PropertyDescriptor | undefined;
let originalWindowLocalStorageDescriptor: PropertyDescriptor | undefined;
const persisted: TextObject = {
  id: 'saved', x: 30, y: 40, width: 120, height: 90, text: 'Saved pipeline text',
  lines: ['Saved pipeline', 'text'], lineSpacing: 1.3, fontSize: 19, fontFamily: 'sans-serif', color: '#000',
};

function panel(side: 'left' | 'right'): HTMLElement {
  const element = container.querySelector(`[data-studio-panel="${side}"]`);
  if (!element) throw new Error(`Missing ${side} panel`);
  return element as HTMLElement;
}

function handle(side: 'left' | 'right'): HTMLElement {
  const element = container.querySelector(`[data-studio-resize-handle="${side}"]`);
  if (!element) throw new Error(`Missing ${side} resize handle`);
  return element as HTMLElement;
}

function buttonByLabel(label: string): HTMLButtonElement {
  const element = container.querySelector(`button[aria-label="${label}"]`);
  if (!element) throw new Error(`Missing button ${label}`);
  return element as HTMLButtonElement;
}

function pointerEvent(type: string, clientX: number): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  return event;
}

function dragHandle(side: 'left' | 'right', fromX: number, toX: number): void {
  const element = handle(side);
  act(() => {
    element.dispatchEvent(pointerEvent('pointerdown', fromX));
  });
  act(() => {
    window.dispatchEvent(pointerEvent('pointermove', toX));
  });
  act(() => {
    window.dispatchEvent(pointerEvent('pointerup', toX));
  });
}

function keydown(element: HTMLElement, key: string): void {
  act(() => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
}

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => Array.from(data.keys())[index] ?? null,
    removeItem: (key) => {
      data.delete(key);
    },
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  storage = memoryStorage();
  originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  if (typeof window !== 'undefined' && (window as unknown) !== globalThis) {
    originalWindowLocalStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  }
  layout.prepare.mockReset().mockImplementation((object: TextObject) =>
    object.lines?.length ? object : { ...object, fontSize: 16, lines: ['canonical layout'] });
  studioStore.setState({
    textObjects: [], globalTypesetMode: 'simple', activeTool: 'text', activeModal: null, imageLayers: [],
    panelLayout: { ...DEFAULT_PANEL_LAYOUT },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  studioUndoStack.clear();
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDescriptor);
  } else {
    delete (globalThis as any).localStorage;
  }
  if (typeof window !== 'undefined' && (window as unknown) !== globalThis) {
    if (originalWindowLocalStorageDescriptor) {
      Object.defineProperty(window, 'localStorage', originalWindowLocalStorageDescriptor);
    } else {
      delete (window as any).localStorage;
    }
  }
  vi.restoreAllMocks();
});

describe('Studio initial layout normalization', () => {
  it('preserves persisted lines but prepares missing layout independently of global editing mode', () => {
    const missing = { ...persisted, id: 'legacy', lines: undefined, typesetMode: 'simple' as const };
    const objects = [persisted, missing];
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} initialTextObjects={objects} />));
    expect(studioStore.getState().textObjects[0]).toBe(persisted);
    expect(studioStore.getState().textObjects[1]).toMatchObject({ lines: ['canonical layout'], typesetMode: 'simple' });
    expect(layout.prepare).toHaveBeenCalledTimes(2);
    // Unrelated parent updates cannot reset or refit current Studio objects.
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} initialTextObjects={objects} jobTitle="Changed title" />));
    expect(layout.prepare).toHaveBeenCalledTimes(2);
  });

  it('clears previous-page text when new page has no blocks', () => {
    studioStore.setState({ textObjects: [persisted] });
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} initialTextObjects={[]} />));
    expect(studioStore.getState().textObjects).toEqual([]);
  });

  it('clears previous text when initialTextObjects is omitted', () => {
    studioStore.setState({ textObjects: [persisted] });
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));
    expect(studioStore.getState().textObjects).toEqual([]);
  });

  it('replaces previous page objects with a new non-empty page', () => {
    const next: TextObject = { ...persisted, id: 'next', text: 'Next page text', lines: ['Next page', 'text'] };
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} initialTextObjects={[persisted]} />));
    expect(studioStore.getState().textObjects).toEqual([persisted]);

    act(() => root.render(<Studio originalImage={null} cleanedImage={null} initialTextObjects={[next]} />));
    expect(studioStore.getState().textObjects).toEqual([next]);
  });

  it('clears the undo stack when jobId changes', async () => {
    const action = { id: 'a', timestamp: 0, description: 'edit' };
    await act(async () => {
      root.render(<Studio originalImage={null} cleanedImage={null} jobId={1} />);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    act(() => {
      studioUndoStack.push(action);
      studioUndoStack.undo({});
    });
    expect(studioUndoStack.canRedo()).toBe(true);

    await act(async () => {
      root.render(<Studio originalImage={null} cleanedImage={null} jobId={2} />);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(studioUndoStack.canUndo()).toBe(false);
    expect(studioUndoStack.canRedo()).toBe(false);
  });
});

describe('Studio resizable side panels', () => {
  it('renders both panels at default widths with accessible vertical separators', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    expect(panel('left').style.width).toBe('352px');
    expect(panel('right').style.width).toBe('256px');

    const leftHandle = handle('left');
    expect(leftHandle.getAttribute('role')).toBe('separator');
    expect(leftHandle.getAttribute('aria-orientation')).toBe('vertical');
    expect(leftHandle.getAttribute('aria-valuenow')).toBe('352');
    expect(leftHandle.getAttribute('aria-valuemin')).toBe('240');
    expect(leftHandle.getAttribute('aria-valuemax')).toBe('560');
    expect(leftHandle.getAttribute('aria-label')).toBe('Resize tools panel');
    expect(leftHandle.tabIndex).toBe(0);

    const rightHandle = handle('right');
    expect(rightHandle.getAttribute('role')).toBe('separator');
    expect(rightHandle.getAttribute('aria-orientation')).toBe('vertical');
    expect(rightHandle.getAttribute('aria-valuenow')).toBe('256');
    expect(rightHandle.getAttribute('aria-valuemin')).toBe('200');
    expect(rightHandle.getAttribute('aria-valuemax')).toBe('480');
    expect(rightHandle.getAttribute('aria-label')).toBe('Resize layers panel');
    expect(rightHandle.tabIndex).toBe(0);

    const main = container.querySelector('main');
    expect(main?.className).toContain('flex-1');
    expect(main?.className).toContain('min-w-0');
    expect(panel('left').nextElementSibling).toBe(main);
    expect(main?.nextElementSibling).toBe(panel('right'));
  });

  it('resizes each panel by dragging its inner edge without changing the other panel', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    dragHandle('left', 352, 432);
    expect(panel('left').style.width).toBe('432px');
    expect(panel('right').style.width).toBe('256px');
    expect(handle('left').getAttribute('aria-valuenow')).toBe('432');

    dragHandle('right', 1000, 940);
    expect(panel('right').style.width).toBe('316px');
    expect(panel('left').style.width).toBe('432px');
    expect(handle('right').getAttribute('aria-valuenow')).toBe('316');
  });

  it('clamps drag resizing to each panel max and keeps the min width expanded', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    dragHandle('left', 352, 900);
    expect(panel('left').style.width).toBe('560px');
    dragHandle('left', 560, 560 - 320);
    expect(panel('left').style.width).toBe('240px');
    expect(container.querySelector('[data-studio-panel="left"][data-collapsed="true"]')).toBeNull();

    dragHandle('right', 1000, 500);
    expect(panel('right').style.width).toBe('480px');
    dragHandle('right', 500, 500 + 280);
    expect(panel('right').style.width).toBe('200px');
    expect(container.querySelector('[data-studio-panel="right"][data-collapsed="true"]')).toBeNull();
  });

  it('collapses a panel when dragged past its min width by the overshoot distance and reopens at the pre-drag width', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    dragHandle('left', 352, 400);
    expect(panel('left').style.width).toBe('400px');
    dragHandle('left', 400, 240);
    expect(panel('left').style.width).toBe('240px');
    expect(container.querySelector('[data-studio-panel="left"][data-collapsed="true"]')).toBeNull();

    dragHandle('left', 240, 156);
    expect(container.querySelector('[data-studio-panel="left"][data-collapsed="true"]')).not.toBeNull();
    expect(container.querySelector('[data-studio-resize-handle="left"]')).toBeNull();
    expect(buttonByLabel('Expand tools panel')).not.toBeNull();

    act(() => buttonByLabel('Expand tools panel').click());
    expect(panel('left').style.width).toBe('240px');
    expect(handle('left').getAttribute('aria-valuenow')).toBe('240');

    dragHandle('left', 240, 400);
    expect(panel('left').style.width).toBe('400px');
    dragHandle('left', 400, 100);
    expect(container.querySelector('[data-studio-panel="left"][data-collapsed="true"]')).not.toBeNull();
    act(() => buttonByLabel('Expand tools panel').click());
    expect(panel('left').style.width).toBe('400px');
  });

  it('collapses the right panel when dragged past its min width by the overshoot distance and restores the previous width', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    dragHandle('right', 1000, 920);
    expect(panel('right').style.width).toBe('336px');
    dragHandle('right', 920, 920 + 136);
    expect(panel('right').style.width).toBe('200px');
    expect(container.querySelector('[data-studio-panel="right"][data-collapsed="true"]')).toBeNull();

    dragHandle('right', 1000, 1070);
    expect(container.querySelector('[data-studio-panel="right"][data-collapsed="true"]')).not.toBeNull();
    expect(container.querySelector('[data-studio-resize-handle="right"]')).toBeNull();
    act(() => buttonByLabel('Expand layers panel').click());
    expect(panel('right').style.width).toBe('200px');

    dragHandle('right', 1000, 864);
    expect(panel('right').style.width).toBe('336px');
    dragHandle('right', 1000, 1250);
    expect(container.querySelector('[data-studio-panel="right"][data-collapsed="true"]')).not.toBeNull();
    act(() => buttonByLabel('Expand layers panel').click());
    expect(panel('right').style.width).toBe('336px');
  });

  it('pins the left panel at its min width until the pointer overshoots by the collapse distance', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    const leftHandle = handle('left');
    act(() => leftHandle.dispatchEvent(pointerEvent('pointerdown', 352)));
    act(() => window.dispatchEvent(pointerEvent('pointermove', 239)));
    expect(panel('left').style.width).toBe('240px');
    expect(handle('left').getAttribute('data-dragging')).toBe('true');
    expect(container.querySelector('[data-studio-panel="left"][data-collapsed="true"]')).toBeNull();

    act(() => window.dispatchEvent(pointerEvent('pointermove', 300)));
    expect(panel('left').style.width).toBe('300px');

    act(() => window.dispatchEvent(pointerEvent('pointermove', 157)));
    expect(panel('left').style.width).toBe('240px');
    expect(container.querySelector('[data-studio-panel="left"][data-collapsed="true"]')).toBeNull();

    act(() => window.dispatchEvent(pointerEvent('pointermove', 156)));
    expect(container.querySelector('[data-studio-panel="left"][data-collapsed="true"]')).not.toBeNull();
    expect(container.querySelector('[data-studio-resize-handle="left"]')).toBeNull();
    act(() => buttonByLabel('Expand tools panel').click());
    expect(panel('left').style.width).toBe('352px');
  });

  it('pins the right panel at its min width until the pointer overshoots by the collapse distance', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    const rightHandle = handle('right');
    act(() => rightHandle.dispatchEvent(pointerEvent('pointerdown', 1000)));
    act(() => window.dispatchEvent(pointerEvent('pointermove', 900)));
    expect(panel('right').style.width).toBe('356px');
    act(() => window.dispatchEvent(pointerEvent('pointerup', 900)));

    const resizedHandle = handle('right');
    act(() => resizedHandle.dispatchEvent(pointerEvent('pointerdown', 1000)));
    act(() => window.dispatchEvent(pointerEvent('pointermove', 1157)));
    expect(panel('right').style.width).toBe('200px');
    expect(handle('right').getAttribute('data-dragging')).toBe('true');
    expect(container.querySelector('[data-studio-panel="right"][data-collapsed="true"]')).toBeNull();

    act(() => window.dispatchEvent(pointerEvent('pointermove', 1225)));
    expect(panel('right').style.width).toBe('200px');
    expect(container.querySelector('[data-studio-panel="right"][data-collapsed="true"]')).toBeNull();

    act(() => window.dispatchEvent(pointerEvent('pointermove', 1226)));
    expect(container.querySelector('[data-studio-panel="right"][data-collapsed="true"]')).not.toBeNull();
    expect(container.querySelector('[data-studio-resize-handle="right"]')).toBeNull();
    act(() => buttonByLabel('Expand layers panel').click());
    expect(panel('right').style.width).toBe('356px');
  });

  it('keeps a pinned panel at its min width when the pointer is released', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    const leftHandle = handle('left');
    act(() => leftHandle.dispatchEvent(pointerEvent('pointerdown', 352)));
    act(() => window.dispatchEvent(pointerEvent('pointermove', 200)));
    expect(panel('left').style.width).toBe('240px');
    act(() => window.dispatchEvent(pointerEvent('pointerup', 200)));
    expect(panel('left').style.width).toBe('240px');
    expect(container.querySelector('[data-studio-panel="left"][data-collapsed="true"]')).toBeNull();
    expect(handle('left')).not.toBeNull();

    const rightHandle = handle('right');
    act(() => rightHandle.dispatchEvent(pointerEvent('pointerdown', 1000)));
    act(() => window.dispatchEvent(pointerEvent('pointermove', 1100)));
    expect(panel('right').style.width).toBe('200px');
    act(() => window.dispatchEvent(pointerEvent('pointerup', 1100)));
    expect(panel('right').style.width).toBe('200px');
    expect(container.querySelector('[data-studio-panel="right"][data-collapsed="true"]')).toBeNull();
    expect(handle('right')).not.toBeNull();
  });

  it('collapses and reopens each panel with its header button at the previous width', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    dragHandle('left', 352, 420);
    act(() => buttonByLabel('Collapse tools panel').click());
    expect(container.querySelector('[data-studio-panel="left"][data-collapsed="true"]')).not.toBeNull();
    expect(container.querySelector('[data-studio-resize-handle="left"]')).toBeNull();
    act(() => buttonByLabel('Expand tools panel').click());
    expect(panel('left').style.width).toBe('420px');

    dragHandle('right', 1000, 920);
    expect(panel('right').style.width).toBe('336px');
    act(() => buttonByLabel('Collapse layers panel').click());
    expect(container.querySelector('[data-studio-panel="right"][data-collapsed="true"]')).not.toBeNull();
    expect(container.querySelector('[data-studio-resize-handle="right"]')).toBeNull();
    act(() => buttonByLabel('Expand layers panel').click());
    expect(panel('right').style.width).toBe('336px');
  });

  it('persists widths and collapsed state and hydrates them on remount', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    dragHandle('left', 352, 420);
    act(() => buttonByLabel('Collapse layers panel').click());
    expect(JSON.parse(storage.getItem(PANEL_STORAGE_KEY) || 'null')).toEqual({
      leftWidth: 420,
      leftCollapsed: false,
      rightWidth: 256,
      rightCollapsed: true,
    });

    act(() => root.unmount());
    studioStore.setState({ panelLayout: { ...DEFAULT_PANEL_LAYOUT } });
    root = createRoot(container);
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    expect(panel('left').style.width).toBe('420px');
    expect(container.querySelector('[data-studio-panel="right"][data-collapsed="true"]')).not.toBeNull();
    expect(buttonByLabel('Expand layers panel')).not.toBeNull();
  });

  it('clamps persisted widths and ignores corrupt stored layout', () => {
    storage.setItem(
      PANEL_STORAGE_KEY,
      JSON.stringify({ leftWidth: 9999, leftCollapsed: false, rightWidth: 10, rightCollapsed: false })
    );
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));
    expect(panel('left').style.width).toBe('560px');
    expect(panel('right').style.width).toBe('200px');

    act(() => root.unmount());
    storage.setItem(PANEL_STORAGE_KEY, '{not-json');
    studioStore.setState({ panelLayout: { ...DEFAULT_PANEL_LAYOUT } });
    root = createRoot(container);
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));
    expect(panel('left').style.width).toBe('352px');
    expect(panel('right').style.width).toBe('256px');
  });

  it('resizes with arrow keys, clamps at bounds, and resets with Home, End, and double-click', () => {
    act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));

    const leftHandle = handle('left');
    keydown(leftHandle, 'ArrowRight');
    expect(panel('left').style.width).toBe('368px');
    keydown(leftHandle, 'ArrowLeft');
    expect(panel('left').style.width).toBe('352px');
    keydown(leftHandle, 'ArrowRight');
    keydown(leftHandle, 'Home');
    expect(panel('left').style.width).toBe('352px');
    keydown(leftHandle, 'ArrowLeft');
    keydown(leftHandle, 'End');
    expect(panel('left').style.width).toBe('352px');

    for (let index = 0; index < 20; index += 1) keydown(leftHandle, 'ArrowLeft');
    expect(panel('left').style.width).toBe('240px');
    for (let index = 0; index < 30; index += 1) keydown(leftHandle, 'ArrowRight');
    expect(panel('left').style.width).toBe('560px');

    const rightHandle = handle('right');
    keydown(rightHandle, 'ArrowLeft');
    expect(panel('right').style.width).toBe('272px');
    keydown(rightHandle, 'ArrowRight');
    expect(panel('right').style.width).toBe('256px');
    keydown(rightHandle, 'ArrowLeft');
    act(() => rightHandle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })));
    expect(panel('right').style.width).toBe('256px');
  });

  it('captures the pointer and suppresses text selection while dragging outside the handle', () => {
    const setPointerCapture = vi.fn();
    const original = (HTMLElement.prototype as any).setPointerCapture;
    (HTMLElement.prototype as any).setPointerCapture = setPointerCapture;
    try {
      act(() => root.render(<Studio originalImage={null} cleanedImage={null} />));
      const leftHandle = handle('left');
      act(() => leftHandle.dispatchEvent(pointerEvent('pointerdown', 352)));
      expect(setPointerCapture).toHaveBeenCalledWith(1);
      expect(document.body.style.userSelect).toBe('none');

      act(() => window.dispatchEvent(pointerEvent('pointermove', 400)));
      expect(panel('left').style.width).toBe('400px');
      act(() => window.dispatchEvent(pointerEvent('pointerup', 400)));
      expect(document.body.style.userSelect).toBe('');
    } finally {
      if (original === undefined) delete (HTMLElement.prototype as any).setPointerCapture;
      else (HTMLElement.prototype as any).setPointerCapture = original;
    }
  });
});
