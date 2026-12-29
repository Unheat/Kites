import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCanvas } from 'canvas';
import { DEFAULT_POPUP_STATE, type StudioOcrPayload } from '../../shared/types';
import type { OcrResult } from '../engines/ocr/BaseOcrEngine';
import { runStudioOcr, type StudioOcrDependencies } from './StudioOcr';

const colorMock = vi.hoisted(() => ({ detect: vi.fn() }));
vi.mock('../utils/textColorDetection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/textColorDetection')>();
  return { ...actual, detectBlockTextColors: colorMock.detect };
});

const ORIGINAL_PATCH = 'data:image/png;base64,b3JpZ2luYWw=';
const EDITED_PATCH = 'data:image/png;base64,ZWRpdGVk';
const CLEAN_PATCH = 'data:image/png;base64,Y2xlYW4=';
const originalBuffer = new Uint8Array([1, 2, 3]).buffer;
const editedBuffer = new Uint8Array([4, 5, 6]).buffer;
const cleanedBuffer = new Uint8Array([7, 8, 9]).buffer;
const polygon = [{ x: 10, y: 15 }, { x: 60, y: 10 }, { x: 65, y: 45 }, { x: 15, y: 50 }];
const rawPolygons = [
  [{ x: 15, y: 17 }, { x: 50, y: 17 }, { x: 50, y: 27 }, { x: 15, y: 27 }],
  [{ x: 17, y: 32 }, { x: 55, y: 32 }, { x: 55, y: 42 }, { x: 17, y: 42 }],
];
const payload: StudioOcrPayload = {
  imagePatchBase64: ORIGINAL_PATCH, width: 100, height: 80, offsetX: 200, offsetY: 300,
};
const popupState = {
  ...DEFAULT_POPUP_STATE, activeOcrId: 'v6-medium', activeInpaintId: 'telea',
  activeEngineId: 'gg-translate', sourceLang: 'ja', targetLang: 'vi',
};

/** Builds a faithful merged OcrManager result with raw line masks and irrelevant box geometry.
 * @returns Parallel-array result as emitted by OcrManager.processImage.
 */
function ocrResult(): OcrResult {
  return {
    texts: ['こんにちは'], polygons: [polygon], rawPolygons,
    boxes: [{ x: 0, y: 0, w: 100, h: 80 }], scores: [0.95],
    directions: ['h'], fontSizes: [14], angles: [-5.710593137499643], lineCounts: [2],
    maskRawCanvas: { diagnosticOnly: true },
  };
}

/** Creates mocked inference services without loading browser models.
 * @returns Service dependencies and independently observable mock methods.
 */
function createDependencies() {
  const processImage = vi.fn().mockResolvedValue(ocrResult());
  const eraseText = vi.fn().mockResolvedValue(cleanedBuffer);
  const processTranslation = vi.fn().mockResolvedValue(['Xin chào']);
  const getPopupState = vi.fn().mockResolvedValue(popupState);
  const getInpaintManager = vi.fn(() => ({ eraseText }));
  const blobToBase64 = vi.fn().mockResolvedValue(CLEAN_PATCH);
  const dependencies: StudioOcrDependencies = {
    getPopupState, getOcrManager: () => ({ processImage }), getInpaintManager,
    translationManager: { processTranslation }, blobToBase64,
  };
  return { dependencies, processImage, eraseText, processTranslation, getPopupState, getInpaintManager, blobToBase64 };
}

let mocks: ReturnType<typeof createDependencies>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  mocks = createDependencies();
  colorMock.detect.mockReset().mockResolvedValue([]);
  fetchMock = vi.fn(async (url: string) => ({
    ok: true, status: 200,
    arrayBuffer: async () => url === EDITED_PATCH ? editedBuffer : originalBuffer,
  }));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Studio OCR independent optional steps', () => {
  it.each([
    [true, true], [true, false], [false, true], [false, false],
  ])('translate=%s inpaint=%s calls only enabled services', async (translate, inpaint) => {
    const response = await runStudioOcr({ ...payload, translate, inpaint }, mocks.dependencies);
    expect(mocks.processTranslation).toHaveBeenCalledTimes(translate ? 1 : 0);
    expect(mocks.getInpaintManager).toHaveBeenCalledTimes(inpaint ? 1 : 0);
    expect(mocks.eraseText).toHaveBeenCalledTimes(inpaint ? 1 : 0);
    expect(mocks.blobToBase64).toHaveBeenCalledTimes(inpaint ? 1 : 0);
    expect(response.inpaintedPatchBase64).toBe(inpaint ? CLEAN_PATCH : ORIGINAL_PATCH);
    expect(response.textObjects[0]).toMatchObject({ text: translate ? 'Xin chào' : 'こんにちは', originalText: 'こんにちは' });
  });

  it('defaults both missing flags to true and honors popup settings', async () => {
    const response = await runStudioOcr(payload, mocks.dependencies);
    // Balloon ownership is resolved inside the OCR stage, so the client options travel as a fifth
    // argument (undefined here: this fixture has no bubble tier enabled).
    expect(mocks.processImage.mock.calls[0].slice(0, 3)).toEqual([originalBuffer, 'v6-medium', {
      sourceLang: 'ja', pageWidth: 100, pageHeight: 80, sfxPolicy: 'preserve',
    }]);
    expect(mocks.processTranslation).toHaveBeenCalledWith(['こんにちは'], 'ja', 'vi', undefined, popupState);
    expect(mocks.eraseText).toHaveBeenCalledWith(originalBuffer, rawPolygons, 'telea');
    expect(response.inpaintedPatchBase64).toBe(CLEAN_PATCH);
  });

  it('flags preserved artwork so Studio keeps the original ink', async () => {
    mocks.processImage.mockImplementation(async (...args: any[]) => {
      const options = args[4] as { partitionLines?: (lines: any[]) => Promise<number[]> } | undefined;
      if (options?.partitionLines) {
        await options.partitionLines([{ box: { x: 0, y: 0, w: 10, h: 10 }, polygon: [], text: '', score: 1, fontSize: 10, direction: 'h' }]);
      }
      return {
        texts: ['ドン'],
        polygons: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]],
        boxes: [{ x: 0, y: 0, w: 10, h: 10 }],
        rawPolygons: [],
        artwork: [{ index: 0, kind: 'sound-effect' }],
        groupLineIndices: [[0]],
      };
    });
    const response = await runStudioOcr({ ...payload, inpaint: false }, mocks.dependencies);
    expect(response.textObjects[0]).toMatchObject({ isArtwork: true });
  });

  it.each([
    {
      name: 'never sends artwork regions to the translator',
      texts: ['ドン', 'テスト'],
      translated: ['Test'],
      expectedTranslationInput: ['テスト'],
      expectedObjects: [['ドン', 'ドン', true], ['Test', 'テスト', false]],
    },
    {
      name: 'skips the translator entirely when every region is artwork',
      texts: ['ドン'],
      translated: [],
      expectedTranslationInput: null,
      expectedObjects: [['ドン', 'ドン', true]],
    },
  ])('$name', async ({ texts, translated, expectedTranslationInput, expectedObjects }) => {
    mocks.processImage.mockResolvedValue({
      texts,
      polygons: texts.map(() => polygon),
      boxes: texts.map(() => ({ x: 0, y: 0, w: 60, h: 60 })),
      rawPolygons: texts.length > 1 ? [polygon] : [],
      artwork: [{ index: 0, kind: 'sound-effect' }],
    });
    mocks.processTranslation.mockResolvedValue(translated);

    const response = await runStudioOcr({ ...payload, inpaint: false }, mocks.dependencies);

    // Studio never paints artwork, so translating the lettering buys tokens for text that is
    // discarded. The page pipeline already excludes these blocks; Studio must agree with it.
    if (expectedTranslationInput) {
      expect(mocks.processTranslation.mock.calls[0][0]).toEqual(expectedTranslationInput);
    } else {
      expect(mocks.processTranslation).not.toHaveBeenCalled();
    }
    expect(response.textObjects.map((object) => [object.text, object.originalText, object.isArtwork]))
      .toEqual(expectedObjects);
  });

  it('honors local engine overrides without mutating popup state', async () => {
    await runStudioOcr({ ...payload, ocrEngineId: 'v6-tiny', inpaintEngineId: 'simple', translationEngineId: 'local-custom' }, mocks.dependencies);
    expect(mocks.processImage.mock.calls[0][1]).toBe('v6-tiny');
    expect(mocks.eraseText.mock.calls[0][2]).toBe('simple');
    expect(mocks.processTranslation.mock.calls[0][4]).toEqual({ ...popupState, activeEngineId: 'local-custom' });
    expect(popupState.activeEngineId).toBe('gg-translate');
  });

  it('keeps legacy fallback tiers and automatic source-language context', async () => {
    mocks.getPopupState.mockResolvedValue({ ...popupState, activeOcrId: '', activeInpaintId: '', sourceLang: 'auto' });
    await runStudioOcr(payload, mocks.dependencies);
    expect(mocks.processImage.mock.calls[0][1]).toBe('v6-small');
    expect(mocks.processImage.mock.calls[0][2].sourceLang).toBeUndefined();
    expect(mocks.eraseText.mock.calls[0][2]).toBe('lama-manga');
  });
});

  describe('Studio OCR real result geometry and dual patch inputs', () => {
    it('uses merged polygons for page-space objects and raw polygons only for cleaning', async () => {
      const response = await runStudioOcr(payload, mocks.dependencies);
      const object = response.textObjects[0];
      expect(object).toMatchObject({
        id: expect.stringMatching(/^ocr-\d+-0$/),
        text: 'Xin chào', originalText: 'こんにちは',
        fontSize: ocrResult().fontSizes![0], isVertical: false, typesetMode: 'balloon',
      });
      // Free OCR boxes preserve detected size; contour fitting belongs only to accepted bubbles.
      expect(object.lines).toBeUndefined();
      // Centered unrotated rectangle (edge-midpoint dimensions), not the rotated AABB.
      expect(object.x).toBeCloseTo(212.3753, 4);
      expect(object.y).toBeCloseTo(312.3223, 4);
      expect(object.width).toBeCloseTo(50.2494, 4);
      expect(object.height).toBeCloseTo(35.3553, 4);
      expect(object.rotation).toBeCloseTo(-5.710593137499643, 10);
    expect(mocks.eraseText).toHaveBeenCalledWith(originalBuffer, rawPolygons, 'telea');
    expect(mocks.eraseText.mock.calls[0]).toHaveLength(3); // No diagnostic raw canvas mask.
    expect(mocks.blobToBase64.mock.calls[0][0]).toBeInstanceOf(Blob);
    expect(await mocks.blobToBase64.mock.calls[0][0].arrayBuffer()).toEqual(cleanedBuffer);
  });

  it('falls back to the polygon top edge when OCR angles are absent', async () => {
    mocks.processImage.mockResolvedValue({ ...ocrResult(), angles: undefined });
    const response = await runStudioOcr(payload, mocks.dependencies);
    expect(response.textObjects[0].rotation).toBeCloseTo(-5.710593137499643, 10);
  });

  it('keeps rotation independent from vertical reading direction', async () => {
    const rotatedVertical = [{ x: 53, y: 9 }, { x: 73, y: 14 }, { x: 47, y: 111 }, { x: 27, y: 106 }];
    mocks.processImage.mockResolvedValue({
      ...ocrResult(), polygons: [rotatedVertical], rawPolygons: [rotatedVertical],
      directions: ['v'], angles: [15],
    });
    const response = await runStudioOcr(payload, mocks.dependencies);
    expect(response.textObjects[0]).toMatchObject({ isVertical: true, rotation: 15 });
  });

  it('recognizes pristine artwork but inpaints current edited raster at patch-local coordinates', async () => {
    await runStudioOcr({ ...payload, backgroundPatchBase64: EDITED_PATCH }, mocks.dependencies);
    expect(mocks.processImage.mock.calls[0][0]).toBe(originalBuffer);
    expect(mocks.eraseText).toHaveBeenCalledWith(editedBuffer, rawPolygons, 'telea');
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([ORIGINAL_PATCH, EDITED_PATCH]);
  });

  it.each([
    {
      name: 'returns exact edited crop without reading or re-encoding it when inpaint is off',
      backgroundPatchBase64: EDITED_PATCH,
      inpaint: false,
      expectInpaint: false,
    },
    {
      name: 'does not read duplicate original/edited crops twice',
      backgroundPatchBase64: ORIGINAL_PATCH,
      inpaint: true,
      expectInpaint: true,
    },
  ])('$name', async ({ backgroundPatchBase64, inpaint, expectInpaint }) => {
    const response = await runStudioOcr({ ...payload, backgroundPatchBase64, inpaint }, mocks.dependencies);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    if (!expectInpaint) {
      expect(response.inpaintedPatchBase64).toBe(backgroundPatchBase64);
      expect(mocks.getInpaintManager).not.toHaveBeenCalled();
      expect(mocks.blobToBase64).not.toHaveBeenCalled();
    }
  });

  it('uses merged polygons when raw polygons are absent and preserves minimum editable size', async () => {
    const tiny = [{ x: 3, y: 4 }, { x: 7, y: 4 }, { x: 7, y: 9 }, { x: 3, y: 9 }];
    mocks.processImage.mockResolvedValue({ texts: ['hi'], boxes: [], polygons: [tiny] });
    const response = await runStudioOcr({ ...payload, translate: false }, mocks.dependencies);
    expect(response.textObjects[0]).toMatchObject({ x: 203, y: 304, width: 20, height: 20 });
    expect(mocks.eraseText).toHaveBeenCalledWith(originalBuffer, [tiny], 'telea');
  });

  it('retains parallel text/polygon alignment after excluding blank regions', async () => {
    const secondPolygon = polygon.map(point => ({ x: point.x + 20, y: point.y + 5 }));
    mocks.processImage.mockResolvedValue({
      texts: [' ', 'keep'], boxes: [], polygons: [polygon, secondPolygon], rawPolygons: [polygon, secondPolygon],
    });
    mocks.processTranslation.mockResolvedValue(['translated']);
    const response = await runStudioOcr(payload, mocks.dependencies);
    expect(mocks.processTranslation.mock.calls[0][0]).toEqual(['keep']);
    expect(mocks.eraseText).toHaveBeenCalledWith(originalBuffer, [secondPolygon], 'telea');
    const object = response.textObjects[0];
    expect(object).toMatchObject({ originalText: 'keep', text: 'translated' });
    expect(object.x).toBeCloseTo(232.3753, 4);
    expect(object.y).toBeCloseTo(317.3223, 4);
  });
});

describe('Studio OCR empty detections and failure propagation', () => {
  it.each([
    { texts: [], boxes: [], polygons: [], rawPolygons: [] },
    { texts: [], boxes: [], polygons: [polygon], rawPolygons },
    { texts: ['  '], boxes: [], polygons: [polygon], rawPolygons },
  ])('does not translate, clean, or serialize empty text regions', async result => {
    mocks.processImage.mockResolvedValue(result);
    const response = await runStudioOcr({ ...payload, backgroundPatchBase64: EDITED_PATCH }, mocks.dependencies);
    expect(response).toEqual({ inpaintedPatchBase64: EDITED_PATCH, textObjects: [] });
    expect(mocks.processTranslation).not.toHaveBeenCalled();
    expect(mocks.getInpaintManager).not.toHaveBeenCalled();
    expect(mocks.blobToBase64).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    null,
    { blocks: [{ text: 'not the OcrManager contract', polygon }] },
    { texts: [42], boxes: [], polygons: [polygon] },
    { texts: ['hi'], boxes: [] },
    { texts: ['hi'], boxes: [], polygons: [] },
    { texts: ['hi'], boxes: [], polygons: [[]] },
    { texts: ['hi'], boxes: [], polygons: [[{ x: NaN, y: 1 }, ...polygon]] },
    { texts: ['hi'], boxes: [], polygons: [[{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }]] },
  ])('rejects malformed OCR output instead of silently treating it as no detection', async result => {
    mocks.processImage.mockResolvedValue(result);
    await expect(runStudioOcr(payload, mocks.dependencies)).rejects.toThrow(/Studio OCR/);
    expect(mocks.processTranslation).not.toHaveBeenCalled();
    expect(mocks.getInpaintManager).not.toHaveBeenCalled();
  });

  it.each(['fetch', 'settings', 'ocr', 'translation', 'inpaint', 'serialization'])('propagates %s failure', async stage => {
    const error = new Error(`${stage} failed`);
    if (stage === 'fetch') fetchMock.mockRejectedValue(error);
    if (stage === 'settings') mocks.getPopupState.mockRejectedValue(error);
    if (stage === 'ocr') mocks.processImage.mockRejectedValue(error);
    if (stage === 'translation') mocks.processTranslation.mockRejectedValue(error);
    if (stage === 'inpaint') mocks.eraseText.mockRejectedValue(error);
    if (stage === 'serialization') mocks.blobToBase64.mockRejectedValue(error);
    await expect(runStudioOcr(payload, mocks.dependencies)).rejects.toBe(error);
    if (['fetch', 'settings', 'ocr', 'translation'].includes(stage)) expect(mocks.getInpaintManager).not.toHaveBeenCalled();
  });

  it.each([[], ['', 'extra'], [' '], [42], null])('rejects malformed/incomplete translations before erasing artwork', async texts => {
    mocks.processTranslation.mockResolvedValue(texts);
    await expect(runStudioOcr(payload, mocks.dependencies)).rejects.toThrow('translation returned incomplete');
    expect(mocks.getInpaintManager).not.toHaveBeenCalled();
  });

  it('rejects malformed raw inpaint masks without invoking inpaint manager', async () => {
    mocks.processImage.mockResolvedValue({ ...ocrResult(), rawPolygons: [[]] });
    await expect(runStudioOcr(payload, mocks.dependencies)).rejects.toThrow('invalid inpaint polygons');
    expect(mocks.getInpaintManager).not.toHaveBeenCalled();
  });

  it('rejects unknown inpaint tiers before acquiring a manager', async () => {
    await expect(runStudioOcr({ ...payload, inpaintEngineId: 'unknown' }, mocks.dependencies)).rejects.toThrow('unknown inpaint tier');
    expect(mocks.getInpaintManager).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'rejects HTTP failures before OCR inference',
      backgroundPatchBase64: undefined,
      failureStatus: 404,
      expectedError: 'patch could not be read (404)',
      blocked: 'ocr' as const,
    },
    {
      name: 'rejects unreadable edited background before invoking inpaint manager',
      backgroundPatchBase64: EDITED_PATCH,
      failureStatus: 500,
      expectedError: '(500)',
      blocked: 'inpaint' as const,
    },
  ])('$name', async ({ backgroundPatchBase64, failureStatus, expectedError, blocked }) => {
    if (backgroundPatchBase64) {
      fetchMock.mockResolvedValueOnce({ ok: true, arrayBuffer: async () => originalBuffer })
        .mockResolvedValueOnce({ ok: false, status: failureStatus });
    } else {
      fetchMock.mockResolvedValue({ ok: false, status: failureStatus });
    }

    await expect(runStudioOcr({ ...payload, backgroundPatchBase64 }, mocks.dependencies)).rejects.toThrow(expectedError);
    if (blocked === 'ocr') {
      expect(mocks.processImage).not.toHaveBeenCalled();
    } else {
      expect(mocks.getInpaintManager).not.toHaveBeenCalled();
    }
  });
});

describe('Studio OCR popup policy and typography parity', () => {
  it.each([
    {
      name: 'forwards sfxPolicy and inpaints sound effects under translate-plainly',
      sfxPolicy: 'translate-plainly' as const,
      translated: ['Xin chào', 'ĐÙNG'],
      expectedTranslationInput: ['こんにちは', 'ドン'],
      expectedErasePolygons: 'both' as const,
      expectedSecondObject: { originalText: 'ドン', text: 'ĐÙNG', isArtwork: false },
    },
    {
      name: 'forwards sfxPolicy and keeps preserved sound effects out of eraseText under preserve',
      sfxPolicy: 'preserve' as const,
      translated: ['Xin chào'],
      expectedTranslationInput: ['こんにちは'],
      expectedErasePolygons: 'speech' as const,
      expectedSecondObject: { text: 'ドン', originalText: 'ドン', isArtwork: true },
    },
  ])('$name', async ({ sfxPolicy, translated, expectedTranslationInput, expectedErasePolygons, expectedSecondObject }) => {
    mocks.getPopupState.mockResolvedValue({ ...popupState, sfxPolicy });
    const speechPolygon = polygon;
    const sfxPolygon = [{ x: 70, y: 5 }, { x: 95, y: 5 }, { x: 95, y: 30 }, { x: 70, y: 30 }];
    mocks.processImage.mockResolvedValue({
      texts: ['こんにちは', 'ドン'],
      polygons: [speechPolygon, sfxPolygon],
      boxes: [{ x: 10, y: 10, w: 55, h: 40 }, { x: 70, y: 5, w: 25, h: 25 }],
      // OcrManager excludes preserved artwork lines from rawPolygons before returning them.
      rawPolygons: expectedErasePolygons === 'both' ? [speechPolygon, sfxPolygon] : [speechPolygon],
      artwork: [{ index: 1, kind: 'sound-effect' }],
    });
    mocks.processTranslation.mockResolvedValue(translated);

    const response = await runStudioOcr(payload, mocks.dependencies);

    expect(mocks.processImage.mock.calls[0][2]).toMatchObject({ sfxPolicy });
    expect(mocks.processTranslation).toHaveBeenCalledWith(expectedTranslationInput, 'ja', 'vi', undefined, expect.anything());
    expect(mocks.eraseText).toHaveBeenCalledWith(
      originalBuffer,
      expectedErasePolygons === 'both' ? [speechPolygon, sfxPolygon] : [speechPolygon],
      'telea',
    );
    expect(response.textObjects[1]).toMatchObject(expectedSecondObject);
  });

  it('keeps dialogue in the erase mask when preserved artwork precedes it', async () => {
    mocks.getPopupState.mockResolvedValue({ ...popupState, sfxPolicy: 'preserve' });
    const speechPolygon = polygon;
    const sfxPolygon = [{ x: 70, y: 5 }, { x: 95, y: 5 }, { x: 95, y: 30 }, { x: 70, y: 30 }];
    mocks.processImage.mockResolvedValue({
      texts: ['ドン', 'こんにちは'],
      polygons: [sfxPolygon, speechPolygon],
      boxes: [{ x: 70, y: 5, w: 25, h: 25 }, { x: 10, y: 10, w: 55, h: 40 }],
      // OcrManager excludes preserved artwork lines from rawPolygons before returning them.
      rawPolygons: [speechPolygon],
      artwork: [{ index: 0, kind: 'sound-effect' }],
    });
    mocks.processTranslation.mockResolvedValue(['Xin chào']);

    const response = await runStudioOcr(payload, mocks.dependencies);

    expect(mocks.processTranslation).toHaveBeenCalledWith(['こんにちは'], 'ja', 'vi', undefined, expect.anything());
    expect(mocks.eraseText).toHaveBeenCalledWith(originalBuffer, [speechPolygon], 'telea');
    expect(response.textObjects[0]).toMatchObject({ text: 'ドン', originalText: 'ドン', isArtwork: true });
    expect(response.textObjects[1]).toMatchObject({ text: 'Xin chào', originalText: 'こんにちは', isArtwork: false });
  });

  it('still preserves bare fragments when the policy translates sound effects', async () => {
    mocks.getPopupState.mockResolvedValue({ ...popupState, sfxPolicy: 'translate-plainly' });
    mocks.processImage.mockResolvedValue({
      texts: ['ドン'],
      polygons: [polygon],
      boxes: [{ x: 0, y: 0, w: 60, h: 60 }],
      // OcrManager excludes preserved artwork lines from rawPolygons before returning them.
      rawPolygons: [],
      artwork: [{ index: 0, kind: 'fragment' }],
    });

    const response = await runStudioOcr(payload, mocks.dependencies);

    expect(mocks.processImage.mock.calls[0][2]).toMatchObject({ sfxPolicy: 'translate-plainly' });
    expect(mocks.processTranslation).not.toHaveBeenCalled();
    expect(mocks.eraseText).toHaveBeenCalledWith(originalBuffer, [], 'telea');
    expect(response.textObjects[0]).toMatchObject({ text: 'ドン', isArtwork: true });
  });

  it('carries popup typography fields into Studio text objects', async () => {
    mocks.getPopupState.mockResolvedValue({
      ...popupState,
      renderFontItalic: true,
      renderFontAlignment: 'left',
      renderFontStrokeDisabled: true,
    });

    const response = await runStudioOcr({ ...payload, translate: false, inpaint: false }, mocks.dependencies);

    expect(response.textObjects[0]).toMatchObject({
      italic: true,
      align: 'left',
      strokeWidth: 0,
      strokeColor: 'transparent',
    });
  });

  it('forwards explicit payload story context to the translation manager', async () => {
    const storyContext = {
      manualNote: 'Hero is a knight.',
      previousPages: [{ page: 1, lines: ['Earlier dialogue.'] }],
    };

    await runStudioOcr({ ...payload, inpaint: false, storyContext }, mocks.dependencies);

    expect(mocks.processTranslation).toHaveBeenCalledWith(
      ['こんにちは'],
      'ja',
      'vi',
      undefined,
      popupState,
      storyContext,
    );
  });

  it('never reads story context from popup state', async () => {
    mocks.getPopupState.mockResolvedValue({
      ...popupState,
      storyContextEnabled: true,
      storyContext: { manualNote: 'Popup note must not travel.' },
    } as typeof popupState);

    await runStudioOcr({ ...payload, inpaint: false }, mocks.dependencies);

    expect(mocks.processTranslation).toHaveBeenCalledWith(
      ['こんにちは'],
      'ja',
      'vi',
      undefined,
      expect.anything(),
    );
  });

  it('resolves bubble ownership, expands layouts, and marks absorbed fragments skipped', async () => {
    const proposal = { x: 5, y: 5, w: 80, h: 60 };
    const contour = [{ x: 5, y: 5 }, { x: 85, y: 5 }, { x: 85, y: 65 }, { x: 5, y: 65 }];
    const release = vi.fn();
    const acquireEngine = vi.fn().mockResolvedValue({
      engine: {
        acquireGeometry: vi.fn().mockResolvedValue({
          pageWidth: 100,
          pageHeight: 80,
          proposals: [proposal, proposal],
          carriers: [proposal, proposal],
          shapes: [undefined, undefined],
          curvatures: [{ isRounded: true, borderRadius: 20 }, { isRounded: true, borderRadius: 20 }],
          contours: [contour, contour],
        }),
      },
      release,
    });
    mocks.dependencies.getBubbleManager = () => ({ acquireEngine } as any);
    mocks.getPopupState.mockResolvedValue({ ...popupState, bubbleMode: 'heuristic' });
    vi.stubGlobal('OffscreenCanvas', class {
      private canvas: any;
      constructor(w: number, h: number) { this.canvas = createCanvas(Math.max(1, w), Math.max(1, h)); }
      getContext(type: string, opts?: any) { return this.canvas.getContext(type, opts); }
    });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      const bitmap: any = createCanvas(100, 80);
      bitmap.close = vi.fn();
      return bitmap;
    }));
    mocks.processImage.mockImplementation(async (...args: any[]) => {
      const options = args[4] as { partitionLines?: (lines: any[]) => Promise<number[]> } | undefined;
      const lines = [
        { box: { x: 10, y: 10, w: 50, h: 40 }, polygon, text: 'こんにちは', score: 1, fontSize: 14, direction: 'h' },
        { box: { x: 12, y: 12, w: 5, h: 5 }, polygon, text: 'あ', score: 1, fontSize: 14, direction: 'h' },
      ];
      if (options?.partitionLines) await options.partitionLines(lines);
      return {
        ...ocrResult(),
        texts: ['こんにちは', 'あ'],
        polygons: [polygon, polygon],
        boxes: [{ x: 10, y: 10, w: 50, h: 40 }, { x: 12, y: 12, w: 5, h: 5 }],
        rawPolygons,
        groupLineIndices: [[0], [1]],
      };
    });

    const response = await runStudioOcr({ ...payload, translate: false, inpaint: false }, mocks.dependencies);

    expect(acquireEngine).toHaveBeenCalledWith('heuristic', expect.objectContaining({ bubbleMode: 'heuristic' }));
    expect(release).toHaveBeenCalledTimes(1);
    expect(response.textObjects[0]).toMatchObject({ typesetMode: 'contour', isRounded: true, isSkipped: false });
    expect(response.textObjects[0].width).toBeGreaterThanOrEqual(80);
    expect(response.textObjects[0]?.contourPoints?.length).toBeGreaterThanOrEqual(3);
    expect(response.textObjects[0].lines).toBeDefined();
    expect(response.textObjects[0].textFromGeneratedLines).toBe(true);
    expect(response.textObjects[1]).toMatchObject({ isSkipped: true });
  });

  it('returns undefined layouts when the layout canvas context cannot be created', async () => {
    const proposal = { x: 5, y: 5, w: 80, h: 60 };
    const contour = [{ x: 5, y: 5 }, { x: 85, y: 5 }, { x: 85, y: 65 }, { x: 5, y: 65 }];
    mocks.dependencies.getBubbleManager = () => ({
      acquireEngine: vi.fn().mockResolvedValue({
        engine: {
          acquireGeometry: vi.fn().mockResolvedValue({
            pageWidth: 100,
            pageHeight: 80,
            proposals: [proposal],
            carriers: [proposal],
            shapes: [undefined],
            curvatures: [{ isRounded: true, borderRadius: 20 }],
            contours: [contour],
          }),
        },
        release: vi.fn(),
      }),
    } as any);
    mocks.getPopupState.mockResolvedValue({ ...popupState, bubbleMode: 'heuristic' });
    let calls = 0;
    vi.stubGlobal('OffscreenCanvas', class {
      private canvas: any;
      constructor(w: number, h: number) { this.canvas = createCanvas(Math.max(1, w), Math.max(1, h)); }
      getContext(type: string, opts?: any) {
        calls += 1;
        return calls === 1 ? this.canvas.getContext(type, opts) : null;
      }
    });
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      const bitmap: any = createCanvas(100, 80);
      bitmap.close = vi.fn();
      return bitmap;
    }));
    mocks.processImage.mockImplementation(async (...args: any[]) => {
      const options = args[4] as { partitionLines?: (lines: any[]) => Promise<number[]> } | undefined;
      if (options?.partitionLines) {
        await options.partitionLines([{ box: { x: 10, y: 10, w: 50, h: 40 }, polygon, text: 'こんにちは', score: 1, fontSize: 14, direction: 'h' }]);
      }
      return { ...ocrResult(), groupLineIndices: [[0]] };
    });

    const response = await runStudioOcr({ ...payload, translate: false, inpaint: false }, mocks.dependencies);

    expect(response.textObjects[0].typesetMode).toBe('contour');
    expect(response.textObjects[0].lines).toBeUndefined();
    expect(response.textObjects[0].textFromGeneratedLines).toBeUndefined();
  });

  it('applies detected text colors to Studio text objects', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 100, height: 80, close: vi.fn() })));
    colorMock.detect.mockResolvedValue([{ textColor: '#112233', strokeColor: '#ffffff' }]);

    const response = await runStudioOcr({ ...payload, translate: false, inpaint: false }, mocks.dependencies);

    expect(colorMock.detect).toHaveBeenCalledTimes(1);
    expect(response.textObjects[0]).toMatchObject({ color: '#112233', strokeColor: '#ffffff' });
  });

  it('falls back to default colors when text color detection throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 100, height: 80, close: vi.fn() })));
    colorMock.detect.mockRejectedValue(new Error('color failed'));

    const response = await runStudioOcr({ ...payload, translate: false, inpaint: false }, mocks.dependencies);

    expect(response.textObjects[0].color).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Text color detection failed'), expect.any(Error));
    warnSpy.mockRestore();
  });
});
