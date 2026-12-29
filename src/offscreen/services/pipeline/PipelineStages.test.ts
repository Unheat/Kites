import { describe, expect, it, vi } from 'vitest';
import { resolvePipelineStages, type PipelineStageInput } from './PipelineStages';
import type { PipelineConfig } from './PipelineContext';
import type { OcrResult } from '../../engines/ocr/BaseOcrEngine';
import type { TranslationManager } from '../TranslationManager';
import type { ColorManager } from '../ColorManager';
import type { InpaintManager } from '../InpaintManager';
import { DEFAULT_POPUP_STATE, type PopupState } from '../../../shared/types';

vi.mock('../pipelineAudit', () => ({
  isPipelineAuditEnabled: vi.fn().mockResolvedValue(false),
  logPipelineAudit: vi.fn(),
}));

const WEBLLM_MODEL_ID = 'Llama-3.2-1B-Instruct-q4f16_1-MLC';
const WEBLLM_1K_MODEL_ID = 'Llama-3.1-8B-Instruct-q4f16_1-MLC-1k';
const CUSTOM_API_ID = 'custom-local-MLC';

const OCR_RESULT: OcrResult = {
  texts: ['こんにちは'],
  boxes: [{ x: 10, y: 10, w: 100, h: 40 }],
  polygons: [[{ x: 10, y: 10 }, { x: 110, y: 10 }, { x: 110, y: 50 }, { x: 10, y: 50 }]],
};

type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
};

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeConfig(translationEngineId: string, popupState?: PopupState): PipelineConfig {
  return {
    sourceLang: 'ja',
    targetLang: 'en',
    translationEngineId,
    inpaintTier: 'simple',
    colorTier: 'manga-colorization-v2',
    ocrTier: 'v6-small',
    bubbleMode: 'off',
    sfxPolicy: 'preserve',
    renderFontPresetId: 'standard',
    resolvedFontFamily: 'sans-serif',
    renderFontBold: false,
    renderFontItalic: false,
    renderFontStrokeDisabled: false,
    ...(popupState ? { popupState } : {}),
  };
}

function makeInput(
  translationEngineId: string,
  executionLog: string[],
  options?: { popupState?: PopupState; translationGate?: Promise<void> },
): PipelineStageInput {
  const translationManager = {
    processTranslation: vi.fn(async () => {
      executionLog.push('translation-start');
      if (options?.translationGate) await options.translationGate;
      else await Promise.resolve();
      executionLog.push('translation-end');
      return ['Hello'];
    }),
  } as unknown as TranslationManager;
  const colorManager = {
    colorize: vi.fn(async () => {
      executionLog.push('color-start');
      await Promise.resolve();
      executionLog.push('color-end');
      return new ArrayBuffer(8);
    }),
    destroy: vi.fn(async () => {}),
  } as unknown as ColorManager;
  const inpaintManager = {
    eraseText: vi.fn(async () => {
      executionLog.push('inpaint-start');
      await Promise.resolve();
      executionLog.push('inpaint-end');
      return new ArrayBuffer(8);
    }),
    cleanup: vi.fn(async () => {}),
  } as unknown as InpaintManager;

  return {
    jobId: 1,
    ocrResult: OCR_RESULT,
    imageBuffer: new ArrayBuffer(8),
    config: makeConfig(translationEngineId, options?.popupState),
    managers: { translationManager, colorManager, inpaintManager },
    makeLifecycle: () => () => {},
  };
}

describe('resolvePipelineStages', () => {
  it.each([WEBLLM_MODEL_ID, WEBLLM_1K_MODEL_ID])(
    'runs translation before colorization and inpainting for WebLLM model %s',
    async (translationEngineId) => {
      const executionLog: string[] = [];

      await resolvePipelineStages(makeInput(translationEngineId, executionLog));

      expect(executionLog).toEqual([
        'translation-start',
        'translation-end',
        'color-start',
        'color-end',
        'inpaint-start',
        'inpaint-end',
      ]);
    },
  );

  it('overlaps network translation with colorization and inpainting', async () => {
    const executionLog: string[] = [];
    const translationGate = deferred();
    const pending = resolvePipelineStages(
      makeInput('gg-translate', executionLog, { translationGate: translationGate.promise }),
    );

    await vi.waitFor(() => expect(executionLog).toContain('inpaint-start'));
    expect(executionLog).not.toContain('translation-end');

    translationGate.resolve();
    await pending;

    expect(executionLog).toEqual([
      'translation-start',
      'color-start',
      'color-end',
      'inpaint-start',
      'inpaint-end',
      'translation-end',
    ]);
  });

  it('treats a Custom API id ending in -MLC as network translation, not local WebLLM', async () => {
    const executionLog: string[] = [];
    const translationGate = deferred();
    const popupState: PopupState = {
      ...DEFAULT_POPUP_STATE,
      activeEngineId: CUSTOM_API_ID,
      customApis: [
        { id: CUSTOM_API_ID, provider: 'openai', modelName: 'gpt-4o', apiKey: 'key' },
      ],
    };
    const pending = resolvePipelineStages(
      makeInput(CUSTOM_API_ID, executionLog, { popupState, translationGate: translationGate.promise }),
    );

    await vi.waitFor(() => expect(executionLog).toContain('inpaint-start'));
    expect(executionLog).not.toContain('translation-end');

    translationGate.resolve();
    await pending;

    expect(executionLog).toEqual([
      'translation-start',
      'color-start',
      'color-end',
      'inpaint-start',
      'inpaint-end',
      'translation-end',
    ]);
  });
});
