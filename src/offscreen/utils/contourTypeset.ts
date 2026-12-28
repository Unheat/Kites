/**
 * contourTypeset.ts
 * Koharu 2D contour scanline typesetting engine — Compatibility Facade
 *
 * Re-exports pure core modules and the public layout entry point. All types,
 * constants, and functions preserve their original signatures and semantics.
 * See src/offscreen/utils/contour/ for decomposed implementation.
 */
export { MINIMUM_READABLE_FONT_SIZE } from './contour/constants';

export type { PositionedLine, ContourSizingPolicy } from './contour/types';

export {
  polygonInlineSpans,
  computeContourProfiles,
  buildSegmentMeasures, exactProfiledLineBreaks, largestFittingFontSize,
  wrapTextContour,
} from './contour/layout';

export { generateBubbleContour } from './contour/geometry';
