import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db';
import { Studio } from './Studio';
import { requestStudioColorize, requestStudioOcr } from './bridge/offscreenStudioBridge';
import { createDefaultLayerTree } from './layers/tree';
import { TextRenderer } from './canvas/TextRenderer';
import { studioStore } from './state/studioStore';
import { studioUndoStack } from './state/undoStack';
import type { TextObject } from './types';

vi.mock('./canvas/StudioCanvas', () => ({ StudioCanvas: () => null }));
vi.mock('./tools/TypographySettings', () => ({ TypographySettings: () => null }));
vi.mock('./canvas/studioTypeset', () => ({
  prepareInitialTextObject: (object: TextObject) => object,
}));
vi.mock('./bridge/offscreenStudioBridge', () => ({
  requestStudioOcr: vi.fn(),
  requestStudioColorize: vi.fn(),
}));
vi.mock('./tools/ColorSettings', () => ({
  ColorSettings: ({
    onColorize,
    isPageColorized,
  }: {
    onColorize?: () => void;
    isPageColorized?: boolean;
  }) => (
    <>
      <button type="button" onClick={onColorize}>
        Colorize test
      </button>
      <span data-testid="page-colorized">{String(Boolean(isPageColorized))}</span>
    </>
  ),
}));
const thumbnailHarness = vi.hoisted(() => ({ invalidateJobThumbnail: vi.fn() }));
vi.mock('./canvas/thumbnailRenderer', () => ({
  invalidateJobThumbnail: thumbnailHarness.invalidateJobThumbnail,
  getTranslatedPageThumbnailUrl: vi.fn(),
}));

let root: Root;
let container: HTMLDivElement;
let workingCanvas: HTMLCanvasElement;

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

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === text
  );
  if (!button) throw new Error(`Missing button ${text}`);
  return button as HTMLButtonElement;
}

function stubCanvasContext(): void {
  const context = {
    drawImage: vi.fn(),
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 })),
    putImageData: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    (() => context) as unknown as HTMLCanvasElement['getContext']
  );
}

function stubFullCanvasContext(): void {
  const context = {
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
    drawImage: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 })),
    putImageData: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    (() => context) as unknown as HTMLCanvasElement['getContext']
  );
}

function mockCanvasToBlob(blob: Blob | null): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback: BlobCallback) => {
    callback(blob);
  });
}

function mockCanvasToBlobByCanvas(blobs: { working: Blob; composite: Blob }): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback
  ) {
    callback(this === workingCanvas ? blobs.working : blobs.composite);
  });
}

function deferCanvasToBlob(): {
  waitForPending: () => Promise<void>;
  resolve: (blob: Blob | null) => void;
} {
  let pending: BlobCallback | null = null;
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback: BlobCallback) => {
    pending = callback;
  });
  return {
    waitForPending: async () => {
      await act(async () => {
        await vi.waitFor(() => {
          expect(pending).not.toBeNull();
        });
      });
    },
    resolve: (blob) => {
      if (!pending) throw new Error('toBlob callback was not registered');
      pending(blob);
    },
  };
}

function failNextTransaction(message = 'quota exceeded'): void {
  const proto = Object.getPrototypeOf(db) as { transaction: typeof db.transaction };
  vi.spyOn(proto, 'transaction').mockRejectedValueOnce(new Error(message));
}

function pageElement(
  jobId: number,
  onTranslatedImageBlobUpdated: (jobId: number | undefined, blob: Blob) => void
) {
  return (
    <Studio
      jobId={jobId}
      originalImage={document.createElement('img')}
      cleanedImage={document.createElement('img')}
      initialTextObjects={[]}
      initialLayerTree={createDefaultLayerTree()}
      onTranslatedImageBlobUpdated={onTranslatedImageBlobUpdated}
    />
  );
}

async function clearDatabase(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((table) => table.clear()));
  });
}

async function seedPage(options: { colorTier?: string } = {}): Promise<{
  jobId: number;
  imageId: number;
  oldBlob: Blob;
}> {
  const jobId = (await db.translationJobs.add({
    timestamp: Date.now(),
    status: 'completed',
    ...(options.colorTier ? { colorTier: options.colorTier } : {}),
  }))!;
  const oldBlob = new NodeBlob(['old-raster'], { type: 'image/png' }) as unknown as Blob;
  const imageId = (await db.images.add({
    jobId,
    rawImageBlob: new NodeBlob(['raw-raster'], { type: 'image/png' }) as unknown as Blob,
    translatedImageBlob: oldBlob,
  }))!;
  return { jobId, imageId, oldBlob };
}

async function seedJobWithoutImage(colorTier?: string): Promise<number> {
  return (await db.translationJobs.add({
    timestamp: Date.now(),
    status: 'completed',
    ...(colorTier ? { colorTier } : {}),
  }))!;
}

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  await clearDatabase();
  studioUndoStack.clear();
  thumbnailHarness.invalidateJobThumbnail.mockClear();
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
    selectedColorEngineId: 'manga-colorization-v2',
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  workingCanvas = document.createElement('canvas');
  workingCanvas.setAttribute('data-studio-working-background', 'true');
  document.body.appendChild(workingCanvas);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  workingCanvas.remove();
  vi.restoreAllMocks();
  await clearDatabase();
});

describe('Studio raster persistence', () => {
  it('persists the retranslated raster with the new text blocks', async () => {
    const { jobId, imageId, oldBlob } = await seedPage();
    const onTranslatedImageBlobUpdated = vi.fn();
    const retranslatedBlob = new NodeBlob(['retranslated-raster'], { type: 'image/png' }) as unknown as Blob;
    const newText = textObject('new-1', 'Fresh translation');
    stubCanvasContext();
    mockCanvasToBlob(retranslatedBlob);
    vi.mocked(requestStudioOcr).mockResolvedValue({
      inpaintedImage: document.createElement('img'),
      textObjects: [newText],
    });

    await act(async () => {
      root.render(
        <Studio
          jobId={jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onTranslatedImageBlobUpdated={onTranslatedImageBlobUpdated}
        />
      );
    });

    await act(async () => {
      buttonByText('Retranslate').click();
    });

    await act(async () => {
      await vi.waitFor(async () => {
        const stored = await db.images.get(imageId);
        expect(stored?.translatedImageBlob).not.toBe(oldBlob);
        expect(await stored?.translatedImageBlob?.text()).toBe('retranslated-raster');
      });
    });

    const storedBlocks = await db.textBlocks.where({ imageId }).toArray();
    expect(storedBlocks.map((block) => block.translatedText)).toEqual(['Fresh translation']);
    expect(onTranslatedImageBlobUpdated).toHaveBeenCalledWith(jobId, retranslatedBlob);
    expect(thumbnailHarness.invalidateJobThumbnail).toHaveBeenCalledWith(jobId);
  });

  it('clears colorTier and colorized state when retranslating a colorized page, and undo restores it', async () => {
    const { jobId, imageId } = await seedPage({ colorTier: 'manga-colorization-v2' });
    const onTranslatedImageBlobUpdated = vi.fn();
    const retranslatedBlob = new NodeBlob(['retranslated-raster'], { type: 'image/png' }) as unknown as Blob;
    stubCanvasContext();
    mockCanvasToBlob(retranslatedBlob);
    vi.mocked(requestStudioOcr).mockResolvedValue({
      inpaintedImage: document.createElement('img'),
      textObjects: [textObject('new-1', 'Fresh translation')],
    });

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(
        <Studio
          jobId={jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onTranslatedImageBlobUpdated={onTranslatedImageBlobUpdated}
        />
      );
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(container.querySelector('[data-testid="page-colorized"]')?.textContent).toBe('true');
      });
    });

    await act(async () => {
      buttonByText('Retranslate').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        const stored = await db.images.get(imageId);
        expect(await stored?.translatedImageBlob?.text()).toBe('retranslated-raster');
      });
    });

    expect((await db.translationJobs.get(jobId))?.colorTier).toBe('none');
    expect(container.querySelector('[data-testid="page-colorized"]')?.textContent).toBe('false');

    await act(async () => {
      buttonByText('Undo').click();
    });
    expect(container.querySelector('[data-testid="page-colorized"]')?.textContent).toBe('true');
  });

  it('persists the colorized raster and color tier together', async () => {
    const { jobId, imageId, oldBlob } = await seedPage({ colorTier: 'none' });
    const onTranslatedImageBlobUpdated = vi.fn();
    const colorizedBlob = new NodeBlob(['colorized-raster'], { type: 'image/png' }) as unknown as Blob;
    stubCanvasContext();
    mockCanvasToBlob(colorizedBlob);
    vi.mocked(requestStudioColorize).mockResolvedValue(document.createElement('img'));

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(
        <Studio
          jobId={jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onTranslatedImageBlobUpdated={onTranslatedImageBlobUpdated}
        />
      );
    });

    await act(async () => {
      buttonByText('Colorize test').click();
    });

    await act(async () => {
      await vi.waitFor(async () => {
        const stored = await db.images.get(imageId);
        expect(stored?.translatedImageBlob).not.toBe(oldBlob);
        expect(await stored?.translatedImageBlob?.text()).toBe('colorized-raster');
      });
    });

    const job = await db.translationJobs.get(jobId);
    expect(job?.colorTier).toBe('manga-colorization-v2');
    expect(onTranslatedImageBlobUpdated).toHaveBeenCalledWith(jobId, colorizedBlob);
    expect(thumbnailHarness.invalidateJobThumbnail).toHaveBeenCalledWith(jobId);
  });

  it('reports colorize failure without touching the raster when encoding fails', async () => {
    const { jobId, imageId } = await seedPage({ colorTier: 'none' });
    const onTranslatedImageBlobUpdated = vi.fn();
    stubCanvasContext();
    mockCanvasToBlob(null);
    vi.mocked(requestStudioColorize).mockResolvedValue(document.createElement('img'));

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(pageElement(jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      buttonByText('Colorize test').click();
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(container.querySelector('[role="status"]')?.textContent ?? '').toContain('Colorization failed');
      });
    });

    expect(container.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Page colorized');
    expect(thumbnailHarness.invalidateJobThumbnail).not.toHaveBeenCalled();
    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('old-raster');
    expect((await db.translationJobs.get(jobId))?.colorTier).toBe('none');
  });

  it('reports colorize failure without touching the raster when the transaction fails', async () => {
    const { jobId, imageId } = await seedPage({ colorTier: 'none' });
    const onTranslatedImageBlobUpdated = vi.fn();
    const colorizedBlob = new NodeBlob(['colorized-raster'], { type: 'image/png' }) as unknown as Blob;
    stubCanvasContext();
    mockCanvasToBlob(colorizedBlob);
    vi.mocked(requestStudioColorize).mockResolvedValue(document.createElement('img'));

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(pageElement(jobId, onTranslatedImageBlobUpdated));
    });
    failNextTransaction();
    await act(async () => {
      buttonByText('Colorize test').click();
    });
    await act(async () => {
      await vi.waitFor(() => {
        const toast = container.querySelector('[role="status"]')?.textContent ?? '';
        expect(toast).toContain('Colorization failed');
        expect(toast).toContain('quota exceeded');
      });
    });

    expect(container.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Page colorized');
    expect(thumbnailHarness.invalidateJobThumbnail).not.toHaveBeenCalled();
    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('old-raster');
    expect((await db.translationJobs.get(jobId))?.colorTier).toBe('none');
  });

  it('reports retranslate failure without touching the raster when encoding fails', async () => {
    const { jobId, imageId } = await seedPage();
    const onTranslatedImageBlobUpdated = vi.fn();
    stubCanvasContext();
    mockCanvasToBlob(null);
    vi.mocked(requestStudioOcr).mockResolvedValue({
      inpaintedImage: document.createElement('img'),
      textObjects: [textObject('new-1', 'Fresh translation')],
    });

    await act(async () => {
      root.render(pageElement(jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      buttonByText('Retranslate').click();
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(container.querySelector('[role="status"]')?.textContent ?? '').toContain('Retranslate failed');
      });
    });

    expect(container.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Page retranslated');
    expect(thumbnailHarness.invalidateJobThumbnail).not.toHaveBeenCalled();
    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('old-raster');
    expect(await db.textBlocks.where({ imageId }).count()).toBe(0);
  });

  it('reports retranslate failure without touching the raster when the transaction fails', async () => {
    const { jobId, imageId } = await seedPage();
    const onTranslatedImageBlobUpdated = vi.fn();
    const retranslatedBlob = new NodeBlob(['retranslated-raster'], { type: 'image/png' }) as unknown as Blob;
    stubCanvasContext();
    mockCanvasToBlob(retranslatedBlob);
    vi.mocked(requestStudioOcr).mockResolvedValue({
      inpaintedImage: document.createElement('img'),
      textObjects: [textObject('new-1', 'Fresh translation')],
    });

    await act(async () => {
      root.render(pageElement(jobId, onTranslatedImageBlobUpdated));
    });
    failNextTransaction();
    await act(async () => {
      buttonByText('Retranslate').click();
    });
    await act(async () => {
      await vi.waitFor(() => {
        const toast = container.querySelector('[role="status"]')?.textContent ?? '';
        expect(toast).toContain('Retranslate failed');
        expect(toast).toContain('quota exceeded');
      });
    });

    expect(container.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Page retranslated');
    expect(thumbnailHarness.invalidateJobThumbnail).not.toHaveBeenCalled();
    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('old-raster');
    expect(await db.textBlocks.where({ imageId }).count()).toBe(0);
    expect((await db.translationJobs.get(jobId))?.durationMs).toBeUndefined();
  });

  it('discards colorize persistence when the page switches during encoding', async () => {
    const pageA = await seedPage({ colorTier: 'none' });
    const pageB = await seedPage({ colorTier: 'none' });
    const onTranslatedImageBlobUpdated = vi.fn();
    stubCanvasContext();
    const deferred = deferCanvasToBlob();
    vi.mocked(requestStudioColorize).mockResolvedValue(document.createElement('img'));

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(pageElement(pageA.jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      buttonByText('Colorize test').click();
    });
    await deferred.waitForPending();

    await act(async () => {
      root.render(pageElement(pageB.jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      deferred.resolve(new NodeBlob(['stale-colorized'], { type: 'image/png' }) as unknown as Blob);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    expect(thumbnailHarness.invalidateJobThumbnail).not.toHaveBeenCalled();
    expect(await (await db.images.get(pageA.imageId))?.translatedImageBlob?.text()).toBe('old-raster');
    expect(await (await db.images.get(pageB.imageId))?.translatedImageBlob?.text()).toBe('old-raster');
    expect((await db.translationJobs.get(pageA.jobId))?.colorTier).toBe('none');
    expect((await db.translationJobs.get(pageB.jobId))?.colorTier).toBe('none');
  });

  it('discards retranslate persistence when the page switches during encoding', async () => {
    const pageA = await seedPage();
    const pageB = await seedPage();
    const onTranslatedImageBlobUpdated = vi.fn();
    stubCanvasContext();
    const deferred = deferCanvasToBlob();
    vi.mocked(requestStudioOcr).mockResolvedValue({
      inpaintedImage: document.createElement('img'),
      textObjects: [textObject('new-1', 'Fresh translation')],
    });

    await act(async () => {
      root.render(pageElement(pageA.jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      buttonByText('Retranslate').click();
    });
    await deferred.waitForPending();

    await act(async () => {
      root.render(pageElement(pageB.jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      deferred.resolve(new NodeBlob(['stale-retranslated'], { type: 'image/png' }) as unknown as Blob);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    expect(thumbnailHarness.invalidateJobThumbnail).not.toHaveBeenCalled();
    expect(await (await db.images.get(pageA.imageId))?.translatedImageBlob?.text()).toBe('old-raster');
    expect(await (await db.images.get(pageB.imageId))?.translatedImageBlob?.text()).toBe('old-raster');
    expect(await db.textBlocks.where({ imageId: pageA.imageId }).count()).toBe(0);
    expect(await db.textBlocks.where({ imageId: pageB.imageId }).count()).toBe(0);
    expect((await db.translationJobs.get(pageA.jobId))?.durationMs).toBeUndefined();
  });

  it('reports colorize failure when the page image record is missing', async () => {
    const jobId = await seedJobWithoutImage('none');
    const onTranslatedImageBlobUpdated = vi.fn();
    const colorizedBlob = new NodeBlob(['colorized-raster'], { type: 'image/png' }) as unknown as Blob;
    stubCanvasContext();
    mockCanvasToBlob(colorizedBlob);
    vi.mocked(requestStudioColorize).mockResolvedValue(document.createElement('img'));

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(pageElement(jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      buttonByText('Colorize test').click();
    });
    await act(async () => {
      await vi.waitFor(() => {
        const toast = container.querySelector('[role="status"]')?.textContent ?? '';
        expect(toast).toContain('Colorization failed');
        expect(toast).toContain('Page image record not found');
      });
    });

    expect(container.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Page colorized');
    expect(thumbnailHarness.invalidateJobThumbnail).not.toHaveBeenCalled();
    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    expect((await db.translationJobs.get(jobId))?.colorTier).toBe('none');
    expect(await db.images.where({ jobId }).count()).toBe(0);
  });

  it('reports retranslate failure and rolls back job metadata when the page image record is missing', async () => {
    const jobId = await seedJobWithoutImage();
    const onTranslatedImageBlobUpdated = vi.fn();
    const retranslatedBlob = new NodeBlob(['retranslated-raster'], { type: 'image/png' }) as unknown as Blob;
    stubCanvasContext();
    mockCanvasToBlob(retranslatedBlob);
    vi.mocked(requestStudioOcr).mockResolvedValue({
      inpaintedImage: document.createElement('img'),
      textObjects: [textObject('new-1', 'Fresh translation')],
    });

    await act(async () => {
      root.render(pageElement(jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      buttonByText('Retranslate').click();
    });
    await act(async () => {
      await vi.waitFor(() => {
        const toast = container.querySelector('[role="status"]')?.textContent ?? '';
        expect(toast).toContain('Retranslate failed');
        expect(toast).toContain('Page image record not found');
      });
    });

    expect(container.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Page retranslated');
    expect(thumbnailHarness.invalidateJobThumbnail).not.toHaveBeenCalled();
    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    const job = await db.translationJobs.get(jobId);
    expect(job?.durationMs).toBeUndefined();
    expect(job?.completedAt).toBeUndefined();
    expect(job?.ocrEngineId).toBeUndefined();
    expect(await db.textBlocks.count()).toBe(0);
  });

  it('does not show colorize failure toast on the new page after a switch during encoding', async () => {
    const pageA = await seedPage({ colorTier: 'none' });
    const pageB = await seedPage({ colorTier: 'none' });
    const onTranslatedImageBlobUpdated = vi.fn();
    stubCanvasContext();
    const deferred = deferCanvasToBlob();
    vi.mocked(requestStudioColorize).mockResolvedValue(document.createElement('img'));

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(pageElement(pageA.jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      buttonByText('Colorize test').click();
    });
    await deferred.waitForPending();
    await act(async () => {
      root.render(pageElement(pageB.jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      deferred.resolve(null);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const toast = container.querySelector('[role="status"]')?.textContent ?? '';
    expect(toast).not.toContain('Colorization failed');
    expect(toast).not.toContain('Page colorized');
    expect(thumbnailHarness.invalidateJobThumbnail).not.toHaveBeenCalled();
    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    expect(await (await db.images.get(pageA.imageId))?.translatedImageBlob?.text()).toBe('old-raster');
    expect(await (await db.images.get(pageB.imageId))?.translatedImageBlob?.text()).toBe('old-raster');
  });

  it('does not show retranslate failure toast on the new page after a switch during encoding', async () => {
    const pageA = await seedPage();
    const pageB = await seedPage();
    const onTranslatedImageBlobUpdated = vi.fn();
    stubCanvasContext();
    const deferred = deferCanvasToBlob();
    vi.mocked(requestStudioOcr).mockResolvedValue({
      inpaintedImage: document.createElement('img'),
      textObjects: [textObject('new-1', 'Fresh translation')],
    });

    await act(async () => {
      root.render(pageElement(pageA.jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      buttonByText('Retranslate').click();
    });
    await deferred.waitForPending();
    await act(async () => {
      root.render(pageElement(pageB.jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      deferred.resolve(null);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const toast = container.querySelector('[role="status"]')?.textContent ?? '';
    expect(toast).not.toContain('Retranslate failed');
    expect(toast).not.toContain('Page retranslated');
    expect(thumbnailHarness.invalidateJobThumbnail).not.toHaveBeenCalled();
    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    expect(await db.textBlocks.count()).toBe(0);
  });

  it('refreshes the old page preview when a colorize transaction commits after a page switch', async () => {
    const pageA = await seedPage({ colorTier: 'none' });
    const pageB = await seedPage({ colorTier: 'none' });
    const onTranslatedImageBlobUpdated = vi.fn();
    const colorizedBlob = new NodeBlob(['colorized-raster'], { type: 'image/png' }) as unknown as Blob;
    stubCanvasContext();
    mockCanvasToBlob(colorizedBlob);
    vi.mocked(requestStudioColorize).mockResolvedValue(document.createElement('img'));

    const realTransaction = db.transaction.bind(db);
    const proto = Object.getPrototypeOf(db) as { transaction: typeof db.transaction };
    let releaseTransaction!: () => void;
    const transactionGate = new Promise<void>((resolve) => {
      releaseTransaction = resolve;
    });
    const transactionSpy = vi
      .spyOn(proto, 'transaction')
      .mockImplementationOnce(((...args: Parameters<typeof db.transaction>) =>
        (async () => {
          await transactionGate;
          return realTransaction(...args);
        })()) as unknown as typeof db.transaction);

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(pageElement(pageA.jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      buttonByText('Colorize test').click();
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(transactionSpy).toHaveBeenCalled();
      });
    });
    await act(async () => {
      root.render(pageElement(pageB.jobId, onTranslatedImageBlobUpdated));
    });
    thumbnailHarness.invalidateJobThumbnail.mockClear();
    await act(async () => {
      releaseTransaction();
      await vi.waitFor(() => {
        expect(thumbnailHarness.invalidateJobThumbnail).toHaveBeenCalledWith(pageA.jobId);
      });
    });

    expect(thumbnailHarness.invalidateJobThumbnail).toHaveBeenCalledWith(pageA.jobId);
    expect(onTranslatedImageBlobUpdated).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Page colorized');
    expect(await (await db.images.get(pageA.imageId))?.translatedImageBlob?.text()).toBe('colorized-raster');
    expect((await db.translationJobs.get(pageA.jobId))?.colorTier).toBe('manga-colorization-v2');
    expect(await (await db.images.get(pageB.imageId))?.translatedImageBlob?.text()).toBe('old-raster');
    expect((await db.translationJobs.get(pageB.jobId))?.colorTier).toBe('none');
  });
  it('refreshes bakedImageBlob with the composited page when saving', async () => {
    const { jobId, imageId } = await seedPage({ colorTier: 'none' });
    const onSave = vi.fn(async (_blob: Blob, _objects: TextObject[], _tree?: unknown) => {});
    const savedCleanBlob = new NodeBlob(['saved-clean'], { type: 'image/png' }) as unknown as Blob;
    const bakedBlob = new NodeBlob(['baked-page'], { type: 'image/png' }) as unknown as Blob;
    stubFullCanvasContext();
    mockCanvasToBlobByCanvas({ working: savedCleanBlob, composite: bakedBlob });
    vi.spyOn(TextRenderer, 'renderText').mockImplementation(() => {});
    const textObjects = [textObject('t-1', 'Saved text')];
    const tree = createDefaultLayerTree({ textObjects });

    await act(async () => {
      root.render(
        <Studio
          jobId={jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={textObjects}
          initialLayerTree={tree}
          onSave={onSave}
        />
      );
    });
    await act(async () => {
      buttonByText('Save to DB').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        const stored = await db.images.get(imageId);
        expect(await stored?.bakedImageBlob?.text()).toBe('baked-page');
      });
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toBe(savedCleanBlob);
  });

  it('refreshes bakedImageBlob with the retranslated composite', async () => {
    const { jobId, imageId } = await seedPage({ colorTier: 'manga-colorization-v2' });
    const retranslatedBlob = new NodeBlob(['retranslated-raster'], { type: 'image/png' }) as unknown as Blob;
    const retranslatedBakedBlob = new NodeBlob(['retranslated-baked'], { type: 'image/png' }) as unknown as Blob;
    stubFullCanvasContext();
    mockCanvasToBlobByCanvas({ working: retranslatedBlob, composite: retranslatedBakedBlob });
    vi.spyOn(TextRenderer, 'renderText').mockImplementation(() => {});
    vi.mocked(requestStudioOcr).mockResolvedValue({
      inpaintedImage: document.createElement('img'),
      textObjects: [textObject('new-1', 'Fresh translation')],
    });

    await act(async () => {
      root.render(pageElement(jobId, vi.fn()));
    });
    await act(async () => {
      buttonByText('Retranslate').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        const stored = await db.images.get(imageId);
        expect(await stored?.bakedImageBlob?.text()).toBe('retranslated-baked');
      });
    });

    expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('retranslated-raster');
    expect((await db.translationJobs.get(jobId))?.colorTier).toBe('none');
  });

  it('refreshes bakedImageBlob with the colorized composite', async () => {
    const { jobId, imageId } = await seedPage({ colorTier: 'none' });
    const colorizedBlob = new NodeBlob(['colorized-raster'], { type: 'image/png' }) as unknown as Blob;
    const colorizedBakedBlob = new NodeBlob(['colorized-baked'], { type: 'image/png' }) as unknown as Blob;
    stubFullCanvasContext();
    mockCanvasToBlobByCanvas({ working: colorizedBlob, composite: colorizedBakedBlob });
    vi.mocked(requestStudioColorize).mockResolvedValue(document.createElement('img'));

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(pageElement(jobId, vi.fn()));
    });
    await act(async () => {
      buttonByText('Colorize test').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        const stored = await db.images.get(imageId);
        expect(await stored?.bakedImageBlob?.text()).toBe('colorized-baked');
      });
    });

    expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('colorized-raster');
  });

  it('keeps the colorized state and colorTier when undoing a recolorize and saving', async () => {
    const { jobId, imageId } = await seedPage({ colorTier: 'manga-colorization-v2' });
    const onSave = vi.fn(async () => {});
    const recolorizedBlob = new NodeBlob(['recolorized-raster'], { type: 'image/png' }) as unknown as Blob;
    stubFullCanvasContext();
    mockCanvasToBlob(recolorizedBlob);
    vi.spyOn(TextRenderer, 'renderText').mockImplementation(() => {});
    vi.mocked(requestStudioColorize).mockResolvedValue(document.createElement('img'));

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(
        <Studio
          jobId={jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onSave={onSave}
        />
      );
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(container.querySelector('[data-testid="page-colorized"]')?.textContent).toBe('true');
      });
    });

    await act(async () => {
      buttonByText('Colorize test').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('recolorized-raster');
      });
    });

    await act(async () => {
      buttonByText('Undo').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('old-raster');
      });
    });
    expect(container.querySelector('[data-testid="page-colorized"]')?.textContent).toBe('true');

    await act(async () => {
      buttonByText('Save to DB').click();
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(onSave).toHaveBeenCalledTimes(1);
      });
    });
    expect((await db.translationJobs.get(jobId))?.colorTier).toBe('manga-colorization-v2');
  });

  it('persists retranslate undo and redo to the stored page', async () => {
    const { jobId, imageId } = await seedPage({ colorTier: 'manga-colorization-v2' });
    const retranslatedBlob = new NodeBlob(['retranslated-raster'], { type: 'image/png' }) as unknown as Blob;
    const onTranslatedImageBlobUpdated = vi.fn();
    stubCanvasContext();
    mockCanvasToBlob(retranslatedBlob);
    vi.mocked(requestStudioOcr).mockResolvedValue({
      inpaintedImage: document.createElement('img'),
      textObjects: [textObject('new-1', 'Fresh translation')],
    });

    await act(async () => {
      root.render(pageElement(jobId, onTranslatedImageBlobUpdated));
    });
    await act(async () => {
      buttonByText('Retranslate').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        expect(await db.textBlocks.where({ imageId }).count()).toBe(1);
        expect((await db.translationJobs.get(jobId))?.colorTier).toBe('none');
      });
    });
    expect(await db.pageLayers.get(imageId)).toBeDefined();

    await act(async () => {
      buttonByText('Undo').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('old-raster');
        expect(onTranslatedImageBlobUpdated).toHaveBeenCalledTimes(2);
      });
    });
    expect(await db.textBlocks.where({ imageId }).count()).toBe(0);
    expect(await db.pageLayers.get(imageId)).toBeUndefined();
    expect((await db.translationJobs.get(jobId))?.colorTier).toBe('manga-colorization-v2');
    const restoredBlob = onTranslatedImageBlobUpdated.mock.calls[1][1] as Blob;
    expect(await restoredBlob.text()).toBe('old-raster');

    await act(async () => {
      buttonByText('Redo').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('retranslated-raster');
      });
    });
    expect(await db.textBlocks.where({ imageId }).count()).toBe(1);
    expect(await db.pageLayers.get(imageId)).toBeDefined();
    expect((await db.translationJobs.get(jobId))?.colorTier).toBe('none');
  });

  it('persists colorize undo and redo to the stored page', async () => {
    const { jobId, imageId } = await seedPage({ colorTier: 'none' });
    const colorizedBlob = new NodeBlob(['colorized-raster'], { type: 'image/png' }) as unknown as Blob;
    stubCanvasContext();
    mockCanvasToBlob(colorizedBlob);
    vi.mocked(requestStudioColorize).mockResolvedValue(document.createElement('img'));

    await act(async () => {
      studioStore.setState({ activeTool: 'color' });
      root.render(pageElement(jobId, vi.fn()));
    });
    await act(async () => {
      buttonByText('Colorize test').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        expect((await db.translationJobs.get(jobId))?.colorTier).toBe('manga-colorization-v2');
      });
    });

    await act(async () => {
      buttonByText('Undo').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('old-raster');
      });
    });
    expect((await db.translationJobs.get(jobId))?.colorTier).toBe('none');
    expect(container.querySelector('[data-testid="page-colorized"]')?.textContent).toBe('false');

    await act(async () => {
      buttonByText('Redo').click();
    });
    await act(async () => {
      await vi.waitFor(async () => {
        expect(await (await db.images.get(imageId))?.translatedImageBlob?.text()).toBe('colorized-raster');
      });
    });
    expect((await db.translationJobs.get(jobId))?.colorTier).toBe('manga-colorization-v2');
    expect(container.querySelector('[data-testid="page-colorized"]')?.textContent).toBe('true');
  });
});

describe('Studio save failure reporting', () => {
  it('reports failure and re-enables Save when onSave rejects', async () => {
    const onSave = vi.fn(async () => {
      throw new Error('disk full');
    });
    stubCanvasContext();
    mockCanvasToBlob(new Blob(['clean'], { type: 'image/png' }));

    await act(async () => {
      root.render(
        <Studio
          originalImage={null}
          cleanedImage={null}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onSave={onSave}
        />
      );
    });

    await act(async () => {
      buttonByText('Save to DB').click();
    });

    await act(async () => {
      await vi.waitFor(() => {
        expect(container.querySelector('[role="status"]')?.textContent ?? '').toContain('Failed to save changes');
      });
    });
    expect(container.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Saved changes to library!');
    expect(buttonByText('Save to DB').disabled).toBe(false);
  });

  it('reports failure and re-enables Save when the canvas cannot be encoded', async () => {
    const onSave = vi.fn(async () => {});
    stubCanvasContext();
    mockCanvasToBlob(null);

    await act(async () => {
      root.render(
        <Studio
          originalImage={null}
          cleanedImage={null}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onSave={onSave}
        />
      );
    });

    await act(async () => {
      buttonByText('Save to DB').click();
    });

    await act(async () => {
      await vi.waitFor(() => {
        expect(container.querySelector('[role="status"]')?.textContent ?? '').toContain('Failed to save changes');
      });
    });
    expect(onSave).not.toHaveBeenCalled();
    expect(buttonByText('Save to DB').disabled).toBe(false);
  });

  it('discards Save when the page switches during encoding', async () => {
    const pageA = await seedPage();
    const pageB = await seedPage();
    const onSave = vi.fn(async () => {});
    stubCanvasContext();
    const deferred = deferCanvasToBlob();

    await act(async () => {
      root.render(
        <Studio
          jobId={pageA.jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onSave={onSave}
        />
      );
    });
    await act(async () => {
      buttonByText('Save to DB').click();
    });
    await deferred.waitForPending();

    await act(async () => {
      root.render(
        <Studio
          jobId={pageB.jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onSave={onSave}
        />
      );
    });
    await act(async () => {
      deferred.resolve(new NodeBlob(['stale-save'], { type: 'image/png' }) as unknown as Blob);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(onSave).not.toHaveBeenCalled();
    expect(buttonByText('Save to DB').disabled).toBe(false);
  });

  it('does not show Save failure toast on the new page after a switch during onSave', async () => {
    const pageA = await seedPage();
    const pageB = await seedPage();
    let rejectOnSave!: (err: Error) => void;
    const onSave = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          rejectOnSave = reject;
        })
    );
    stubCanvasContext();
    mockCanvasToBlob(new NodeBlob(['clean'], { type: 'image/png' }) as unknown as Blob);

    await act(async () => {
      root.render(
        <Studio
          jobId={pageA.jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onSave={onSave}
        />
      );
    });
    await act(async () => {
      buttonByText('Save to DB').click();
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(onSave).toHaveBeenCalledTimes(1);
      });
    });
    await act(async () => {
      root.render(
        <Studio
          jobId={pageB.jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onSave={onSave}
        />
      );
    });
    await act(async () => {
      rejectOnSave(new Error('disk full'));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const toast = container.querySelector('[role="status"]')?.textContent ?? '';
    expect(toast).not.toContain('Failed to save changes');
    expect(buttonByText('Save to DB').disabled).toBe(false);
  });

  it('refreshes the old page preview when Save commits after a page switch', async () => {
    const pageA = await seedPage();
    const pageB = await seedPage();
    let resolveOnSave!: () => void;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveOnSave = resolve;
        })
    );
    stubCanvasContext();
    mockCanvasToBlob(new NodeBlob(['saved-a'], { type: 'image/png' }) as unknown as Blob);

    await act(async () => {
      root.render(
        <Studio
          jobId={pageA.jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onSave={onSave}
        />
      );
    });
    await act(async () => {
      buttonByText('Save to DB').click();
    });
    await act(async () => {
      await vi.waitFor(() => {
        expect(onSave).toHaveBeenCalledTimes(1);
      });
    });
    await act(async () => {
      root.render(
        <Studio
          jobId={pageB.jobId}
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
          onSave={onSave}
        />
      );
    });
    thumbnailHarness.invalidateJobThumbnail.mockClear();
    await act(async () => {
      resolveOnSave();
      await vi.waitFor(() => {
        expect(thumbnailHarness.invalidateJobThumbnail).toHaveBeenCalledWith(pageA.jobId);
      });
    });

    expect(thumbnailHarness.invalidateJobThumbnail).toHaveBeenCalledWith(pageA.jobId);
    expect(container.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Saved changes to library!');
    expect(buttonByText('Save to DB').disabled).toBe(false);
  });
});

describe('Studio image export failure reporting', () => {
  it('shows an error toast when encoding the exported image fails', async () => {
    stubFullCanvasContext();
    mockCanvasToBlob(null);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await act(async () => {
      root.render(
        <Studio
          originalImage={document.createElement('img')}
          cleanedImage={document.createElement('img')}
          initialTextObjects={[]}
          initialLayerTree={createDefaultLayerTree()}
        />
      );
    });

    await act(async () => {
      buttonByText('Export').click();
    });
    await act(async () => {
      buttonByText('Download PNG').click();
    });

    await act(async () => {
      await vi.waitFor(() => {
        expect(container.querySelector('[role="status"]')?.textContent ?? '').toContain(
          'Failed to encode canvas to blob'
        );
      });
    });
    expect(consoleError).toHaveBeenCalledWith('[Studio] Image export failed:', expect.any(Error));
    consoleError.mockRestore();
  });
});
