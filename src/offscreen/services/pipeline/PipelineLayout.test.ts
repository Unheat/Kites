import { describe, expect, it } from 'vitest';
import type { OcrResult } from '../../engines/ocr/BaseOcrEngine';
import type { PipelineConfig } from './PipelineContext';
import { buildTextBlockItems, renderPageBlocks } from './PipelineLayout';

/**
 * Minimal parsed pipeline configuration for layout tests.
 *
 * @param overrides - Configuration fields to override.
 * @returns Complete run configuration.
 */
function configFor(overrides: Partial<PipelineConfig> = {}): PipelineConfig {
  return {
    sourceLang: 'auto',
    targetLang: 'en',
    translationEngineId: 'google',
    inpaintTier: 'none',
    colorTier: 'none',
    ocrTier: 'v6-small',
    bubbleMode: 'off',
    sfxPolicy: 'preserve',
    renderFontPresetId: 'standard',
    resolvedFontFamily: 'sans-serif',
    renderFontBold: false,
    renderFontItalic: false,
    renderFontStrokeDisabled: false,
    ...overrides,
  };
}

/**
 * Builds one OCR result with a single horizontal dialogue line.
 *
 * @returns OCR geometry and source text for one block.
 */
function oneLineOcrResult(): OcrResult {
  const polygon = [
    { x: 60, y: 60 }, { x: 260, y: 60 }, { x: 260, y: 160 }, { x: 60, y: 160 },
  ];
  return {
    texts: ['こんにちは'],
    polygons: [polygon],
    rawPolygons: [polygon],
    boxes: [{ x: 60, y: 60, w: 200, h: 100 }],
    scores: [0.95],
    directions: ['h'],
    fontSizes: [20],
    angles: [0],
    lineCounts: [1],
  };
}

/**
 * Recording canvas context that captures the font active at each painted line.
 *
 * @returns The fake context and captured fill fonts.
 */
function recordingCtx() {
  const fills: string[] = [];
  const ctx: any = {
    font: '', textBaseline: '', textAlign: '', fillStyle: '', strokeStyle: '',
    lineJoin: '', miterLimit: 0, lineWidth: 0,
    measureText: (text: string) => {
      const size = Number(ctx.font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? 16);
      return { width: text.length * size * 0.6 };
    },
    save: () => {}, restore: () => {}, setTransform: () => {},
    fillText: () => { fills.push(ctx.font); },
    strokeText: () => {},
  };
  return { ctx, fills };
}

describe('PipelineLayout italic rendering', () => {
  it('carries renderFontItalic onto renderer inputs and paints italic page text', () => {
    const config = configFor({ renderFontItalic: true });
    const ocrResult = oneLineOcrResult();
    const { items, itemOcrIndices } = buildTextBlockItems({
      ocrResult,
      translatedTexts: ['Hello there'],
      detectedTextColors: [{ textColor: '#000000', strokeColor: '#ffffff' }],
      preservedArtwork: new Set(),
      config,
    });

    expect(items[0].isItalic).toBe(true);

    const { ctx, fills } = recordingCtx();
    renderPageBlocks({
      ctx,
      items,
      itemOcrIndices,
      config,
      pageWidth: 400,
      pageHeight: 300,
    });

    expect(fills.length).toBeGreaterThan(0);
    expect(fills.every((font) => font.startsWith('italic '))).toBe(true);
  });
});
