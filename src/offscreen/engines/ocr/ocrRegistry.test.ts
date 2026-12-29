import { describe, expect, it } from 'vitest';
import { getOcrMirrorUrl, ocrRegistry } from './ocrRegistry';

const PINNED_COMMIT = '60c7c79a407c434c4dee94221703fd3278471f57';
const PINNED_MIRROR_COMMIT = 'b703cc4d45acb2fd6efa0f1de1abc2c6d2938730';
const MODEL_BASE_URL = `https://media.githubusercontent.com/media/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models/${PINNED_COMMIT}`;
const DICT_BASE_URL = `https://raw.githubusercontent.com/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models/${PINNED_COMMIT}`;
const MIRROR_BASE_URL = `https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/${PINNED_MIRROR_COMMIT}`;

const entries = Object.entries(ocrRegistry);

describe('OCR model registry URLs', () => {
  it('pins every model and dictionary URL to the immutable commit instead of main', () => {
    for (const [tier, entry] of entries) {
      expect(entry.detectionUrl.startsWith(`${MODEL_BASE_URL}/detection/`), `${tier} detection`).toBe(true);
      expect(entry.recognitionUrl.startsWith(`${MODEL_BASE_URL}/recognition/`), `${tier} recognition`).toBe(true);
      expect(entry.charactersDictionaryUrl.startsWith(`${DICT_BASE_URL}/recognition/`), `${tier} dictionary`).toBe(true);
      for (const url of [entry.detectionUrl, entry.recognitionUrl, entry.charactersDictionaryUrl]) {
        expect(url, `${tier} URL`).not.toMatch(/\/main(\/|$)/);
      }
    }
  });

  it('maps every registry URL to the pinned Hugging Face mirror', () => {
    for (const [tier, entry] of entries) {
      for (const url of [entry.detectionUrl, entry.recognitionUrl, entry.charactersDictionaryUrl]) {
        const relativePath = url.slice(url.indexOf(PINNED_COMMIT) + PINNED_COMMIT.length + 1);
        expect(getOcrMirrorUrl(url), `${tier} mirror`).toBe(`${MIRROR_BASE_URL}/${relativePath}`);
      }
    }
  });

  it('returns null for URLs outside the pinned registry bases', () => {
    expect(getOcrMirrorUrl('https://example.com/model.onnx')).toBeNull();
    expect(getOcrMirrorUrl(`${MODEL_BASE_URL.replace(PINNED_COMMIT, 'main')}/detection/PP-OCRv6_small_det.onnx`)).toBeNull();
  });
});
