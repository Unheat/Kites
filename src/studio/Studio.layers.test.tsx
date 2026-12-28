import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Studio } from './Studio';
import { studioStore } from './state/studioStore';
import { studioUndoStack } from './state/undoStack';
import { BACKGROUND_LAYER_ID, createDefaultLayerTree, findLayer, imageLayerId, setLayerOpacity, textLayerId } from './layers/tree';
import type { ImageLayer, TextObject } from './types';

vi.mock('./canvas/StudioCanvas', () => ({ StudioCanvas: () => null }));
vi.mock('./tools/TypographySettings', () => ({ TypographySettings: () => null }));
vi.mock('./canvas/studioTypeset', () => ({
  prepareInitialTextObject: (object: TextObject) => object,
}));

let root: Root;
let container: HTMLDivElement;

function textObject(id: string, text: string): TextObject {
  return {
    id,
    x: 10,
    y: 20,
    width: 100,
    height: 40,
    text,
    fontSize: 16,
    fontFamily: 'sans-serif',
    color: '#000000',
  };
}

function row(layerId: string): HTMLElement {
  const element = container.querySelector(`[data-layer-id="${layerId}"]`);
  if (!element) throw new Error(`Missing layer row ${layerId}`);
  return element as HTMLElement;
}

function setInputValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === text
  );
  if (!button) throw new Error(`Missing button ${text}`);
  return button as HTMLButtonElement;
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  studioUndoStack.clear();
  studioStore.setState({
    textObjects: [],
    imageLayers: [],
    layerTree: createDefaultLayerTree(),
    selectedLayerId: null,
    selectedTextId: null,
    selectedImageLayerId: null,
    editingTextId: null,
    activeTool: 'text',
    activeModal: null,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe('Studio layer integration', () => {
  it('loads the page layer tree and keeps canvas and panel selection in sync', () => {
    const textObjects = [textObject('t-1', 'First'), textObject('t-2', 'Second')];
    const tree = createDefaultLayerTree({ textObjects });
    act(() => {
      root.render(
        <Studio originalImage={null} cleanedImage={null} initialTextObjects={textObjects} initialLayerTree={tree} />
      );
    });

    expect(studioStore.getState().layerTree.layers.map((layer) => layer.id)).toEqual([
      BACKGROUND_LAYER_ID,
      'layer:raster',
      textLayerId('t-1'),
      textLayerId('t-2'),
    ]);

    act(() => studioStore.setState({ selectedTextId: 't-1' }));
    expect(studioStore.getState().selectedLayerId).toBe(textLayerId('t-1'));

    act(() => row(textLayerId('t-2')).click());
    expect(studioStore.getState().selectedTextId).toBe('t-2');
    expect(studioStore.getState().selectedLayerId).toBe(textLayerId('t-2'));

    act(() => studioStore.setState({ selectedTextId: null }));
    expect(studioStore.getState().selectedLayerId).toBeNull();
  });

  it('hydrates persisted sticker layers from the initial layer tree on load', () => {
    const textObjects = [textObject('t-1', 'Loaded')];
    const blob = new Blob(['sticker-bytes'], { type: 'image/png' });
    const sticker: ImageLayer = {
      id: 'sticker-1',
      name: 'Star',
      src: 'blob:sticker-1',
      blob,
      x: 4,
      y: 5,
      width: 6,
      height: 7,
      rotation: 0,
      opacity: 0.9,
      flipH: false,
      flipV: false,
    };
    const tree = createDefaultLayerTree({ textObjects, imageLayers: [sticker] });
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:hydrated-sticker');

    act(() => {
      root.render(
        <Studio originalImage={null} cleanedImage={null} initialTextObjects={textObjects} initialLayerTree={tree} />
      );
    });

    const state = studioStore.getState();
    expect(state.layerTree.layers.map((layer) => layer.id)).toEqual([
      BACKGROUND_LAYER_ID,
      'layer:raster',
      imageLayerId('sticker-1'),
      textLayerId('t-1'),
    ]);
    expect(state.imageLayers).toHaveLength(1);
    expect(state.imageLayers[0]).toMatchObject({
      id: 'sticker-1',
      name: 'Star',
      src: 'blob:hydrated-sticker',
      x: 4,
      y: 5,
      width: 6,
      height: 7,
      opacity: 0.9,
    });
    expect(state.imageLayers[0].blob).toBe(blob);
    createUrlSpy.mockRestore();
  });

  it('resets the layer tree and stickers when switching pages', () => {
    const pageA = [textObject('a-1', 'Page A')];
    const pageB = [textObject('b-1', 'Page B')];
    const treeA = createDefaultLayerTree({ textObjects: pageA });
    const treeB = createDefaultLayerTree({ textObjects: pageB });

    act(() => {
      root.render(
        <Studio originalImage={null} cleanedImage={null} initialTextObjects={pageA} initialLayerTree={treeA} />
      );
    });
    const sticker: ImageLayer = {
      id: 'sticker-a',
      src: 'blob:sticker-a',
      x: 1,
      y: 2,
      width: 3,
      height: 4,
      rotation: 0,
      opacity: 1,
      flipH: false,
      flipV: false,
    };
    act(() => studioStore.setState({ imageLayers: [sticker] }));
    expect(studioStore.getState().imageLayers).toHaveLength(1);

    act(() => {
      root.render(
        <Studio originalImage={null} cleanedImage={null} initialTextObjects={pageB} initialLayerTree={treeB} />
      );
    });

    expect(studioStore.getState().layerTree.layers.map((layer) => layer.refId ?? layer.kind)).toEqual([
      'background',
      'raster',
      'b-1',
    ]);
    expect(studioStore.getState().textObjects.map((obj) => obj.id)).toEqual(['b-1']);
    expect(studioStore.getState().imageLayers).toEqual([]);
  });

  it('restores sticker opacity when undoing an ImageLayerSettings change', () => {
    const sticker: ImageLayer = {
      id: 'sticker-1',
      name: 'Star',
      src: 'blob:sticker-1',
      x: 4,
      y: 5,
      width: 6,
      height: 7,
      rotation: 0,
      opacity: 1,
      flipH: false,
      flipV: false,
    };
    const tree = createDefaultLayerTree({ textObjects: [], imageLayers: [sticker] });
    act(() => {
      root.render(
        <Studio originalImage={null} cleanedImage={null} initialTextObjects={[]} initialLayerTree={tree} />
      );
    });
    act(() =>
      studioStore.setState({
        activeTool: 'image',
        selectedImageLayerId: 'sticker-1',
        selectedLayerId: imageLayerId('sticker-1'),
      })
    );

    const opacityInput = container.querySelector('input[aria-label="Sticker opacity"]') as HTMLInputElement;
    expect(opacityInput).not.toBeNull();
    act(() => setInputValue(opacityInput, '0.5'));
    expect(studioStore.getState().imageLayers[0].opacity).toBe(0.5);
    expect(findLayer(studioStore.getState().layerTree, imageLayerId('sticker-1'))?.opacity).toBe(0.5);

    act(() => buttonByText('Undo').click());
    expect(studioStore.getState().imageLayers[0].opacity).toBe(1);
    expect(findLayer(studioStore.getState().layerTree, imageLayerId('sticker-1'))?.opacity).toBe(1);
  });

  it('restores text opacity when undoing a paste-style snapshot', () => {
    const before = [{ ...textObject('t-1', 'Styled'), opacity: 1 }];
    const after = [{ ...before[0], opacity: 0.4 }];
    const tree = createDefaultLayerTree({ textObjects: before });
    act(() => {
      root.render(
        <Studio originalImage={null} cleanedImage={null} initialTextObjects={before} initialLayerTree={tree} />
      );
    });
    act(() => {
      studioStore.setState({
        textObjects: after,
        layerTree: setLayerOpacity(studioStore.getState().layerTree, textLayerId('t-1'), 0.4),
      });
      studioUndoStack.push({
        id: 'paste-style-test',
        timestamp: Date.now(),
        description: 'Paste Typography Style',
        textObjects: { before, after },
      });
    });

    act(() => buttonByText('Undo').click());
    expect(studioStore.getState().textObjects[0].opacity).toBe(1);
    expect(findLayer(studioStore.getState().layerTree, textLayerId('t-1'))?.opacity).toBe(1);
  });

  it('saves the reconciled layer tree including stickers through onSave', async () => {
    const onSave = vi.fn(async () => {});
    const textObjects = [textObject('t-1', 'Saved text')];
    const tree = createDefaultLayerTree({ textObjects });
    const renamed = {
      ...tree,
      layers: tree.layers.map((layer) =>
        layer.id === textLayerId('t-1') ? { ...layer, name: 'Custom bubble' } : layer
      ),
    };
    const blob = new Blob(['sticker-bytes'], { type: 'image/png' });
    const sticker: ImageLayer = {
      id: 'sticker-1',
      name: 'Star',
      src: 'blob:sticker-1',
      blob,
      x: 4,
      y: 5,
      width: 6,
      height: 7,
      rotation: 0,
      opacity: 0.9,
      flipH: false,
      flipV: false,
    };

    act(() => {
      root.render(
        <Studio
          originalImage={null}
          cleanedImage={null}
          initialTextObjects={textObjects}
          initialLayerTree={renamed}
          onSave={onSave}
        />
      );
    });
    act(() => studioStore.setState({ imageLayers: [sticker] }));

    const toBlobSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((callback: BlobCallback) => callback(new Blob(['clean'], { type: 'image/png' })));

    const saveButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Save to DB')
    );
    expect(saveButton).toBeDefined();
    await act(async () => {
      saveButton!.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(toBlobSpy).toHaveBeenCalled();
    expect(onSave).toHaveBeenCalledTimes(1);
    const [, savedObjects, savedTree] = onSave.mock.calls[0] as unknown as [
      Blob,
      TextObject[],
      typeof tree
    ];
    expect(savedObjects.map((obj) => obj.id)).toEqual(['t-1']);
    expect(findLayer(savedTree, textLayerId('t-1'))?.name).toBe('Custom bubble');
    const imageNode = findLayer(savedTree, imageLayerId('sticker-1'));
    expect(imageNode).toMatchObject({ kind: 'image', refId: 'sticker-1', name: 'Star', opacity: 0.9 });
    expect(imageNode?.image?.blob).toBe(blob);
  });
});
