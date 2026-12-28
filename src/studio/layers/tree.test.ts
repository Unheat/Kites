import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_LAYER_ID,
  RASTER_LAYER_ID,
  addLayer,
  createDefaultLayerTree,
  createLayerNode,
  findLayer,
  imageLayerId,
  layersTopmostFirst,
  moveLayer,
  normalizeLayerTree,
  removeLayer,
  renameLayer,
  reorderLayer,
  setLayerBlendMode,
  setLayerLocked,
  setLayerOpacity,
  setLayerVisible,
  textLayerId,
} from './tree';
import { applyLayerTreeToScene, reconcileLayerTree, resolveSelectedLayerId, syncLayerTreeFromScene } from './scene';
import type { ImageLayer, TextObject } from '../types';
import type { PageLayerTree } from './types';

function textObject(id: string, overrides: Partial<TextObject> = {}): TextObject {
  return {
    id,
    x: 0,
    y: 0,
    width: 100,
    height: 40,
    text: `Text ${id}`,
    fontSize: 16,
    fontFamily: 'sans-serif',
    color: '#000000',
    ...overrides,
  };
}

function imageLayer(id: string, overrides: Partial<ImageLayer> = {}): ImageLayer {
  return {
    id,
    src: `blob:${id}`,
    x: 10,
    y: 20,
    width: 30,
    height: 40,
    rotation: 0,
    opacity: 1,
    flipH: false,
    flipV: false,
    ...overrides,
  };
}

describe('layer tree helpers', () => {
  it('builds a default tree in bottom-first order: background, raster, images, text', () => {
    const tree = createDefaultLayerTree({
      imageLayers: [imageLayer('sticker-1', { opacity: 0.7, isLocked: true })],
      textObjects: [textObject('t-1', { text: 'Hello there' }), textObject('t-2', { isVisible: false })],
    });

    expect(tree.layers.map((layer) => layer.kind)).toEqual(['background', 'raster', 'image', 'text', 'text']);
    expect(tree.layers[0]).toMatchObject({
      id: BACKGROUND_LAYER_ID,
      kind: 'background',
      name: 'Original Scan',
      visible: true,
      locked: true,
      opacity: 1,
      blendMode: 'normal',
    });
    expect(tree.layers[1]).toMatchObject({
      id: RASTER_LAYER_ID,
      kind: 'raster',
      name: 'Cleaned Background',
      visible: true,
      locked: false,
    });
    expect(tree.layers[2]).toMatchObject({
      id: imageLayerId('sticker-1'),
      kind: 'image',
      refId: 'sticker-1',
      name: 'Sticker 1',
      opacity: 0.7,
      locked: true,
    });
    expect(tree.layers[3]).toMatchObject({
      id: textLayerId('t-1'),
      kind: 'text',
      refId: 't-1',
      name: 'Hello there',
      visible: true,
    });
    expect(tree.layers[4]).toMatchObject({ id: textLayerId('t-2'), refId: 't-2', visible: false });
  });

  it('adds, removes, moves and reorders layers in bottom-first order', () => {
    const base = createDefaultLayerTree();
    const added = addLayer(base, createLayerNode('text', { id: 'layer:text:a', refId: 'a', name: 'A' }));
    const top = addLayer(added, createLayerNode('text', { id: 'layer:text:b', refId: 'b', name: 'B' }));
    expect(top.layers.map((layer) => layer.id)).toEqual([
      BACKGROUND_LAYER_ID,
      RASTER_LAYER_ID,
      'layer:text:a',
      'layer:text:b',
    ]);

    const moved = moveLayer(top, 'layer:text:b', 1);
    expect(moved.layers.map((layer) => layer.id)).toEqual([
      BACKGROUND_LAYER_ID,
      'layer:text:b',
      RASTER_LAYER_ID,
      'layer:text:a',
    ]);

    const reordered = reorderLayer(top, 'layer:text:a', 'layer:text:b');
    expect(reordered.layers.map((layer) => layer.id)).toEqual([
      BACKGROUND_LAYER_ID,
      RASTER_LAYER_ID,
      'layer:text:b',
      'layer:text:a',
    ]);

    const removed = removeLayer(top, 'layer:text:a');
    expect(removed.layers.map((layer) => layer.id)).toEqual([
      BACKGROUND_LAYER_ID,
      RASTER_LAYER_ID,
      'layer:text:b',
    ]);
    expect(findLayer(removed, 'layer:text:a')).toBeUndefined();
    expect(findLayer(removed, 'layer:text:b')?.name).toBe('B');
  });

  it('updates visibility, lock, opacity, blend mode and name without mutating the input', () => {
    const base = createDefaultLayerTree({ textObjects: [textObject('t-1')] });
    const layerId = textLayerId('t-1');

    const hidden = setLayerVisible(base, layerId, false);
    expect(findLayer(hidden, layerId)?.visible).toBe(false);
    expect(findLayer(base, layerId)?.visible).toBe(true);

    const locked = setLayerLocked(hidden, layerId, true);
    expect(findLayer(locked, layerId)?.locked).toBe(true);

    const faded = setLayerOpacity(locked, layerId, 0.35);
    expect(findLayer(faded, layerId)?.opacity).toBe(0.35);
    expect(findLayer(setLayerOpacity(faded, layerId, 2), layerId)?.opacity).toBe(1);
    expect(findLayer(setLayerOpacity(faded, layerId, -1), layerId)?.opacity).toBe(0);
    expect(findLayer(setLayerOpacity(faded, layerId, Number.NaN), layerId)?.opacity).toBe(1);

    const blended = setLayerBlendMode(faded, layerId, 'multiply');
    expect(findLayer(blended, layerId)?.blendMode).toBe('multiply');

    const renamed = renameLayer(blended, layerId, '  Shout  ');
    expect(findLayer(renamed, layerId)?.name).toBe('Shout');
    expect(findLayer(renameLayer(renamed, layerId, '   '), layerId)?.name).toBe('Text');
  });

  it('lists layers topmost-first', () => {
    const tree = createDefaultLayerTree({ textObjects: [textObject('t-1')] });
    expect(layersTopmostFirst(tree).map((layer) => layer.kind)).toEqual(['text', 'raster', 'background']);
  });

  it('normalizes persisted trees: clamps opacity, drops invalid kinds and duplicate ids, ensures base layers', () => {
    const raw = {
      version: 1,
      layers: [
        { id: 'dup', kind: 'text', name: 'First', visible: true, locked: false, opacity: 5, blendMode: 'bogus' },
        { id: 'dup', kind: 'text', name: 'Second', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
        { id: 'bad', kind: 'mask', name: 'Nope', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
        { id: 'img', kind: 'image', name: '', visible: false, locked: true, opacity: -3, blendMode: 'screen', refId: 's1', image: { x: 1, y: 2, width: 3, height: 4, rotation: 0, flipH: false, flipV: true } },
      ],
    } as unknown as PageLayerTree;

    const normalized = normalizeLayerTree(raw);
    expect(normalized.layers.map((layer) => layer.id)).toEqual([
      BACKGROUND_LAYER_ID,
      RASTER_LAYER_ID,
      'dup',
      'img',
    ]);
    expect(normalized.layers[2]).toMatchObject({ name: 'First', opacity: 1, blendMode: 'normal' });
    expect(normalized.layers[3]).toMatchObject({ name: 'Sticker', opacity: 0, blendMode: 'screen', visible: false, locked: true });
    expect(normalized.layers[3].image).toEqual({ x: 1, y: 2, width: 3, height: 4, rotation: 0, flipH: false, flipV: true });
  });

  it('reconciles the tree with the live scene: drops stale nodes, appends new ones, syncs image geometry', () => {
    const blob = new Blob(['sticker'], { type: 'image/png' });
    const tree: PageLayerTree = {
      version: 1,
      layers: [
        createLayerNode('background', { id: BACKGROUND_LAYER_ID }),
        createLayerNode('raster', { id: RASTER_LAYER_ID }),
        createLayerNode('text', { id: textLayerId('gone'), refId: 'gone', name: 'Gone' }),
        createLayerNode('image', {
          id: imageLayerId('s1'),
          refId: 's1',
          name: 'Renamed Sticker',
          visible: false,
          locked: true,
          opacity: 0.4,
          image: { blob, x: 0, y: 0, width: 10, height: 10, rotation: 0, flipH: false, flipV: false },
        }),
        createLayerNode('text', { id: textLayerId('t-1'), refId: 't-1', name: 'Custom Name', opacity: 0.8 }),
      ],
    };
    const scene = {
      textObjects: [textObject('t-1'), textObject('t-new', { text: 'Fresh text' })],
      imageLayers: [imageLayer('s1', { x: 50, y: 60, width: 70, height: 80, rotation: 15, flipH: true })],
    };

    const reconciled = reconcileLayerTree(tree, scene);
    expect(reconciled.layers.map((layer) => layer.id)).toEqual([
      BACKGROUND_LAYER_ID,
      RASTER_LAYER_ID,
      imageLayerId('s1'),
      textLayerId('t-1'),
      textLayerId('t-new'),
    ]);
    const imageNode = findLayer(reconciled, imageLayerId('s1'))!;
    expect(imageNode).toMatchObject({ name: 'Renamed Sticker', visible: false, locked: true, opacity: 0.4 });
    expect(imageNode.image).toEqual({
      blob,
      x: 50,
      y: 60,
      width: 70,
      height: 80,
      rotation: 15,
      flipH: true,
      flipV: false,
    });
    expect(findLayer(reconciled, textLayerId('t-1'))).toMatchObject({ name: 'Custom Name', opacity: 0.8 });
    expect(findLayer(reconciled, textLayerId('t-new'))).toMatchObject({ name: 'Fresh text', visible: true });
  });

  it('applies tree properties and order back to runtime scene objects', () => {
    const tree: PageLayerTree = {
      version: 1,
      layers: [
        createLayerNode('background', { id: BACKGROUND_LAYER_ID }),
        createLayerNode('raster', { id: RASTER_LAYER_ID }),
        createLayerNode('text', { id: textLayerId('t-2'), refId: 't-2', visible: false, locked: true, opacity: 0.25 }),
        createLayerNode('text', { id: textLayerId('t-1'), refId: 't-1', visible: true, locked: false, opacity: 0.9 }),
        createLayerNode('image', { id: imageLayerId('s1'), refId: 's1', visible: false, locked: true, opacity: 0.5 }),
      ],
    };
    const scene = {
      textObjects: [textObject('t-1'), textObject('t-2')],
      imageLayers: [imageLayer('s1')],
    };

    const applied = applyLayerTreeToScene(tree, scene);
    expect(applied.textObjects.map((obj) => obj.id)).toEqual(['t-2', 't-1']);
    expect(applied.textObjects[0]).toMatchObject({ isVisible: false, isLocked: true, opacity: 0.25 });
    expect(applied.textObjects[1]).toMatchObject({ isVisible: true, isLocked: false, opacity: 0.9 });
    expect(applied.imageLayers[0]).toMatchObject({ isVisible: false, isLocked: true, opacity: 0.5 });
  });

  it('syncs tree properties from restored runtime objects before applying', () => {
    const tree: PageLayerTree = {
      version: 1,
      layers: [
        createLayerNode('background', { id: BACKGROUND_LAYER_ID }),
        createLayerNode('raster', { id: RASTER_LAYER_ID }),
        createLayerNode('text', { id: textLayerId('t-1'), refId: 't-1', visible: false, locked: true, opacity: 0.4 }),
        createLayerNode('image', { id: imageLayerId('s1'), refId: 's1', visible: false, locked: true, opacity: 0.5 }),
      ],
    };
    const restored = {
      textObjects: [textObject('t-1', { isVisible: true, isLocked: false, opacity: 1 })],
      imageLayers: [imageLayer('s1', { isVisible: true, isLocked: false, opacity: 1 })],
    };

    const synced = syncLayerTreeFromScene(tree, restored);
    expect(findLayer(synced, textLayerId('t-1'))).toMatchObject({ visible: true, locked: false, opacity: 1 });
    expect(findLayer(synced, imageLayerId('s1'))).toMatchObject({ visible: true, locked: false, opacity: 1 });

    const applied = applyLayerTreeToScene(synced, restored);
    expect(applied.textObjects[0]).toMatchObject({ isVisible: true, isLocked: false, opacity: 1 });
    expect(applied.imageLayers[0]).toMatchObject({ isVisible: true, isLocked: false, opacity: 1 });
  });

  it('resolves the selected layer from canvas text/image selection', () => {
    const tree = createDefaultLayerTree({
      textObjects: [textObject('t-1')],
      imageLayers: [imageLayer('s1')],
    });
    expect(resolveSelectedLayerId(tree, { selectedTextId: 't-1', selectedImageLayerId: null })).toBe(textLayerId('t-1'));
    expect(resolveSelectedLayerId(tree, { selectedTextId: null, selectedImageLayerId: 's1' })).toBe(imageLayerId('s1'));
    expect(resolveSelectedLayerId(tree, { selectedTextId: 'missing', selectedImageLayerId: null })).toBeNull();
    expect(resolveSelectedLayerId(tree, { selectedTextId: null, selectedImageLayerId: null })).toBeNull();
  });
});
