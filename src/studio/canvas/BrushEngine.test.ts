import { describe, it, expect, beforeEach } from 'vitest';
import { BrushEngine } from './BrushEngine';
import { UndoStack, MAX_UNDO_STACK_SIZE } from '../state/undoStack';
import type { TextObject, UndoAction } from '../types';

/** Builds a minimal undo action with the given id. */
function action(id: string): UndoAction {
  return {
    id,
    timestamp: Date.now(),
    description: 'Brush stroke',
    textObjects: { before: [], after: [] },
  };
}

describe('UndoStack', () => {
  let undoStack: UndoStack;

  beforeEach(() => {
    undoStack = new UndoStack();
  });

  it('starts with empty undo and redo state', () => {
    expect(undoStack.canUndo()).toBe(false);
    expect(undoStack.canRedo()).toBe(false);
  });

  it('pushes action and enables undo while clearing redo', () => {
    const pushed: UndoAction = {
      id: 'test-1',
      timestamp: Date.now(),
      description: 'Brush stroke',
      textObjects: {
        before: [],
        after: [
          {
            id: 'obj-1',
            x: 10,
            y: 10,
            width: 100,
            height: 50,
            text: 'Hello',
            fontSize: 16,
            fontFamily: 'sans-serif',
            color: '#000',
          },
        ],
      },
    };

    undoStack.push(pushed);
    expect(undoStack.canUndo()).toBe(true);
    expect(undoStack.canRedo()).toBe(false);

    let restoredText: TextObject[] | null = null;
    undoStack.undo({
      applyTextObjects: (objs) => {
        restoredText = objs;
      },
    });

    expect(restoredText).toEqual([]);
    expect(undoStack.canUndo()).toBe(false);
    expect(undoStack.canRedo()).toBe(true);

    let redoneText: TextObject[] | null = null;
    undoStack.redo({
      applyTextObjects: (objs) => {
        redoneText = objs;
      },
    });

    expect(redoneText).toEqual(pushed.textObjects?.after);
    expect(undoStack.canUndo()).toBe(true);
    expect(undoStack.canRedo()).toBe(false);
  });

  it('returns null from undo and redo on an empty stack', () => {
    expect(undoStack.undo({})).toBeNull();
    expect(undoStack.redo({})).toBeNull();
    expect(undoStack.canUndo()).toBe(false);
    expect(undoStack.canRedo()).toBe(false);
  });

  it('clears redo history when a new action is pushed after undo', () => {
    undoStack.push(action('a1'));
    undoStack.undo({});
    expect(undoStack.canRedo()).toBe(true);
    undoStack.push(action('a2'));
    expect(undoStack.canRedo()).toBe(false);
    expect(undoStack.canUndo()).toBe(true);
  });

  it('clears both stacks', () => {
    undoStack.push(action('a1'));
    undoStack.undo({});
    undoStack.clear();
    expect(undoStack.canUndo()).toBe(false);
    expect(undoStack.canRedo()).toBe(false);
  });

  it('evicts the oldest action beyond MAX_UNDO_STACK_SIZE', () => {
    for (let i = 0; i <= MAX_UNDO_STACK_SIZE; i++) {
      undoStack.push(action(`a${i}`));
    }
    const undone: string[] = [];
    for (let i = 0; i < MAX_UNDO_STACK_SIZE; i++) {
      undone.push(undoStack.undo({})!.id);
    }
    expect(undone).toHaveLength(MAX_UNDO_STACK_SIZE);
    expect(undone[0]).toBe(`a${MAX_UNDO_STACK_SIZE}`);
    expect(undone[undone.length - 1]).toBe('a1');
    expect(undoStack.undo({})).toBeNull();
  });

  it('notifies subscribers on changes and stops after unsubscribe', () => {
    const calls: Array<[boolean, boolean]> = [];
    const unsubscribe = undoStack.subscribe((canUndo, canRedo) => calls.push([canUndo, canRedo]));
    undoStack.push(action('a1'));
    undoStack.undo({});
    unsubscribe();
    undoStack.push(action('a2'));
    expect(calls).toEqual([[false, false], [true, false], [false, true]]);
  });
});

describe('BrushEngine Bounding Calculations', () => {
  it('correctly tracks stroke boundaries across multiple points', () => {
    const engine = new BrushEngine();
    engine.init(500, 500);

    engine.beginStroke({ x: 100, y: 100 }, { shape: 'circle', size: 20, feather: 5 });
    engine.extendStroke({ x: 200, y: 250 }, { shape: 'circle', size: 20, feather: 5 });
    const bbox = engine.endStroke(5);

    expect(bbox.x).toBeLessThanOrEqual(90);
    expect(bbox.y).toBeLessThanOrEqual(90);
    expect(bbox.x + bbox.width).toBeGreaterThanOrEqual(210);
    expect(bbox.y + bbox.height).toBeGreaterThanOrEqual(260);
  });

  it.each([
    { name: 'applyEraseRestore', start: { x: 50, y: 50 }, mid: { x: 100, y: 100 }, end: { x: 200, y: 200 }, minX: 40, maxX: 210 },
    { name: 'applyPaint', start: { x: 30, y: 30 }, mid: { x: 60, y: 60 }, end: { x: 120, y: 120 }, minX: 20, maxX: 130 },
  ])('preserves drawing state during $name so drag strokes stay continuous', ({ name, start, mid, end, minX, maxX }) => {
    const engine = new BrushEngine();
    engine.init(500, 500);

    const canvas = document.createElement('canvas');
    canvas.width = 500;
    canvas.height = 500;
    const ctx = canvas.getContext('2d')!;

    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = 500;
    sourceCanvas.height = 500;

    const options = name === 'applyPaint'
      ? { shape: 'circle' as const, size: 20, feather: 0, color: '#ff0000' }
      : { shape: 'circle' as const, size: 20, feather: 0 };
    const apply = () => {
      if (name === 'applyPaint') engine.applyPaint(ctx, options);
      else engine.applyEraseRestore(ctx, sourceCanvas, 0);
    };

    engine.saveSnapshot(ctx);
    engine.beginStroke(start, options);
    expect(engine.getIsDrawing()).toBe(true);

    // First drag move: applying must NOT kill isDrawing
    engine.extendStroke(mid, options);
    apply();
    expect(engine.getIsDrawing()).toBe(true);

    // Second drag move: extendStroke must continue connecting points
    engine.extendStroke(end, options);
    apply();
    expect(engine.getIsDrawing()).toBe(true);

    // Pointer up finalizes stroke
    const bbox = engine.endStroke(0);
    expect(engine.getIsDrawing()).toBe(false);
    expect(bbox.x).toBeLessThanOrEqual(minX);
    expect(bbox.x + bbox.width).toBeGreaterThanOrEqual(maxX);
  });

  it('returns a zero box from endStroke and ignores extendStroke before beginStroke', () => {
    const engine = new BrushEngine();
    expect(engine.endStroke()).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    engine.init(100, 100);
    engine.extendStroke({ x: 10, y: 10 }, { shape: 'circle', size: 20, feather: 0 });
    expect(engine.getIsDrawing()).toBe(false);
    expect(engine.getStrokeBoundingBox()).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('handles init with zero dimensions', () => {
    const engine = new BrushEngine();
    engine.init(0, 0);
    expect(engine.getDabCanvas()!.width).toBe(0);
    expect(engine.getDabCanvas()!.height).toBe(0);
    engine.beginStroke({ x: 10, y: 10 }, { shape: 'circle', size: 20, feather: 0 });
    expect(engine.getIsDrawing()).toBe(true);
    expect(engine.endStroke()).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('exposes snapshot and dab canvases after initialization and snapshot capture', () => {
    const engine = new BrushEngine();
    expect(engine.getSnapshotCanvas()).toBeNull();
    expect(engine.getDabCanvas()).toBeNull();
    engine.init(100, 100);
    expect(engine.getDabCanvas()!.width).toBe(100);
    expect(engine.getSnapshotCanvas()!.width).toBe(100);
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 80;
    engine.saveSnapshot(canvas.getContext('2d')!);
    expect(engine.getSnapshotCanvas()!.width).toBe(120);
    expect(engine.getSnapshotCanvas()!.height).toBe(80);
  });

  it('computes the stroke bounding box without ending the stroke and expands it by feather', () => {
    const engine = new BrushEngine();
    engine.init(500, 500);
    engine.beginStroke({ x: 100, y: 100 }, { shape: 'circle', size: 20, feather: 0 });
    expect(engine.getStrokeBoundingBox(0)).toEqual({ x: 86, y: 86, width: 28, height: 28 });
    expect(engine.getStrokeBoundingBox(5)).toEqual({ x: 76, y: 76, width: 48, height: 48 });
    expect(engine.getIsDrawing()).toBe(true);
  });

  it('expands the blur paint bounding box by the blur kernel radius', () => {
    const engine = new BrushEngine();
    engine.init(500, 500);
    engine.beginStroke({ x: 100, y: 100 }, { shape: 'circle', size: 20, feather: 0 });
    // Stroke bounds 90..110; base pad 4 plus 3× blur radius 10 = 34 → 56..144.
    expect(engine.getStrokeBoundingBox(0, 10)).toEqual({ x: 56, y: 56, width: 88, height: 88 });
    expect(engine.endStroke(0, 10)).toEqual({ x: 56, y: 56, width: 88, height: 88 });
    expect(engine.getStrokeBoundingBox(0)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('clamps the stroke bounding box at the canvas edges', () => {
    const engine = new BrushEngine();
    engine.init(100, 100);
    engine.beginStroke({ x: 5, y: 5 }, { shape: 'circle', size: 20, feather: 0 });
    expect(engine.endStroke(0)).toEqual({ x: 0, y: 0, width: 28, height: 28 });
    engine.beginStroke({ x: 98, y: 98 }, { shape: 'circle', size: 20, feather: 0 });
    expect(engine.endStroke(0)).toEqual({ x: 84, y: 84, width: 16, height: 16 });
  });

  it('applies erase/restore with feather blur onto the target canvas', () => {
    const engine = new BrushEngine();
    engine.init(100, 100);
    const target = document.createElement('canvas');
    target.width = 100;
    target.height = 100;
    const targetCtx = target.getContext('2d')!;
    targetCtx.fillStyle = '#0000ff';
    targetCtx.fillRect(0, 0, 100, 100);
    const source = document.createElement('canvas');
    source.width = 100;
    source.height = 100;
    const sourceCtx = source.getContext('2d')!;
    sourceCtx.fillStyle = '#ff0000';
    sourceCtx.fillRect(0, 0, 100, 100);

    engine.saveSnapshot(targetCtx);
    engine.beginStroke({ x: 50, y: 50 }, { shape: 'circle', size: 20, feather: 5 });
    engine.applyEraseRestore(targetCtx, source, 5);
    const pixel = targetCtx.getImageData(50, 50, 1, 1).data;
    expect(pixel[0]).toBeGreaterThan(200);
    expect(pixel[2]).toBeLessThan(50);
  });

  it('paints a square dab that covers the square corners', () => {
    const engine = new BrushEngine();
    engine.init(100, 100);
    const target = document.createElement('canvas');
    target.width = 100;
    target.height = 100;
    const targetCtx = target.getContext('2d')!;
    targetCtx.fillStyle = '#0000ff';
    targetCtx.fillRect(0, 0, 100, 100);

    const options = { shape: 'square' as const, size: 20, feather: 0, color: '#ff0000' };
    engine.saveSnapshot(targetCtx);
    engine.beginStroke({ x: 50, y: 50 }, options);
    engine.applyPaint(targetCtx, options);
    const corner = targetCtx.getImageData(41, 41, 1, 1).data;
    expect(corner[0]).toBeGreaterThan(200);
    expect(corner[2]).toBeLessThan(50);
  });
});

/** Reads one pixel from a canvas context as an RGBA tuple. */
function pixelAt(ctx: CanvasRenderingContext2D, x: number, y: number): number[] {
  return Array.from(ctx.getImageData(x, y, 1, 1).data);
}

describe('BrushEngine stroke lifecycle and pattern paint', () => {
  it('resets stroke bounds after endStroke so stale bounds cannot be finalized twice', () => {
    const engine = new BrushEngine();
    engine.init(200, 200);
    engine.beginStroke({ x: 100, y: 100 }, { shape: 'circle', size: 20, feather: 0 });
    const finalized = engine.endStroke(0);
    expect(finalized.width).toBeGreaterThan(0);
    expect(finalized.height).toBeGreaterThan(0);

    expect(engine.getStrokeBoundingBox(0)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(engine.endStroke(0)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('cancelStroke clears drawing state and the accumulated dab mask', () => {
    const engine = new BrushEngine();
    engine.init(100, 100);
    engine.beginStroke({ x: 50, y: 50 }, { shape: 'circle', size: 20, feather: 0 });
    engine.extendStroke({ x: 70, y: 70 }, { shape: 'circle', size: 20, feather: 0 });

    engine.cancelStroke();

    expect(engine.getIsDrawing()).toBe(false);
    expect(engine.getStrokeBoundingBox(0)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    const dabCtx = engine.getDabCanvas()!.getContext('2d')!;
    expect(pixelAt(dabCtx, 50, 50)[3]).toBe(0);
    expect(pixelAt(dabCtx, 70, 70)[3]).toBe(0);
  });

  it('paints pattern tiles scaled by patternScale and anchored to image coordinates', () => {
    const target = document.createElement('canvas');
    target.width = 100;
    target.height = 100;
    const ctx = target.getContext('2d')!;
    ctx.fillStyle = '#0000ff';
    ctx.fillRect(0, 0, 100, 100);

    // 8px tile: left half red, right half green.
    const tile = document.createElement('canvas');
    tile.width = 8;
    tile.height = 8;
    const tileCtx = tile.getContext('2d')!;
    tileCtx.fillStyle = '#ff0000';
    tileCtx.fillRect(0, 0, 4, 8);
    tileCtx.fillStyle = '#00ff00';
    tileCtx.fillRect(4, 0, 4, 8);

    const engine = new BrushEngine();
    engine.init(100, 100);
    engine.saveSnapshot(ctx);
    const options = {
      shape: 'circle' as const,
      size: 40,
      feather: 0,
      paintMode: 'pattern' as const,
      patternImage: tile,
      patternScale: 2,
    };
    // Stroke bbox starts at x=8. With scale 2 and origin anchoring, tile column
    // is floor(x / 2) % 8: x=20 -> red (column 2), x=28 -> green (column 6).
    // Without origin anchoring the tile restarts at bbox x=8 and the colors flip.
    engine.beginStroke({ x: 32, y: 32 }, options);
    engine.applyPaint(ctx, options);

    expect(pixelAt(ctx, 20, 32).slice(0, 3)).toEqual([255, 0, 0]);
    expect(pixelAt(ctx, 28, 32).slice(0, 3)).toEqual([0, 255, 0]);
    expect(pixelAt(ctx, 28, 32)[3]).toBe(255);
  });
});
