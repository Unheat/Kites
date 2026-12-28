import { describe, expect, it } from 'vitest';
import { readPsd } from 'ag-psd';
import { hexToRgb, buildPsdDocument, exportCanvasToPsdBlob, PSD_MIME_TYPE } from './psdExport';
import type { TextBlock } from '../../db';
import type { ImageLayer, TextObject } from '../types';
import type { PageLayerTree } from '../layers/types';

describe('psdExport', () => {
  it('parses hex colors correctly', () => {
    expect(hexToRgb('#ff0000')).toEqual({ r: 255, g: 0, b: 0 });
    expect(hexToRgb('#00ff00')).toEqual({ r: 0, g: 255, b: 0 });
    expect(hexToRgb('#0000ff')).toEqual({ r: 0, g: 0, b: 255 });
    expect(hexToRgb('#fff')).toEqual({ r: 255, g: 255, b: 255 });
    expect(hexToRgb('#000')).toEqual({ r: 0, g: 0, b: 0 });
    expect(hexToRgb('invalid')).toEqual({ r: 0, g: 0, b: 0 });
    expect(hexToRgb(undefined)).toEqual({ r: 0, g: 0, b: 0 });
  });

  it('builds PSD ArrayBuffer with 8BPS header and layers', () => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = 100;
    origCanvas.height = 100;

    const cleanCanvas = document.createElement('canvas');
    cleanCanvas.width = 100;
    cleanCanvas.height = 100;

    const textBlocks: TextBlock[] = [
      {
        imageId: 1,
        originalText: 'Konnichiwa',
        translatedText: 'Hello world!',
        posX: 10,
        posY: 20,
        width: 80,
        height: 30,
        fontSize: 16,
        fontFamily: 'Arial',
        color: '#ff0000',
        align: 'center',
      },
    ];

    const buffer = buildPsdDocument(origCanvas, cleanCanvas, textBlocks);
    expect(buffer).toBeDefined();
    expect(buffer.byteLength).toBeGreaterThan(100);

    // Photoshop PSD files must start with ASCII "8BPS" (0x38 0x42 0x50 0x53)
    const headerBytes = new Uint8Array(buffer, 0, 4);
    const magic = String.fromCharCode(...headerBytes);
    expect(magic).toBe('8BPS');
  });

  it('handles empty text blocks without crashing', () => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = 50;
    origCanvas.height = 50;

    const buffer = buildPsdDocument(origCanvas, null, []);
    expect(buffer).toBeDefined();
    const magic = String.fromCharCode(...new Uint8Array(buffer, 0, 4));
    expect(magic).toBe('8BPS');
  });

  it('exportCanvasToPsdBlob generates valid PSD Blob from canvas sources', async () => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = 120;
    origCanvas.height = 160;

    const cleanCanvas = document.createElement('canvas');
    cleanCanvas.width = 120;
    cleanCanvas.height = 160;

    const textObjects: TextObject[] = [
      {
        id: 't-1',
        text: 'Visible dialogue',
        x: 10,
        y: 15,
        width: 60,
        height: 25,
        fontSize: 14,
        fontFamily: 'Comic Sans MS',
        color: '#00ff00',
        align: 'center',
        isVisible: true,
      },
      {
        id: 't-2',
        text: 'Hidden dialogue',
        x: 20,
        y: 30,
        width: 50,
        height: 20,
        fontSize: 12,
        fontFamily: 'Arial',
        color: '#000000',
        align: 'left',
        isVisible: false,
      },
      {
        id: 't-3',
        text: 'Skipped dialogue',
        x: 30,
        y: 40,
        width: 50,
        height: 20,
        fontSize: 12,
        fontFamily: 'Arial',
        color: '#000000',
        align: 'left',
        isSkipped: true,
      },
      {
        id: 't-4',
        text: 'Preserved SFX',
        x: 40,
        y: 50,
        width: 50,
        height: 20,
        fontSize: 12,
        fontFamily: 'Arial',
        color: '#000000',
        align: 'left',
        isVisible: true,
        isArtwork: true,
      },
    ];

    const imageLayers: ImageLayer[] = [
      {
        id: 'layer-1',
        src: 'data:image/png;base64,mock',
        imageBitmap: document.createElement('canvas') as unknown as ImageBitmap,
        x: 5,
        y: 5,
        width: 50,
        height: 50,
        rotation: 0,
        opacity: 0.8,
        flipH: false,
        flipV: false,
        isVisible: true,
      },
    ];

    const blob = exportCanvasToPsdBlob(origCanvas, cleanCanvas, textObjects, imageLayers);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe(PSD_MIME_TYPE);

    const arrayBuffer = await blob.arrayBuffer();
    expect(arrayBuffer.byteLength).toBeGreaterThan(100);

    const magic = String.fromCharCode(...new Uint8Array(arrayBuffer, 0, 4));
    expect(magic).toBe('8BPS');

    // Preserve-pair invariant: artwork blocks keep their original ink (never
    // erased), so the PSD gains no editable text layer for them.
    const psd = readPsd(arrayBuffer, { skipCompositeImageData: true, skipThumbnail: true });
    const layerNames: string[] = [];
    const collectNames = (nodes: typeof psd.children | undefined): void => {
      for (const node of nodes ?? []) {
        layerNames.push(node.name ?? '');
        if ('children' in node) collectNames(node.children);
      }
    };
    collectNames(psd.children);
    // Sanity: the visible text layer is present, so the absence check below is real.
    expect(layerNames.join('\n')).toContain('Visible dialogue');
    expect(layerNames.join('\n')).not.toContain('Preserved SFX');
  });

  it('writes hidden, locked, opacity and blend fields from the layer tree', () => {
    const origCanvas = document.createElement('canvas');
    origCanvas.width = 100;
    origCanvas.height = 100;
    const cleanCanvas = document.createElement('canvas');
    cleanCanvas.width = 100;
    cleanCanvas.height = 100;
    const stickerBitmap = document.createElement('canvas');
    stickerBitmap.width = 20;
    stickerBitmap.height = 20;

    const textObjects: TextObject[] = [
      {
        id: 't-hidden',
        text: 'Hidden dialogue',
        x: 10,
        y: 10,
        width: 60,
        height: 20,
        fontSize: 14,
        fontFamily: 'Arial',
        color: '#000000',
        align: 'left',
      },
      {
        id: 't-visible',
        text: 'Visible dialogue',
        x: 20,
        y: 20,
        width: 60,
        height: 20,
        fontSize: 14,
        fontFamily: 'Arial',
        color: '#000000',
        align: 'center',
      },
    ];
    const imageLayers: ImageLayer[] = [
      {
        id: 's-1',
        src: 'data:image/png;base64,mock',
        imageBitmap: stickerBitmap as unknown as ImageBitmap,
        x: 5,
        y: 5,
        width: 20,
        height: 20,
        rotation: 0,
        opacity: 0.5,
        flipH: false,
        flipV: false,
      },
    ];
    const tree: PageLayerTree = {
      version: 1,
      layers: [
        { id: 'layer:background', kind: 'background', name: 'Original Scan', visible: true, locked: true, opacity: 1, blendMode: 'normal' },
        { id: 'layer:raster', kind: 'raster', name: 'Cleaned Background', visible: true, locked: false, opacity: 0.8, blendMode: 'multiply' },
        { id: 'layer:image:s-1', kind: 'image', name: 'Sticker 1', refId: 's-1', visible: false, locked: true, opacity: 0.5, blendMode: 'screen' },
        { id: 'layer:text:t-hidden', kind: 'text', name: 'Hidden dialogue', refId: 't-hidden', visible: false, locked: true, opacity: 0.6, blendMode: 'overlay' },
        { id: 'layer:text:t-visible', kind: 'text', name: 'Visible dialogue', refId: 't-visible', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
      ],
    };

    const buffer = buildPsdDocument(origCanvas, cleanCanvas, textObjects, imageLayers, tree);
    const psd = readPsd(buffer, { skipCompositeImageData: true, skipThumbnail: true });
    const layers = psd.children ?? [];
    expect(layers.map((layer) => layer.name)).toEqual([
      'Original Scan',
      'Cleaned Background',
      'Sticker 1',
      'Hidden dialogue',
      'Visible dialogue',
    ]);
    const byName = new Map(layers.map((layer) => [layer.name, layer]));

    expect(byName.get('Original Scan')).toMatchObject({
      hidden: false,
      opacity: 1,
      blendMode: 'normal',
      protected: { all: true },
    });
    expect(byName.get('Cleaned Background')).toMatchObject({ hidden: false, blendMode: 'multiply' });
    expect(byName.get('Cleaned Background')?.opacity).toBeCloseTo(0.8, 2);
    expect(byName.get('Cleaned Background')?.protected).toBeUndefined();
    expect(byName.get('Sticker 1')).toMatchObject({
      hidden: true,
      blendMode: 'screen',
      protected: { all: true },
    });
    expect(byName.get('Sticker 1')?.opacity).toBeCloseTo(0.5, 2);
    expect(byName.get('Hidden dialogue')).toMatchObject({
      hidden: true,
      blendMode: 'overlay',
      protected: { all: true },
    });
    expect(byName.get('Hidden dialogue')?.opacity).toBeCloseTo(0.6, 2);
    expect(byName.get('Visible dialogue')).toMatchObject({ hidden: false, blendMode: 'normal' });
    expect(byName.get('Visible dialogue')?.protected).toBeUndefined();
  });

  it('exportCanvasToPsdBlob handles fallback dimensions when sources are null', async () => {
    const blob = exportCanvasToPsdBlob(null, null, [], [], 200, 300);
    expect(blob).toBeInstanceOf(Blob);
    const arrayBuffer = await blob.arrayBuffer();
    const magic = String.fromCharCode(...new Uint8Array(arrayBuffer, 0, 4));
    expect(magic).toBe('8BPS');
  });
});
