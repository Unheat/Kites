import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  renderFullCompositeCanvas,
  downloadCanvasAsFile,
  copyCanvasToClipboard,
} from './compositeExport';
import { TextRenderer } from './TextRenderer';
import type { TextObject, ImageLayer } from '../types';

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

afterEach(() => {
  vi.restoreAllMocks();
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
  } else {
    delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  }
});

/** Stubs every canvas 2D context lookup with the supplied drawing surface. */
function mock2dContext(context: Record<string, unknown> | null): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((contextId: string) =>
    contextId === '2d' ? context : null) as any);
}

/** Stubs the anchor click, object URL, and timer hooks used by file downloads. */
function stubDownloadDom() {
  const click = vi.fn();
  const anchors: HTMLAnchorElement[] = [];
  const origCreateElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
    const el = origCreateElement(tagName);
    if (tagName === 'a') {
      el.click = click;
      anchors.push(el as HTMLAnchorElement);
    }
    return el;
  }) as typeof document.createElement);
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url');
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
    fn();
    return 0;
  }) as any);
  return { click, anchors, createObjectURL, revokeObjectURL, setTimeoutSpy };
}

describe('compositeExport', () => {
  it('composites background canvas and visible text objects in translated mode', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 400;
    bgCanvas.height = 600;

    const textObjects: TextObject[] = [
      {
        id: 'tb-1',
        x: 50,
        y: 50,
        width: 120,
        height: 60,
        text: 'Hello world',
        fontSize: 16,
        fontFamily: 'sans-serif',
        color: '#000000',
        isVisible: true,
      },
      {
        id: 'tb-skipped',
        x: 200,
        y: 200,
        width: 100,
        height: 40,
        text: 'Filtered text',
        fontSize: 14,
        fontFamily: 'sans-serif',
        color: '#000000',
        isVisible: true,
        isSkipped: true,
      },
      {
        id: 'tb-hidden',
        x: 200,
        y: 300,
        width: 100,
        height: 40,
        text: 'Hidden text',
        fontSize: 14,
        fontFamily: 'sans-serif',
        color: '#000000',
        isVisible: false,
      },
      {
        id: 'tb-artwork',
        x: 10,
        y: 320,
        width: 100,
        height: 40,
        text: 'Preserved SFX',
        fontSize: 14,
        fontFamily: 'sans-serif',
        color: '#000000',
        isVisible: true,
        isArtwork: true,
      },
    ];

    const imageLayers: ImageLayer[] = [];

    // Preserve-pair invariant: artwork blocks keep their original ink on the
    // background plate, so the composite export must not paint over them.
    const renderTextSpy = vi.spyOn(TextRenderer, 'renderText');

    const result = renderFullCompositeCanvas(
      400,
      600,
      bgCanvas,
      null,
      'translated',
      imageLayers,
      textObjects
    );

    expect(result).toBeInstanceOf(HTMLCanvasElement);
    expect(result.width).toBe(400);
    expect(result.height).toBe(600);

    const renderedIds = renderTextSpy.mock.calls.map(([, obj]) => (obj as TextObject).id);
    expect(renderedIds).toContain('tb-1');
    expect(renderedIds).not.toContain('tb-skipped');
    expect(renderedIds).not.toContain('tb-hidden');
    expect(renderedIds).not.toContain('tb-artwork');
  });

  it('renders untouched raw image in original mode', () => {
    const bgCanvas = document.createElement('canvas');
    const img = new Image();

    // In jsdom canvas, stub drawImage to avoid native object check
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const drawImageMock = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, contextId: any) {
      const ctx = origGetContext.call(this, contextId) as any;
      if (ctx) {
        ctx.drawImage = drawImageMock;
      }
      return ctx;
    });

    const result = renderFullCompositeCanvas(
      500,
      700,
      bgCanvas,
      img,
      'original',
      [],
      []
    );

    expect(result.width).toBe(500);
    expect(result.height).toBe(700);
    expect(drawImageMock).toHaveBeenCalledTimes(1);
    expect(drawImageMock).toHaveBeenCalledWith(img, 0, 0);
    expect(drawImageMock).not.toHaveBeenCalledWith(bgCanvas, 0, 0);
  });

  it('renders clean artwork without text in inpainted mode', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 300;
    bgCanvas.height = 400;

    const textObjects: TextObject[] = [
      {
        id: 'tb-1',
        x: 10,
        y: 10,
        width: 100,
        height: 50,
        text: 'Should not appear',
        fontSize: 14,
        fontFamily: 'sans-serif',
        color: '#000000',
      },
    ];
    const renderTextSpy = vi.spyOn(TextRenderer, 'renderText');

    const result = renderFullCompositeCanvas(
      300,
      400,
      bgCanvas,
      null,
      'inpainted',
      [],
      textObjects
    );

    expect(result.width).toBe(300);
    expect(result.height).toBe(400);
    expect(renderTextSpy).not.toHaveBeenCalled();
  });

  it('uses the layer tree for visibility and z-order', () => {
    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 100;
    bgCanvas.height = 100;
    const textObjects: TextObject[] = [
      {
        id: 'tb-1',
        x: 10,
        y: 10,
        width: 80,
        height: 30,
        text: 'First',
        fontSize: 14,
        fontFamily: 'sans-serif',
        color: '#000000',
      },
      {
        id: 'tb-2',
        x: 20,
        y: 20,
        width: 80,
        height: 30,
        text: 'Second',
        fontSize: 14,
        fontFamily: 'sans-serif',
        color: '#000000',
      },
    ];
    const tree = {
      version: 1 as const,
      layers: [
        { id: 'layer:background', kind: 'background' as const, name: 'Original Scan', visible: true, locked: true, opacity: 1, blendMode: 'normal' as const },
        { id: 'layer:raster', kind: 'raster' as const, name: 'Cleaned Background', visible: true, locked: false, opacity: 1, blendMode: 'normal' as const },
        { id: 'layer:text:tb-2', kind: 'text' as const, name: 'Second', refId: 'tb-2', visible: true, locked: false, opacity: 1, blendMode: 'normal' as const },
        { id: 'layer:text:tb-1', kind: 'text' as const, name: 'First', refId: 'tb-1', visible: false, locked: false, opacity: 1, blendMode: 'normal' as const },
      ],
    };

    vi.restoreAllMocks();
    const renderTextSpy = vi.spyOn(TextRenderer, 'renderText');
    renderFullCompositeCanvas(100, 100, bgCanvas, null, 'translated', [], textObjects, tree);

    const renderedIds = renderTextSpy.mock.calls.map(([, obj]) => (obj as TextObject).id);
    expect(renderedIds).toEqual(['tb-2']);
    renderTextSpy.mockRestore();
  });

  it('triggers file download with specified filename and revokes the object URL', async () => {
    const canvas = document.createElement('canvas');
    const blob = new Blob(['mock'], { type: 'image/png' });
    canvas.toBlob = vi.fn((callback) => {
      callback(blob);
    });
    const dom = stubDownloadDom();

    await downloadCanvasAsFile(canvas, 'test-export.png', 'png');

    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png', 0.95);
    expect(dom.createObjectURL).toHaveBeenCalledWith(blob);
    expect(dom.anchors[0].download).toBe('test-export.png');
    expect(dom.anchors[0].href).toBe('blob:mock-url');
    expect(dom.click).toHaveBeenCalledTimes(1);
    expect(dom.revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
  });

  it('encodes JPEG exports with the requested quality', async () => {
    const canvas = document.createElement('canvas');
    canvas.toBlob = vi.fn((callback) => {
      callback(new Blob(['mock'], { type: 'image/jpeg' }));
    });
    const dom = stubDownloadDom();

    await downloadCanvasAsFile(canvas, 'page.jpg', 'jpeg', 0.8);

    expect(canvas.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.8);
    expect(dom.anchors[0].download).toBe('page.jpg');
  });

  it('rejects when the canvas cannot be encoded to a blob', async () => {
    const canvas = document.createElement('canvas');
    canvas.toBlob = vi.fn((callback) => {
      callback(null);
    });
    await expect(downloadCanvasAsFile(canvas, 'empty.png')).rejects.toThrow('Failed to encode canvas to blob');
  });

  it('writes PNG blob to clipboard when available', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 50;
    canvas.height = 50;

    canvas.toBlob = vi.fn((callback) => {
      callback(new Blob(['mock-data'], { type: 'image/png' }));
    });

    const clipboardWriteMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, {
      clipboard: {
        write: clipboardWriteMock,
      },
    });

    // Mock global ClipboardItem
    (globalThis as any).ClipboardItem = class MockClipboardItem {
      data: any;
      constructor(data: any) {
        this.data = data;
      }
    };

    const success = await copyCanvasToClipboard(canvas);
    expect(success).toBe(true);
    expect(clipboardWriteMock).toHaveBeenCalled();
  });

  it('returns false when the clipboard API is unavailable', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    expect(await copyCanvasToClipboard(document.createElement('canvas'))).toBe(false);
  });

  it('returns false when the canvas cannot be encoded to a blob', async () => {
    const clipboardWriteMock = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { write: clipboardWriteMock } });
    const canvas = document.createElement('canvas');
    canvas.toBlob = vi.fn((callback) => {
      callback(null);
    });
    expect(await copyCanvasToClipboard(canvas)).toBe(false);
    expect(clipboardWriteMock).not.toHaveBeenCalled();
  });

  it('returns false and warns when the clipboard write rejects', async () => {
    const error = new Error('denied');
    Object.assign(navigator, { clipboard: { write: vi.fn().mockRejectedValue(error) } });
    (globalThis as any).ClipboardItem = class MockClipboardItem {
      data: any;
      constructor(data: any) {
        this.data = data;
      }
    };
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const canvas = document.createElement('canvas');
    canvas.toBlob = vi.fn((callback) => {
      callback(new Blob(['mock'], { type: 'image/png' }));
    });
    expect(await copyCanvasToClipboard(canvas)).toBe(false);
    expect(warnSpy).toHaveBeenCalledWith('[Studio] Clipboard write error:', error);
  });

  it('composites visible image layers with transform, flip, and opacity while skipping hidden or bitmap-less layers', () => {
    const alphas: number[] = [];
    const ctx: Record<string, any> = {
      save: vi.fn(), restore: vi.fn(), translate: vi.fn(), rotate: vi.fn(), scale: vi.fn(),
      globalAlpha: 1,
    };
    ctx.drawImage = vi.fn(() => { alphas.push(ctx.globalAlpha); });
    mock2dContext(ctx);
    const bitmap = {} as ImageBitmap;
    const layers: ImageLayer[] = [
      { id: 'l1', src: 'a.png', imageBitmap: bitmap, x: 10, y: 20, width: 100, height: 50, rotation: 90, opacity: 0.5, flipH: true, flipV: false, isVisible: true },
      { id: 'l2', src: 'b.png', imageBitmap: bitmap, x: 0, y: 0, width: 10, height: 10, rotation: 0, opacity: 0.25, flipH: false, flipV: true, isVisible: true },
      { id: 'l3', src: 'c.png', imageBitmap: bitmap, x: 0, y: 0, width: 10, height: 10, rotation: 0, opacity: 1, flipH: false, flipV: false, isVisible: false },
      { id: 'l4', src: 'd.png', x: 0, y: 0, width: 10, height: 10, rotation: 0, opacity: 1, flipH: false, flipV: false, isVisible: true },
    ];

    renderFullCompositeCanvas(200, 200, null, null, 'translated', layers, []);

    expect(ctx.translate).toHaveBeenCalledWith(60, 45);
    expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2);
    expect(ctx.scale).toHaveBeenCalledWith(-1, 1);
    expect(ctx.scale).toHaveBeenCalledWith(1, -1);
    expect(alphas).toEqual([0.5, 0.25]);
    expect(ctx.drawImage).toHaveBeenCalledTimes(2);
    expect(ctx.drawImage).toHaveBeenNthCalledWith(1, bitmap, -50, -25, 100, 50);
    expect(ctx.drawImage).toHaveBeenNthCalledWith(2, bitmap, -5, -5, 10, 10);
  });

  it('falls through to the background canvas in original mode when originalImage is null', () => {
    const ctx = { drawImage: vi.fn() };
    mock2dContext(ctx);
    const bgCanvas = document.createElement('canvas');

    renderFullCompositeCanvas(100, 80, bgCanvas, null, 'original', [], []);

    expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    expect(ctx.drawImage).toHaveBeenCalledWith(bgCanvas, 0, 0);
  });

  it('warps text objects through the mesh renderer', () => {
    const ctx = {
      save: vi.fn(), restore: vi.fn(), translate: vi.fn(), transform: vi.fn(), drawImage: vi.fn(),
      fillText: vi.fn(), measureText: vi.fn(() => ({ width: 40 })),
    };
    mock2dContext(ctx);
    const obj: TextObject = {
      id: 'warped', x: 10, y: 20, width: 100, height: 50, text: 'Warped',
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
      warpPreset: 'arch', quadPoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
    };

    renderFullCompositeCanvas(200, 200, null, null, 'translated', [], [obj]);

    expect(ctx.fillText).toHaveBeenCalledWith('Warped', expect.any(Number), expect.any(Number));
    expect(ctx.transform).toHaveBeenCalledTimes(20);
    expect(ctx.translate).toHaveBeenCalledWith(10, 20);
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 0, 0, 100, 2.5, 0, 0, 100, 2.5);
  });

  it('returns a blank canvas when the 2D context is unavailable', () => {
    mock2dContext(null);
    const result = renderFullCompositeCanvas(120, 80, document.createElement('canvas'), null, 'translated', [], []);
    expect(result).toBeInstanceOf(HTMLCanvasElement);
    expect(result.width).toBe(120);
    expect(result.height).toBe(80);
  });
});
