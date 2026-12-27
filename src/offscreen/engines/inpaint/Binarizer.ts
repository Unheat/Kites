import type { Point2D } from './BaseInpaintEngine';

/**
 * Extracts a refined text stroke mask for the given image canvas.
 * Implements a pure JS grayscale + Otsu thresholding + polygon clip masking pipeline.
 */
/**
 * Minimum and maximum dilation radius in pixels for text stroke masks.
 * Dynamic scaling aligns with Cotrans 2023 (~12% of estimated font size),
 * clamped between 2px (to cover anti-aliasing) and 5px (to swallow artist white halo/fuchidori
 * without merging adjacent text columns into solid blocks).
 */
const MIN_STROKE_DILATION_RADIUS = 2;
const MAX_STROKE_DILATION_RADIUS = 5;
const DILATION_FONT_RATIO = 0.12;
export class Binarizer {
  /**
   * Generates a binary mask of the same width and height as the source image,
   * where white (255) pixels represent text strokes and black (0) represents the background.
   * 
   * @param platform - The platform abstraction layer (Browser or Node).
   * @param sourceCanvas - The HTMLCanvasElement / Canvas containing the original image.
   * @param polygons - The array of text polygons.
   * @returns A canvas representing the stroke-level mask.
   */
  static extractStrokeMask(
    platform: any,
    sourceCanvas: any,
    polygons: Point2D[][]
  ): any {
    const width = sourceCanvas.width;
    const height = sourceCanvas.height;

    const createCanvas = (w: number, h: number) => {
      if (typeof OffscreenCanvas !== 'undefined') {
        return new OffscreenCanvas(w, h);
      }
      return platform.createCanvas(w, h);
    };
    
    // Create the global black mask canvas
    const maskCanvas = createCanvas(width, height);
    const maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true });
    maskCtx.fillStyle = '#000000';
    maskCtx.fillRect(0, 0, width, height);

    // If no text detected, return black mask
    if (!polygons || polygons.length === 0) {
      return maskCanvas;
    }

    const sourceCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });

    // Reuse one growing scratch surface to rasterize each polygon for inside-polygon sampling.
    const scratchCanvas = createCanvas(1, 1);
    let scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });

    // Process each text region separately
    for (const poly of polygons) {
      // 1. Calculate axis-aligned bounding box for the polygon
      let minX = Infinity, minY = Infinity;
      let maxX = -Infinity, maxY = -Infinity;
      for (const p of poly) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      
      const x = Math.max(0, Math.floor(minX));
      const y = Math.max(0, Math.floor(minY));
      const w = Math.min(width - x, Math.ceil(maxX - minX));
      const h = Math.min(height - y, Math.ceil(maxY - minY));

      if (w <= 0 || h <= 0) continue;

      // 2. Fetch local image data
      const imgData = sourceCtx.getImageData(x, y, w, h);
      const data = imgData.data;

      // Rasterize the polygon into the scratch canvas; non-zero red marks inside-polygon pixels.
      if (w > scratchCanvas.width || h > scratchCanvas.height) {
        scratchCanvas.width = Math.max(w, scratchCanvas.width);
        scratchCanvas.height = Math.max(h, scratchCanvas.height);
        scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });
      }
      scratchCtx.clearRect(0, 0, w, h);
      scratchCtx.fillStyle = '#FFFFFF';
      scratchCtx.beginPath();
      scratchCtx.moveTo(poly[0].x - x, poly[0].y - y);
      for (let p = 1; p < poly.length; p++) {
        scratchCtx.lineTo(poly[p].x - x, poly[p].y - y);
      }
      scratchCtx.closePath();
      scratchCtx.fill();
      const polyData = scratchCtx.getImageData(0, 0, w, h).data;

      // 3. Convert crop to grayscale and construct luminance histogram from inside-polygon pixels
      const gray = new Uint8ClampedArray(w * h);
      const histogram = new Array(256).fill(0);
      let insideCount = 0;
      let borderSum = 0;
      let borderCount = 0;

      for (let i = 0; i < w * h; i++) {
        const idx = i * 4;
        // Grayscale conversion using luminance formula
        const g = Math.round(0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]);
        gray[i] = g;

        if (polyData[idx] === 0) continue;

        histogram[g]++;
        insideCount++;

        // Sample inside-polygon pixels adjacent to the polygon boundary to detect background color
        const pxX = i % w;
        const pxY = Math.floor(i / w);
        const touchesOutside =
          pxX === 0 || polyData[(i - 1) * 4] === 0 ||
          pxX === w - 1 || polyData[(i + 1) * 4] === 0 ||
          pxY === 0 || polyData[(i - w) * 4] === 0 ||
          pxY === h - 1 || polyData[(i + w) * 4] === 0;
        if (touchesOutside) {
          borderSum += g;
          borderCount++;
        }
      }

      if (insideCount === 0) continue;

      const avgBorderGray = borderCount > 0 ? borderSum / borderCount : 127;
      const isBgLight = avgBorderGray > 127;

      // 4. Calculate optimal binarization threshold using Otsu's method
      const totalPixels = insideCount;
      let sum = 0;
      for (let t = 0; t < 256; t++) {
        sum += t * histogram[t];
      }

      let sumB = 0;
      let wB = 0;
      let wF = 0;
      let varMax = 0;
      let otsuThresh = 127;

      for (let t = 0; t < 256; t++) {
        wB += histogram[t];
        if (wB === 0) continue;
        wF = totalPixels - wB;
        if (wF === 0) break;

        sumB += t * histogram[t];

        const mB = sumB / wB;
        const mF = (sum - sumB) / wF;

        const varBetween = wB * wF * (mB - mF) * (mB - mF);
        if (varBetween > varMax) {
          varMax = varBetween;
          otsuThresh = t;
        }
      }

      // 5. Build localized stroke image data
      const tempCanvas = createCanvas(w, h);
      const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
      const tempImgData = tempCtx.createImageData(w, h);
      const tempImgBytes = tempImgData.data;

      for (let i = 0; i < w * h; i++) {
        const g = gray[i];
        // If background is light (white speech bubble), text is dark (<= Otsu threshold)
        // If background is dark, text is light (>= Otsu threshold)
        const isTextPixel = isBgLight ? (g <= otsuThresh) : (g >= otsuThresh);
        
        const idx = i * 4;
        if (isTextPixel) {
          tempImgBytes[idx] = 255;   // R
          tempImgBytes[idx + 1] = 255; // G
          tempImgBytes[idx + 2] = 255; // B
          tempImgBytes[idx + 3] = 255; // Alpha
        } else {
          tempImgBytes[idx] = 0;
          tempImgBytes[idx + 1] = 0;
          tempImgBytes[idx + 2] = 0;
          tempImgBytes[idx + 3] = 0; // Transparent background for dilation
        }
      }
      tempCtx.putImageData(tempImgData, 0, 0);

      // 6. Clip the binarized source to the exact polygon before dilation, so we don't pick up noise outside the text area
      tempCtx.globalCompositeOperation = 'destination-in';
      tempCtx.beginPath();
      tempCtx.moveTo(poly[0].x - x, poly[0].y - y);
      for (let p = 1; p < poly.length; p++) {
        tempCtx.lineTo(poly[p].x - x, poly[p].y - y);
      }
      tempCtx.closePath();
      tempCtx.fill();
      tempCtx.globalCompositeOperation = 'source-over'; // restore

      // 7. Dynamic Circular Dilation (Cotrans-aligned: ~12% of line/font size, clamped 2px..5px)
      const estimatedFontSize = Math.min(w, h);
      const dynamicRadius = Math.max(
        MIN_STROKE_DILATION_RADIUS,
        Math.min(MAX_STROKE_DILATION_RADIUS, Math.round(estimatedFontSize * DILATION_FONT_RATIO))
      );
      const radiusSq = dynamicRadius * dynamicRadius;
      for (let dy = -dynamicRadius; dy <= dynamicRadius; dy++) {
        for (let dx = -dynamicRadius; dx <= dynamicRadius; dx++) {
          if (dx * dx + dy * dy <= radiusSq) {
            maskCtx.drawImage(tempCanvas, x + dx, y + dy);
          }
        }
      }
    }

    return maskCanvas;
  }
}
