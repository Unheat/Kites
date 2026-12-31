/**
 * AutoBalloonTypesetter.ts
 * Route 1: Auto Balloon XianScan diamond reflow for raw OCR polygons and disabled bubble mode.
 * Encapsulates diamond fitting (measureDefaultLayout).
 */

import type { Point2D } from '../../../shared/utils/geometry';
import type { BoxRect } from '../../utils/bubbleExpansion';
import { fitFontSizeWithLines, type MeasureCache } from '../../utils/typesetLayout';
import { defaultLayoutFits } from '../../utils/renderer/regionGeometry';
import { sanitizeTypesetText, compactSpecialSymbols } from '../../../shared/utils/textCleaning';
import type { ITypesetStrategy, TypesetMode, TypesetOptions, TypesetResult } from './ITypesetStrategy';

export const DEFAULT_FIT_MAX_FONT_SIZE = 48;
export const DEFAULT_FIT_INSET = 0.05;
export const DEFAULT_RENDER_FONT_FAMILY = 'sans-serif';

/**
 * Standard Cotrans/XianScan diamond reflow measurement against rectangular or polygon dimensions.
 */
export function measureDefaultLayout(
  ctx: Parameters<typeof fitFontSizeWithLines>[0],
  text: string,
  width: number,
  height: number,
  fontSize: number,
  maxFontSizeCap?: number,
  fontFamily: string = DEFAULT_RENDER_FONT_FAMILY,
  isBold: boolean = false,
  measureCache?: MeasureCache,
  targetLang: string = 'en',
  isItalic: boolean = false
): ReturnType<typeof fitFontSizeWithLines> {
  return fitFontSizeWithLines(
    ctx,
    sanitizeTypesetText(compactSpecialSymbols(text)),
    fontFamily,
    width,
    height,
    fontSize,
    // The cap is the caller's ceiling, not the current font size. Clamping to
    // `max(fontSize, 48)` made an existing 59px fit a permanent 59px ceiling: every
    // reflow could shrink but never grow back into a larger box.
    maxFontSizeCap ?? DEFAULT_FIT_MAX_FONT_SIZE,
    DEFAULT_FIT_INSET,
    undefined,
    isBold,
    measureCache,
    targetLang,
    isItalic
  );
}

export class AutoBalloonTypesetter implements ITypesetStrategy {
  readonly mode: TypesetMode = 'auto-balloon';

  typeset(
    text: string,
    container: BoxRect,
    _contour: Point2D[] | undefined,
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    options: TypesetOptions
  ): TypesetResult | null {
    const fitted = measureDefaultLayout(
      ctx as any,
      text,
      container.w,
      container.h,
      options.minFontSize ?? 14,
      options.maxFontSizeCap,
      options.fontFamily,
      options.isBold,
      options.measureCache,
      options.targetLang ?? 'en',
      options.isItalic ?? false
    );

    if (!fitted || !fitted.lines || fitted.lines.length === 0) return null;

    // Report real fit instead of an unconditional false so callers can react to
    // text that only renders by overflowing the container.
    const fits = defaultLayoutFits(
      ctx as any,
      fitted,
      container.w,
      container.h,
      options.fontFamily,
      options.isBold ?? false,
      options.isItalic ?? false
    );

    return {
      lines: fitted.lines,
      fontSize: fitted.size,
      width: container.w,
      height: container.h,
      overflowed: !fits
    };
  }
}
