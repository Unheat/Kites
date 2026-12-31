import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, deleteJobs, type ImageRecord, type TextBlock } from '../../db';
import { restoreTextObject } from '../state/persistedTextObjects';
import type { ImageLayer, TextObject } from '../types';
import {
  decodeImageLayerBitmaps,
  deletePageLayerTree,
  hydrateImageLayersFromTree,
  imageLayersFromTree,
  loadOrMigratePageLayerTree,
  loadPageLayerTree,
  savePageLayerTree,
  savePageRecords,
  textObjectToTextBlock,
  withHydratedImageLayers,
} from './persistence';
import { migratePageToLayerTree } from './migrate';
import { reconcileLayerTree } from './scene';
import {
  BACKGROUND_LAYER_ID,
  RASTER_LAYER_ID,
  createDefaultLayerTree,
  findLayer,
  imageLayerId,
  moveLayer,
  renameLayer,
  setLayerLocked,
  setLayerOpacity,
  setLayerVisible,
  textLayerId,
} from './tree';
import type { PageLayerTree } from './types';

async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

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

function treeWithSticker(stickerId: string, blob: Blob, textId: string): PageLayerTree {
  return {
    version: 1,
    layers: [
      { id: BACKGROUND_LAYER_ID, kind: 'background', name: 'Original Scan', visible: true, locked: true, opacity: 1, blendMode: 'normal' },
      { id: RASTER_LAYER_ID, kind: 'raster', name: 'Cleaned Background', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
      {
        id: imageLayerId(stickerId),
        kind: 'image',
        name: 'Sticker Layer',
        refId: stickerId,
        visible: true,
        locked: false,
        opacity: 0.75,
        blendMode: 'normal',
        image: { blob, x: 5, y: 6, width: 30, height: 40, rotation: 0, flipH: false, flipV: false },
      },
      { id: textLayerId(textId), kind: 'text', name: 'Hello', refId: textId, visible: true, locked: false, opacity: 1, blendMode: 'normal' },
    ],
  };
}

function stickerLayer(id = 'sticker-1'): ImageLayer {
  return {
    id,
    name: 'Star',
    src: `blob:${id}`,
    blob: new NodeBlob(['sticker'], { type: 'image/png' }) as unknown as Blob,
    x: 4,
    y: 5,
    width: 6,
    height: 7,
    rotation: 0,
    opacity: 0.9,
    flipH: false,
    flipV: false,
  };
}

async function addPage(jobId: number, imageId?: number): Promise<ImageRecord> {
  const rawBlob = new Blob(['raw'], { type: 'image/png' });
  const cleanBlob = new Blob(['clean'], { type: 'image/png' });
  const id = imageId ?? await db.images.add({ jobId, rawImageBlob: rawBlob, translatedImageBlob: cleanBlob });
  if (imageId !== undefined) {
    await db.images.put({ id: imageId, jobId, rawImageBlob: rawBlob, translatedImageBlob: cleanBlob });
  }
  return (await db.images.get(id))!;
}

beforeEach(async () => {
  await clearDatabase();
});

afterEach(async () => {
  await clearDatabase();
});

describe('page layer persistence', () => {
  it('saves and reloads a page layer tree with stickers across a reload', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: 1, status: 'completed' }))!;
    const image = await addPage(jobId);
    const blob = new NodeBlob(['sticker-png'], { type: 'image/png' }) as unknown as Blob;
    const tree = treeWithSticker('sticker-1', blob, 't-1');

    await savePageRecords(image.id!, new Blob(['clean-v2'], { type: 'image/png' }), [textObject('t-1', { text: 'Hello' })], tree);

    // Simulate a reload: read the tree back from Dexie and hydrate stickers from persisted bytes.
    const loaded = await loadOrMigratePageLayerTree(image, await db.textBlocks.where({ imageId: image.id }).toArray());
    expect(loaded.layers.map((layer) => layer.kind)).toEqual(['background', 'raster', 'image', 'text']);
    expect(loaded.layers[2]).toMatchObject({ refId: 'sticker-1', name: 'Sticker Layer', opacity: 0.75 });

    const hydrated = await hydrateImageLayersFromTree(loaded, {
      createObjectUrl: (value) => `blob:hydrated-${value.size}`,
      loadImage: async () => ({ width: 30, height: 40 } as HTMLImageElement),
    });
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]).toMatchObject({
      id: 'sticker-1',
      name: 'Sticker Layer',
      src: `blob:hydrated-${blob.size}`,
      x: 5,
      y: 6,
      width: 30,
      height: 40,
      opacity: 0.75,
      isVisible: true,
    });
    expect(hydrated[0].blob?.size).toBe(11);
    expect(hydrated[0].imageBitmap).toMatchObject({ width: 30, height: 40 });
  });

  it('round-trips every editable typography, background, casing and warp style through save and restore', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: 1, status: 'completed' }))!;
    const image = await addPage(jobId);
    const charStyles = [
      { bold: true, color: '#123456' },
      null,
      { italic: true, fontSize: 20, strokeWidth: 3 },
    ];
    const quadPoints = [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
      { x: 5, y: 6 },
      { x: 7, y: 8 },
    ] as TextObject['quadPoints'];
    const styled = textObject('styled-1', {
      text: 'Styled text',
      lines: ['Styled text'],
      color2: '#ff0000',
      isGradient: true,
      gradientAngle: 45,
      strokeColor2: '#00ff00',
      isStrokeGradient: true,
      strokeWidth: 0,
      strokeBlur: 3,
      shadowDistance: 8,
      shadowAngle: 30,
      shadowBlur: 5,
      shadowColor: '#112233',
      uppercase: true,
      lowercase: false,
      letterSpacing: 2,
      backgroundFill: '#ffffff',
      backgroundPadding: 6,
      backgroundBorderRadius: 4,
      charStyles,
      isVertical: true,
      warpPreset: 'arch',
      warpBend: 0.7,
      quadPoints,
    });

    await savePageRecords(
      image.id!,
      new Blob(['clean-v2'], { type: 'image/png' }),
      [styled],
      createDefaultLayerTree({ textObjects: [styled] })
    );

    const blocks = await db.textBlocks.where({ imageId: image.id }).toArray();
    expect(blocks).toHaveLength(1);
    const [restored] = blocks.map((block) => restoreTextObject(block));
    expect(restored).toMatchObject({
      id: 'styled-1',
      color2: '#ff0000',
      isGradient: true,
      gradientAngle: 45,
      strokeColor2: '#00ff00',
      isStrokeGradient: true,
      strokeWidth: 0,
      strokeBlur: 3,
      shadowDistance: 8,
      shadowAngle: 30,
      shadowBlur: 5,
      shadowColor: '#112233',
      uppercase: true,
      lowercase: false,
      letterSpacing: 2,
      backgroundFill: '#ffffff',
      backgroundPadding: 6,
      backgroundBorderRadius: 4,
      charStyles,
      isVertical: true,
      warpPreset: 'arch',
      warpBend: 0.7,
      quadPoints,
    });
  });

  it('keeps text layer customizations across save and reload', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: 1, status: 'completed' }))!;
    const image = await addPage(jobId);
    await db.textBlocks.bulkAdd([
      {
        imageId: image.id!,
        originalText: 'a',
        translatedText: 'First line',
        lines: ['First line'],
        posX: 1,
        posY: 2,
        width: 30,
        height: 40,
        fontSize: 14,
        fontFamily: 'Arial',
        color: '#000',
      },
      {
        imageId: image.id!,
        originalText: 'b',
        translatedText: 'Second line',
        lines: ['Second line'],
        posX: 50,
        posY: 60,
        width: 30,
        height: 40,
        fontSize: 14,
        fontFamily: 'Arial',
        color: '#000',
      },
    ]);
    const stored = await db.textBlocks.where({ imageId: image.id }).toArray();
    const textObjects = stored.map((block) => restoreTextObject(block));
    expect(textObjects.map((obj) => obj.id)).toEqual(stored.map((block) => String(block.id)));

    const sticker = stickerLayer();
    const firstTextLayerId = textLayerId(textObjects[0].id);
    let tree = createDefaultLayerTree({ textObjects, imageLayers: [sticker] });
    tree = moveLayer(tree, firstTextLayerId, 2);
    tree = renameLayer(tree, firstTextLayerId, 'Custom Name');
    tree = setLayerOpacity(tree, firstTextLayerId, 0.5);
    tree = setLayerVisible(tree, firstTextLayerId, false);
    tree = setLayerLocked(tree, firstTextLayerId, true);

    await savePageRecords(image.id!, new Blob(['clean-v2'], { type: 'image/png' }), textObjects, tree);

    const reloadedBlocks = await db.textBlocks.where({ imageId: image.id }).toArray();
    const reloadedObjects = reloadedBlocks.map((block) => restoreTextObject(block));
    expect(reloadedObjects.map((obj) => obj.id)).toEqual(textObjects.map((obj) => obj.id));

    const loadedTree = await loadOrMigratePageLayerTree(image, reloadedBlocks);
    const reconciled = reconcileLayerTree(loadedTree, { textObjects: reloadedObjects, imageLayers: [sticker] });
    expect(reconciled.layers.map((layer) => layer.id)).toEqual(tree.layers.map((layer) => layer.id));
    expect(findLayer(reconciled, firstTextLayerId)).toMatchObject({
      name: 'Custom Name',
      opacity: 0.5,
      visible: false,
      locked: true,
    });
  });

  it('keeps text layer customizations for non-numeric Studio ids across save and reload', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: 1, status: 'completed' }))!;
    const image = await addPage(jobId);
    const textObjects = [
      textObject('bubble-1700000000001', { text: 'Added box', lines: ['Added box'] }),
      textObject('ocr-1700000000000-0', { text: 'Retranslated', lines: ['Retranslated'] }),
    ];
    const sticker = stickerLayer();
    const firstTextLayerId = textLayerId(textObjects[0].id);
    let tree = createDefaultLayerTree({ textObjects, imageLayers: [sticker] });
    tree = moveLayer(tree, firstTextLayerId, 2);
    tree = renameLayer(tree, firstTextLayerId, 'Added box layer');
    tree = setLayerOpacity(tree, firstTextLayerId, 0.4);

    await savePageRecords(image.id!, new Blob(['clean-v2'], { type: 'image/png' }), textObjects, tree);

    const reloadedBlocks = await db.textBlocks.where({ imageId: image.id }).toArray();
    const reloadedObjects = reloadedBlocks.map((block) => restoreTextObject(block));
    expect(reloadedObjects.map((obj) => obj.id)).toEqual(['bubble-1700000000001', 'ocr-1700000000000-0']);

    const loadedTree = await loadOrMigratePageLayerTree(image, reloadedBlocks);
    const reconciled = reconcileLayerTree(loadedTree, { textObjects: reloadedObjects, imageLayers: [sticker] });
    expect(reconciled.layers.map((layer) => layer.id)).toEqual(tree.layers.map((layer) => layer.id));
    expect(findLayer(reconciled, firstTextLayerId)).toMatchObject({ name: 'Added box layer', opacity: 0.4 });
  });

  it('keeps retranslated text layer customizations across the retranslate persistence path', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: 1, status: 'completed' }))!;
    const image = await addPage(jobId);
    await db.textBlocks.bulkAdd([
      {
        imageId: image.id!,
        originalText: 'a',
        translatedText: 'Old line',
        lines: ['Old line'],
        posX: 1,
        posY: 2,
        width: 30,
        height: 40,
        fontSize: 14,
        fontFamily: 'Arial',
        color: '#000',
      },
    ]);
    const oldObjects = (await db.textBlocks.where({ imageId: image.id }).toArray()).map((block) =>
      restoreTextObject(block)
    );
    const sticker = stickerLayer();
    let tree = createDefaultLayerTree({ textObjects: oldObjects, imageLayers: [sticker] });
    tree = renameLayer(tree, imageLayerId(sticker.id), 'Star sticker');
    tree = setLayerOpacity(tree, imageLayerId(sticker.id), 0.8);

    const retranslated = [textObject('ocr-1700000000100-0', { text: 'Fresh line', lines: ['Fresh line'] })];
    let retranslateTree = reconcileLayerTree(tree, { textObjects: retranslated, imageLayers: [sticker] });
    const retranslatedLayerId = textLayerId(retranslated[0].id);
    retranslateTree = renameLayer(retranslateTree, retranslatedLayerId, 'Retranslated bubble');
    retranslateTree = setLayerOpacity(retranslateTree, retranslatedLayerId, 0.6);

    await db.textBlocks.where({ imageId: image.id }).delete();
    await db.textBlocks.bulkAdd(retranslated.map((obj) => textObjectToTextBlock(image.id!, obj)));
    await db.pageLayers.put({ imageId: image.id!, tree: retranslateTree, updatedAt: Date.now() });

    const reloadedBlocks = await db.textBlocks.where({ imageId: image.id }).toArray();
    const reloadedObjects = reloadedBlocks.map((block) => restoreTextObject(block));
    expect(reloadedObjects.map((obj) => obj.id)).toEqual(['ocr-1700000000100-0']);

    const loadedTree = await loadOrMigratePageLayerTree(image, reloadedBlocks);
    const reconciled = reconcileLayerTree(loadedTree, { textObjects: reloadedObjects, imageLayers: [sticker] });
    expect(reconciled.layers.map((layer) => layer.id)).toEqual(retranslateTree.layers.map((layer) => layer.id));
    expect(findLayer(reconciled, retranslatedLayerId)).toMatchObject({
      name: 'Retranslated bubble',
      opacity: 0.6,
    });
    expect(findLayer(reconciled, imageLayerId(sticker.id))).toMatchObject({ name: 'Star sticker', opacity: 0.8 });
  });

  it('keeps stickers scoped to their own page across page switches', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: 1, status: 'completed' }))!;
    const pageOne = await addPage(jobId);
    const pageTwo = await addPage(jobId);
    const blob = new NodeBlob(['page-one-sticker'], { type: 'image/png' }) as unknown as Blob;

    await savePageLayerTree(pageOne.id!, treeWithSticker('sticker-1', blob, 't-1'));
    await savePageLayerTree(pageTwo.id!, migratePageToLayerTree({ textBlocks: [] }));

    const loadedOne = await loadOrMigratePageLayerTree(pageOne, []);
    const loadedTwo = await loadOrMigratePageLayerTree(pageTwo, []);

    expect(loadedOne.layers.some((layer) => layer.kind === 'image')).toBe(true);
    expect(loadedTwo.layers.some((layer) => layer.kind === 'image')).toBe(false);
    expect(loadedTwo.layers.map((layer) => layer.kind)).toEqual(['background', 'raster']);

    const hydratedTwo = await hydrateImageLayersFromTree(loadedTwo, {
      createObjectUrl: () => 'blob:unused',
      loadImage: async () => undefined,
    });
    expect(hydratedTwo).toEqual([]);
  });

  it('migrates a page without a stored tree from its text blocks', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: 1, status: 'completed' }))!;
    const image = await addPage(jobId);
    const blocks: TextBlock[] = [
      {
        id: 11,
        imageId: image.id!,
        originalText: '元',
        translatedText: 'Migrated text',
        posX: 1,
        posY: 2,
        width: 30,
        height: 40,
        fontSize: 14,
        fontFamily: 'Arial',
        color: '#111111',
      },
    ];

    const tree = await loadOrMigratePageLayerTree(image, blocks);
    expect(tree.layers.map((layer) => layer.kind)).toEqual(['background', 'raster', 'text']);
    expect(tree.layers[2]).toMatchObject({ refId: '11', name: 'Migrated text' });
    expect(await loadPageLayerTree(image.id!)).toBeNull();
  });

  it('deletes page layer rows together with their jobs', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: 1, status: 'completed' }))!;
    const image = await addPage(jobId);
    await savePageLayerTree(image.id!, migratePageToLayerTree({ textBlocks: [] }));
    expect(await db.pageLayers.get(image.id!)).toBeDefined();

    await deleteJobs([jobId]);

    expect(await db.pageLayers.get(image.id!)).toBeUndefined();
    expect(await db.images.get(image.id!)).toBeUndefined();
  });

  it('normalizes saved trees and deletes individual page trees', async () => {
    const jobId = (await db.translationJobs.add({ timestamp: 1, status: 'completed' }))!;
    const image = await addPage(jobId);
    await savePageLayerTree(image.id!, {
      version: 1,
      layers: [
        { id: 'x', kind: 'text', name: '  ', visible: true, locked: false, opacity: 9, blendMode: 'normal', refId: 't-1' },
      ],
    });
    const stored = await loadPageLayerTree(image.id!);
    expect(stored?.layers.map((layer) => layer.kind)).toEqual(['background', 'raster', 'text']);
    expect(stored?.layers[2]).toMatchObject({ name: 'Text', opacity: 1 });

    await deletePageLayerTree(image.id!);
    expect(await loadPageLayerTree(image.id!)).toBeNull();
  });

  it('builds runtime sticker layers synchronously and decodes bitmaps separately', async () => {
    const blob = new NodeBlob(['sticker'], { type: 'image/png' }) as unknown as Blob;
    const tree = treeWithSticker('sticker-1', blob, 't-1');
    const layers = imageLayersFromTree(tree, { createObjectUrl: () => 'blob:sync' });

    expect(layers).toHaveLength(1);
    expect(layers[0]).toMatchObject({ id: 'sticker-1', src: 'blob:sync', imageBitmap: undefined });
    expect(layers[0].blob).toBe(blob);

    const decoded = await decodeImageLayerBitmaps(layers, {
      loadImage: async () => ({ width: 30, height: 40 } as HTMLImageElement),
    });
    expect(decoded[0].imageBitmap).toMatchObject({ width: 30, height: 40 });
    expect(decoded[0].blob).toBe(blob);
  });

  it('revokes temporary sticker URLs after a one-shot hydration callback', async () => {
    const blob = new NodeBlob(['sticker'], { type: 'image/png' }) as unknown as Blob;
    const tree = treeWithSticker('sticker-1', blob, 't-1');
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:temp');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const seen = await withHydratedImageLayers(
      tree,
      (layers) => layers.map((layer) => layer.src),
      { loadImage: async () => undefined }
    );

    expect(seen).toEqual(['blob:temp']);
    expect(revokeSpy).toHaveBeenCalledWith('blob:temp');
    createSpy.mockRestore();
    revokeSpy.mockRestore();
  });

  it('keeps hydrated sticker layers when image decoding fails', async () => {
    const blob = new NodeBlob(['broken'], { type: 'image/png' }) as unknown as Blob;
    const tree = treeWithSticker('sticker-1', blob, 't-1');
    const hydrated = await hydrateImageLayersFromTree(tree, {
      createObjectUrl: () => 'blob:broken',
      loadImage: async () => {
        throw new Error('decode failed');
      },
    });
    expect(hydrated).toHaveLength(1);
    expect(hydrated[0]).toMatchObject({ id: 'sticker-1', src: 'blob:broken', imageBitmap: undefined });
  });

  it('maps text objects to persisted text block rows', () => {
    const block = textObjectToTextBlock(5, textObject('t-1', {
      text: 'Translated',
      originalText: 'Original',
      isVertical: true,
      isSkipped: true,
      isArtwork: true,
      rotation: 12,
      lines: ['Translated'],
      strokeColor: '#ffffff',
      align: 'left',
      bold: true,
      italic: true,
      typesetMode: 'simple',
    }));
    expect(block).toMatchObject({
      imageId: 5,
      textObjectId: 't-1',
      originalText: 'Original',
      translatedText: 'Translated',
      posX: 10,
      posY: 20,
      width: 100,
      height: 40,
      fontSize: 16,
      fontFamily: 'sans-serif',
      color: '#000000',
      strokeColor: '#ffffff',
      direction: 'v',
      lines: ['Translated'],
      isSkipped: true,
      isArtwork: true,
      angle: 12,
      align: 'left',
      bold: true,
      italic: true,
      typesetMode: 'simple',
    });
  });
});
