import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasModelInCache } from '@mlc-ai/web-llm';
import { BubbleCacheManager } from './services/BubbleCacheManager';
import { ColorCacheManager } from './services/ColorCacheManager';
import { InpaintCacheManager } from './services/InpaintCacheManager';
import { OcrCacheManager } from './services/OcrCacheManager';

vi.mock('@mlc-ai/web-llm', () => ({
  hasModelInCache: vi.fn(),
  prebuiltAppConfig: { model_list: [] },
  MLCEngine: class {},
  CreateMLCEngine: vi.fn(),
}));

vi.mock('./services/OcrCacheManager', () => ({
  OcrCacheManager: {
    isModelCached: vi.fn(),
  },
}));

vi.mock('./services/InpaintCacheManager', () => ({
  InpaintCacheManager: {
    isModelCached: vi.fn(),
  },
}));

vi.mock('./services/BubbleCacheManager', () => ({
  BubbleCacheManager: {
    isModelCached: vi.fn(),
  },
}));

vi.mock('./services/ColorCacheManager', () => ({
  ColorCacheManager: {
    isModelCached: vi.fn(),
  },
}));

let handleCheckStatus: (modelId: string) => Promise<boolean>;

beforeAll(async () => {
  (chrome.runtime as any).onMessage = { addListener: vi.fn() };
  ({ handleCheckStatus } = await import('./index'));
});

describe('handleCheckStatus model routing', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it.each(['heuristic', 'off', 'none', 'simple', 'stroke-fill', 'telea'])(
    'reports builtin model %s as available without checking caches',
    async (modelId) => {
      await expect(handleCheckStatus(modelId)).resolves.toBe(true);

      expect(OcrCacheManager.isModelCached).not.toHaveBeenCalled();
      expect(InpaintCacheManager.isModelCached).not.toHaveBeenCalled();
      expect(BubbleCacheManager.isModelCached).not.toHaveBeenCalled();
      expect(ColorCacheManager.isModelCached).not.toHaveBeenCalled();
      expect(hasModelInCache).not.toHaveBeenCalled();
    }
  );

  it('routes OCR models to OcrCacheManager', async () => {
    vi.mocked(OcrCacheManager.isModelCached).mockResolvedValue(true);

    await expect(handleCheckStatus('v6-medium')).resolves.toBe(true);

    expect(OcrCacheManager.isModelCached).toHaveBeenCalledWith('v6-medium');
    expect(InpaintCacheManager.isModelCached).not.toHaveBeenCalled();
    expect(hasModelInCache).not.toHaveBeenCalled();
  });

  it('resolves the paddle-dbnet alias to the default OCR tier', async () => {
    vi.mocked(OcrCacheManager.isModelCached).mockResolvedValue(true);

    await expect(handleCheckStatus('paddle-dbnet')).resolves.toBe(true);

    expect(OcrCacheManager.isModelCached).toHaveBeenCalledWith('v6-small');
  });

  it('resolves the aot alias to aotgan', async () => {
    vi.mocked(InpaintCacheManager.isModelCached).mockResolvedValue(true);

    await expect(handleCheckStatus('aot')).resolves.toBe(true);

    expect(InpaintCacheManager.isModelCached).toHaveBeenCalledWith(
      'https://huggingface.co/Unhead/aotgan/resolve/main/aotgan.onnx'
    );
    expect(InpaintCacheManager.isModelCached).toHaveBeenCalledWith(
      'https://huggingface.co/Unhead/aotgan/resolve/main/aotgan-dynamic.onnx.data'
    );
  });

  it.each([
    { onnx: true, data: true, expected: true },
    { onnx: true, data: false, expected: false },
    { onnx: false, data: true, expected: false },
  ])(
    'requires both aotgan files to be cached (onnx=$onnx, data=$data)',
    async ({ onnx, data, expected }) => {
      vi.mocked(InpaintCacheManager.isModelCached).mockImplementation(async (url: string) =>
        url.endsWith('.data') ? data : onnx
      );

      await expect(handleCheckStatus('aotgan')).resolves.toBe(expected);
    }
  );

  it.each(['bubble-yolo', 'neural'])('routes %s to BubbleCacheManager', async (modelId) => {
    vi.mocked(BubbleCacheManager.isModelCached).mockResolvedValue(true);

    await expect(handleCheckStatus(modelId)).resolves.toBe(true);

    expect(BubbleCacheManager.isModelCached).toHaveBeenCalledWith(
      'https://huggingface.co/mednasserallah/manga109-segmentation-bubble-onnx/resolve/main/manga109_segmentation_bubble_1024.onnx'
    );
    expect(OcrCacheManager.isModelCached).not.toHaveBeenCalled();
    expect(hasModelInCache).not.toHaveBeenCalled();
  });

  it('routes color models to ColorCacheManager', async () => {
    vi.mocked(ColorCacheManager.isModelCached).mockResolvedValue(true);

    await expect(handleCheckStatus('manga-colorization-v2')).resolves.toBe(true);

    expect(ColorCacheManager.isModelCached).toHaveBeenCalledWith(
      'https://huggingface.co/Faridzar/manga-colorization-v2-onnx/resolve/main/manga-colorize-fp16.onnx'
    );
    expect(InpaintCacheManager.isModelCached).not.toHaveBeenCalled();
    expect(hasModelInCache).not.toHaveBeenCalled();
  });

  it('routes WebLLM models to hasModelInCache', async () => {
    vi.mocked(hasModelInCache).mockResolvedValue(false);

    await expect(handleCheckStatus('Llama-3.2-1B-Instruct-q4f16_1-MLC')).resolves.toBe(false);

    expect(hasModelInCache).toHaveBeenCalledWith('Llama-3.2-1B-Instruct-q4f16_1-MLC');
    expect(OcrCacheManager.isModelCached).not.toHaveBeenCalled();
  });

  it('returns false when a cache lookup throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(OcrCacheManager.isModelCached).mockRejectedValue(new Error('cache unavailable'));

    await expect(handleCheckStatus('v6-small')).resolves.toBe(false);

    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
