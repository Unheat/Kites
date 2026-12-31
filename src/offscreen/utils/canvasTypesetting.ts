import type { Point2D } from '../../shared/utils/geometry';
import { calculateAabb, calculateBoundingBox, calculateRotationAngle } from '../../shared/utils/geometry';
import {
  resizeRegionToFontSize,
  renderRegionDefault,
  measureDefaultLayout,
  defaultLayoutFits,
  type DefaultRenderRegion
} from './cotransDefaultRenderer';
import { MINIMUM_READABLE_FONT_SIZE, type PositionedLine } from './contourTypeset';
import { fitFontSizeWithLines, decollideBoxes, fontSpec, createMeasureCache } from './typesetLayout';
import { pickTextColor } from '../../shared/utils/textColor';
import { getFontSizeMinimumBase } from '../engines/ocr/tallStripTiling';
import {
  sanitizeTypesetText,
  compactSpecialSymbols,
} from '../../shared/utils/textCleaning';
import { TypesetStrategyFactory } from '../engines/typeset';

/**
 * Batch driver for translated-text rendering.
 *
 * Western targets go through the Cotrans DEFAULT renderer — the one Cotrans's paddle flow
 * actually uses (`manga_translator.py _translate` -> `rendering/__init__.py dispatch` ->
 * `resize_regions_to_font_size` -> `render` -> `text_render.py put_text_horizontal` +
 * `cv2.warpPerspective`), ported 1:1 in cotransDefaultRenderer.ts.
 *
 * Non-Western targets (vertical CJK / RTL) keep the legacy polygon-fitting renderer below,
 * because the Cotrans default path only ports the horizontal branch so far.
 */

/**
 * Cotrans uppercases all English text because its bundled comic font is caps-only
 * (text_render_eng.py seg_eng). We render with a regular sans-serif font, so we keep
 * the original casing for readability. Flip to true for strict Cotrans behavior.
 */
const UPPERCASE_TEXT = false;

/** Cotrans right-attaching punctuation set (text_render_eng.py PUNSET_RIGHT_ENG). */
const PUNSET_RIGHT_ENG = new Set(['.', '?', '!', ':', ';', ')', '}', '"']);

/**
 * Cotrans font_size_minimum formula (rendering/__init__.py resize_regions_to_font_size):
 * round((page_height + page_width) / 200), i.e. ~11px on a 900x1300 manga page.
 */
const FONT_SIZE_MINIMUM_DIVISOR = 200;

/** Neutral fit target when OCR has no valid source font; never derived from page size. */
const FIXED_LAYOUT_FALLBACK_FONT_TARGET = 1;

/** Default font family used for rendered translations. */
export const DEFAULT_RENDER_FONT_FAMILY = 'sans-serif';

/**
 * CJK Horizontal to Vertical Punctuation Conversion Table
 */
const CJK_H2V: Record<string, string> = {
  '「': '﹁', '」': '﹂',
  '『': '﹃', '』': '﹄',
  '(': '︵', ')': '︶',
  '（': '︵', '）': '︶',
  '[': '﹇', ']': '﹈',
  '【': '︻', '】': '︼',
  '《': '︽', '》': '︾',
  '〈': '︿', '〉': '﹀',
  '…': '⋮', '⋯': '︙',
  '—': '︱', '―': '|',
  '~': '︴', '〜': '︴', '～': '︴',
  '!': '︕', '?': '︖',
  '.': '︒', '。': '︒',
  ',': '︐', '，': '︐', '、': '︑'
};

/**
 * Converts CJK horizontal punctuation marks to their vertical equivalents.
 *
 * @param text - Text laid out for vertical rendering.
 * @returns The text with punctuation swapped for vertical glyph variants.
 */
export function convertCjkPunctuation(text: string): string {
  let result = '';
  for (const char of text) {
    if (char === 'ー') {
      result += '|'; // Replace Japanese prolonged sound mark with vertical line
    } else {
      result += CJK_H2V[char] || char;
    }
  }
  return result;
}

/**
 * 1:1 port of Cotrans `seg_eng` (text_render_eng.py).
 * Normalizes whitespace/punctuation and extracts words, gluing short words (1-2 chars)
 * to their shorter neighbor so no line ends up with an orphaned "a"/"of"/"I".
 *
 * @param text - The translated sentence.
 * @returns Word groups to lay out (each element may contain an internal space).
 */
export function segEng(text: string): string[] {
  text = text.trim();
  if (UPPERCASE_TEXT) text = text.toUpperCase();
  text = text.replace(/\s{2,}/g, ' ').replace(/\s+([.,!?:;])/g, '$1').replace(/\n/g, ' ');

  // Ensure spaces after sentence punctuation followed by a letter/number
  let processedText = '';
  const textLen = text.length;
  for (let ii = 0; ii < textLen; ii++) {
    const c = text[ii];
    if (PUNSET_RIGHT_ENG.has(c) && ii < textLen - 1) {
      const nextC = text[ii + 1];
      if (/[a-zA-Z0-9]/.test(nextC)) {
        processedText += c + ' ';
      } else {
        processedText += c;
      }
    } else {
      processedText += c;
    }
  }

  const wordList = processedText.split(' ');
  const wordNum = wordList.length;
  if (wordNum <= 1) {
    return wordList;
  }

  const words: string[] = [];
  let skipNext = false;
  for (let ii = 0; ii < wordNum; ii++) {
    const word = wordList[ii];
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (word.length < 3) {
      let appendLeft = false, appendRight = false;
      const lenWord = word.length;
      let lenNext = -1, lenPrev = -1;
      if (ii < wordNum - 1) lenNext = wordList[ii + 1].length;
      if (ii > 0) lenPrev = words[words.length - 1].length;
      const condNext = (lenWord === 2 && lenNext <= 4) || lenWord === 1;
      const condPrev = (lenWord === 2 && lenPrev <= 4) || lenWord === 1;
      if (lenNext > 0 && lenPrev > 0) {
        if (lenNext < lenPrev) {
          appendRight = condNext;
        } else {
          appendLeft = condPrev;
        }
      } else if (lenNext > 0) {
        appendRight = condNext;
      } else if (lenPrev !== 0) { // Python `elif len_prev:` is truthy for -1 as well
        appendLeft = condPrev;
      }

      if (appendLeft) {
        words[words.length - 1] = words[words.length - 1] + ' ' + word;
      } else if (appendRight) {
        words.push(word + ' ' + wordList[ii + 1]);
        skipNext = true;
      } else {
        words.push(word);
      }
      continue;
    }
    words.push(word);
  }
  return words;
}

/**
 * Calculates the visual center of mass (Image Moments centroid) of a polygon.
 *
 * @param polygon - The polygon vertices.
 * @returns The centroid point; falls back to the vertex average for degenerate polygons.
 */
export function calculatePolygonCentroid(polygon: Point2D[]): Point2D {
  if (!polygon || polygon.length === 0) return { x: 0, y: 0 };
  if (polygon.length < 3) {
    const avgX = polygon.reduce((sum, p) => sum + p.x, 0) / polygon.length;
    const avgY = polygon.reduce((sum, p) => sum + p.y, 0) / polygon.length;
    return { x: avgX, y: avgY };
  }

  let area = 0;
  let cx = 0;
  let cy = 0;

  for (let i = 0; i < polygon.length; i++) {
    const p1 = polygon[i];
    const p2 = polygon[(i + 1) % polygon.length];
    const cross = p1.x * p2.y - p2.x * p1.y;
    area += cross;
    cx += (p1.x + p2.x) * cross;
    cy += (p1.y + p2.y) * cross;
  }

  area = area * 0.5;
  if (Math.abs(area) < 1e-5) {
    const avgX = polygon.reduce((sum, p) => sum + p.x, 0) / polygon.length;
    const avgY = polygon.reduce((sum, p) => sum + p.y, 0) / polygon.length;
    return { x: avgX, y: avgY };
  }

  cx = cx / (6 * area);
  cy = cy / (6 * area);

  return { x: cx, y: cy };
}

/**
 * Wraps text into an array of lines that fit within maxWidth (legacy non-Western path).
 *
 * @param ctx - Canvas context used for measurement (font must already be set).
 * @param text - The text to wrap.
 * @param maxWidth - Maximum line width in pixels.
 * @param isWestern - Whether to break on words (true) or individual characters (false).
 * @returns The wrapped lines.
 */
function wrapText(
  ctx: OffscreenCanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  isWestern: boolean = true
): string[] {
  const lines: string[] = [];
  const words = isWestern ? segEng(text) : text.split('');
  let currentLine = '';

  for (const word of words) {
    if (!word) continue;

    const testLine = currentLine
      ? (isWestern ? currentLine + ' ' + word : currentLine + word)
      : word;
    const testWidth = ctx.measureText(testLine).width;

    if (testWidth <= maxWidth) {
      currentLine = testLine;
    } else {
      if (currentLine) {
        lines.push(currentLine);
      }
      currentLine = word;
    }
  }
  if (currentLine) {
    lines.push(currentLine);
  }
  return lines;
}

/**
 * Calculates a font size fitting text into a width/height box via binary search.
 * Legacy path used only for non-Western (vertical CJK / RTL) render targets;
 * Western targets use the 1:1 Cotrans default renderer instead.
 *
 * @param ctx - Canvas context used for measurement.
 * @param text - The text to fit.
 * @param width - Target box width in pixels.
 * @param height - Target box height in pixels.
 * @param isWestern - Whether to wrap on words rather than characters.
 * @param fontFamily - Font family used for measurement and rendering.
 * @param isBold - Whether the measured face is bold.
 * @param isItalic - Whether the measured face is italic.
 * @returns The chosen font size, the wrapped lines, and the line height.
 */
export function calculateOptimalFontSize(
  ctx: OffscreenCanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
  isWestern: boolean = true,
  fontFamily: string = DEFAULT_RENDER_FONT_FAMILY,
  isBold: boolean = false,
  isItalic: boolean = false
): { fontSize: number; lines: string[]; lineHeight: number } {
  const targetWidth = Math.max(10, width * 0.85);
  const targetHeight = Math.max(10, height * 0.85);
  const words = isWestern ? segEng(text) : text.split('');

  let minSize = 9;
  let maxSize = Math.max(minSize, Math.min(36, Math.floor(height * 0.6)));

  let bestSize = minSize;
  let bestLines: string[] = [text];

  while (minSize <= maxSize) {
    const midSize = Math.floor((minSize + maxSize) / 2);
    ctx.font = fontSpec(midSize, fontFamily, text, undefined, isBold, isItalic);

    const lines = wrapText(ctx, text, targetWidth, isWestern);
    const lineHeight = midSize * 1.15;
    const totalHeight = lines.length * lineHeight;
    const maxWordWidth = Math.max(...words.map(w => ctx.measureText(w).width), 0);

    if (totalHeight <= targetHeight && maxWordWidth <= targetWidth) {
      bestSize = midSize;
      bestLines = lines;
      minSize = midSize + 1;
    } else {
      maxSize = midSize - 1;
    }
  }

  ctx.font = fontSpec(bestSize, fontFamily, text, undefined, isBold, isItalic);
  bestLines = wrapText(ctx, text, targetWidth, isWestern);

  return {
    fontSize: bestSize,
    lines: bestLines,
    lineHeight: bestSize * 1.15
  };
}

/**
 * 1:1 Cotrans & LanguageRegistry LANGUAGE_ORIENTATION_PRESETS map determining render direction.
 */
export const LANGUAGE_ORIENTATION_PRESETS: Record<string, 'h' | 'v' | 'hr' | 'auto'> = {
  // CJK Auto Orientation
  'ja': 'auto', 'jpn': 'auto',
  'zh': 'auto', 'chs': 'auto', 'cht': 'auto', 'zh-cn': 'auto', 'zh-tw': 'auto', 'zh-hant': 'auto',

  // RTL (Right-To-Left)
  'ar': 'hr', 'ara': 'hr',
  'he': 'hr', 'heb': 'hr',
  'fa': 'hr', 'pes': 'hr',
  'ur': 'hr', 'urd': 'hr',
};

export interface TextBlockItem {
  text: string;
  polygon: Point2D[];
  direction?: 'h' | 'v';
  /** Final validated axis-aligned layout. Default renderer preserves it exactly, rendering at angle 0. */
  typesetBox?: { x: number; y: number; w: number; h: number };
  textColor?: string;
  strokeColor?: string;
  /** Cotrans block font size in source pixels (floor(min(textline font sizes))). */
  fontSize?: number;
  /** Cotrans block rotation in degrees (0 for upright text). */
  angle?: number;
  /** Original (pre-translation) source text — used by the default renderer's length-ratio expansion. */
  originalText?: string;
  /** Number of source OCR lines merged into this block (Cotrans used_rows). */
  sourceLineCount?: number;
  /** Horizontal alignment override; defaults to 'center' for the default renderer. */
  alignment?: 'left' | 'center' | 'right';
  /** Whether the block is rendered italic (page render font policy). */
  isItalic?: boolean;
  /** When true, block was filtered by bubble mode or user and should not be drawn onto the page. */
  isSkipped?: boolean;
  /** Whether the block is enclosed in an oval speech bubble. */
  isRounded?: boolean;
  /** Mathematical bubble corner radius in pixels. */
  borderRadius?: number;
  /** Explicit typesetting engine mode: 'balloon' (Auto Balloon), 'contour' (Koharu DP), or 'simple' (Rectangular wrap). */
  typesetMode?: 'balloon' | 'contour' | 'simple';
  /** Optional bubble contour polygon (in region coordinates). */
  contourPoints?: Point2D[];
}

/**
 * Gets the fixed-layout target only from a valid OCR source font, never a page-size floor.
 *
 * @param block - OCR/translation metadata; missing or invalid font size uses a neutral target.
 * @returns Positive integer source target; the shared renderer fit owns the final size.
 */
function bubbleLayoutFontTarget(block: TextBlockItem): number {
  return Number.isFinite(block.fontSize) && block.fontSize! > 0
    ? Math.max(FIXED_LAYOUT_FALLBACK_FONT_TARGET, Math.trunc(block.fontSize!))
    : FIXED_LAYOUT_FALLBACK_FONT_TARGET;
}

/**
 * Measures a fixed bubble rectangle with the default horizontal renderer's exact fit.
 * Fixed layouts do not receive page dialogue caps, so this matches their render font size.
 * Callers must supply the same loaded font family and persist render angle 0 in Studio.
 * This reports layout size only, not approximate text clipping or raster containment.
 *
 * @param ctx - Canvas context used for measurement and rendering.
 * @param block - Text and source OCR font metadata.
 * @param box - Final axis-aligned layout rectangle; coordinates are not modified.
 * @param fontFamily - CSS font-family stack used by the renderer.
 * @param isBold - Whether the layout is rendered bold.
 * @param targetLang - Hyphenation language for the layout.
 * @param minFontSize - Optional user minimum override forwarded to the strategy.
 * @param frame - Explicit inset layout frame. Omitted keeps the legacy box dimensions.
 * @param isItalic - Whether the layout is rendered italic.
 * @returns Fitted font size, or 0 for empty text, invalid dimensions, or no layout at all.
 *          A minimum-size overflow layout still returns its fitted size (donor best-effort).
 */
export function measureBubbleLayoutFontSize(
  ctx: Parameters<typeof measureDefaultLayout>[0],
  block: TextBlockItem,
  box: NonNullable<TextBlockItem['typesetBox']>,
  fontFamily: string = DEFAULT_RENDER_FONT_FAMILY,
  isBold: boolean = false,
  targetLang: string = 'en',
  minFontSize?: number,
  frame?: { width: number; height: number },
  isItalic: boolean = false
): number {
  if (!block.text?.trim() || !Number.isFinite(box.w) || !Number.isFinite(box.h) || box.w < 1 || box.h < 1) return 0;
  const layoutFrame = frame ?? { width: box.w, height: box.h };

  const hasContour = Boolean(block.contourPoints && block.contourPoints.length >= 3);
  const isFixed = true;
  const isContour = hasContour || block.typesetMode === 'contour' || (block.isRounded && block.typesetMode !== 'balloon' && block.typesetMode !== 'simple');
  const isSimple = !isContour && block.typesetMode === 'simple';

    if (isContour || isSimple) {
      const strategy = TypesetStrategyFactory.resolve({
        typesetMode: block.typesetMode,
        isFixed,
        hasContour,
        isRounded: block.isRounded
      });

      // Contour dialogue centers organically within contour (Koharu layout.rs:1928).
      // Only unconstrained simple mode without contour anchors to source centroid.
      let targetCenterY: number | undefined;
      if (!isContour && block.polygon && block.polygon.length >= 3) {
        const polyCentroidY = block.polygon.reduce((sum, p) => sum + p.y, 0) / block.polygon.length;
        targetCenterY = polyCentroidY - box.y;
      }

    const res = strategy.typeset(
      block.text.trim(),
      box,
      block.contourPoints,
      ctx as any,
      {
        fontFamily,
        minFontSize: minFontSize ?? MINIMUM_READABLE_FONT_SIZE,
        targetLang,
        isBold,
        isItalic,
        targetCenterY,
        frame: layoutFrame
      }
    );
    if (!res || res.lines.length === 0) {
      return 0;
    }
    // An overflowing minimum-size layout still returns its fitted size: the donor renders
    // the best contour layout and only reports overflow. Rejecting it here would fall
    // back to the smaller auto-balloon box, which overflows strictly more.
    return res.fontSize;
  }

  const fitted = measureDefaultLayout(ctx, block.text.trim(), layoutFrame.width, layoutFrame.height, bubbleLayoutFontTarget(block), undefined, fontFamily, isBold, undefined, targetLang, isItalic);
  return defaultLayoutFits(ctx, fitted, layoutFrame.width, layoutFrame.height, fontFamily, isBold, isItalic) ? fitted.size : 0;
}

/** Per-block render outcome, aligned with the input blocks array. */
export interface RenderedBlockInfo {
  /** Final font size actually used for rendering. */
  fontSize: number;
  /** Number of laid out lines. */
  lineCount: number;
  /** Exact validated lines drawn by the layout engine. */
  lines: string[];
  /** Fill color actually used (may be background-sampled). */
  textColor: string;
  /** Stroke color actually used. */
  strokeColor: string;
  /** Destination quad points ([tl, tr, br, bl]) after expansion and collision resolution. */
  dstPoints: Point2D[];
  /** Actual line orientation drawn, not the source OCR reading direction. */
  direction: 'h' | 'v';
  /** Clockwise rotation actually drawn, in degrees. */
  angle: number;
  /** Actual baseline step divided by font size. */
  lineSpacing: number;
  /** Koharu scanline placements drawn for contour typeset blocks (box-local space). */
  positionedLines?: PositionedLine[];
}

/**
 * Converts a final render quad to the unrotated rectangle used by Studio's center rotation.
 * A rotated AABB would enlarge the layout and then rotate it a second time. Dimensions
 * instead use the same edge-midpoint distances as the default renderer, without refitting.
 *
 * @param dstPoints - Final destination corners in [tl, tr, br, bl] order.
 * @returns Centered, unrotated page-space rectangle, or null for invalid geometry.
 */
export function getRenderedBlockGeometry(dstPoints: Point2D[]): { x: number; y: number; w: number; h: number } | null {
  if (dstPoints.length !== 4 || !dstPoints.every(point => Number.isFinite(point.x) && Number.isFinite(point.y))) return null;
  const [tl, tr, br, bl] = dstPoints;
  const w = Math.hypot((tr.x + br.x - tl.x - bl.x) / 2, (tr.y + br.y - tl.y - bl.y) / 2);
  const h = Math.hypot((bl.x + br.x - tl.x - tr.x) / 2, (bl.y + br.y - tl.y - tr.y) / 2);
  if (w <= 0 || h <= 0) return null;
  const centerX = (tl.x + tr.x + br.x + bl.x) / 4;
  const centerY = (tl.y + tr.y + br.y + bl.y) / 4;
  return { x: centerX - w / 2, y: centerY - h / 2, w, h };
}

/** Page dimensions used to derive the Cotrans font-size minimum. */
export interface RenderImageBounds {
  width: number;
  height: number;
}

/**
 * Samples the mean background color under a text quad on the already-drawn page.
 * 1:1 port of XianScan `sampleBackground` (color.ts): insets to the 20%-80% window of
 * the quad's AABB so glyph fringes at the edges don't skew the mean; falls back to the
 * full box, then to white, when the inset region collapses.
 *
 * @param ctx - Canvas context with the clean (inpainted) page drawn and no text yet.
 * @param quad - 4-point destination quad.
 * @returns Mean background color of the inset window.
 */
function sampleQuadBackground(ctx: OffscreenCanvasRenderingContext2D, quad: Point2D[]): { r: number; g: number; b: number } {
  const xs = quad.map(p => p.x);
  const ys = quad.map(p => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = Math.max(0, Math.max(...xs) - minX);
  const h = Math.max(0, Math.max(...ys) - minY);
  const srcW = ctx.canvas.width;
  const srcH = ctx.canvas.height;

  let sx = Math.max(0, Math.floor(minX + w * 0.2));
  let sy = Math.max(0, Math.floor(minY + h * 0.2));
  let ex = Math.min(srcW, Math.ceil(minX + w * 0.8));
  let ey = Math.min(srcH, Math.ceil(minY + h * 0.8));
  let cw = ex - sx;
  let ch = ey - sy;

  if (cw < 1 || ch < 1) {
    sx = Math.max(0, Math.floor(minX));
    sy = Math.max(0, Math.floor(minY));
    ex = Math.min(srcW, Math.ceil(minX + w));
    ey = Math.min(srcH, Math.ceil(minY + h));
    cw = ex - sx;
    ch = ey - sy;
    if (cw < 1 || ch < 1) return { r: 255, g: 255, b: 255 };
  }

  const data = ctx.getImageData(sx, sy, cw, ch).data;
  let r = 0;
  let g = 0;
  let b = 0;
  const n = cw * ch;
  for (let i = 0; i < data.length; i += 4) {
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
  }
  return { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n) };
}

/**
 * Renders multiple translated text blocks onto the canvas at once.
 * Western targets (orientation 'h') use the 1:1 Cotrans default renderer; non-Western
 * targets keep the legacy polygon-fitting renderer.
 *
 * Blocks without an explicit textColor/strokeColor get background-adaptive colors
 * (XianScan color.ts port): the cleaned page is sampled at the quad interior and
 * black-or-white text is picked by WCAG luminance.
 *
 * @param ctx - Target canvas context with the clean (inpainted) page already drawn.
 * @param blocks - Translated text blocks.
 * @param targetLang - Target language code (decides renderer orientation).
 * @param imageBounds - Page dimensions (defaults to the canvas size).
 * @param fontFamily - CSS font-family stack to render and measure with.
 * @param isBold - Whether to render with the bold face.
 * @param isItalic - Whether to render with the italic face.
 * @param minFontSize - Optional minimum font size override for fixed contour/simple blocks.
 * @returns Per-block render info aligned with `blocks` (null for skipped blocks).
 */
export function renderTextBlocksBatch(
  ctx: OffscreenCanvasRenderingContext2D,
  blocks: TextBlockItem[],
  targetLang: string = 'en',
  imageBounds?: RenderImageBounds,
  fontFamily: string = DEFAULT_RENDER_FONT_FAMILY,
  isBold: boolean = false,
  isItalic: boolean = false,
  minFontSize?: number
): (RenderedBlockInfo | null)[] {
  if (!blocks || blocks.length === 0) return [];

  const bounds = imageBounds || (ctx?.canvas ? { width: ctx.canvas.width, height: ctx.canvas.height } : { width: 2000, height: 2000 });

  // Background-adaptive text color: sample the clean page under each quad. Blocks with
  // explicit colors (user overrides / legacy callers) are respected untouched.
  const coloredBlocks = blocks.map((b) => {
    if (b.textColor || b.strokeColor) return b;
    if (!b.polygon || b.polygon.length < 3) return b;
    try {
      const quad = b.polygon.slice(0, Math.min(4, b.polygon.length));
      if (quad.length < 3) return b;
      const bg = sampleQuadBackground(ctx, quad);
      const choice = pickTextColor(bg);
      return { ...b, textColor: choice.fill, strokeColor: choice.stroke };
    } catch {
      return b;
    }
  });

  const langKey = targetLang.toLowerCase().trim();
  const orientation = LANGUAGE_ORIENTATION_PRESETS[langKey] || 'h';

  if (orientation === 'h') {
    return renderTextBlocksDefault(ctx, coloredBlocks, bounds.width, bounds.height, fontFamily, isBold, targetLang, isItalic, minFontSize);
  }
  return renderTextBlocksLegacy(ctx, coloredBlocks, targetLang, bounds, fontFamily, isBold, isItalic);
}

/**
 * Cotrans DEFAULT renderer batch driver (the renderer cotrans.touhou.ai uses): for each block,
 * expand the detection box to fit the translation, then render + affine-warp the text onto the page.
 *
 * @param ctx - Target canvas context (clean inpainted page already drawn).
 * @param blocks - Translated text blocks.
 * @param pageWidth - Page width.
 * @param pageHeight - Page height.
 * @param fontFamily - CSS font-family stack to render and measure with.
 * @param isBold - Whether to render text in bold weight.
 * @param targetLang - Target language code for hyphenation and typesetting rules.
 * @param isItalic - Whether to render text italic.
 * @param minFontSize - Optional minimum font size override for fixed contour/simple blocks.
 * @returns Per-block render info aligned with `blocks` (null for skipped blocks).
 */
function renderTextBlocksDefault(
  ctx: OffscreenCanvasRenderingContext2D,
  blocks: TextBlockItem[],
  pageWidth: number,
  pageHeight: number,
  fontFamily: string = DEFAULT_RENDER_FONT_FAMILY,
  isBold: boolean = false,
  targetLang: string = 'en',
  isItalic: boolean = false,
  minFontSize?: number
): (RenderedBlockInfo | null)[] {
  const results: (RenderedBlockInfo | null)[] = blocks.map(() => null);
  // WORKAROUND: [Tall strip font floor inflation] -> on extreme tall strips the Cotrans
  // (pageWidth + pageHeight)/200 floor balloons (800x14080 -> 74px) and inflates every
  // dialogue region. Tall strips derive the floor from width only. See tallStripTiling.ts.
  const fontSizeMinimumBase = getFontSizeMinimumBase(pageWidth, pageHeight);
  const fontSizeMinimum = Math.max(1, Math.round(fontSizeMinimumBase / FONT_SIZE_MINIMUM_DIVISOR));

  // XianScan typeset.ts two-pass harmonization. Pass 1: fit every multi-word dialogue
  // block independently and collect its ideal font size; the page MEDIAN becomes the
  // dialogue baseline. Pass 2: clamp short non-shout bubbles toward the baseline so one
  // small bubble cannot render giant text next to a dense neighbor. Pure measurement —
  // a handful of extra measureText binary-search probes per page, no model cost.
  const planned: {
    index: number;
    region: DefaultRenderRegion;
    dstPoints: Point2D[];
    targetFontSize: number;
    wordCount: number;
    fixed: boolean;
  }[] = [];
  const dialogueSizes: number[] = [];
  const pageMeasureCache = createMeasureCache(ctx);

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.isSkipped) continue;
    const blockItalic = b.isItalic ?? isItalic;
    const translation = (b.text || '').trim();
    if (!translation || !b.polygon || b.polygon.length < 3) continue;

    // Ensure a 4-point quad (Cotrans min_rect is always 4 points).
    const rawPoly = b.polygon.slice(0, 4);
    if (rawPoly.length < 4) continue;

    const fixed = b.typesetBox !== undefined;
    // A typesetBox is already validated in page coordinates. Never rotate, clip, scale,
    // or decollide it. Integration must persist this actual angle 0 for Studio editing.
    const angle = fixed ? 0 : b.angle ?? (calculateRotationAngle(b.polygon) * 180) / Math.PI;
    let poly = rawPoly;
    if (fixed) {
      const tb = b.typesetBox!;
      if (![tb.x, tb.y, tb.w, tb.h].every(Number.isFinite) || tb.w < 1 || tb.h < 1) continue;
      poly = [
        { x: tb.x, y: tb.y },
        { x: tb.x + tb.w, y: tb.y },
        { x: tb.x + tb.w, y: tb.y + tb.h },
        { x: tb.x, y: tb.y + tb.h },
      ];
    }
    const aabb = calculateAabb(b.polygon);
    const lineCount = b.sourceLineCount && b.sourceLineCount > 0
      ? b.sourceLineCount
      : (b.fontSize && b.fontSize > 0 ? Math.max(1, Math.round(aabb.height / b.fontSize)) : 1);
    const fontSize = b.fontSize && b.fontSize > 0
      ? b.fontSize
      : (b.sourceLineCount && b.sourceLineCount > 0
          ? Math.max(fontSizeMinimum, Math.floor(aabb.height / b.sourceLineCount))
          : fontSizeMinimum);

    const region: DefaultRenderRegion = {
      translation,
      originalText: b.originalText || '',
      fontSize,
      angle,
      sourceLineCount: lineCount,
      polygon: poly,
      textColor: b.textColor || '#000000',
      strokeColor: b.strokeColor || '#FFFFFF',
      alignment: b.alignment || 'center',
      sourceDirection: b.direction || 'h',
      isRounded: fixed ? Boolean(b.isRounded) : false,
      borderRadius: fixed ? (b.borderRadius ?? 0) : 0,
      typesetMode: fixed ? (b.typesetMode ?? (b.isRounded ? 'contour' : undefined)) : 'balloon',
      contourPoints: fixed ? b.contourPoints : undefined,
      isItalic: blockItalic,
      fixed,
    };

    try {
      const { dstPoints, fontSize: targetFontSize } = fixed
        ? { dstPoints: poly, fontSize: bubbleLayoutFontTarget(b) }
        : resizeRegionToFontSize(region, pageWidth, pageHeight);
      if (fixed && measureBubbleLayoutFontSize(ctx, b, b.typesetBox!, fontFamily, isBold, targetLang, minFontSize, undefined, blockItalic) === 0) continue;
      const wordCount = translation.split(/\s+/).filter(Boolean).length;
      if (wordCount >= 2) {
        // Same quad dims renderRegionDefault will lay out against (edge midpoints).
        const [tl, tr, br, bl] = dstPoints;
        const normH = Math.hypot((tr.x + br.x) / 2 - (tl.x + bl.x) / 2, (tr.y + br.y) / 2 - (tl.y + bl.y) / 2);
        const normV = Math.hypot((bl.x + br.x) / 2 - (tl.x + tr.x) / 2, (bl.y + br.y) / 2 - (tl.y + tr.y) / 2);
        // Keep the Disabled/free-box baseline unchanged. Fixed layouts use the exact
        // renderer normalization shared with the layout solver's measurement callback.
        const sanitizedTranslation = sanitizeTypesetText(compactSpecialSymbols(translation));
        const fitted = fixed
          ? measureDefaultLayout(ctx, sanitizedTranslation, normH, normV, targetFontSize, undefined, fontFamily, isBold, pageMeasureCache, targetLang, blockItalic)
          : fitFontSizeWithLines(ctx, sanitizedTranslation, fontFamily, normH, normV, targetFontSize, Math.max(targetFontSize, 48), 0.05, undefined, isBold, pageMeasureCache, targetLang, blockItalic);
        dialogueSizes.push(fitted.size);
      }
      planned.push({ index: i, region, dstPoints, targetFontSize, wordCount, fixed });
    } catch (e) {
      console.error('[canvasTypesetting] Default renderer failed for block', i, e);
    }
  }

  // XianScan decollision (decollision.ts port): nudge overlapping destination quads
  // apart before baseline + render. Translation only — quad dimensions are unchanged,
  // so every font fit computed above remains valid. decollideBoxes separates the
  // original-size boxes by a 4px margin and skips nested boxes (>50% containment), so
  // bubbles-in-bubbles are not pushed. Only free boxes participate. A move that would
  // enter a fixed box is rejected; the opposite free box moves instead, so fixed/free
  // overlaps themselves can remain and the caller must reject those before rendering.
  const freePlans = planned.filter(p => !p.fixed);
  if (freePlans.length > 1) {
    const fixedBoxes = planned.filter(p => p.fixed).map(p => {
      const [tl, tr, , bl] = p.dstPoints;
      return { x: tl.x, y: tl.y, w: tr.x - tl.x, h: bl.y - tl.y };
    });
    const aabbs = freePlans.map(p => {
      const xs = p.dstPoints.map(pt => pt.x);
      const ys = p.dstPoints.map(pt => pt.y);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    });
    const adjusted = decollideBoxes(aabbs, candidate => fixedBoxes.some(fixed =>
      candidate.x < fixed.x + fixed.w && candidate.x + candidate.w > fixed.x
      && candidate.y < fixed.y + fixed.h && candidate.y + candidate.h > fixed.y));
    freePlans.forEach((p, k) => {
      const dx = adjusted[k].x - aabbs[k].x;
      const dy = adjusted[k].y - aabbs[k].y;
      if (dx !== 0 || dy !== 0) {
        p.dstPoints = p.dstPoints.map(pt => ({ x: pt.x + dx, y: pt.y + dy }));
      }
    });
  }

  dialogueSizes.sort((a, b) => a - b);
  const pageDialogueBaseline = dialogueSizes.length > 0
    ? dialogueSizes[Math.floor(dialogueSizes.length / 2)]
    : 0;

  for (const plan of planned) {
    try {
      // Dialogue font balance: short non-scream utterances follow the page baseline; dense
      // paragraphs and genuine screams/SFX keep their fitted size.
      const isScream = plan.wordCount === 1 && /^[A-Z0-9\s!！?？]+$/.test(plan.region.translation);
      const isShortNonScream = plan.wordCount <= 3 && !isScream;
      const baselineCap = !plan.fixed && pageDialogueBaseline > 0 && isShortNonScream
        ? Math.max(18, Math.round(pageDialogueBaseline * 1.25))
        : undefined;
      // Explicit frame from edge midpoints: never let a contour bbox define layout bounds.
      const [qtl, qtr, qbr, qbl] = plan.dstPoints;
      const frameWidth = Math.hypot((qtr.x + qbr.x) / 2 - (qtl.x + qbl.x) / 2, (qtr.y + qbr.y) / 2 - (qtl.y + qbl.y) / 2);
      const frameHeight = Math.hypot((qbl.x + qbr.x) / 2 - (qtl.x + qtr.x) / 2, (qbl.y + qbr.y) / 2 - (qtl.y + qtr.y) / 2);
      const info = renderRegionDefault(ctx, plan.region, plan.dstPoints, plan.targetFontSize, baselineCap, fontFamily, isBold, pageMeasureCache, targetLang, { width: frameWidth, height: frameHeight }, minFontSize);
      if (info) {
        results[plan.index] = {
          fontSize: info.fontSize,
          lineCount: info.lineCount,
          lines: info.lines,
          textColor: plan.region.textColor,
          strokeColor: plan.region.strokeColor || '#FFFFFF',
          dstPoints: plan.dstPoints,
          direction: 'h',
          angle: (calculateRotationAngle(plan.dstPoints) * 180) / Math.PI,
          lineSpacing: info.lineSpacing,
          positionedLines: info.positionedLines,
        };
      }
    } catch (e) {
      console.error('[canvasTypesetting] Default renderer failed for block', plan.index, e);
    }
  }

  pageMeasureCache.clear();
  return results;
}

/**
 * Legacy renderer for non-Western targets (vertical CJK / RTL): binary-search font
 * sizing inside the block polygon with spiral collision resolution across blocks.
 *
 * @param ctx - Target canvas context (clean inpainted page already drawn).
 * @param blocks - Translated text blocks.
 * @param targetLang - Target language code (decides vertical vs RTL handling).
 * @param bounds - Page dimensions, used to keep blocks on-page during collision solving.
 * @param fontFamily - CSS font-family stack to render and measure with.
 * @param isBold - Whether to render with the bold face.
 * @param isItalic - Whether to render with the italic face.
 * @returns Per-block render info aligned with `blocks` (null for skipped blocks).
 */
function renderTextBlocksLegacy(
  ctx: OffscreenCanvasRenderingContext2D,
  blocks: TextBlockItem[],
  targetLang: string,
  bounds: { width: number; height: number },
  fontFamily: string = DEFAULT_RENDER_FONT_FAMILY,
  isBold: boolean = false,
  isItalic: boolean = false
): (RenderedBlockInfo | null)[] {
  const results: (RenderedBlockInfo | null)[] = blocks.map(() => null);

  const langKey = targetLang.toLowerCase().trim();
  const orientation = LANGUAGE_ORIENTATION_PRESETS[langKey] || 'h';
  const isRtl = orientation === 'hr';

  // Phase 1: Compute font size, wrapped lines, and initial bounding box for every block
  const blockMeta = blocks.map((b, index) => {
    if (b.isSkipped) return null;
    const text = b.text || '';
    if (!text.trim()) return null;

    const poly = b.polygon;
    const box = calculateBoundingBox(poly);
    const centroid = calculatePolygonCentroid(poly);
    const angle = calculateRotationAngle(poly);
    const dir = b.direction || 'h';
    const isVertical = orientation === 'auto' && dir === 'v';

    let finalText = text;
    if (isVertical) {
      finalText = convertCjkPunctuation(text);
    }
    // RTL (Arabic/Hebrew/Persian/Urdu): keep logical character order. Canvas fillText
    // applies the Unicode bidi algorithm + contextual shaping itself, so pre-reversing
    // (Cotrans FreeType-era port) double-reversed the text and broke letter joining.

    const blockItalic = b.isItalic ?? isItalic;
    const { fontSize, lines, lineHeight } = calculateOptimalFontSize(
      ctx,
      finalText,
      box.width,
      box.height,
      false,
      fontFamily,
      isBold,
      blockItalic
    );

    ctx.font = fontSpec(fontSize, fontFamily, finalText, undefined, isBold, blockItalic);
    let maxLineWidth = 0;
    for (const line of lines) {
      const w = ctx.measureText(line).width;
      if (w > maxLineWidth) maxLineWidth = w;
    }

    const totalHeight = lines.length * lineHeight;
    const pad = fontSize * 0.3;

    const w = maxLineWidth + pad * 2;
    const h = totalHeight + pad * 2;

    const initialRect: RectXYXY = {
      x1: centroid.x - w / 2,
      y1: centroid.y - h / 2,
      x2: centroid.x + w / 2,
      y2: centroid.y + h / 2
    };

    return {
      block: b,
      index,
      fontSize,
      lines,
      lineHeight,
      totalHeight,
      angle,
      initialRect,
      finalText
    };
  });

  const validMeta = blockMeta.filter((m): m is NonNullable<typeof m> => m !== null);
  if (validMeta.length === 0) return results;

  // Phase 2: Spiral collision resolution across all blocks
  const initialBboxes = validMeta.map(m => m.initialRect);
  const solvedBboxes = solveCollisionsSpiralXYXY(bounds, initialBboxes, 15, 3);

  // Phase 3: Render each block at its collision-adjusted centroid
  for (let i = 0; i < validMeta.length; i++) {
    const meta = validMeta[i];
    const solved = solvedBboxes[i];

    const newCenterX = (solved.x1 + solved.x2) / 2;
    const newCenterY = (solved.y1 + solved.y2) / 2;

    const rotation = (meta.angle * Math.PI) / 180;
    ctx.save();
    ctx.translate(newCenterX, newCenterY);
    ctx.rotate(rotation);

    // Canvas-native bidi direction: lets the browser handle RTL alignment and
    // punctuation ordering (no manual string operations).
    ctx.direction = isRtl ? 'rtl' : 'ltr';

    ctx.font = fontSpec(meta.fontSize, fontFamily, meta.finalText, undefined, isBold, meta.block.isItalic ?? isItalic);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const textColor = meta.block.textColor || '#000000';
    const strokeColor = meta.block.strokeColor || '#FFFFFF';

    ctx.fillStyle = textColor;
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = Math.max(2, Math.floor(meta.fontSize * 0.15));
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    if (strokeColor && strokeColor !== 'transparent') {
      let strokeY = -meta.totalHeight / 2 + meta.lineHeight / 2;
      for (const line of meta.lines) {
        ctx.strokeText(line, 0, strokeY);
        strokeY += meta.lineHeight;
      }
    }

    let fillY = -meta.totalHeight / 2 + meta.lineHeight / 2;
    for (const line of meta.lines) {
      ctx.fillText(line, 0, fillY);
      fillY += meta.lineHeight;
    }

    ctx.restore();
    // Preserve the collision-adjusted layout and the exact transform already drawn.
    // Legacy currently draws horizontal rows even when OCR direction requests vertical
    // punctuation; persisting that source direction would make Studio stack rows as columns.
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const dstPoints = [
      { x: solved.x1, y: solved.y1 },
      { x: solved.x2, y: solved.y1 },
      { x: solved.x2, y: solved.y2 },
      { x: solved.x1, y: solved.y2 },
    ].map(point => {
      const dx = point.x - newCenterX;
      const dy = point.y - newCenterY;
      return { x: newCenterX + dx * cos - dy * sin, y: newCenterY + dx * sin + dy * cos };
    });
    results[meta.index] = {
      fontSize: meta.fontSize,
      lineCount: meta.lines.length,
      lines: meta.lines,
      textColor: meta.block.textColor || '#000000',
      strokeColor: meta.block.strokeColor || '#FFFFFF',
      dstPoints,
      direction: 'h',
      angle: meta.angle,
      lineSpacing: meta.lineHeight / meta.fontSize,
    };
  }

  return results;
}

export interface RectXYXY {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * Axis-aligned overlap test between two rectangles.
 *
 * @param b1 - First rectangle.
 * @param b2 - Second rectangle.
 * @returns True when the rectangles overlap by a non-zero area.
 */
function checkBboxCollision(b1: RectXYXY, b2: RectXYXY): boolean {
  return !(b1.x2 <= b2.x1 || b1.x1 >= b2.x2 || b1.y2 <= b2.y1 || b1.y1 >= b2.y2);
}

/**
 * Yields integer points spiralling outward from an anchor, nearest positions first.
 *
 * @param anchorX - Spiral origin x.
 * @param anchorY - Spiral origin y.
 * @param limit - Upper bound on candidates; the spiral radius is sqrt(limit).
 */
function* spiralPointsGenerator(anchorX: number, anchorY: number, limit: number = 10000) {
  yield { x: anchorX, y: anchorY };
  const maxRadius = Math.floor(Math.sqrt(limit));
  for (let radius = 1; radius <= maxRadius; radius++) {
    // Top and bottom edges
    for (let dx = -radius; dx <= radius; dx++) {
      yield { x: anchorX + dx, y: anchorY - radius };
      yield { x: anchorX + dx, y: anchorY + radius };
    }
    // Left and right edges (excluding corners)
    for (let dy = -radius + 1; dy < radius; dy++) {
      yield { x: anchorX - radius, y: anchorY + dy };
      yield { x: anchorX + radius, y: anchorY + dy };
    }
  }
}

/**
 * Searches outward from a box's anchor for the nearest on-page position that collides with nothing.
 *
 * @param bboxIdx - Index of the box being moved.
 * @param bboxes - All boxes, including the one being moved.
 * @param anchors - Preferred (original) top-left position per box.
 * @param imageBounds - Page dimensions the box must stay inside.
 * @param spiralLimit - Maximum candidate positions to try.
 * @returns The relocated rectangle, or null when no free position was found.
 */
function findCollisionFreePosition(
  bboxIdx: number,
  bboxes: RectXYXY[],
  anchors: { x: number; y: number }[],
  imageBounds: { width: number; height: number },
  spiralLimit: number = 10000
): RectXYXY | null {
  const w = bboxes[bboxIdx].x2 - bboxes[bboxIdx].x1;
  const h = bboxes[bboxIdx].y2 - bboxes[bboxIdx].y1;
  const anchor = anchors[bboxIdx];

  for (const { x, y } of spiralPointsGenerator(anchor.x, anchor.y, spiralLimit)) {
    const candidate: RectXYXY = { x1: x, y1: y, x2: x + w, y2: y + h };

    if (x < 0 || y < 0 || candidate.x2 > imageBounds.width || candidate.y2 > imageBounds.height) {
      continue;
    }

    let hasCollision = false;
    for (let k = 0; k < bboxes.length; k++) {
      if (k !== bboxIdx && checkBboxCollision(candidate, bboxes[k])) {
        hasCollision = true;
        break;
      }
    }

    if (!hasCollision) {
      return candidate;
    }
  }

  return null;
}

/**
 * Spiral collision solver used by the legacy non-Western renderer.
 * Adjusts bounding boxes of text regions iteratively using a spiral search to resolve visual overlaps.
 *
 * @param imageBounds - Page dimensions the boxes must stay inside.
 * @param initialBboxes - Desired box positions before collision resolution.
 * @param maxIterations - Maximum resolution passes over all box pairs.
 * @param padding - Gap enforced between boxes during solving, removed from the result.
 * @returns The de-overlapped boxes, index-aligned with `initialBboxes`.
 */
export function solveCollisionsSpiralXYXY(
  imageBounds: { width: number; height: number },
  initialBboxes: RectXYXY[],
  maxIterations: number = 10,
  padding: number = 2
): RectXYXY[] {
  const bboxes: RectXYXY[] = initialBboxes.map(b => ({
    x1: b.x1 - padding,
    y1: b.y1 - padding,
    x2: b.x2 + padding,
    y2: b.y2 + padding
  }));

  if (bboxes.length <= 1) return initialBboxes;

  const anchors = bboxes.map(b => ({ x: b.x1, y: b.y1 }));

  for (let iter = 0; iter < maxIterations; iter++) {
    let collisionFound = false;

    for (let i = 0; i < bboxes.length; i++) {
      for (let j = i + 1; j < bboxes.length; j++) {
        if (checkBboxCollision(bboxes[i], bboxes[j])) {
          collisionFound = true;
          const newPos = findCollisionFreePosition(j, bboxes, anchors, imageBounds);
          if (newPos) {
            bboxes[j] = newPos;
          }
          break;
        }
      }
    }

    if (!collisionFound) break;
  }

  return bboxes.map(b => ({
    x1: b.x1 + padding,
    y1: b.y1 + padding,
    x2: b.x2 - padding,
    y2: b.y2 - padding
  }));
}
