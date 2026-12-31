import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPsd } from 'ag-psd';
import { TextRenderer } from '../canvas/TextRenderer';
import { renderFullCompositeCanvas } from '../canvas/compositeExport';
import { buildPsdDocument } from '../export/psdExport';
import type { ImageLayer, TextObject } from '../types';
import { renderLayers, resolveLayerRenderPlan } from './renderLayers';
import { BACKGROUND_LAYER_ID, RASTER_LAYER_ID, imageLayerId, textLayerId } from './tree';
import type { PageLayerTree } from './types';

interface RenderEvent {
  label: string;
  alpha: number;
  composite: string;
}

function makeCanvas(label: string, width = 120, height = 160): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  (canvas as unknown as { __label: string }).__label = label;
  return canvas;
}

function textObject(id: string, overrides: Partial<TextObject> = {}): TextObject {
  return {
    id,
    x: 10,
    y: 10,
    width: 80,
    height: 30,
    text: `Text ${id}`,
    fontSize: 14,
    fontFamily: 'sans-serif',
    color: '#000000',
    ...overrides,
  };
}

function imageLayer(id: string, bitmap: CanvasImageSource, overrides: Partial<ImageLayer> = {}): ImageLayer {
  return {
    id,
    src: `blob:${id}`,
    imageBitmap: bitmap as ImageLayer['imageBitmap'],
    x: 20,
    y: 30,
    width: 40,
    height: 50,
    rotation: 0,
    opacity: 1,
    flipH: false,
    flipV: false,
    ...overrides,
  };
}

function buildScene() {
  const originalCanvas = makeCanvas('background');
  const cleanedCanvas = makeCanvas('raster');
  const stickerBitmap = makeCanvas('image:sticker');
  const hiddenBitmap = makeCanvas('image:hidden');
  const textObjects = [
    textObject('t-1', { text: 'Lower text' }),
    textObject('t-2', { text: 'Upper text' }),
  ];
  const imageLayers = [
    imageLayer('sticker', stickerBitmap, { opacity: 0.8 }),
    imageLayer('hidden', hiddenBitmap, { isVisible: false }),
  ];
  const tree: PageLayerTree = {
    version: 1,
    layers: [
      { id: BACKGROUND_LAYER_ID, kind: 'background', name: 'background', visible: true, locked: true, opacity: 1, blendMode: 'normal' },
      { id: RASTER_LAYER_ID, kind: 'raster', name: 'raster', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
      {
        id: imageLayerId('sticker'),
        kind: 'image',
        name: 'image:sticker',
        refId: 'sticker',
        visible: true,
        locked: false,
        opacity: 0.8,
        blendMode: 'screen',
      },
      {
        id: textLayerId('t-1'),
        kind: 'text',
        name: 'text:t-1',
        refId: 't-1',
        visible: true,
        locked: false,
        opacity: 0.5,
        blendMode: 'multiply',
      },
      {
        id: imageLayerId('hidden'),
        kind: 'image',
        name: 'image:hidden',
        refId: 'hidden',
        visible: false,
        locked: false,
        opacity: 1,
        blendMode: 'normal',
      },
      {
        id: textLayerId('t-2'),
        kind: 'text',
        name: 'text:t-2',
        refId: 't-2',
        visible: true,
        locked: false,
        opacity: 1,
        blendMode: 'normal',
      },
    ],
  };
  const labels = new WeakMap<object, string>();
  labels.set(originalCanvas, 'background');
  labels.set(cleanedCanvas, 'raster');
  labels.set(stickerBitmap, 'image:sticker');
  labels.set(hiddenBitmap, 'image:hidden');
  return { originalCanvas, cleanedCanvas, stickerBitmap, hiddenBitmap, textObjects, imageLayers, tree, labels };
}

function captureRenderEvents(labels: WeakMap<object, string>, run: () => void): RenderEvent[] {
  const events: RenderEvent[] = [];
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  const originalRenderText = TextRenderer.renderText.bind(TextRenderer);

  const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
  getContextSpy.mockImplementation((function (this: HTMLCanvasElement, type: string, ...args: unknown[]) {
    const ctx = (originalGetContext as (...a: unknown[]) => unknown).call(this, type, ...args) as
      | (CanvasRenderingContext2D & { __captureWrapped?: boolean })
      | null;
    if (ctx && type === '2d' && !ctx.__captureWrapped) {
      const originalDrawImage = ctx.drawImage.bind(ctx);
      ctx.drawImage = ((source: CanvasImageSource, ...rest: unknown[]) => {
        const label = labels.get(source as object);
        if (label) {
          events.push({ label, alpha: ctx.globalAlpha, composite: ctx.globalCompositeOperation });
        }
        return (originalDrawImage as (...a: unknown[]) => void)(source, ...rest);
      }) as CanvasRenderingContext2D['drawImage'];
      ctx.__captureWrapped = true;
    }
    return ctx;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext);

  const renderSpy = vi.spyOn(TextRenderer, 'renderText').mockImplementation(function (
    this: unknown,
    ctx: CanvasRenderingContext2D,
    obj: TextObject
  ) {
    events.push({ label: `text:${obj.id}`, alpha: ctx.globalAlpha, composite: ctx.globalCompositeOperation });
    return originalRenderText(ctx, obj);
  });

  try {
    run();
  } finally {
    getContextSpy.mockRestore();
    renderSpy.mockRestore();
  }
  return events;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('shared layer renderer', () => {
  it('renders visible layers in tree order with layer opacity and blend mode', () => {
    const scene = buildScene();
    const events = captureRenderEvents(scene.labels, () => {
      const target = makeCanvas('target');
      const ctx = target.getContext('2d')!;
      const plan = resolveLayerRenderPlan(
        scene.tree,
        {
          imageLayers: scene.imageLayers,
          textObjects: scene.textObjects,
          originalImage: scene.originalCanvas,
          cleanedSource: scene.cleanedCanvas,
        },
        { viewMode: 'translated' }
      );
      renderLayers(ctx, plan);
    });

    expect(events.map((event) => event.label)).toEqual([
      'background',
      'raster',
      'image:sticker',
      'text:t-1',
      'text:t-2',
    ]);
    expect(events[2].composite).toBe('screen');
    expect(events[2].alpha).toBeCloseTo(0.8, 5);
    expect(events[3].composite).toBe('multiply');
    expect(events[3].alpha).toBeCloseTo(0.5, 5);
    expect(events[4].composite).toBe('source-over');
    expect(events[4].alpha).toBeCloseTo(1, 5);
  });

  it('matches composite export and PSD layer order for the same tree', () => {
    const scene = buildScene();
    const composite: { canvas: HTMLCanvasElement | null } = { canvas: null };
    const events = captureRenderEvents(scene.labels, () => {
      composite.canvas = renderFullCompositeCanvas(
        120,
        160,
        scene.cleanedCanvas,
        scene.originalCanvas as unknown as HTMLImageElement,
        'translated',
        scene.imageLayers,
        scene.textObjects,
        scene.tree
      );
    });
    expect(composite.canvas?.width).toBe(120);
    const compositeOrder = events.map((event) => event.label);
    expect(compositeOrder).toEqual(['background', 'raster', 'image:sticker', 'text:t-1', 'text:t-2']);

    const psdBuffer = buildPsdDocument(
      scene.originalCanvas,
      scene.cleanedCanvas,
      scene.textObjects,
      scene.imageLayers,
      scene.tree
    );
    const psd = readPsd(psdBuffer, { skipCompositeImageData: true, skipThumbnail: true });
    const psdLayers = psd.children ?? [];
    expect(psdLayers.map((layer) => layer.name)).toEqual([
      'background',
      'raster',
      'image:sticker',
      'text:t-1',
      'image:hidden',
      'text:t-2',
    ]);
    expect(psdLayers.filter((layer) => !layer.hidden).map((layer) => layer.name)).toEqual(compositeOrder);
    expect(psdLayers.find((layer) => layer.name === 'image:hidden')?.hidden).toBe(true);
  });

  it('renders only the background in original mode and only the raster in inpainted mode', () => {
    const scene = buildScene();
    const sources = {
      imageLayers: scene.imageLayers,
      textObjects: scene.textObjects,
      originalImage: scene.originalCanvas,
      cleanedSource: scene.cleanedCanvas,
    };
    const originalPlan = resolveLayerRenderPlan(scene.tree, sources, { viewMode: 'original' });
    expect(originalPlan.filter((entry) => entry.visible).map((entry) => entry.node.name)).toEqual(['background']);
    const inpaintedPlan = resolveLayerRenderPlan(scene.tree, sources, { viewMode: 'inpainted' });
    expect(inpaintedPlan.filter((entry) => entry.visible).map((entry) => entry.node.name)).toEqual(['raster']);
  });

  it('excludes base layers from the StudioCanvas overlay plan while preserving tree order', () => {
    const scene = buildScene();
    const plan = resolveLayerRenderPlan(
      scene.tree,
      { imageLayers: scene.imageLayers, textObjects: scene.textObjects },
      { viewMode: 'translated', overlayOnly: true }
    );
    expect(plan.map((entry) => entry.node.name)).toEqual(['image:sticker', 'text:t-1', 'image:hidden', 'text:t-2']);
    expect(plan.filter((entry) => entry.visible).map((entry) => entry.node.name)).toEqual([
      'image:sticker',
      'text:t-1',
      'text:t-2',
    ]);
  });

  it('rotates warped text around the box center before rendering the mesh', () => {
    const target = makeCanvas('target');
    const ctx = target.getContext('2d')!;
    const translateCalls: Array<[number, number]> = [];
    const rotateCalls: number[] = [];
    const originalTranslate = ctx.translate.bind(ctx);
    const originalRotate = ctx.rotate.bind(ctx);
    ctx.translate = ((x: number, y: number) => {
      translateCalls.push([x, y]);
      originalTranslate(x, y);
    }) as CanvasRenderingContext2D['translate'];
    ctx.rotate = ((angle: number) => {
      rotateCalls.push(angle);
      originalRotate(angle);
    }) as CanvasRenderingContext2D['rotate'];
    const transformSpy = vi.spyOn(ctx, 'transform');
    const warped = textObject('warped', {
      warpPreset: 'arch',
      quadPoints: [{ x: 0, y: 10 }, { x: 80, y: 10 }, { x: 80, y: 30 }, { x: 0, y: 30 }],
      rotation: 90,
    });
    const tree: PageLayerTree = {
      version: 1,
      layers: [
        { id: BACKGROUND_LAYER_ID, kind: 'background', name: 'background', visible: true, locked: true, opacity: 1, blendMode: 'normal' },
        { id: RASTER_LAYER_ID, kind: 'raster', name: 'raster', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
        { id: textLayerId('warped'), kind: 'text', name: 'warped', refId: 'warped', visible: true, locked: false, opacity: 1, blendMode: 'normal' },
      ],
    };
    const plan = resolveLayerRenderPlan(
      tree,
      { imageLayers: [], textObjects: [warped] },
      { viewMode: 'translated' }
    );

    renderLayers(ctx, plan, { scratchCanvas: document.createElement('canvas') });

    expect(translateCalls[0]).toEqual([warped.x, warped.y]);
    expect(translateCalls[1]).toEqual([warped.width / 2, warped.height / 2]);
    expect(rotateCalls).toEqual([Math.PI / 2]);
    expect(translateCalls[2]).toEqual([-warped.width / 2, -warped.height / 2]);
    expect(transformSpy).toHaveBeenCalledTimes(20);
  });

  it('skips skipped and artwork text layers in the plan', () => {
    const scene = buildScene();
    const textObjects = [
      textObject('t-1', { isSkipped: true }),
      textObject('t-2', { isArtwork: true }),
      textObject('t-3'),
    ];
    const plan = resolveLayerRenderPlan(
      scene.tree,
      { imageLayers: [], textObjects },
      { viewMode: 'translated' }
    );
    const textEntries = plan.filter((entry) => entry.node.kind === 'text');
    expect(textEntries.map((entry) => [entry.node.refId, entry.renderable, entry.visible])).toEqual([
      ['t-1', false, false],
      ['t-2', false, false],
      ['t-3', true, true],
    ]);
  });
});
