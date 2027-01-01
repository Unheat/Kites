import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StudioCanvas, getTextObjectPaintBounds } from './StudioCanvas';
import { TextRenderer } from './TextRenderer';
import { WarpMesh } from './WarpMesh';
import { CanvasFurniture } from './CanvasFurniture';
import { studioStore } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import { createDefaultLayerTree, findLayer, textLayerId } from '../layers/tree';
import type { TextObject } from '../types';

const layout = vi.hoisted(() => ({ apply: vi.fn(), prepare: vi.fn() }));
const bridge = vi.hoisted(() => ({
  inpaint: vi.fn(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 200;
    return canvas;
  }),
  ocr: vi.fn(async () => ({ textObjects: [], inpaintedImage: document.createElement('canvas') })),
}));
vi.mock('../bridge/offscreenStudioBridge', () => ({
  requestStudioInpaint: bridge.inpaint,
  requestStudioOcr: bridge.ocr,
}));
vi.mock('./studioTypeset', () => ({
  applyTextObjectUpdates: layout.apply,
  prepareInitialTextObject: layout.prepare,
  CJK_CHARACTER_REGEX: /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/,
  // No shared measure context in this suite: the contour selection overlay stays disabled
  // and the inline editor keeps its native textarea selection behavior.
  getTypesetMeasureContext: () => null,
  FONT_SIZE_SLIDER_MAX: 120,
  resetContourFitMemo: () => {},
}));
vi.mock('./TextRenderer', () => ({ TextRenderer: { renderText: vi.fn() } }));
vi.mock('./CanvasFurniture', () => ({
  CanvasFurniture: {
    drawSelectionFurniture: vi.fn(),
    hitTestHandles: vi.fn(() => null),
    hitTestBody: vi.fn(() => false),
  },
}));

interface MockPattern {
  image: unknown;
  repetition: string | null;
  setTransform: ReturnType<typeof vi.fn>;
}

let root: Root;
let container: HTMLDivElement;
let contexts: WeakMap<HTMLCanvasElement, any>;
const createdPatterns: MockPattern[] = [];
const object: TextObject = {
  id: 'pipeline', x: 10, y: 20, width: 160, height: 90, text: 'Pipeline fitted text',
  lines: ['Pipeline fitted', 'text'], lineSpacing: 1.2, fontSize: 18, fontFamily: 'sans-serif', color: '#000',
};

/** Builds a per-canvas 2D context double covering drawing, masking and pattern calls. */
function makeMockContext(canvas: HTMLCanvasElement): any {
  const noop = vi.fn();
  return {
    canvas,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    filter: 'none',
    font: '',
    letterSpacing: '0px',
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    clearRect: noop, save: noop, restore: noop, drawImage: noop,
    translate: noop, rotate: noop, scale: noop, transform: noop,
    setLineDash: noop, strokeRect: noop, fillRect: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop,
    fill: noop, stroke: noop, fillText: noop, strokeText: noop,
    measureText: () => ({ width: 10 }),
    roundRect: noop, rect: noop, putImageData: noop,
    createPattern: vi.fn((image: unknown, repetition: string | null) => {
      const pattern: MockPattern = { image, repetition, setTransform: vi.fn() };
      createdPatterns.push(pattern);
      return pattern;
    }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
      width: w,
      height: h,
    }),
  };
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  contexts = new WeakMap();
  createdPatterns.length = 0;
  layout.apply.mockReset().mockImplementation((current: TextObject, updates: Partial<TextObject>) =>
    ({ ...current, ...updates, lines: ['edited layout'] }));
  layout.prepare.mockReset().mockImplementation((current: TextObject) => ({ ...current, lines: ['canonical layout'] }));
  bridge.inpaint.mockClear();
  bridge.ocr.mockClear();
  vi.mocked(CanvasFurniture.hitTestHandles).mockReset().mockReturnValue(null);
  vi.mocked(CanvasFurniture.hitTestBody).mockReset().mockReturnValue(false);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, type: string) {
    if (type !== '2d') return null;
    if (!contexts.has(this)) contexts.set(this, makeMockContext(this));
    return contexts.get(this);
  } as unknown as typeof HTMLCanvasElement.prototype.getContext);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, width: 800, height: 1200, right: 800, bottom: 1200, x: 0, y: 0, toJSON: () => ({}),
  } as DOMRect);
  (HTMLCanvasElement.prototype as any).setPointerCapture = vi.fn();
  (HTMLCanvasElement.prototype as any).releasePointerCapture = vi.fn();
  studioStore.setState({
    activeTool: 'text', textObjects: [object], selectedTextId: object.id, editingTextId: null,
    globalTypesetMode: 'simple', imageLayers: [], hideBoxes: false, viewMode: 'translated',
    selectedImageLayerId: null, inlineSelection: null, clipboardStyle: null, zoom: 1,
    paintSettings: {
      mode: 'color', color: '#ffffff', patternUrl: null, patternScale: 1, blurRadius: 6,
      transparencyAlpha: 1, shape: 'circle', size: 30, feather: 0,
    },
    eraseSettings: { source: 'inpainted', shape: 'circle', size: 30, feather: 8 },
    inpaintSettings: { source: 'background', shape: 'circle', size: 40 },
    ocrSettings: { scanSource: 'original', shape: 'circle', size: 40, translate: true, inpaint: false },
  });
  studioUndoStack.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<StudioCanvas originalImage={null} cleanedImage={null} />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Dispatches a shortcut to the focused editor surface. */
function shortcut(key: string, target: HTMLElement | Window = window, altKey = false): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, altKey, bubbles: true, cancelable: true }));
}

/** Changes controlled textarea through its native value setter. */
function changeText(textarea: HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Studio canvas layout routing', () => {
  it('keeps pipeline lines untouched on selection, entering edit, and leaving unchanged', () => {
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const textarea = container.querySelector('textarea')!;
    // Inline editor shows the marker-healed flowing text so finishing an edit
    // can never bake typesetter hyphens into the canonical text.
    expect(textarea.value).toBe('Pipeline fitted text');
    act(() => { textarea.setSelectionRange(0, 4); textarea.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); });
    act(() => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(layout.apply).not.toHaveBeenCalled();
    expect(layout.prepare).not.toHaveBeenCalled();
    expect(studioStore.getState().textObjects[0]).toBe(object);
  });

  it('uses global editing default for actual inline text change', () => {
    act(() => studioStore.setState({ editingTextId: object.id }));
    act(() => changeText(container.querySelector('textarea')!, 'Changed dialogue'));
    expect(layout.apply).toHaveBeenCalledWith(object, { text: 'Changed dialogue' }, 'simple');
  });

  it.each(['b', 'i'])('routes whole-box %s shortcut through chosen-engine update', (key) => {
    act(() => shortcut(key));
    expect(layout.apply).toHaveBeenCalledWith(object, { [key === 'b' ? 'bold' : 'italic']: true }, 'simple');
  });

  it.each(['b', 'i'])('routes selected-character %s shortcut inside textarea through layout update', (key) => {
    act(() => studioStore.setState({ editingTextId: object.id }));
    const textarea = container.querySelector('textarea')!;
    act(() => { textarea.setSelectionRange(0, 4); textarea.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); });
    act(() => shortcut(key, textarea));
    expect(layout.apply).toHaveBeenCalledWith(object, { charStyles: expect.any(Array) }, 'simple');
    expect(studioStore.getState().textObjects[0].charStyles?.[0]).toEqual({ [key === 'b' ? 'bold' : 'italic']: true });
  });

  it('pastes style without replacing target editing engine', () => {
    act(() => studioStore.setState({ clipboardStyle: { fontSize: 24, typesetMode: 'balloon' } }));
    act(() => shortcut('v', window, true));
    expect(layout.apply).toHaveBeenCalledWith(object, { fontSize: 24 }, 'simple');
  });

  it('mirrors pasted opacity onto the text layer node', () => {
    act(() => studioStore.setState({ clipboardStyle: { opacity: 0.4 } }));
    act(() => shortcut('v', window, true));
    expect(studioStore.getState().textObjects[0].opacity).toBe(0.4);
    expect(findLayer(studioStore.getState().layerTree, textLayerId(object.id))?.opacity).toBe(0.4);
  });

  it('copies the selected object typography style on Ctrl+Alt+C', () => {
    act(() => shortcut('c', window, true));
    expect(studioStore.getState().clipboardStyle).toMatchObject({
      fontFamily: 'sans-serif', fontSize: 18, color: '#000', lineSpacing: 1.2,
    });
  });

  it.each(['b', 'i'])('ignores alt-modified whole-box %s shortcut', (key) => {
    act(() => shortcut(key, window, true));
    expect(layout.apply).not.toHaveBeenCalled();
    expect(studioStore.getState().textObjects[0]).toBe(object);
  });

  it('ignores shortcuts when no object is selected', () => {
    act(() => studioStore.setState({ selectedTextId: null, clipboardStyle: undefined }));
    act(() => shortcut('b'));
    act(() => shortcut('c', window, true));
    expect(layout.apply).not.toHaveBeenCalled();
    expect(studioStore.getState().clipboardStyle).toBeUndefined();
    expect(studioStore.getState().textObjects[0]).toBe(object);
  });

  it('pushes one undo entry when a changed inline edit is committed on blur', () => {
    act(() => studioStore.setState({ editingTextId: object.id }));
    const textarea = container.querySelector('textarea')!;
    act(() => changeText(textarea, 'Changed dialogue'));
    act(() => textarea.blur());
    expect(studioStore.getState().editingTextId).toBeNull();
    expect(studioUndoStack.canUndo()).toBe(true);
    const action = studioUndoStack.undo({});
    expect(action?.description).toBe('Edit Dialogue Text');
    expect(action?.textObjects?.before[0].text).toBe('Pipeline fitted text');
    expect(action?.textObjects?.after[0].text).toBe('Changed dialogue');
  });

  it('edits and commits a manual text box without typesetMode through the global default', () => {
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const textarea = container.querySelector('textarea')!;
    expect(textarea.value).toBe('Pipeline fitted text');
    act(() => changeText(textarea, 'Manual edit'));
    expect(layout.apply).toHaveBeenCalledWith(object, { text: 'Manual edit' }, 'simple');
    act(() => textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    const committed = studioStore.getState().textObjects[0];
    expect(committed.text).toBe('Manual edit');
    expect(committed.typesetMode).toBeUndefined();
    expect(studioStore.getState().editingTextId).toBeNull();
    expect(studioUndoStack.canUndo()).toBe(true);
  });

  it('prepares manual text boxes before paint without stamping global editing mode', () => {
    // Toolbar needs a post-mount render after its overlay canvas ref is assigned.
    act(() => studioStore.setState({ zoom: 1.1 }));
    const button = Array.from(container.querySelectorAll('button')).find(element => element.title === 'Add New Text Box');
    expect(button).toBeDefined();
    act(() => button!.click());
    expect(layout.prepare).toHaveBeenCalledOnce();
    expect(studioStore.getState().textObjects.at(-1)?.lines).toEqual(['canonical layout']);
    expect(studioStore.getState().textObjects.at(-1)?.typesetMode).toBeUndefined();
  });
});

/** Builds a minimal text object fixture for canvas interaction tests. */
function textBox(id: string, overrides: Partial<TextObject> = {}): TextObject {
  return {
    id, x: 10, y: 20, width: 100, height: 40, text: `Text ${id}`, fontSize: 16,
    fontFamily: 'sans-serif', color: '#000000', ...overrides,
  };
}

/** Dispatches a pointer event carrying a pointerId. */
function pointer(type: string, x: number, y: number, extra: Record<string, unknown> = {}): MouseEvent {
  const event = new MouseEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra,
  });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  return event;
}

/** Returns the interactive overlay canvas (the third canvas in the stage). */
function overlayCanvas(): HTMLCanvasElement {
  return container.querySelectorAll('canvas')[2] as HTMLCanvasElement;
}

/** Returns the working background canvas. */
function backgroundCanvas(): HTMLCanvasElement {
  return container.querySelector('canvas[data-studio-working-background="true"]') as HTMLCanvasElement;
}

/** Waits for pending microtasks and timers inside React's act boundary. */
async function flushAsync(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Clicks the first toolbar/context-menu button whose title matches one of the candidates. */
function findButtonByTitle(titles: string[]): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((button) =>
    titles.includes(button.title)) as HTMLButtonElement | undefined;
}

describe('StudioCanvas brush gesture ownership', () => {
  it('does not re-run the previous inpaint stroke when releasing a space-pan gesture', async () => {
    act(() => studioStore.setState({ activeTool: 'inpaint' }));
    const overlay = overlayCanvas();
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerdown', 100, 100));
      overlay.dispatchEvent(pointer('pointermove', 140, 140, { buttons: 1 }));
    });
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerup', 140, 140));
    });
    await flushAsync();
    expect(bridge.inpaint).toHaveBeenCalledTimes(1);

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true })); });
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerdown', 20, 20));
      overlay.dispatchEvent(pointer('pointermove', 30, 30, { buttons: 1 }));
    });
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerup', 30, 30));
    });
    await flushAsync();
    expect(bridge.inpaint).toHaveBeenCalledTimes(1);
  });

  it('does not re-run the previous OCR stroke when releasing a space-pan gesture', async () => {
    act(() => studioStore.setState({
      activeTool: 'ocr',
      ocrSettings: { ...studioStore.getState().ocrSettings, scanSource: 'background' },
    }));
    const overlay = overlayCanvas();
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerdown', 100, 100));
      overlay.dispatchEvent(pointer('pointermove', 140, 140, { buttons: 1 }));
    });
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerup', 140, 140));
    });
    await flushAsync();
    expect(bridge.ocr).toHaveBeenCalledTimes(1);

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true })); });
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerdown', 20, 20));
      overlay.dispatchEvent(pointer('pointermove', 30, 30, { buttons: 1 }));
    });
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerup', 30, 30));
    });
    await flushAsync();
    expect(bridge.ocr).toHaveBeenCalledTimes(1);
  });

  it.each(['paint', 'erase'] as const)('does not push a stale undo entry for %s when releasing a space-pan gesture', async (tool) => {
    act(() => studioStore.setState({ activeTool: tool }));
    const overlay = overlayCanvas();
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerdown', 100, 100));
      overlay.dispatchEvent(pointer('pointermove', 140, 140, { buttons: 1 }));
    });
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerup', 140, 140));
    });
    expect(studioUndoStack.canUndo()).toBe(true);
    studioUndoStack.undo({});
    expect(studioUndoStack.canUndo()).toBe(false);

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true })); });
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerdown', 20, 20));
      overlay.dispatchEvent(pointer('pointermove', 30, 30, { buttons: 1 }));
    });
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerup', 30, 30));
    });
    await flushAsync();
    expect(studioUndoStack.canUndo()).toBe(false);
  });

  it.each(['paint', 'erase'] as const)('rolls back an interrupted %s stroke on pointercancel without pushing undo', async (tool) => {
    act(() => studioStore.setState({ activeTool: tool }));
    const overlay = overlayCanvas();
    const bgCtx = contexts.get(backgroundCanvas());
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerdown', 50, 50));
      overlay.dispatchEvent(pointer('pointermove', 80, 80, { buttons: 1 }));
    });
    expect(bgCtx.drawImage).toHaveBeenCalled();
    bgCtx.drawImage.mockClear();

    await act(async () => {
      overlay.dispatchEvent(pointer('pointercancel', 80, 80));
    });
    expect(bgCtx.drawImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 0, 0);
    expect(studioUndoStack.canUndo()).toBe(false);

    await act(async () => {
      overlay.dispatchEvent(pointer('pointerup', 80, 80));
    });
    expect(studioUndoStack.canUndo()).toBe(false);
  });

  it('clears the mask preview and skips AI when an inpaint gesture is cancelled', async () => {
    act(() => studioStore.setState({ activeTool: 'inpaint' }));
    const overlay = overlayCanvas();
    const overlayCtx = contexts.get(overlay);
    await act(async () => {
      overlay.dispatchEvent(pointer('pointerdown', 100, 100));
      overlay.dispatchEvent(pointer('pointermove', 140, 140, { buttons: 1 }));
    });
    overlayCtx.clearRect.mockClear();
    await act(async () => {
      overlay.dispatchEvent(pointer('pointercancel', 140, 140));
    });
    await flushAsync();
    expect(overlayCtx.clearRect).toHaveBeenCalled();
    expect(bridge.inpaint).not.toHaveBeenCalled();
    expect(studioUndoStack.canUndo()).toBe(false);
  });
});

describe('StudioCanvas inline edit lifecycle', () => {
  it('commits the inline edit when a sidebar control clears editingTextId', () => {
    const a = textBox('a', { text: 'Original A' });
    const b = textBox('b', { text: 'Original B' });
    act(() => studioStore.setState({
      textObjects: [a, b], selectedTextId: 'a', editingTextId: 'a',
      layerTree: createDefaultLayerTree({ textObjects: [a, b] }),
    }));
    const textarea = container.querySelector('textarea')!;
    act(() => changeText(textarea, 'Edited A'));

    act(() => studioStore.setState({ selectedTextId: null, editingTextId: null, inlineSelection: null }));

    expect(studioStore.getState().editingTextId).toBeNull();
    expect(studioUndoStack.canUndo()).toBe(true);
    const action = studioUndoStack.undo({});
    expect(action?.description).toBe('Edit Dialogue Text');
    expect(action?.textObjects?.before[0].text).toBe('Original A');
    expect(action?.textObjects?.after[0].text).toBe('Edited A');
  });

  it('captures a fresh undo baseline for the next inline edit after a sidebar-cleared edit', () => {
    const a = textBox('a', { text: 'Original A' });
    const b = textBox('b', { text: 'Original B' });
    act(() => studioStore.setState({
      textObjects: [a, b], selectedTextId: 'a', editingTextId: 'a',
      layerTree: createDefaultLayerTree({ textObjects: [a, b] }),
    }));
    const textarea = container.querySelector('textarea')!;
    act(() => changeText(textarea, 'Edited A'));
    act(() => studioStore.setState({ selectedTextId: null, editingTextId: null, inlineSelection: null }));

    act(() => studioStore.setState({ selectedTextId: 'b', editingTextId: 'b' }));
    const nextTextarea = container.querySelector('textarea')!;
    act(() => changeText(nextTextarea, 'Edited B'));
    act(() => nextTextarea.blur());

    const second = studioUndoStack.undo({});
    expect(second?.textObjects?.before.map((item) => item.text)).toEqual(['Edited A', 'Original B']);
    expect(second?.textObjects?.after.map((item) => item.text)).toEqual(['Edited A', 'Edited B']);
    const first = studioUndoStack.undo({});
    expect(first?.textObjects?.before.map((item) => item.text)).toEqual(['Original A', 'Original B']);
    expect(first?.textObjects?.after.map((item) => item.text)).toEqual(['Edited A', 'Original B']);
  });

  it('commits the pending inline edit before the toolbar adds a new text box', () => {
    const a = textBox('a', { text: 'Original A' });
    const b = textBox('b', { text: 'Original B' });
    act(() => studioStore.setState({
      textObjects: [a, b], selectedTextId: 'a', editingTextId: 'a',
      layerTree: createDefaultLayerTree({ textObjects: [a, b] }),
    }));
    const textarea = container.querySelector('textarea')!;
    act(() => changeText(textarea, 'Edited A'));
    act(() => studioStore.setState({ zoom: 1.1 }));

    const addButton = findButtonByTitle(['Add New Text Box']);
    expect(addButton).toBeDefined();
    act(() => addButton!.click());

    expect(studioStore.getState().textObjects).toHaveLength(3);
    expect(studioStore.getState().editingTextId).toBeNull();
    const addAction = studioUndoStack.undo({});
    expect(addAction?.description).toBe('Add Empty Text Box');
    const editAction = studioUndoStack.undo({});
    expect(editAction?.description).toBe('Edit Dialogue Text');
    expect(editAction?.textObjects?.before[0].text).toBe('Original A');
  });

  it('commits the pending inline edit before deleting the edited box', () => {
    const a = textBox('a', { text: 'Original A' });
    const b = textBox('b', { text: 'Original B' });
    act(() => studioStore.setState({
      textObjects: [a, b], selectedTextId: 'a', editingTextId: 'a',
      layerTree: createDefaultLayerTree({ textObjects: [a, b] }),
    }));
    const textarea = container.querySelector('textarea')!;
    act(() => changeText(textarea, 'Edited A'));

    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })));

    expect(studioStore.getState().textObjects).toEqual([b]);
    expect(studioStore.getState().editingTextId).toBeNull();
    const deleteAction = studioUndoStack.undo({});
    expect(deleteAction?.description).toBe('Delete Text Box');
    expect(deleteAction?.textObjects?.before[0].text).toBe('Edited A');
    const editAction = studioUndoStack.undo({});
    expect(editAction?.description).toBe('Edit Dialogue Text');
    expect(editAction?.textObjects?.before[0].text).toBe('Original A');
  });

  it('commits the pending inline edit when clicking empty canvas', () => {
    const a = textBox('a', { text: 'Original A' });
    const b = textBox('b', { text: 'Original B' });
    act(() => studioStore.setState({
      textObjects: [a, b], selectedTextId: 'a', editingTextId: 'a',
      layerTree: createDefaultLayerTree({ textObjects: [a, b] }),
    }));
    const textarea = container.querySelector('textarea')!;
    act(() => changeText(textarea, 'Edited A'));

    act(() => { overlayCanvas().dispatchEvent(pointer('pointerdown', 700, 1000)); });

    expect(studioStore.getState().editingTextId).toBeNull();
    expect(studioStore.getState().selectedTextId).toBeNull();
    expect(studioUndoStack.canUndo()).toBe(true);
    const action = studioUndoStack.undo({});
    expect(action?.description).toBe('Edit Dialogue Text');
    expect(action?.textObjects?.before[0].text).toBe('Original A');
  });
});

describe('StudioCanvas locked text layer protection', () => {
  it('ignores the Delete shortcut for a locked selected text box', () => {
    const locked = textBox('locked', { text: 'Locked', isLocked: true });
    act(() => studioStore.setState({
      activeTool: 'text', textObjects: [locked], selectedTextId: 'locked',
      layerTree: createDefaultLayerTree({ textObjects: [locked] }),
    }));
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })));

    expect(studioStore.getState().textObjects).toEqual([locked]);
    expect(studioUndoStack.canUndo()).toBe(false);
  });

  it('deletes an unlocked selected text box via the Delete shortcut', () => {
    const unlocked = textBox('unlocked', { text: 'Unlocked' });
    act(() => studioStore.setState({
      activeTool: 'text', textObjects: [unlocked], selectedTextId: 'unlocked',
      layerTree: createDefaultLayerTree({ textObjects: [unlocked] }),
    }));
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })));

    expect(studioStore.getState().textObjects).toEqual([]);
    expect(studioUndoStack.canUndo()).toBe(true);
  });

  it('disables the toolbar delete and rasterize buttons for a locked text box', () => {
    const locked = textBox('locked', { text: 'Locked', isLocked: true });
    act(() => studioStore.setState({
      activeTool: 'text', textObjects: [locked], selectedTextId: 'locked',
      layerTree: createDefaultLayerTree({ textObjects: [locked] }), zoom: 1.1,
    }));

    const deleteButton = findButtonByTitle(['Delete Bubble (Delete)', 'Unlock layer to delete']);
    const rasterizeButton = findButtonByTitle(['Rasterize to Background Canvas', 'Unlock layer']);
    expect(deleteButton).toBeDefined();
    expect(rasterizeButton).toBeDefined();
    expect(deleteButton!.disabled).toBe(true);
    expect(rasterizeButton!.disabled).toBe(true);

    act(() => deleteButton!.click());
    act(() => rasterizeButton!.click());
    expect(studioStore.getState().textObjects).toEqual([locked]);
    expect(studioUndoStack.canUndo()).toBe(false);
  });

  it('disables context-menu delete for a locked text box', () => {
    const locked = textBox('locked', { text: 'Locked', isLocked: true });
    act(() => studioStore.setState({
      activeTool: 'text', textObjects: [locked], selectedTextId: 'locked',
      layerTree: createDefaultLayerTree({ textObjects: [locked] }),
    }));
    vi.mocked(CanvasFurniture.hitTestBody).mockReturnValue(true);
    act(() => {
      overlayCanvas().dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: 50, clientY: 50, button: 2,
      }));
    });
    const menu = container.querySelector('[data-studio-context-menu]');
    expect(menu).not.toBeNull();
    const deleteItem = Array.from(menu!.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Delete Bubble') as HTMLButtonElement | undefined;
    expect(deleteItem).toBeDefined();
    expect(deleteItem!.disabled).toBe(true);
    act(() => deleteItem!.click());
    expect(studioStore.getState().textObjects).toEqual([locked]);
  });
});

describe('StudioCanvas rasterize guards and paint bounds', () => {
  it.each([
    ['artwork', { isArtwork: true }],
    ['skipped', { isSkipped: true }],
  ] as const)('refuses to rasterize %s text boxes', (_label, flags) => {
    const hidden = textBox('hidden', { text: 'Hidden', ...flags });
    act(() => studioStore.setState({
      activeTool: 'text', textObjects: [hidden], selectedTextId: 'hidden',
      layerTree: createDefaultLayerTree({ textObjects: [hidden] }), zoom: 1.1,
    }));
    const button = findButtonByTitle(['Rasterize to Background Canvas', 'Unlock layer']);
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(true);
    vi.mocked(TextRenderer.renderText).mockClear();
    act(() => button!.click());
    expect(studioStore.getState().textObjects).toEqual([hidden]);
    expect(studioUndoStack.canUndo()).toBe(false);
    expect(TextRenderer.renderText).not.toHaveBeenCalled();
  });

  it('rasterizes warped text with rotation and captures the rotated warp bounds', () => {
    const warped = textBox('warped', {
      x: 100, y: 100, width: 100, height: 40, text: 'Warped', rotation: 90,
      warpPreset: 'arch',
      quadPoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 0, y: 40 }],
    });
    act(() => studioStore.setState({
      activeTool: 'text', textObjects: [warped], selectedTextId: 'warped',
      layerTree: createDefaultLayerTree({ textObjects: [warped] }), zoom: 1.1,
    }));
    const bgCtx = contexts.get(backgroundCanvas());
    bgCtx.rotate.mockClear();
    vi.mocked(TextRenderer.renderText).mockClear();
    const meshSpy = vi.spyOn(WarpMesh, 'renderWarpedMesh');

    const button = findButtonByTitle(['Rasterize to Background Canvas']);
    act(() => button!.click());

    expect(TextRenderer.renderText).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'warped', x: 0, y: 0, rotation: 0 }),
    );
    expect(bgCtx.rotate).toHaveBeenCalledWith(Math.PI / 2);
    expect(meshSpy).toHaveBeenCalledWith(
      bgCtx,
      expect.any(HTMLCanvasElement),
      warped.quadPoints,
    );
    const action = studioUndoStack.undo({});
    expect(action?.description).toBe('Rasterize Text to Background');
    const expected = getTextObjectPaintBounds(warped);
    expect(action?.rasterPatch?.before).toMatchObject({
      x: expected.x, y: expected.y, width: expected.width, height: expected.height,
    });
    // Rotated quad spans x 130..170, y 70..170 around the box center (150, 120).
    expect(expected.x).toBeLessThanOrEqual(128);
    expect(expected.x + expected.width).toBeGreaterThanOrEqual(172);
    expect(expected.y).toBeLessThanOrEqual(68);
    expect(expected.y + expected.height).toBeGreaterThanOrEqual(172);
  });

  it('rescales warp quad points with the box during a resize gesture', () => {
    const warped = textBox('warped', {
      x: 100, y: 100, width: 100, height: 40, text: 'Warped',
      warpPreset: 'arch', warpBend: 0.5,
      quadPoints: [{ x: 0, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 40 }, { x: 0, y: 40 }],
    });
    act(() => studioStore.setState({
      activeTool: 'text', textObjects: [warped], selectedTextId: 'warped',
      layerTree: createDefaultLayerTree({ textObjects: [warped] }), zoom: 1,
    }));
    vi.mocked(CanvasFurniture.hitTestHandles).mockReturnValue('se');
    const overlay = overlayCanvas();
    act(() => { overlay.dispatchEvent(pointer('pointerdown', 200, 140)); });
    act(() => { overlay.dispatchEvent(pointer('pointermove', 250, 160, { buttons: 1 })); });
    act(() => { overlay.dispatchEvent(pointer('pointerup', 250, 160)); });

    const resized = studioStore.getState().textObjects[0];
    expect(resized.width).toBe(150);
    expect(resized.height).toBe(60);
    expect(resized.quadPoints).toEqual([
      { x: 0, y: 15 }, { x: 150, y: 15 }, { x: 150, y: 60 }, { x: 0, y: 60 },
    ]);
  });

  it('expands rasterize undo patches to cover background padding, stroke and shadow', () => {
    const styled = textBox('styled', {
      x: 100, y: 100, width: 100, height: 40, text: 'Styled',
      backgroundFill: '#ffffff', backgroundPadding: 10,
      strokeWidth: 5, strokeColor: '#000000', shadowDistance: 8, shadowBlur: 4,
    });
    act(() => studioStore.setState({
      activeTool: 'text', textObjects: [styled], selectedTextId: 'styled',
      layerTree: createDefaultLayerTree({ textObjects: [styled] }), zoom: 1.1,
    }));
    const button = findButtonByTitle(['Rasterize to Background Canvas']);
    act(() => button!.click());

    const expected = getTextObjectPaintBounds(styled);
    const patch = studioUndoStack.undo({})?.rasterPatch?.before;
    expect(patch).toMatchObject({
      x: expected.x, y: expected.y, width: expected.width, height: expected.height,
    });
    expect(patch!.x).toBeLessThan(100);
    expect(patch!.width).toBeGreaterThan(100);
  });
});

describe('StudioCanvas wheel zoom', () => {
  /** Dispatches a cancelable wheel event on the canvas scroll container. */
  function wheel(init: WheelEventInit): WheelEvent {
    const stage = container.querySelector('[data-studio-canvas-container="true"]') as HTMLElement;
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
    act(() => { stage.dispatchEvent(event); });
    return event;
  }

  it('cancels browser zoom and horizontal scroll defaults through a non-passive wheel listener', () => {
    const zoomEvent = wheel({ deltaY: -100, ctrlKey: true, clientX: 100, clientY: 100 });
    expect(zoomEvent.defaultPrevented).toBe(true);
    expect(studioStore.getState().zoom).toBeCloseTo(1.15);

    const scrollEvent = wheel({ deltaY: 50, shiftKey: true });
    expect(scrollEvent.defaultPrevented).toBe(true);
  });

  it('clamps wheel zoom to the studio store range (5%–800%)', () => {
    act(() => studioStore.setState({ zoom: 7.5 }));
    wheel({ deltaY: -100, ctrlKey: true });
    expect(studioStore.getState().zoom).toBe(8.0);

    act(() => studioStore.setState({ zoom: 0.055 }));
    wheel({ deltaY: 100, ctrlKey: true });
    expect(studioStore.getState().zoom).toBe(0.05);
  });
});

describe('StudioCanvas spacebar pan gesture', () => {
  /** Dispatches a cancelable Space keydown to a target (window by default). */
  function spaceKeyDown(target: EventTarget = window, init: KeyboardEventInit = {}): KeyboardEvent {
    const event = new KeyboardEvent('keydown', {
      code: 'Space', key: ' ', bubbles: true, cancelable: true, ...init,
    });
    act(() => { target.dispatchEvent(event); });
    return event;
  }

  /** Returns the scrollable canvas stage whose class reflects pan mode. */
  function stage(): HTMLElement {
    return container.querySelector('[data-studio-canvas-container="true"]') as HTMLElement;
  }

  it('cancels the browser default for every Space keydown while the key is held', () => {
    expect(spaceKeyDown().defaultPrevented).toBe(true);
    expect(stage().classList.contains('cursor-grab')).toBe(true);

    // Held Space fires repeats; each one must still cancel the browser's page scroll.
    expect(spaceKeyDown(window, { repeat: true }).defaultPrevented).toBe(true);
    expect(stage().classList.contains('cursor-grab')).toBe(true);
  });

  it.each(['input', 'textarea', 'contenteditable'] as const)(
    'leaves Space untouched on %s targets',
    (kind) => {
      const target = document.createElement(kind === 'input' ? 'input' : kind === 'textarea' ? 'textarea' : 'div');
      if (kind === 'contenteditable') {
        Object.defineProperty(target, 'isContentEditable', { value: true });
      }
      container.appendChild(target);

      expect(spaceKeyDown(target).defaultPrevented).toBe(false);
      expect(stage().classList.contains('cursor-grab')).toBe(false);
    },
  );

  it('clears pan mode on keyup, window blur and visibilitychange', () => {
    spaceKeyDown();
    expect(stage().classList.contains('cursor-grab')).toBe(true);
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true })); });
    expect(stage().classList.contains('cursor-grab')).toBe(false);

    spaceKeyDown();
    expect(stage().classList.contains('cursor-grab')).toBe(true);
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(stage().classList.contains('cursor-grab')).toBe(false);

    spaceKeyDown();
    expect(stage().classList.contains('cursor-grab')).toBe(true);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(stage().classList.contains('cursor-grab')).toBe(false);
  });
});

describe('StudioCanvas blur paint patch', () => {
  it('captures an undo patch padded by the blur kernel radius', () => {
    act(() => studioStore.setState({
      activeTool: 'paint',
      paintSettings: {
        ...studioStore.getState().paintSettings,
        mode: 'blur', blurRadius: 20, feather: 0, size: 20,
      },
    }));
    const overlay = overlayCanvas();
    act(() => { overlay.dispatchEvent(pointer('pointerdown', 100, 100)); });
    act(() => { overlay.dispatchEvent(pointer('pointerup', 100, 100)); });

    const action = studioUndoStack.undo({});
    expect(action?.description).toBe('Paint Stroke');
    // Stroke bounds 90..110, padded by 3×20 blur + 4 base → 26..174.
    expect(action?.rasterPatch?.before).toMatchObject({ x: 26, y: 26, width: 148, height: 148 });
  });
});

describe('StudioCanvas pattern paint wiring', () => {
  it('loads the uploaded pattern and passes its image and scale to the brush', async () => {
    let patternElement: HTMLCanvasElement | null = null;
    const FakeImage = function () {
      const canvas = document.createElement('canvas');
      canvas.width = 2;
      canvas.height = 2;
      patternElement = canvas;
      let src = '';
      Object.defineProperty(canvas, 'src', {
        get: () => src,
        set: (value: string) => {
          src = value;
          queueMicrotask(() => (canvas as unknown as { onload?: () => void }).onload?.());
        },
      });
      return canvas;
    } as unknown as typeof Image;
    vi.stubGlobal('Image', FakeImage);

    act(() => studioStore.setState({
      activeTool: 'paint',
      paintSettings: {
        ...studioStore.getState().paintSettings,
        mode: 'pattern', patternUrl: 'blob:pattern-1', patternScale: 2,
      },
    }));
    await act(async () => { await Promise.resolve(); });
    createdPatterns.length = 0;

    act(() => { overlayCanvas().dispatchEvent(pointer('pointerdown', 50, 50)); });

    expect(patternElement).not.toBeNull();
    const pattern = createdPatterns.find((entry) => entry.image === patternElement);
    expect(pattern).toBeDefined();
    expect(pattern!.setTransform).toHaveBeenCalled();
    const matrix = pattern!.setTransform.mock.calls[0][0] as DOMMatrix;
    expect(matrix.a).toBe(2);
    expect(matrix.d).toBe(2);
  });
});
