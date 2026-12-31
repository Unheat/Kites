import { describe, expect, it, vi } from 'vitest';
import type { BubbleGeometry } from '../../engines/bubble/BaseBubbleEngine';
import type { OcrResult } from '../../engines/ocr/BaseOcrEngine';
import * as canvasTypesetting from '../../utils/canvasTypesetting';
import type { BoxRect } from '../../utils/bubbleExpansion';
import type { Point2D } from '../../../shared/utils/geometry';
import { buildTextBlocksToSave } from './PipelinePersistence';
import type { PipelineConfig } from './PipelineContext';
import { applyBubbleLayouts, buildTextBlockItems, renderPageBlocks } from './PipelineLayout';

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

/**
 * Builds a page-sized leaked oval contour whose bbox covers >80% of a 500x500 page.
 *
 * @returns Closed 24-point page-space polygon.
 */
function leakedOval(): Point2D[] {
  const points: Point2D[] = [];
  for (let step = 0; step < 24; step++) {
    const angle = (step / 24) * Math.PI * 2;
    points.push({ x: Math.round(250 + 240 * Math.cos(angle)), y: Math.round(250 + 240 * Math.sin(angle)) });
  }
  return points;
}

describe('PipelineLayout leaked contour rejection', () => {
  it('never measures or persists a >80%-page leaked contour', () => {
    const textBox: BoxRect = { x: 220, y: 120, w: 60, h: 260 };
    const tightCarrier: BoxRect = { x: 218, y: 118, w: 64, h: 264 };
    const leaked = leakedOval();
    const config = configFor({ renderFontItalic: true });
    const ocrResult: OcrResult = {
      ...oneLineOcrResult(),
      boxes: [textBox],
      polygons: [[
        { x: textBox.x, y: textBox.y }, { x: textBox.x + textBox.w, y: textBox.y },
        { x: textBox.x + textBox.w, y: textBox.y + textBox.h }, { x: textBox.x, y: textBox.y + textBox.h },
      ]],
      directions: ['h'],
      angles: [0],
    };
    const bubbleGeometry: BubbleGeometry = {
      tier: 'heuristic',
      pageWidth: 500,
      carriers: [tightCarrier],
      proposals: [null],
      shapes: [],
      curvatures: [{ isRounded: false, borderRadius: 0 }],
      contours: [leaked],
    };
    const { items, itemOcrIndices } = buildTextBlockItems({
      ocrResult,
      translatedTexts: ['Hello there'],
      detectedTextColors: [{ textColor: '#000000', strokeColor: '#ffffff' }],
      preservedArtwork: new Set(),
      config,
    });
    const { ctx } = recordingCtx();
    const measureSpy = vi.spyOn(canvasTypesetting, 'measureBubbleLayoutFontSize');
    applyBubbleLayouts({
      ctx,
      ocrResult,
      bubbleGeometry,
      items,
      itemOcrIndices,
      pageWidth: 500,
      pageHeight: 500,
      config,
    });

    expect(measureSpy).toHaveBeenCalled();
    for (const call of measureSpy.mock.calls) {
      expect(call[1].contourPoints).toBeUndefined();
    }
    expect(ocrResult.contourPoints?.[0]).toBeUndefined();
    expect(items[0].contourPoints).toBeUndefined();

    const rows = buildTextBlocksToSave({
      imageId: 1,
      ocrResult,
      translatedTexts: ['Hello there'],
      preservedArtwork: new Set(),
      bubbleGeometry,
      renderInfoByOcrIndex: new Map(),
      config,
      pageWidth: 500,
      pageHeight: 500,
    });
    expect(rows[0].contourPoints).toBeUndefined();
    expect(rows[0].typesetMode).not.toBe('contour');
    measureSpy.mockRestore();
  });

  it('still persists a usable raw chamber contour when no detailed contour exists', () => {
    const textBox: BoxRect = { x: 100, y: 100, w: 60, h: 60 };
    const contour: Point2D[] = [
      { x: 80, y: 80 }, { x: 180, y: 80 }, { x: 180, y: 180 }, { x: 80, y: 180 },
    ];
    const ocrResult: OcrResult = {
      ...oneLineOcrResult(),
      boxes: [textBox],
      polygons: [[
        { x: textBox.x, y: textBox.y }, { x: textBox.x + textBox.w, y: textBox.y },
        { x: textBox.x + textBox.w, y: textBox.y + textBox.h }, { x: textBox.x, y: textBox.y + textBox.h },
      ]],
      typesetBoxes: [{ ...textBox }],
      contourPoints: undefined,
    };
    const bubbleGeometry: BubbleGeometry = {
      pageWidth: 500,
      carriers: [{ x: 80, y: 80, w: 100, h: 100 }],
      proposals: [null],
      shapes: [],
      curvatures: [{ isRounded: true, borderRadius: 30 }],
      contours: [contour],
    };
    const rows = buildTextBlocksToSave({
      imageId: 1,
      ocrResult,
      translatedTexts: ['Hello there'],
      preservedArtwork: new Set(),
      bubbleGeometry,
      renderInfoByOcrIndex: new Map(),
      config: configFor(),
      pageWidth: 500,
      pageHeight: 500,
    });
    expect(rows[0].contourPoints).toEqual(contour.map((p) => ({ x: p.x - textBox.x, y: p.y - textBox.y })));
  });
});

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

describe('PipelineLayout min font size wiring', () => {
  it('forwards config.renderFontMinSize to fixed block rendering', () => {
    const box = { x: 50, y: 50, w: 110, h: 90 };
    const items = [{
      text: 'This is a much longer translation for a fixed contour box',
      polygon: [
        { x: 50, y: 50 }, { x: 160, y: 50 }, { x: 160, y: 140 }, { x: 50, y: 140 },
      ],
      direction: 'h' as const,
      typesetBox: box,
      typesetMode: 'contour' as const,
      fontSize: 16,
      textColor: '#000000',
      strokeColor: '#FFFFFF',
    }];
    const { ctx } = recordingCtx();
    const withOverride = renderPageBlocks({
      ctx,
      items,
      itemOcrIndices: [0],
      config: configFor({ renderFontMinSize: 18 }),
      pageWidth: 400,
      pageHeight: 300,
    });
    const defaultFloor = renderPageBlocks({
      ctx,
      items,
      itemOcrIndices: [0],
      config: configFor(),
      pageWidth: 400,
      pageHeight: 300,
    });

    expect(withOverride.renderInfoByOcrIndex.get(0)!.fontSize).toBeGreaterThanOrEqual(18);
    expect(defaultFloor.renderInfoByOcrIndex.get(0)!.fontSize).toBeLessThan(18);
  });
});
