import { describe, expect, it } from 'vitest';
import type { TextBlock } from '../../db';
import type { ImageLayer } from '../types';
import { migratePageToLayerTree, textBlockObjectId } from './migrate';
import { BACKGROUND_LAYER_ID, RASTER_LAYER_ID, imageLayerId, textLayerId } from './tree';

function textBlock(overrides: Partial<TextBlock> = {}): TextBlock {
  return {
    imageId: 1,
    originalText: 'こんにちは',
    translatedText: 'Hello there',
    posX: 10,
    posY: 20,
    width: 120,
    height: 60,
    fontSize: 16,
    fontFamily: 'Arial',
    color: '#000000',
    ...overrides,
  };
}

describe('page layer migration', () => {
  it('migrates existing text blocks into background, raster and text layers', () => {
    const blocks = [
      textBlock({ id: 7, translatedText: 'First line of dialogue that is longer than twenty four chars' }),
      textBlock({ id: 8, translatedText: 'Second' }),
      textBlock({ id: 9, translatedText: '   ' }),
    ];

    const tree = migratePageToLayerTree({ textBlocks: blocks });

    expect(tree.version).toBe(1);
    expect(tree.layers.map((layer) => layer.kind)).toEqual(['background', 'raster', 'text', 'text', 'text']);
    expect(tree.layers[0]).toMatchObject({
      id: BACKGROUND_LAYER_ID,
      kind: 'background',
      name: 'Original Scan',
      locked: true,
      visible: true,
      opacity: 1,
      blendMode: 'normal',
    });
    expect(tree.layers[1]).toMatchObject({
      id: RASTER_LAYER_ID,
      kind: 'raster',
      name: 'Cleaned Background',
      locked: false,
      visible: true,
    });
    expect(tree.layers[2]).toMatchObject({
      id: textLayerId('7'),
      kind: 'text',
      refId: '7',
      name: 'First line of dialogue t',
      visible: true,
      locked: false,
      opacity: 1,
    });
    expect(tree.layers[3]).toMatchObject({ id: textLayerId('8'), refId: '8', name: 'Second' });
    expect(tree.layers[4]).toMatchObject({ id: textLayerId('9'), refId: '9', name: 'Text 3' });
  });

  it('places persisted stickers between the raster and text layers with their geometry and bytes', () => {
    const blob = new Blob(['sticker-bytes'], { type: 'image/png' });
    const sticker: ImageLayer = {
      id: 'sticker-1',
      name: 'SFX Star',
      src: 'blob:sticker-1',
      blob,
      x: 40,
      y: 50,
      width: 60,
      height: 70,
      rotation: 12,
      opacity: 0.6,
      flipH: true,
      flipV: false,
      isVisible: false,
      isLocked: true,
    };

    const tree = migratePageToLayerTree({
      textBlocks: [textBlock({ id: 3 })],
      imageLayers: [sticker],
    });

    expect(tree.layers.map((layer) => layer.kind)).toEqual(['background', 'raster', 'image', 'text']);
    expect(tree.layers[2]).toMatchObject({
      id: imageLayerId('sticker-1'),
      kind: 'image',
      refId: 'sticker-1',
      name: 'SFX Star',
      visible: false,
      locked: true,
      opacity: 0.6,
      blendMode: 'normal',
    });
    expect(tree.layers[2].image).toEqual({
      blob,
      x: 40,
      y: 50,
      width: 60,
      height: 70,
      rotation: 12,
      flipH: true,
      flipV: false,
    });
  });

  it('derives stable text object ids from block ids or coordinates', () => {
    expect(textBlockObjectId(textBlock({ id: 42 }))).toBe('42');
    expect(textBlockObjectId(textBlock({ id: 42, textObjectId: 'ocr-1700000000000-0' }))).toBe(
      'ocr-1700000000000-0'
    );
    expect(textBlockObjectId(textBlock({ id: undefined, posX: 15, posY: 25 }))).toBe('tb-15-25');
  });
});
