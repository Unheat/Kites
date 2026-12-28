import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../shared/constants';
import { COLOR_TIER_CATALOG } from '../shared/colorTiers';
import { extractTypographyStyle, studioStore } from './state/studioStore';
import { MAX_UNDO_STACK_SIZE, UndoStack, studioUndoStack } from './state/undoStack';
import { COLOR_ENGINE_OPTIONS } from './tools/StudioEngineSelector';
import type { ImageLayer, TextObject } from './types';

const baseBox: TextObject = {
  id: 't-1',
  x: 10,
  y: 10,
  width: 100,
  height: 40,
  text: 'Initial dialogue',
  fontSize: 16,
  fontFamily: 'WildWords',
  color: '#000',
};

describe('Studio State Management', () => {
  beforeEach(() => {
    studioStore.setState({
      activeTool: 'text',
      zoom: 1.0,
      pan: { x: 0, y: 0 },
      isCanvasFlipped: false,
      viewMode: 'translated',
      isShowingOriginal: false,
      textObjects: [],
      selectedTextId: null,
      globalEditMode: false,
      syncWithGlobal: true,
    });
    studioUndoStack.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('clamps zoom factors to the exact 0.05 and 8.0 boundaries', () => {
    studioStore.setClampedZoom(0.001);
    expect(studioStore.getState().zoom).toBe(0.05);

    studioStore.setClampedZoom(25.0);
    expect(studioStore.getState().zoom).toBe(8.0);

    studioStore.setClampedZoom(0.05);
    expect(studioStore.getState().zoom).toBe(0.05);

    studioStore.setClampedZoom(8.0);
    expect(studioStore.getState().zoom).toBe(8.0);

    studioStore.setClampedZoom(2.5);
    expect(studioStore.getState().zoom).toBe(2.5);
  });

  it('clamps negative and NaN zoom inputs to the minimum', () => {
    studioStore.setClampedZoom(-3);
    expect(studioStore.getState().zoom).toBe(0.05);

    studioStore.setClampedZoom(Number.NaN);
    expect(studioStore.getState().zoom).toBe(0.05);
  });

  it.each([
    ['text edit', [baseBox], [{ ...baseBox, text: 'Edited dialogue' }]],
    [
      'dialogue text update',
      [{ ...baseBox, id: 'b-dialogue-1', text: 'ngọt ngào', originalText: '甘い...' }],
      [{ ...baseBox, id: 'b-dialogue-1', text: 'rất ngọt ngào', originalText: '甘い...' }],
    ],
    [
      'originalText OCR correction',
      [{ ...baseBox, id: 'b-dialogue-3', text: 'Translation', originalText: 'Typo in OCR' }],
      [{ ...baseBox, id: 'b-dialogue-3', text: 'Translation', originalText: 'Corrected OCR Text' }],
    ],
    [
      'full-page retranslate',
      [{ ...baseBox, id: 't-init', text: 'Manual user correction' }],
      [{ ...baseBox, id: 't-retranslated', text: 'Fresh AI retranslation' }],
    ],
  ])('pushes and restores %s through the undo stack', (_name, before, after) => {
    studioStore.setState({ textObjects: before });
    studioUndoStack.push({
      id: 'edit',
      timestamp: Date.now(),
      description: 'Edit',
      textObjects: { before, after },
    });
    studioStore.setState({ textObjects: after });
    expect(studioStore.getState().textObjects).toEqual(after);

    studioUndoStack.undo({
      applyTextObjects: (objs) => studioStore.setState({ textObjects: objs }),
    });
    expect(studioStore.getState().textObjects).toEqual(before);

    studioUndoStack.redo({
      applyTextObjects: (objs) => studioStore.setState({ textObjects: objs }),
    });
    expect(studioStore.getState().textObjects).toEqual(after);
  });

  it('manages 3-way viewMode transitions and synchronizes with legacy flags', () => {
    studioStore.setViewMode('translated');
    expect(studioStore.getState().viewMode).toBe('translated');
    expect(studioStore.getState().isShowingOriginal).toBe(false);
    expect(studioStore.getState().isCanvasFlipped).toBe(false);

    studioStore.setViewMode('inpainted');
    expect(studioStore.getState().viewMode).toBe('inpainted');
    expect(studioStore.getState().isShowingOriginal).toBe(false);
    expect(studioStore.getState().isCanvasFlipped).toBe(false);

    studioStore.setViewMode('original');
    expect(studioStore.getState().viewMode).toBe('original');
    expect(studioStore.getState().isShowingOriginal).toBe(true);
    expect(studioStore.getState().isCanvasFlipped).toBe(true);

    // Setting legacy flag syncs back to viewMode
    studioStore.setState({ isShowingOriginal: false });
    expect(studioStore.getState().viewMode).toBe('translated');
    expect(studioStore.getState().isShowingOriginal).toBe(false);
  });

  it('synchronizes legacy isCanvasFlipped and preserves inpainted viewMode', () => {
    studioStore.setState({ isCanvasFlipped: true });
    expect(studioStore.getState().viewMode).toBe('original');
    expect(studioStore.getState().isShowingOriginal).toBe(true);

    studioStore.setState({ isCanvasFlipped: false });
    expect(studioStore.getState().viewMode).toBe('translated');
    expect(studioStore.getState().isShowingOriginal).toBe(false);

    studioStore.setViewMode('inpainted');
    studioStore.setState({ isShowingOriginal: false });
    expect(studioStore.getState().viewMode).toBe('inpainted');
    expect(studioStore.getState().isShowingOriginal).toBe(false);
  });

  it('updates engine selections per category and respects syncWithGlobal', () => {
    expect(studioStore.getState().syncWithGlobal).toBe(true);
    studioStore.setEngineSelection('inpaint', 'aotgan');
    expect(studioStore.getState().selectedInpaintEngineId).toBe('aotgan');

    studioStore.setEngineSelection('ocr', 'v6-medium');
    expect(studioStore.getState().selectedOcrEngineId).toBe('v6-medium');

    studioStore.setEngineSelection('translation', 'cloudflare-translate');
    expect(studioStore.getState().selectedTranslationEngineId).toBe('cloudflare-translate');

    studioStore.setEngineSelection('color', 'none');
    expect(studioStore.getState().selectedColorEngineId).toBe('none');

    studioStore.setState({ syncWithGlobal: false });
    expect(studioStore.getState().syncWithGlobal).toBe(false);

    studioStore.setEngineSelection('inpaint', 'telea');
    expect(studioStore.getState().selectedInpaintEngineId).toBe('telea');
  });

  it('persists engine selections to popup state only when syncWithGlobal is true', async () => {
    const storageGet = vi.fn(async () => ({ [STORAGE_KEYS.POPUP_STATE]: { activeInpaintId: 'old' } }));
    const storageSet = vi.fn(async () => undefined);
    vi.stubGlobal('chrome', { storage: { local: { get: storageGet, set: storageSet } } });

    studioStore.setEngineSelection('inpaint', 'aotgan');
    await vi.waitFor(() => expect(storageSet).toHaveBeenCalledWith({
      [STORAGE_KEYS.POPUP_STATE]: { activeInpaintId: 'aotgan' },
    }));

    studioStore.setEngineSelection('translation', 'cloudflare-translate');
    await vi.waitFor(() => expect(storageSet).toHaveBeenLastCalledWith({
      [STORAGE_KEYS.POPUP_STATE]: { activeInpaintId: 'old', activeEngineId: 'cloudflare-translate' },
    }));

    studioStore.setState({ syncWithGlobal: false });
    studioStore.setEngineSelection('inpaint', 'telea');
    await Promise.resolve();
    expect(storageSet).toHaveBeenCalledTimes(2);
  });

  it('extractTypographyStyle copies only style fields', () => {
    const source: TextObject = {
      ...baseBox,
      id: 'box',
      x: 1,
      y: 2,
      width: 3,
      height: 4,
      text: 'Hello',
      lines: ['Hello'],
      originalText: 'こんにちは',
      color2: '#fff',
      isGradient: true,
      gradientAngle: 45,
      strokeColor: '#000',
      strokeColor2: '#111',
      isStrokeGradient: true,
      strokeWidth: 2,
      strokeBlur: 1,
      shadowAngle: 30,
      shadowDistance: 4,
      shadowBlur: 2,
      shadowColor: '#222',
      isVertical: true,
      direction: 'rtl',
      align: 'center',
      bold: true,
      italic: true,
      uppercase: true,
      lowercase: false,
      letterSpacing: 1.5,
      lineSpacing: 1.2,
      backgroundFill: '#eee',
      backgroundPadding: 6,
      backgroundBorderRadius: 8,
      opacity: 0.9,
      typesetMode: 'balloon',
      rotation: 10,
      isLocked: true,
      isVisible: false,
      isSkipped: true,
    };
    const style = extractTypographyStyle(source);
    expect(style).toEqual({
      fontFamily: 'WildWords',
      fontSize: 16,
      color: '#000',
      color2: '#fff',
      isGradient: true,
      gradientAngle: 45,
      strokeColor: '#000',
      strokeColor2: '#111',
      isStrokeGradient: true,
      strokeWidth: 2,
      strokeBlur: 1,
      shadowAngle: 30,
      shadowDistance: 4,
      shadowBlur: 2,
      shadowColor: '#222',
      isVertical: true,
      direction: 'rtl',
      align: 'center',
      bold: true,
      italic: true,
      uppercase: true,
      lowercase: false,
      letterSpacing: 1.5,
      lineSpacing: 1.2,
      backgroundFill: '#eee',
      backgroundPadding: 6,
      backgroundBorderRadius: 8,
      opacity: 0.9,
      typesetMode: 'balloon',
    });
    expect(style).not.toHaveProperty('id');
    expect(style).not.toHaveProperty('text');
    expect(style).not.toHaveProperty('rotation');
  });

  it('restores compound raster patch and text objects in a single undo step', () => {
    let restoredRasterX = -1;
    let restoredTextCount = -1;

    const dummyImageData = {} as ImageData;
    studioUndoStack.push({
      id: 'ocr-action',
      timestamp: Date.now(),
      description: 'Live AI Re-OCR',
      rasterPatch: {
        before: { x: 50, y: 60, width: 100, height: 100, patchImageData: dummyImageData },
        after: { x: 50, y: 60, width: 100, height: 100, patchImageData: dummyImageData },
      },
      textObjects: {
        before: [],
        after: [{ id: 'b-1', x: 50, y: 60, width: 80, height: 40, text: 'New', fontSize: 16, fontFamily: 'sans', color: '#000' }],
      },
    });

    studioUndoStack.undo({
      applyRasterPatch: (patch) => {
        restoredRasterX = patch.x;
      },
      applyTextObjects: (objs) => {
        restoredTextCount = objs.length;
      },
    });

    expect(restoredRasterX).toBe(50);
    expect(restoredTextCount).toBe(0);
  });

  it('subscribes to undoStack availability changes with clean unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = studioUndoStack.subscribe(listener);

    // Initial invocation on subscribe
    expect(listener).toHaveBeenCalledWith(false, false);

    studioUndoStack.push({
      id: 'test-action',
      timestamp: Date.now(),
      description: 'Test action',
    });

    expect(listener).toHaveBeenCalledWith(true, false);

    unsubscribe();
    studioUndoStack.clear();
    // Listener should not be called after unsubscribe
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('tracks colorState in undoStack and restores before and after across undo/redo', () => {
    let currentColorState = false;

    studioUndoStack.push({
      id: 'colorize-1',
      timestamp: Date.now(),
      description: 'Colorize manga page',
      colorState: {
        before: false,
        after: true,
      },
    });

    currentColorState = true;

    // Undo reverts colorState to before (false)
    studioUndoStack.undo({
      applyColorState: (isColorized) => {
        currentColorState = isColorized;
      },
    });
    expect(currentColorState).toBe(false);

    // Redo restores colorState to after (true)
    studioUndoStack.redo({
      applyColorState: (isColorized) => {
        currentColorState = isColorized;
      },
    });
    expect(currentColorState).toBe(true);
  });

  it('derives COLOR_ENGINE_OPTIONS from the canonical color tier catalog', () => {
    expect(COLOR_ENGINE_OPTIONS.map(({ id, name, tag }) => ({ id, name, tag }))).toEqual(
      COLOR_TIER_CATALOG.map(({ id, name, tag }) => ({ id, name, tag })),
    );
  });
});

describe('UndoStack', () => {
  const action = (id: string) => ({ id, timestamp: 0, description: id });

  it('reports canUndo and canRedo across push, undo, and redo', () => {
    const stack = new UndoStack();
    expect(stack.canUndo()).toBe(false);
    expect(stack.canRedo()).toBe(false);

    stack.push(action('a'));
    expect(stack.canUndo()).toBe(true);
    expect(stack.canRedo()).toBe(false);

    stack.undo({});
    expect(stack.canUndo()).toBe(false);
    expect(stack.canRedo()).toBe(true);

    stack.redo({});
    expect(stack.canUndo()).toBe(true);
    expect(stack.canRedo()).toBe(false);
  });

  it('returns null when undoing or redoing an empty stack', () => {
    const stack = new UndoStack();
    expect(stack.undo({})).toBeNull();
    expect(stack.redo({})).toBeNull();
  });

  it('evicts the oldest entry beyond MAX_UNDO_STACK_SIZE', () => {
    const stack = new UndoStack();
    for (let i = 0; i <= MAX_UNDO_STACK_SIZE; i++) stack.push(action(`a${i}`));
    const undone: string[] = [];
    let result = stack.undo({});
    while (result) {
      undone.push(result.id);
      result = stack.undo({});
    }
    expect(undone).toHaveLength(MAX_UNDO_STACK_SIZE);
    expect(undone[0]).toBe(`a${MAX_UNDO_STACK_SIZE}`);
    expect(undone[undone.length - 1]).toBe('a1');
    expect(undone).not.toContain('a0');
  });

  it('clears redo history when a new action is pushed', () => {
    const stack = new UndoStack();
    stack.push(action('a1'));
    stack.undo({});
    expect(stack.canRedo()).toBe(true);
    stack.push(action('a2'));
    expect(stack.canRedo()).toBe(false);
    expect(stack.redo({})).toBeNull();
  });

  it('applies imageLayers before on undo and after on redo', () => {
    const stack = new UndoStack();
    const before: ImageLayer[] = [{ id: 'l1', src: 'a.png', x: 0, y: 0, width: 10, height: 10, rotation: 0, opacity: 1, flipH: false, flipV: false }];
    const after: ImageLayer[] = [{ ...before[0], id: 'l2', src: 'b.png' }];
    stack.push({ ...action('layers'), imageLayers: { before, after } });
    const seen: ImageLayer[][] = [];
    stack.undo({ applyImageLayers: (layers) => seen.push(layers) });
    stack.redo({ applyImageLayers: (layers) => seen.push(layers) });
    expect(seen).toEqual([before, after]);
  });

  it('applies rasterPatch before on undo and after on redo', () => {
    const stack = new UndoStack();
    const before = { x: 1, y: 2, width: 3, height: 4, patchImageData: {} as ImageData };
    const after = { x: 5, y: 6, width: 7, height: 8, patchImageData: {} as ImageData };
    stack.push({ ...action('raster'), rasterPatch: { before, after } });
    const seen: number[] = [];
    stack.undo({ applyRasterPatch: (patch) => seen.push(patch.x) });
    stack.redo({ applyRasterPatch: (patch) => seen.push(patch.x) });
    expect(seen).toEqual([1, 5]);
  });

  it('clear resets both stacks and notifies subscribers', () => {
    const stack = new UndoStack();
    const listener = vi.fn();
    stack.subscribe(listener);
    stack.push(action('a'));
    stack.undo({});
    expect(stack.canRedo()).toBe(true);
    stack.clear();
    expect(stack.canUndo()).toBe(false);
    expect(stack.canRedo()).toBe(false);
    expect(listener).toHaveBeenLastCalledWith(false, false);
  });

  it('invokes the constructor onStackChange listener on every transition', () => {
    const onStackChange = vi.fn();
    const stack = new UndoStack({ onStackChange });
    stack.push(action('a'));
    expect(onStackChange).toHaveBeenLastCalledWith(true, false);
    stack.undo({});
    expect(onStackChange).toHaveBeenLastCalledWith(false, true);
    stack.redo({});
    expect(onStackChange).toHaveBeenLastCalledWith(true, false);
  });
});
