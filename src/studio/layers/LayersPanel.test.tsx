import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LayersPanel } from './LayersPanel';
import { studioStore } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import { BACKGROUND_LAYER_ID, RASTER_LAYER_ID, createDefaultLayerTree, findLayer, imageLayerId, textLayerId } from './tree';
import type { ImageLayer, TextObject } from '../types';

let container: HTMLDivElement;
let root: Root;

function textObject(id: string, overrides: Partial<TextObject> = {}): TextObject {
  return {
    id,
    x: 10,
    y: 20,
    width: 100,
    height: 40,
    text: `Text ${id}`,
    fontSize: 16,
    fontFamily: 'sans-serif',
    color: '#000000',
    ...overrides,
  };
}

function sticker(id: string): ImageLayer {
  return {
    id,
    src: `blob:${id}`,
    blob: new Blob(['sticker'], { type: 'image/png' }),
    x: 5,
    y: 6,
    width: 30,
    height: 40,
    rotation: 0,
    opacity: 1,
    flipH: false,
    flipV: false,
  };
}

function seedStore(): { textObjects: TextObject[]; imageLayers: ImageLayer[] } {
  const textObjects = [textObject('t-1', { text: 'Lower text' }), textObject('t-2', { text: 'Upper text' })];
  const imageLayers = [sticker('s-1')];
  const layerTree = createDefaultLayerTree({ textObjects, imageLayers });
  studioStore.setState({
    layerTree,
    textObjects,
    imageLayers,
    selectedLayerId: null,
    selectedTextId: null,
    selectedImageLayerId: null,
    editingTextId: null,
  });
  return { textObjects, imageLayers };
}

function row(layerId: string): HTMLElement {
  const element = container.querySelector(`[data-layer-id="${layerId}"]`);
  if (!element) throw new Error(`Missing layer row ${layerId}`);
  return element as HTMLElement;
}

function buttonByLabel(label: string): HTMLButtonElement {
  const element = container.querySelector(`button[aria-label="${label}"]`);
  if (!element) throw new Error(`Missing button ${label}`);
  return element as HTMLButtonElement;
}

function setInputValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  studioUndoStack.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('LayersPanel', () => {
  it('lists layers topmost-first and selects a layer on click', () => {
    seedStore();
    act(() => root.render(<LayersPanel />));

    const rows = Array.from(container.querySelectorAll('[data-layer-id]')).map((element) =>
      element.getAttribute('data-layer-id')
    );
    expect(rows).toEqual([
      textLayerId('t-2'),
      textLayerId('t-1'),
      imageLayerId('s-1'),
      RASTER_LAYER_ID,
      BACKGROUND_LAYER_ID,
    ]);

    act(() => row(textLayerId('t-2')).click());
    expect(studioStore.getState().selectedLayerId).toBe(textLayerId('t-2'));
    expect(studioStore.getState().selectedTextId).toBe('t-2');
    expect(studioStore.getState().selectedImageLayerId).toBeNull();

    act(() => row(imageLayerId('s-1')).click());
    expect(studioStore.getState().selectedLayerId).toBe(imageLayerId('s-1'));
    expect(studioStore.getState().selectedImageLayerId).toBe('s-1');
    expect(studioStore.getState().selectedTextId).toBeNull();

    act(() => row(BACKGROUND_LAYER_ID).click());
    expect(studioStore.getState().selectedLayerId).toBe(BACKGROUND_LAYER_ID);
    expect(studioStore.getState().selectedTextId).toBeNull();
    expect(studioStore.getState().selectedImageLayerId).toBeNull();
  });

  it('toggles visibility and lock on both the tree and runtime objects', () => {
    seedStore();
    act(() => root.render(<LayersPanel />));

    act(() => buttonByLabel('Hide Lower text').click());
    expect(findLayer(studioStore.getState().layerTree, textLayerId('t-1'))?.visible).toBe(false);
    expect(studioStore.getState().textObjects.find((obj) => obj.id === 't-1')?.isVisible).toBe(false);

    act(() => buttonByLabel('Show Lower text').click());
    expect(findLayer(studioStore.getState().layerTree, textLayerId('t-1'))?.visible).toBe(true);
    expect(studioStore.getState().textObjects.find((obj) => obj.id === 't-1')?.isVisible).toBe(true);

    act(() => buttonByLabel('Lock Sticker 1').click());
    expect(findLayer(studioStore.getState().layerTree, imageLayerId('s-1'))?.locked).toBe(true);
    expect(studioStore.getState().imageLayers[0].isLocked).toBe(true);

    act(() => buttonByLabel('Unlock Sticker 1').click());
    expect(findLayer(studioStore.getState().layerTree, imageLayerId('s-1'))?.locked).toBe(false);
    expect(studioStore.getState().imageLayers[0].isLocked).toBe(false);
  });

  it('updates opacity from the selected layer slider', () => {
    seedStore();
    act(() => root.render(<LayersPanel />));
    act(() => row(textLayerId('t-1')).click());

    const slider = container.querySelector('input[aria-label="Layer opacity"]') as HTMLInputElement;
    expect(slider).not.toBeNull();
    act(() => setInputValue(slider, '0.4'));

    expect(findLayer(studioStore.getState().layerTree, textLayerId('t-1'))?.opacity).toBe(0.4);
    expect(studioStore.getState().textObjects.find((obj) => obj.id === 't-1')?.opacity).toBe(0.4);
  });

  it('renames a layer by double-clicking its name', () => {
    seedStore();
    act(() => root.render(<LayersPanel />));

    const nameSpan = row(textLayerId('t-1')).querySelector('[data-layer-name]') as HTMLElement;
    act(() => {
      nameSpan.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    const input = container.querySelector('input[aria-label="Layer name"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    act(() => setInputValue(input, 'Renamed bubble'));
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(findLayer(studioStore.getState().layerTree, textLayerId('t-1'))?.name).toBe('Renamed bubble');
  });

  it('deletes text and image layers from the scene and tree', () => {
    seedStore();
    act(() => root.render(<LayersPanel />));

    act(() => buttonByLabel('Delete Lower text').click());
    expect(studioStore.getState().textObjects.map((obj) => obj.id)).toEqual(['t-2']);
    expect(findLayer(studioStore.getState().layerTree, textLayerId('t-1'))).toBeUndefined();

    act(() => buttonByLabel('Delete Sticker 1').click());
    expect(studioStore.getState().imageLayers).toEqual([]);
    expect(findLayer(studioStore.getState().layerTree, imageLayerId('s-1'))).toBeUndefined();

    // Base layers are not deletable.
    expect(container.querySelector(`button[aria-label="Delete Original Scan"]`)).toBeNull();
    expect(container.querySelector(`button[aria-label="Delete Cleaned Background"]`)).toBeNull();
  });

  it('blocks delete, rename, opacity and reorder on locked layers', () => {
    seedStore();
    act(() => root.render(<LayersPanel />));
    act(() => buttonByLabel('Lock Lower text').click());
    expect(findLayer(studioStore.getState().layerTree, textLayerId('t-1'))?.locked).toBe(true);

    expect(buttonByLabel('Delete Lower text').disabled).toBe(true);
    expect(buttonByLabel('Rename Lower text').disabled).toBe(true);

    const nameSpan = row(textLayerId('t-1')).querySelector('[data-layer-name]') as HTMLElement;
    act(() => {
      nameSpan.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(container.querySelector('input[aria-label="Layer name"]')).toBeNull();

    act(() => row(textLayerId('t-1')).click());
    const slider = container.querySelector('input[aria-label="Layer opacity"]') as HTMLInputElement;
    expect(slider.disabled).toBe(true);
    act(() => setInputValue(slider, '0.2'));
    expect(findLayer(studioStore.getState().layerTree, textLayerId('t-1'))?.opacity).toBe(1);

    const dataTransfer = {
      data: {} as Record<string, string>,
      effectAllowed: 'move',
      setData(type: string, value: string) {
        this.data[type] = value;
      },
      getData(type: string) {
        return this.data[type] ?? '';
      },
    };
    const dragStart = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(dragStart, 'dataTransfer', { value: dataTransfer });
    act(() => {
      row(textLayerId('t-1')).dispatchEvent(dragStart);
    });
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer });
    act(() => {
      row(RASTER_LAYER_ID).dispatchEvent(drop);
    });

    expect(studioStore.getState().layerTree.layers.map((layer) => layer.id)).toEqual([
      BACKGROUND_LAYER_ID,
      RASTER_LAYER_ID,
      imageLayerId('s-1'),
      textLayerId('t-1'),
      textLayerId('t-2'),
    ]);
  });

  it('reorders layers by dragging a row onto another row', () => {
    seedStore();
    act(() => root.render(<LayersPanel />));

    const dataTransfer = {
      data: {} as Record<string, string>,
      effectAllowed: 'move',
      setData(type: string, value: string) {
        this.data[type] = value;
      },
      getData(type: string) {
        return this.data[type] ?? '';
      },
    };
    const dragStart = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(dragStart, 'dataTransfer', { value: dataTransfer });
    act(() => {
      row(textLayerId('t-2')).dispatchEvent(dragStart);
    });

    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer });
    act(() => {
      row(RASTER_LAYER_ID).dispatchEvent(drop);
    });

    expect(studioStore.getState().layerTree.layers.map((layer) => layer.id)).toEqual([
      BACKGROUND_LAYER_ID,
      textLayerId('t-2'),
      RASTER_LAYER_ID,
      imageLayerId('s-1'),
      textLayerId('t-1'),
    ]);
  });

  it('renders the collapse button only when the hosting panel provides onCollapse', () => {
    seedStore();
    act(() => root.render(<LayersPanel />));
    expect(container.querySelector('button[aria-label="Collapse layers panel"]')).toBeNull();

    const onCollapse = vi.fn();
    act(() => root.render(<LayersPanel onCollapse={onCollapse} />));
    act(() => buttonByLabel('Collapse layers panel').click());
    expect(onCollapse).toHaveBeenCalledTimes(1);
  });
});
