import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { t as translate } from '../../shared/i18n';
import { db } from '../../db';
import {
  PageInfoSettings,
  resolveBubbleLabel,
  resolveColorLabel,
  resolveFontLabel,
  resolveInpaintLabel,
  resolveOcrLabel,
  resolveTranslationLabel,
} from './PageInfoSettings';

describe('PageInfoSettings Color Label Resolution', () => {
  it('resolves none, empty, or undefined to Off (Original B&W)', () => {
    expect(resolveColorLabel(undefined, translate)).toBe('Off (Original B&W)');
    expect(resolveColorLabel('none', translate)).toBe('Off (Original B&W)');
    expect(resolveColorLabel('', translate)).toBe('Off (Original B&W)');
  });

  it('resolves manga-colorization-v2 to Manga Colorizer (AI)', () => {
    expect(resolveColorLabel('manga-colorization-v2', translate)).toBe('Manga Colorizer (AI)');
  });

  it('falls back to raw id when unknown tier is passed', () => {
    expect(resolveColorLabel('custom-color-v3', translate)).toBe('custom-color-v3');
  });
});

describe('PageInfoSettings Bubble Label Resolution', () => {
  it('labels the off tier as Off', () => {
    expect(resolveBubbleLabel('off')).toBe('Off (Cotrans Box)');
    expect(resolveBubbleLabel(undefined)).toBe('Off (Cotrans Box)');
  });

  it('keeps the named bubble strategies', () => {
    expect(resolveBubbleLabel('neural')).toBe('Neural Balloon (YOLO)');
    expect(resolveBubbleLabel('heuristic')).toBe('Heuristic Geometry');
  });

  it('falls back to Off (Cotrans Box) for unknown or empty modes', () => {
    expect(resolveBubbleLabel('mystery')).toBe('Off (Cotrans Box)');
    expect(resolveBubbleLabel('')).toBe('Off (Cotrans Box)');
  });
});

describe('PageInfoSettings OCR Label Resolution', () => {
  it('resolves known OCR tiers and falls back to the raw id or Paddle OCR', () => {
    expect(resolveOcrLabel('v6-small', translate)).toBe('PaddleOCR v6 Small');
    expect(resolveOcrLabel('v6-medium', translate)).toBe('PaddleOCR v6 Medium');
    expect(resolveOcrLabel('custom-ocr', translate)).toBe('custom-ocr');
    expect(resolveOcrLabel(undefined, translate)).toBe('Paddle OCR');
    expect(resolveOcrLabel('', translate)).toBe('Paddle OCR');
  });
});

describe('PageInfoSettings Inpaint Label Resolution', () => {
  it.each([
    ['lama-manga', 'LaMa Manga Inpaint (WebGPU)'],
    ['lama-manga-fast', 'LaMa Manga Fast'],
    ['lama-base', 'LaMa Base Inpaint'],
    ['aotgan', 'AOT-GAN Dynamic Inpaint'],
    ['aot', 'AOT-GAN Dynamic Inpaint'],
    ['simple', 'Simple Inpaint (Color Fill)'],
    ['none', 'Off'],
    ['custom-inpaint', 'custom-inpaint'],
    [undefined, 'LaMa Manga'],
    ['', 'LaMa Manga'],
  ])('resolves %s to %s', (id, expected) => {
    expect(resolveInpaintLabel(id, translate)).toBe(expected);
  });
});

describe('PageInfoSettings Translation Label Resolution', () => {
  it.each([
    ['gg-translate', 'Google Translate'],
    ['cloudflare-translate', 'Cloudflare AI Translator'],
    ['custom-translate', 'custom-translate'],
    [undefined, 'Google Translate'],
    ['', 'Google Translate'],
  ])('resolves %s to %s', (id, expected) => {
    expect(resolveTranslationLabel(id, translate)).toBe(expected);
  });
});

describe('PageInfoSettings Font Label Resolution', () => {
  it('resolves known presets and falls back to CC Wild Words (Comic)', () => {
    expect(resolveFontLabel('comic', translate)).toBe('Wild Words');
    expect(resolveFontLabel('standard', translate)).toBe('Standard');
    expect(resolveFontLabel('missing-preset', translate)).toBe('CC Wild Words (Comic)');
    expect(resolveFontLabel(undefined, translate)).toBe('CC Wild Words (Comic)');
  });
});

describe('PageInfoSettings Default Weight labels', () => {
  afterEach(async () => {
    await db.translationJobs.clear();
  });

  it.each([
    [true, 'Bold'],
    [false, 'Regular'],
  ])('renders renderFontBold=%s as %s without a redundant parenthetical', async (bold, label) => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const jobId = await db.translationJobs.add({
      timestamp: 1700000000000,
      status: 'completed',
      srcUrl: 'https://example.com/page.jpg',
      renderFontBold: bold,
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<PageInfoSettings jobId={jobId} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(container.textContent).toContain(label);
    expect(container.textContent).not.toContain('Bold (Enabled)');
    expect(container.textContent).not.toContain('Regular (Unbold)');
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
