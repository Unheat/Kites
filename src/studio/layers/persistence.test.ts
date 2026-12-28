import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, deleteJobs, type ImageRecord, type TextBlock } from '../../db';
import type { TextObject } from '../types';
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
import { BACKGROUND_LAYER_ID, RASTER_LAYER_ID, imageLayerId, textLayerId } from './tree';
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
