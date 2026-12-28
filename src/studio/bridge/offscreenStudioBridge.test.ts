import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestStudioColorize, requestStudioInpaint, requestStudioOcr } from './offscreenStudioBridge';
import { prepareInitialTextObject } from '../canvas/studioTypeset';
import { studioStore } from '../state/studioStore';
import type { TextObject } from '../types';

vi.mock('../canvas/studioTypeset', () => ({
  prepareInitialTextObject: vi.fn((object: TextObject) => object.lines?.length
    ? object : { ...object, fontSize: 15, lines: ['canonical', 'layout'] }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  studioStore.setState({ globalTypesetMode: 'simple' });
  vi.stubGlobal('chrome', { runtime: { sendMessage: vi.fn() } });
  vi.stubGlobal('Image', class {
    onload?: () => void;
    /** Resolves image loading without depending on a browser decoder. */
    set src(_value: string) { this.onload?.(); }
  });
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('Studio OCR initial layout boundary', () => {
  it.each([false, true])('prepares missing layout for translate=%s even with global Simple Wrap', async (translate) => {
    const response = {
      status: 'success', inpaintedPatchBase64: 'data:image/png;base64,clean',
      textObjects: [{ id: 'ocr', x: 3, y: 4, width: 150, height: 90, text: 'OCR text', originalText: 'source', rotation: 12 }],
    };
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1](response);
    });
    const canvas = { toDataURL: () => 'data:image/png;base64,source' } as HTMLCanvasElement;
    const result = await requestStudioOcr(canvas, { x: 3, y: 4, width: 150, height: 90 }, {
      translate,
      ocrEngineId: 'v6-medium',
      inpaintEngineId: 'telea',
      translationEngineId: 'cloudflare-translate',
    });
    expect(prepareInitialTextObject).toHaveBeenCalledOnce();
    expect(result.textObjects[0].lines).toEqual(['canonical', 'layout']);
    expect(result.textObjects[0].fontSize).toBe(15);
    expect(result.textObjects[0].typesetMode).toBeUndefined();
    expect(result.textObjects[0].rotation).toBe(12);
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      target: 'background', source: 'studio', request: true, type: 'STUDIO_OCR',
      payload: expect.objectContaining({
        translate,
        ocrEngineId: 'v6-medium',
        inpaintEngineId: 'telea',
        translationEngineId: 'cloudflare-translate',
      }),
    }), expect.any(Function));
  });

  it('preserves the generated-layout provenance marker from offscreen responses', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success', inpaintedPatchBase64: 'data:image/png;base64,clean', textObjects: [{
        id: 'generated', x: 0, y: 0, width: 100, height: 80, text: 'Ready', originalText: 'Prêt',
        lines: ['Rea', 'dy'], textFromGeneratedLines: true,
      }] });
    });
    const result = await requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 });
    expect(result.textObjects[0].textFromGeneratedLines).toBe(true);
  });

  it('retains existing layout, curvature, and per-object editing preference from OCR responses', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success', inpaintedPatchBase64: 'data:image/png;base64,clean', textObjects: [{
        id: 'prepared', x: 0, y: 0, width: 100, height: 80, text: 'Already laid out', originalText: 'source',
        lines: ['Already', 'laid out'], lineSpacing: 19, fontSize: 17, fontFamily: 'persisted-font', typesetMode: 'contour',
        borderRadius: 24, isRounded: true, bold: true, targetLang: 'de',
      }] });
    });
    const result = await requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 });
    expect(result.textObjects[0]).toMatchObject({
      lines: ['Already', 'laid out'], lineSpacing: 19, fontSize: 17, fontFamily: 'persisted-font', typesetMode: 'contour',
      borderRadius: 24, isRounded: true, bold: true, targetLang: 'de',
    });
  });

  it('forwards typography fields and keeps legacy fallbacks for older responses', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({
        status: 'success',
        inpaintedPatchBase64: 'data:image/png;base64,clean',
        textObjects: [
          {
            id: 'styled', x: 0, y: 0, width: 100, height: 80, text: 'Styled', originalText: 'src',
            italic: true, align: 'left', strokeWidth: 0, strokeColor: 'transparent',
          },
          {
            id: 'legacy', x: 10, y: 10, width: 100, height: 80, text: 'Legacy', originalText: 'src',
          },
        ],
      });
    });

    const result = await requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 });

    expect(result.textObjects[0]).toMatchObject({
      italic: true,
      align: 'left',
      strokeWidth: 0,
      strokeColor: 'transparent',
    });
    expect(result.textObjects[1]).toMatchObject({
      italic: false,
      align: 'center',
      strokeWidth: 2,
      strokeColor: '#ffffff',
    });
  });

  it('forwards project and job identity so background can resolve Studio story context', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({
        status: 'success',
        inpaintedPatchBase64: 'data:image/png;base64,clean',
        textObjects: [{ id: 'ocr', x: 0, y: 0, width: 100, height: 80, text: 'OCR', originalText: 'src' }],
      });
    });

    await requestStudioOcr(
      { toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 },
      { projectId: 7, jobId: 42, translationEngineId: 'api-1' },
    );

    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'STUDIO_OCR',
      payload: expect.objectContaining({
        projectId: 7,
        jobId: 42,
        translationEngineId: 'api-1',
      }),
    }), expect.any(Function));
  });

  it('omits project and job identity when the caller does not provide them', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({
        status: 'success',
        inpaintedPatchBase64: 'data:image/png;base64,clean',
        textObjects: [{ id: 'ocr', x: 0, y: 0, width: 100, height: 80, text: 'OCR', originalText: 'src' }],
      });
    });

    await requestStudioOcr(
      { toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 },
    );

    const payload = (chrome.runtime.sendMessage as any).mock.calls[0][0].payload;
    expect(payload).not.toHaveProperty('projectId');
    expect(payload).not.toHaveProperty('jobId');
  });

  it('returns an empty textObjects list when the response omits textObjects', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success', inpaintedPatchBase64: 'data:image/png;base64,clean' });
    });
    const result = await requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 });
    expect(result.textObjects).toEqual([]);
  });

  it('falls back to the height-based fontSize formula at its floor, midpoint, and ceiling', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({
        status: 'success',
        inpaintedPatchBase64: 'data:image/png;base64,clean',
        textObjects: [
          { id: 'short', x: 0, y: 0, width: 100, height: 20, text: 'A', originalText: 'A' },
          { id: 'mid', x: 0, y: 0, width: 100, height: 50, text: 'B', originalText: 'B' },
          { id: 'tall', x: 0, y: 0, width: 100, height: 100, text: 'C', originalText: 'C' },
          { id: 'zero', x: 0, y: 0, width: 100, height: 50, text: 'D', originalText: 'D', fontSize: 0 },
          { id: 'negative', x: 0, y: 0, width: 100, height: 50, text: 'E', originalText: 'E', fontSize: -5 },
        ],
      });
    });
    await requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 });
    expect(vi.mocked(prepareInitialTextObject).mock.calls.map(([object]) => object.fontSize)).toEqual([12, 20, 32, 20, 20]);
  });

  it('defaults isSkipped, isArtwork, isVertical, and rotation and forwards contour evidence', async () => {
    const contour = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({
        status: 'success',
        inpaintedPatchBase64: 'data:image/png;base64,clean',
        textObjects: [
          { id: 'plain', x: 0, y: 0, width: 100, height: 80, text: 'Plain', originalText: 'src' },
          {
            id: 'flagged', x: 0, y: 0, width: 100, height: 80, text: 'Flagged', originalText: 'src',
            isSkipped: true, isArtwork: true, isVertical: true, rotation: 12, contourPoints: contour,
          },
        ],
      });
    });
    const result = await requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 });
    expect(result.textObjects[0]).toMatchObject({ isSkipped: false, isArtwork: false, isVertical: false, rotation: 0 });
    expect(result.textObjects[1]).toMatchObject({
      isSkipped: true,
      isArtwork: true,
      isVertical: true,
      rotation: 12,
      contourPoints: contour,
      originalContourPoints: contour,
      detectedWidth: 100,
      detectedHeight: 80,
    });
  });

  it('rejects with the offscreen error message', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'error', error: 'OCR exploded' });
    });
    await expect(requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 })).rejects.toThrow('OCR exploded');
  });

  it('rejects with the default message when inpaintedPatchBase64 is missing', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success', textObjects: [] });
    });
    await expect(requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 })).rejects.toThrow('Studio OCR failed in offscreen document');
  });

  it('rejects with chrome.runtime.lastError when the message port fails', async () => {
    (chrome.runtime as unknown as { lastError?: { message: string } }).lastError = { message: 'port closed' };
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1](undefined);
    });
    await expect(requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 })).rejects.toThrow('port closed');
  });

  it('rejects with No response from offscreen engine when the callback receives nothing', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1](undefined);
    });
    await expect(requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 })).rejects.toThrow('No response from offscreen engine');
  });

  it('rejects when the returned patch image fails to decode', async () => {
    vi.stubGlobal('Image', class {
      onerror?: () => void;
      set src(_value: string) { this.onerror?.(); }
    });
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success', inpaintedPatchBase64: 'data:image/png;base64,broken', textObjects: [] });
    });
    await expect(requestStudioOcr({ toDataURL: () => 'source' } as HTMLCanvasElement,
      { x: 0, y: 0, width: 100, height: 80 })).rejects.toThrow('Failed to decode base64 image patch');
  });
});

describe('requestStudioInpaint', () => {
  const patchCanvas = { toDataURL: vi.fn(() => 'data:image/png;base64,patch') } as unknown as HTMLCanvasElement;
  const maskCanvas = { toDataURL: vi.fn(() => 'data:image/png;base64,mask') } as unknown as HTMLCanvasElement;
  const bbox = { x: 5, y: 6, width: 40, height: 30 };

  it('sends the patch, mask, dimensions, and engine id and returns the decoded image', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success', inpaintedPatchBase64: 'data:image/png;base64,clean' });
    });
    const image = await requestStudioInpaint(patchCanvas, maskCanvas, bbox, 'lama-manga');
    expect(image).toBeInstanceOf(Image);
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      target: 'background', source: 'studio', request: true, type: 'STUDIO_INPAINT',
      payload: {
        imagePatchBase64: 'data:image/png;base64,patch',
        maskPatchBase64: 'data:image/png;base64,mask',
        width: 40,
        height: 30,
        engineId: 'lama-manga',
      },
    }), expect.any(Function));
  });

  it('rejects with the offscreen error message', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'error', error: 'Inpaint exploded' });
    });
    await expect(requestStudioInpaint(patchCanvas, maskCanvas, bbox)).rejects.toThrow('Inpaint exploded');
  });

  it('rejects with the default message when inpaintedPatchBase64 is missing', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success' });
    });
    await expect(requestStudioInpaint(patchCanvas, maskCanvas, bbox)).rejects.toThrow('Studio Inpaint failed in offscreen document');
  });

  it('rejects with chrome.runtime.lastError when the message port fails', async () => {
    (chrome.runtime as unknown as { lastError?: { message: string } }).lastError = { message: 'port closed' };
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1](undefined);
    });
    await expect(requestStudioInpaint(patchCanvas, maskCanvas, bbox)).rejects.toThrow('port closed');
  });

  it('rejects with No response from offscreen engine when the callback receives nothing', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1](undefined);
    });
    await expect(requestStudioInpaint(patchCanvas, maskCanvas, bbox)).rejects.toThrow('No response from offscreen engine');
  });

  it('rejects when the returned patch image fails to decode', async () => {
    vi.stubGlobal('Image', class {
      onerror?: () => void;
      set src(_value: string) { this.onerror?.(); }
    });
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success', inpaintedPatchBase64: 'data:image/png;base64,broken' });
    });
    await expect(requestStudioInpaint(patchCanvas, maskCanvas, bbox)).rejects.toThrow('Failed to decode base64 image patch');
  });
});

describe('requestStudioColorize', () => {
  const canvas = { toDataURL: vi.fn(() => 'data:image/png;base64,page') } as unknown as HTMLCanvasElement;

  it('sends the page image and color tier and returns the decoded image', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success', colorizedBase64: 'data:image/png;base64,colorized' });
    });
    const image = await requestStudioColorize(canvas, 'manga-colorization-v2');
    expect(image).toBeInstanceOf(Image);
    expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      target: 'background', source: 'studio', request: true, type: 'STUDIO_COLORIZE',
      payload: { imageBase64: 'data:image/png;base64,page', colorTier: 'manga-colorization-v2' },
    }), expect.any(Function));
  });

  it('rejects with the offscreen error message', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'error', error: 'Colorize exploded' });
    });
    await expect(requestStudioColorize(canvas)).rejects.toThrow('Colorize exploded');
  });

  it('rejects with the default message when colorizedBase64 is missing', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success' });
    });
    await expect(requestStudioColorize(canvas)).rejects.toThrow('Studio Colorize failed in offscreen document');
  });

  it('rejects with chrome.runtime.lastError when the message port fails', async () => {
    (chrome.runtime as unknown as { lastError?: { message: string } }).lastError = { message: 'port closed' };
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1](undefined);
    });
    await expect(requestStudioColorize(canvas)).rejects.toThrow('port closed');
  });

  it('rejects with No response from colorization engine when the callback receives nothing', async () => {
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1](undefined);
    });
    await expect(requestStudioColorize(canvas)).rejects.toThrow('No response from colorization engine');
  });

  it('rejects when the returned colorized image fails to decode', async () => {
    vi.stubGlobal('Image', class {
      onerror?: () => void;
      set src(_value: string) { this.onerror?.(); }
    });
    vi.spyOn(chrome.runtime, 'sendMessage').mockImplementation((...args: any[]) => {
      args[1]({ status: 'success', colorizedBase64: 'data:image/png;base64,broken' });
    });
    await expect(requestStudioColorize(canvas)).rejects.toThrow('Failed to decode base64 image patch');
  });
});
