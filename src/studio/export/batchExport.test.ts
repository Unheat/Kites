import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import JSZip from 'jszip';
import { readPsd } from 'ag-psd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, type TextBlock } from '../../db';
import { triggerBrowserDownload } from '../../shared/utils/download';
import { TextRenderer } from '../canvas/TextRenderer';
import { WarpMesh } from '../canvas/WarpMesh';
import {
  BACKGROUND_LAYER_ID,
  RASTER_LAYER_ID,
  imageLayerId,
  textLayerId,
} from '../layers/tree';
import type { PageLayerTree } from '../layers/types';
import { exportProjectBundle, generateComicInfoXml } from './batchExport';

vi.mock('../../shared/utils/download', () => ({
  triggerBrowserDownload: vi.fn(),
}));

const downloadMock = vi.mocked(triggerBrowserDownload);

type SeedTextBlock = Omit<TextBlock, 'imageId'>;

interface StubExportOptions {
  blobLabels?: Map<number, string>;
  toBlob?: (type: string, quality?: number) => Blob | null;
  failImage?: boolean;
  imageWidth?: number;
  imageHeight?: number;
  contextAvailable?: boolean;
}

const backgroundLayer = {
  id: BACKGROUND_LAYER_ID,
  kind: 'background' as const,
  name: 'Original Scan',
  visible: true,
  locked: true,
  opacity: 1,
  blendMode: 'normal' as const,
};

const rasterLayer = {
  id: RASTER_LAYER_ID,
  kind: 'raster' as const,
  name: 'Cleaned Background',
  visible: true,
  locked: false,
  opacity: 1,
  blendMode: 'normal' as const,
};

function imageBlob(content: string, type = 'image/png'): Blob {
  return new NodeBlob([content], { type }) as unknown as Blob;
}

function helloBlock(overrides: Partial<SeedTextBlock> = {}): SeedTextBlock {
  return {
    textObjectId: 'hello-1',
    originalText: 'こんにちは',
    translatedText: 'Hello',
    posX: 10,
    posY: 20,
    width: 80,
    height: 40,
    fontSize: 16,
    fontFamily: 'sans-serif',
    color: '#000000',
    lines: ['Hello'],
    ...overrides,
  };
}

async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

async function seedProjectPage(options: {
  rawBlob: Blob;
  cleanBlob?: Blob;
  textBlocks?: SeedTextBlock[];
  tree?: PageLayerTree;
}): Promise<{ projectId: number; jobId: number; imageId: number }> {
  const projectId = (await db.projectFolders.add({
    title: 'Chapter 1',
    timestamp: 1,
    isFavorite: false,
  }))!;
  const jobId = (await db.translationJobs.add({
    timestamp: 1,
    status: 'completed',
    folderId: projectId,
    projectOrder: 0,
  }))!;
  const imageId = (await db.images.add({
    jobId,
    rawImageBlob: options.rawBlob,
    translatedImageBlob: options.cleanBlob,
  }))!;
  if (options.textBlocks?.length) {
    await db.textBlocks.bulkAdd(
      options.textBlocks.map((block) => ({ ...block, imageId }))
    );
  }
  if (options.tree) {
    await db.pageLayers.put({ imageId, tree: options.tree, updatedAt: 1 });
  }
  return { projectId, jobId, imageId };
}

/**
 * Stubs the canvas, image-decoding and object-URL environment used by batch export.
 * Each canvas receives its own recording 2D context so tests can separate the clean-plate
 * staging canvas (index 0) from the composited export canvas (index 1).
 */
function stubExportEnvironment(options: StubExportOptions = {}) {
  const blobLabels = options.blobLabels ?? new Map<number, string>();
  const urlToLabel = new Map<string, string>();
  let urlCounter = 0;
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob: Blob | MediaSource) => {
    const url = `blob:test-${++urlCounter}`;
    const label = blobLabels.get((blob as Blob).size);
    if (label) urlToLabel.set(url, label);
    return url;
  });
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

  const drawCallsByCanvas: string[][] = [];
  const fillTextsByCanvas: string[][] = [];
  const toBlobCalls: Array<{ type?: string; quality?: number }> = [];
  const canvasContextIndex = new WeakMap<HTMLCanvasElement, number>();
  const contexts: Array<Record<string, unknown>> = [];

  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
    contextId: string
  ) {
    if (contextId !== '2d' || options.contextAvailable === false) return null;
    const existing = canvasContextIndex.get(this);
    if (existing !== undefined) return contexts[existing] as never;
    const index = contexts.length;
    canvasContextIndex.set(this, index);
    const drawCalls: string[] = [];
    const fillTexts: string[] = [];
    drawCallsByCanvas[index] = drawCalls;
    fillTextsByCanvas[index] = fillTexts;
    const ctx: Record<string, unknown> = {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      font: '',
      letterSpacing: '0px',
      textAlign: 'center',
      textBaseline: 'middle',
      lineWidth: 1,
      lineJoin: 'miter',
      miterLimit: 10,
      strokeStyle: '#000000',
      fillStyle: '#000000',
      shadowColor: 'transparent',
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      clearRect: vi.fn(),
      drawImage: vi.fn((source: { src?: string } | HTMLCanvasElement) => {
        const src = 'src' in source ? source.src : undefined;
        if (src) {
          drawCalls.push(urlToLabel.get(src) ?? 'image');
          return;
        }
        const sourceIndex = canvasContextIndex.get(source as HTMLCanvasElement);
        drawCalls.push(sourceIndex === undefined ? 'image' : `canvas:${sourceIndex}`);
      }),
      fillText: vi.fn((text: string) => {
        fillTexts.push(text);
      }),
      strokeText: vi.fn(),
      measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
      getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4),
        width,
        height,
      })),
      createImageData: vi.fn((width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4),
        width,
        height,
      })),
      putImageData: vi.fn(),
    };
    contexts.push(ctx);
    return ctx as never;
  }) as unknown as typeof HTMLCanvasElement.prototype.getContext;

  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
    (callback: BlobCallback, type?: string, quality?: number) => {
      toBlobCalls.push({ type, quality });
      const blob = options.toBlob
        ? options.toBlob(type ?? 'image/png', quality)
        : (new NodeBlob([`composited:${type ?? 'image/png'}`], { type: type ?? 'image/png' }) as unknown as Blob);
      callback(blob);
    }
  );

  const imageWidth = options.imageWidth ?? 100;
  const imageHeight = options.imageHeight ?? 100;
  class FakeImage {
    naturalWidth = imageWidth;
    naturalHeight = imageHeight;
    width = imageWidth;
    height = imageHeight;
    onload: (() => void) | null = null;
    onerror: ((err: unknown) => void) | null = null;
    private _src = '';
    set src(value: string) {
      this._src = value;
      queueMicrotask(() => {
        if (options.failImage) this.onerror?.(new Error('decode failed'));
        else this.onload?.();
      });
    }
    get src(): string {
      return this._src;
    }
  }
  vi.stubGlobal('Image', FakeImage);

  return {
    drawCallsByCanvas,
    fillTextsByCanvas,
    toBlobCalls,
    getContext,
    toBlob,
    createObjectURL,
    revokeObjectURL,
    compositeDrawCalls: (): string[] => drawCallsByCanvas[1] ?? [],
    compositeFillTexts: (): string[] => fillTextsByCanvas[1] ?? [],
  };
}

async function readDownloadedZip(): Promise<{ zip: JSZip; filename: string }> {
  const lastCall = downloadMock.mock.calls.at(-1);
  expect(lastCall).toBeDefined();
  const [blob, filename] = lastCall!;
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  return { zip, filename };
}

async function readZipText(zip: JSZip, name: string): Promise<string> {
  const entry = zip.file(name);
  expect(entry).not.toBeNull();
  return new TextDecoder().decode(await entry!.async('uint8array'));
}

function collectLayerNames(nodes: ReturnType<typeof readPsd>['children'] | undefined): string[] {
  const names: string[] = [];
  const walk = (list: typeof nodes): void => {
    for (const node of list ?? []) {
      names.push(node.name ?? '');
      if ('children' in node) walk(node.children);
    }
  };
  walk(nodes);
  return names;
}

beforeEach(async () => {
  downloadMock.mockClear();
  await clearDatabase();
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await clearDatabase();
});

describe('batchExport', () => {
  it.each(['images', 'cbz'] as const)(
    'composites the translated page over the clean plate for %s archives',
    async (format) => {
      const rawBlob = imageBlob('raw');
      const cleanBlob = imageBlob('clean-plate');
      const { projectId } = await seedProjectPage({
        rawBlob,
        cleanBlob,
        textBlocks: [helloBlock()],
      });
      const env = stubExportEnvironment({
        blobLabels: new Map([
          [rawBlob.size, 'raw'],
          [cleanBlob.size, 'clean'],
        ]),
      });
      const progress = vi.fn();

      await exportProjectBundle(projectId, format, progress);

      expect(env.toBlobCalls).toEqual([{ type: 'image/png', quality: undefined }]);
      expect(env.compositeDrawCalls()).toEqual(['raw', 'canvas:0']);
      expect(env.compositeFillTexts()).toContain('Hello');
      const { zip, filename } = await readDownloadedZip();
      expect(filename).toBe(`Chapter 1.${format === 'cbz' ? 'cbz' : 'zip'}`);
      expect(await readZipText(zip, '001.png')).toBe('composited:image/png');
      expect(await readZipText(zip, '001.png')).not.toBe('clean-plate');
      if (format === 'cbz') {
        expect(await readZipText(zip, 'ComicInfo.xml')).toContain('<Title>Chapter 1</Title>');
      } else {
        expect(zip.file('ComicInfo.xml')).toBeNull();
      }
      expect(progress).toHaveBeenCalledWith(1, 1, 'Processing page 1 of 1');
      expect(progress).toHaveBeenLastCalledWith(1, 1, 'Compressing archive...');
    }
  );

  it.each([
    { label: 'PNG', type: 'image/png', extension: 'png' },
    { label: 'JPEG', type: 'image/jpeg', extension: 'jpg' },
  ])(
    'keeps the base-blob fast path for a text-free page with a $label plate',
    async ({ type, extension }) => {
      const rawBlob = imageBlob('raw', type);
      const cleanBlob = imageBlob('clean-plate', type);
      const { projectId } = await seedProjectPage({ rawBlob, cleanBlob, textBlocks: [] });
      const env = stubExportEnvironment();

      await exportProjectBundle(projectId, 'images');

      expect(env.toBlobCalls).toHaveLength(0);
      expect(env.getContext).not.toHaveBeenCalled();
      const { zip } = await readDownloadedZip();
      expect(await readZipText(zip, `001.${extension}`)).toBe('clean-plate');
    }
  );

  const failureCases: Array<[string, Partial<StubExportOptions>]> = [
    ['image decode failure', { failImage: true }],
    ['canvas encode failure', { toBlob: () => null }],
  ];

  it.each(failureCases)(
    'logs a warning and falls back to the base blob on %s',
    async (_label, failureOptions) => {
      const rawBlob = imageBlob('raw');
      const cleanBlob = imageBlob('clean-plate');
      const { projectId } = await seedProjectPage({
        rawBlob,
        cleanBlob,
        textBlocks: [helloBlock()],
      });
      stubExportEnvironment({
        blobLabels: new Map([
          [rawBlob.size, 'raw'],
          [cleanBlob.size, 'clean'],
        ]),
        ...failureOptions,
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(exportProjectBundle(projectId, 'images')).resolves.toBeUndefined();

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('page 001'), expect.anything());
      const { zip } = await readDownloadedZip();
      expect(await readZipText(zip, '001.png')).toBe('clean-plate');
    }
  );

  it('composites layer-tree visibility changes even when the page has no text blocks', async () => {
    const rawBlob = imageBlob('raw');
    const cleanBlob = imageBlob('clean-plate');
    const { projectId } = await seedProjectPage({
      rawBlob,
      cleanBlob,
      textBlocks: [],
      tree: {
        version: 1,
        layers: [backgroundLayer, { ...rasterLayer, visible: false }],
      },
    });
    const env = stubExportEnvironment({
      blobLabels: new Map([
        [rawBlob.size, 'raw'],
        [cleanBlob.size, 'clean'],
      ]),
    });

    await exportProjectBundle(projectId, 'images');

    expect(env.toBlobCalls).toHaveLength(1);
    expect(env.compositeDrawCalls()).toEqual(['raw']);
    const { zip } = await readDownloadedZip();
    expect(await readZipText(zip, '001.png')).toBe('composited:image/png');
  });

  it('composites persisted sticker layers with text through the shared layer renderer', async () => {
    const rawBlob = imageBlob('raw');
    const cleanBlob = imageBlob('clean-plate');
    const stickerBlob = imageBlob('sticker-1');
    const { projectId } = await seedProjectPage({
      rawBlob,
      cleanBlob,
      textBlocks: [helloBlock()],
      tree: {
        version: 1,
        layers: [
          backgroundLayer,
          rasterLayer,
          {
            id: imageLayerId('sticker-1'),
            kind: 'image',
            name: 'Sticker 1',
            refId: 'sticker-1',
            visible: true,
            locked: false,
            opacity: 0.8,
            blendMode: 'normal',
            image: {
              blob: stickerBlob,
              x: 5,
              y: 6,
              width: 20,
              height: 20,
              rotation: 0,
              flipH: false,
              flipV: false,
            },
          },
          {
            id: textLayerId('hello-1'),
            kind: 'text',
            name: 'Hello',
            refId: 'hello-1',
            visible: true,
            locked: false,
            opacity: 1,
            blendMode: 'normal',
          },
        ],
      },
    });
    const env = stubExportEnvironment({
      blobLabels: new Map([
        [rawBlob.size, 'raw'],
        [cleanBlob.size, 'clean'],
        [stickerBlob.size, 'sticker'],
      ]),
    });

    await exportProjectBundle(projectId, 'images');

    expect(env.compositeDrawCalls()).toEqual(['raw', 'canvas:0', 'sticker']);
    expect(env.compositeFillTexts()).toEqual(['Hello']);
    const { zip } = await readDownloadedZip();
    expect(await readZipText(zip, '001.png')).toBe('composited:image/png');
  });

  it.each([
    { baseType: 'image/png', extension: 'png', mimeType: 'image/png', quality: undefined },
    { baseType: 'image/jpeg', extension: 'jpg', mimeType: 'image/jpeg', quality: 0.95 },
  ])(
    'encodes the composite as $mimeType and names it .$extension when the base blob is $baseType',
    async ({ baseType, extension, mimeType, quality }) => {
      const rawBlob = imageBlob('raw', baseType);
      const cleanBlob = imageBlob('clean-plate', baseType);
      const { projectId } = await seedProjectPage({
        rawBlob,
        cleanBlob,
        textBlocks: [helloBlock()],
      });
      const env = stubExportEnvironment({
        blobLabels: new Map([
          [rawBlob.size, 'raw'],
          [cleanBlob.size, 'clean'],
        ]),
      });

      await exportProjectBundle(projectId, 'images');

      expect(env.toBlobCalls).toEqual([{ type: mimeType, quality }]);
      const { zip } = await readDownloadedZip();
      expect(await readZipText(zip, `001.${extension}`)).toBe(`composited:${mimeType}`);
    }
  );

  it('composites persisted typography and warp styles restored from text blocks', async () => {
    const rawBlob = imageBlob('raw');
    const cleanBlob = imageBlob('clean-plate');
    const charStyles = [{ bold: true, color: '#123456' }, null, { italic: true, fontSize: 20 }];
    const quadPoints = [
      { x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }, { x: 7, y: 8 },
    ] as NonNullable<TextBlock['quadPoints']>;
    const { projectId } = await seedProjectPage({
      rawBlob,
      cleanBlob,
      textBlocks: [
        helloBlock({
          textObjectId: 'styled-1',
          translatedText: 'Styled',
          lines: ['Styled'],
          isGradient: true,
          color2: '#ff0000',
          gradientAngle: 45,
          shadowDistance: 8,
          shadowAngle: 30,
          shadowBlur: 5,
          shadowColor: '#112233',
          backgroundFill: '#ffffff',
          backgroundPadding: 6,
          backgroundBorderRadius: 4,
          letterSpacing: 2,
          uppercase: true,
          charStyles,
          strokeWidth: 0,
          strokeColor2: '#00ff00',
          isStrokeGradient: true,
          strokeBlur: 3,
          warpPreset: 'arch',
          warpBend: 0.7,
          quadPoints,
        }),
      ],
    });
    stubExportEnvironment({
      blobLabels: new Map([
        [rawBlob.size, 'raw'],
        [cleanBlob.size, 'clean'],
      ]),
    });
    const renderTextSpy = vi.spyOn(TextRenderer, 'renderText').mockImplementation(() => {});
    const renderWarpSpy = vi.spyOn(WarpMesh, 'renderWarpedMesh').mockImplementation(() => {});

    await exportProjectBundle(projectId, 'images');

    expect(renderTextSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 'styled-1',
        isGradient: true,
        color2: '#ff0000',
        gradientAngle: 45,
        shadowDistance: 8,
        shadowAngle: 30,
        shadowBlur: 5,
        shadowColor: '#112233',
        backgroundFill: '#ffffff',
        backgroundPadding: 6,
        backgroundBorderRadius: 4,
        letterSpacing: 2,
        uppercase: true,
        charStyles,
        strokeWidth: 0,
        strokeColor2: '#00ff00',
        isStrokeGradient: true,
        strokeBlur: 3,
        warpPreset: 'arch',
        warpBend: 0.7,
        quadPoints,
      })
    );
    expect(renderWarpSpy).toHaveBeenCalledWith(expect.anything(), expect.anything(), quadPoints);
    const { zip } = await readDownloadedZip();
    expect(await readZipText(zip, '001.png')).toBe('composited:image/png');
  });

  it('leaves the PSD export path unchanged with editable text and clean-plate layers', async () => {
    const rawBlob = imageBlob('raw');
    const cleanBlob = imageBlob('clean-plate');
    const { projectId } = await seedProjectPage({
      rawBlob,
      cleanBlob,
      textBlocks: [helloBlock()],
    });
    const env = stubExportEnvironment({
      blobLabels: new Map([
        [rawBlob.size, 'raw'],
        [cleanBlob.size, 'clean'],
      ]),
    });

    await exportProjectBundle(projectId, 'psd');

    expect(env.toBlobCalls).toHaveLength(0);
    const { zip, filename } = await readDownloadedZip();
    expect(filename).toBe('Chapter 1.zip');
    const entry = zip.file('001.psd');
    expect(entry).not.toBeNull();
    const psd = readPsd(await entry!.async('arraybuffer'), {
      skipCompositeImageData: true,
      skipThumbnail: true,
    });
    expect(collectLayerNames(psd.children)).toEqual(
      expect.arrayContaining(['Original Scan', 'Cleaned Background', 'Hello'])
    );
    const textLayer = (psd.children ?? []).find((layer) => layer.name === 'Hello');
    expect(textLayer?.text?.text).toBe('Hello');
  });
});

describe('generateComicInfoXml', () => {
  it('escapes XML special characters so titles keep ComicInfo.xml well-formed', () => {
    const title = 'Tom & Jerry <3 "quoted" \'apos\'';
    const xml = generateComicInfoXml(title, 2);

    expect(xml).toContain(
      '<Title>Tom &amp; Jerry &lt;3 &quot;quoted&quot; &apos;apos&apos;</Title>'
    );
    expect(xml).toContain('<Series>Tom &amp; Jerry &lt;3 &quot;quoted&quot; &apos;apos&apos;</Series>');
    const parsed = new DOMParser().parseFromString(xml, 'application/xml');
    expect(parsed.querySelector('parsererror')).toBeNull();
    expect(parsed.querySelector('Title')?.textContent).toBe(title);
    expect(parsed.querySelector('Series')?.textContent).toBe(title);
    expect(parsed.querySelector('PageCount')?.textContent).toBe('2');
  });
});
