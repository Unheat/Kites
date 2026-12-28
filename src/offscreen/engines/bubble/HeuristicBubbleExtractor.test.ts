import { describe, it, expect } from 'vitest';
import { HeuristicBubbleExtractor, type ImagePatchData } from './HeuristicBubbleExtractor';
import type { BoxRect } from '../../utils/bubbleExpansion';

describe('HeuristicBubbleExtractor', () => {
  it('extracts white bubble chamber around text on dark background', () => {
    const W = 300;
    const H = 300;
    // Dark background (gray 50)
    const data = new Uint8ClampedArray(W * H * 4).fill(50);
    // Draw white circle (center 150, 150, radius 60)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if ((x - 150) ** 2 + (y - 150) ** 2 <= 60 ** 2) {
          const idx = (y * W + x) * 4;
          data[idx] = 255;
          data[idx + 1] = 255;
          data[idx + 2] = 255;
          data[idx + 3] = 255;
        }
      }
    }

    const image: ImagePatchData = { width: W, height: H, data };
    const textBox: BoxRect = { x: 135, y: 130, w: 30, h: 40 };

    const carrier = HeuristicBubbleExtractor.extractCarrierBox(image, textBox);
    expect(carrier).not.toBeNull();
    if (carrier) {
      // Chamber contains text box
      expect(carrier.x).toBeLessThanOrEqual(textBox.x);
      expect(carrier.y).toBeLessThanOrEqual(textBox.y);
      expect(carrier.x + carrier.w).toBeGreaterThanOrEqual(textBox.x + textBox.w);
      expect(carrier.y + carrier.h).toBeGreaterThanOrEqual(textBox.y + textBox.h);
      // Dimensions reflect ~120px circular bubble
      expect(carrier.w).toBeGreaterThan(80);
      expect(carrier.h).toBeGreaterThan(80);
    }
  });

  it('optionally retains existing masks without changing the carrier result', () => {
    const image: ImagePatchData = { width: 160, height: 160, data: new Uint8ClampedArray(160 * 160 * 4).fill(40) };
    for (let y = 30; y < 130; y++) for (let x = 30; x < 130; x++) {
      const pixel = (y * 160 + x) * 4;
      image.data.fill(255, pixel, pixel + 4);
    }
    const text = { x: 60, y: 60, w: 30, h: 40 };
    const plain = HeuristicBubbleExtractor.extractCarrierBox(image, text);
    let evidence: import('./HeuristicBubbleExtractor').BubbleShapeEvidence | undefined;
    const retained = HeuristicBubbleExtractor.extractCarrierBox(image, text, { onShapeEvidence: (shape) => { evidence = shape; } });
    expect(retained).toEqual(plain);
    expect(evidence?.interior.length).toBe(evidence!.width * evidence!.height);
    expect(evidence?.eroded.some(Boolean)).toBe(true);
  });

  it('severs narrow pointing tail from main bubble chamber', () => {
    const W = 300;
    const H = 350;
    const data = new Uint8ClampedArray(W * H * 4).fill(40);

    // Oval body: center (150, 120), rx=60, ry=50
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const inOval = ((x - 150) / 60) ** 2 + ((y - 120) / 50) ** 2 <= 1.0;
        // Narrow tail pointing down from (150, 170) to (180, 240), width <= 10px
        const inTail = y >= 160 && y <= 230 && Math.abs(x - (150 + (y - 160) * 0.4)) <= 5;
        if (inOval || inTail) {
          const idx = (y * W + x) * 4;
          data[idx] = 255;
          data[idx + 1] = 255;
          data[idx + 2] = 255;
          data[idx + 3] = 255;
        }
      }
    }

    const image: ImagePatchData = { width: W, height: H, data };
    const textBox: BoxRect = { x: 135, y: 100, w: 30, h: 40 };

    const carrier = HeuristicBubbleExtractor.extractCarrierBox(image, textBox);
    expect(carrier).not.toBeNull();
    if (carrier) {
      // Carrier height should sever the tail below y=200
      expect(carrier.y + carrier.h).toBeLessThan(220);
    }
  });

  it('returns null when text is in uncontained open white space (leak guard)', () => {
    const W = 300;
    const H = 300;
    // Entire image is pure white (open paper margin, no enclosed borders)
    const data = new Uint8ClampedArray(W * H * 4).fill(255);
    const image: ImagePatchData = { width: W, height: H, data };
    const textBox: BoxRect = { x: 100, y: 100, w: 50, h: 50 };

    const carrier = HeuristicBubbleExtractor.extractCarrierBox(image, textBox);
    // Leak guard detects boundary touch and rejects
    expect(carrier).toBeNull();
  });

  it('returns null from sampleBackgroundLuminance when no ring sample lands inside the patch', () => {
    const W = 100;
    const H = 100;
    const data = new Uint8ClampedArray(W * H * 4).fill(170);
    const lum = HeuristicBubbleExtractor.sampleBackgroundLuminance(
      data, W, H, 4, { x: 40, y: 40, w: 20, h: 20 }, 0, 0, 10, 10
    );
    expect(lum).toBeNull();
  });

  it('detects a translucent grey bubble via adaptive luminance (legacy 200 threshold fails)', () => {
    const W = 120;
    const H = 120;
    // Translucent bubble interior over dark artwork renders as grey (~170), not white.
    // Keep the circle fully on-page; a cropped circle is not evidence of enclosure.
    const data = new Uint8ClampedArray(W * H * 4).fill(170);
    // Dark bubble border disc (radius 45) so the chamber is enclosed
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const dist = (x - 60) ** 2 + (y - 60) ** 2;
        if (dist > 45 ** 2) {
          const idx = (y * W + x) * 4;
          data[idx] = 40;
          data[idx + 1] = 40;
          data[idx + 2] = 40;
        }
      }
    }
    const image: ImagePatchData = { width: W, height: H, data };
    const textBox: BoxRect = { x: 50, y: 50, w: 20, h: 20 };

    // Adaptive: background 170 -> threshold max(130, 170-35) = 135 -> grey interior detected
    const adaptive = HeuristicBubbleExtractor.extractCarrierBox(image, textBox);
    expect(adaptive).not.toBeNull();
    if (adaptive) {
      expect(adaptive.x).toBeLessThanOrEqual(textBox.x);
      expect(adaptive.y).toBeLessThanOrEqual(textBox.y);
      expect(adaptive.x + adaptive.w).toBeGreaterThanOrEqual(textBox.x + textBox.w);
      expect(adaptive.y + adaptive.h).toBeGreaterThanOrEqual(textBox.y + textBox.h);
      // Chamber reflects the real bubble body, not just the text rect
      expect(adaptive.w).toBeGreaterThan(40);
      expect(adaptive.h).toBeGreaterThan(40);
    }

    // Legacy hardcoded 200: grey 170 < 200 -> only the text rect is interior -> erosion wipes it
    const legacy = HeuristicBubbleExtractor.extractCarrierBox(image, textBox, { luminanceThreshold: 200 });
    expect(legacy).toBeNull();
  });

  it('rejects dark artwork under adaptive luminance (threshold floor + erosion guard)', () => {
    const W = 120;
    const H = 120;
    // Dark artwork with no bubble: bgLum 30 -> threshold floors at 130 -> only text rect is interior
    const data = new Uint8ClampedArray(W * H * 4).fill(30);
    const image: ImagePatchData = { width: W, height: H, data };
    const textBox: BoxRect = { x: 50, y: 50, w: 20, h: 20 };

    expect(HeuristicBubbleExtractor.extractCarrierBox(image, textBox)).toBeNull();
  });

  it('detects interior polarity using 16-bin luminance histogram', () => {
    const W = 40;
    const H = 40;
    // Dark bubble with white glyph strokes
    const darkData = new Uint8ClampedArray(W * H * 4).fill(25);
    // 20% white text glyphs
    for (let i = 0; i < (W * H * 0.2); i++) {
      darkData[i * 4] = 255;
      darkData[i * 4 + 1] = 255;
      darkData[i * 4 + 2] = 255;
    }
    const darkBin = HeuristicBubbleExtractor.sampleInteriorPolarity(
      darkData, W, H, 4, { x: 0, y: 0, w: W, h: H }
    );
    expect(darkBin).toBeLessThanOrEqual(5);

    // Bright bubble with dark glyph strokes
    const lightData = new Uint8ClampedArray(W * H * 4).fill(245);
    for (let i = 0; i < (W * H * 0.2); i++) {
      lightData[i * 4] = 10;
      lightData[i * 4 + 1] = 10;
      lightData[i * 4 + 2] = 10;
    }
    const lightBin = HeuristicBubbleExtractor.sampleInteriorPolarity(
      lightData, W, H, 4, { x: 0, y: 0, w: W, h: H }
    );
    expect(lightBin).toBeGreaterThanOrEqual(10);
  });

  it('extracts enclosed dark bubble chamber with white text on light background (dual-polarity)', () => {
    const W = 300;
    const H = 300;
    // Light page background (gray 240)
    const data = new Uint8ClampedArray(W * H * 4).fill(240);
    // Draw dark bubble (center 150, 150, radius 60, dark gray 25)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if ((x - 150) ** 2 + (y - 150) ** 2 <= 60 ** 2) {
          const idx = (y * W + x) * 4;
          data[idx] = 25;
          data[idx + 1] = 25;
          data[idx + 2] = 25;
          data[idx + 3] = 255;
        }
      }
    }

    // Inside text box, draw white glyph strokes (~20% of text box area)
    const textBox: BoxRect = { x: 135, y: 130, w: 30, h: 40 };
    for (let y = textBox.y + 5; y < textBox.y + textBox.h - 5; y += 4) {
      for (let x = textBox.x + 5; x < textBox.x + textBox.w - 5; x++) {
        const idx = (y * W + x) * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
      }
    }

    const image: ImagePatchData = { width: W, height: H, data };
    let evidence: import('./HeuristicBubbleExtractor').BubbleShapeEvidence | undefined;
    const carrier = HeuristicBubbleExtractor.extractCarrierBox(image, textBox, {
      onShapeEvidence: (shape) => { evidence = shape; },
    });

    expect(carrier).not.toBeNull();
    if (carrier) {
      expect(carrier.x).toBeLessThanOrEqual(textBox.x);
      expect(carrier.y).toBeLessThanOrEqual(textBox.y);
      expect(carrier.x + carrier.w).toBeGreaterThanOrEqual(textBox.x + textBox.w);
      expect(carrier.y + carrier.h).toBeGreaterThanOrEqual(textBox.y + textBox.h);
      expect(carrier.w).toBeGreaterThan(80);
      expect(carrier.h).toBeGreaterThan(80);
    }
    expect(evidence?.observedInterior.some((val) => val === 1)).toBe(true);
  });

  it('rejects open artwork or uniform clothing texture via leakGuard (null carrier)', () => {
    const W = 300;
    const H = 300;
    // Uniform clothing or solid dark area (dark gray 30 across entire canvas)
    const data = new Uint8ClampedArray(W * H * 4).fill(30);
    const image: ImagePatchData = { width: W, height: H, data };
    const textBox: BoxRect = { x: 100, y: 100, w: 40, h: 40 };

    // Since the dark color fills the entire local patch (>= 96%), leakGuard rejects it
    const carrier = HeuristicBubbleExtractor.extractCarrierBox(image, textBox);
    expect(carrier).toBeNull();
  });

  it('does not connect distant text boxes separated by non-paper artwork', () => {
    const W = 400;
    const H = 300;
    // Dark background (gray 40)
    const data = new Uint8ClampedArray(W * H * 4).fill(40);
    // Draw bubble 1 on left (center 100, 150, radius 40)
    // Draw bubble 2 on right (center 300, 150, radius 40)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const inB1 = (x - 100) ** 2 + (y - 150) ** 2 <= 40 ** 2;
        const inB2 = (x - 300) ** 2 + (y - 150) ** 2 <= 40 ** 2;
        if (inB1 || inB2) {
          const idx = (y * W + x) * 4;
          data[idx] = 255;
          data[idx + 1] = 255;
          data[idx + 2] = 255;
          data[idx + 3] = 255;
        }
      }
    }
    const image: ImagePatchData = { width: W, height: H, data };
    const boxLeft: BoxRect = { x: 90, y: 140, w: 20, h: 20 };
    const boxRight: BoxRect = { x: 290, y: 140, w: 20, h: 20 };

    let leftEvidence: import('./HeuristicBubbleExtractor').BubbleShapeEvidence | undefined;
    const carrierLeft = HeuristicBubbleExtractor.extractCarrierBox(image, boxLeft, {
      allTextBoxes: [boxLeft, boxRight],
      onShapeEvidence: (s) => { leftEvidence = s; }
    });

    expect(carrierLeft).not.toBeNull();
    // Carrier of boxLeft must NOT contain boxRight: the two chambers stay separate
    // because no observed paper path connects them across the dark artwork.
    expect(carrierLeft!.x + carrierLeft!.w).toBeLessThan(boxRight.x);
    expect(leftEvidence).toBeDefined();
  });

  it.each([
    ['text box narrower than 10px', { width: 100, height: 100, data: new Uint8ClampedArray(100 * 100 * 4).fill(255) }, { x: 10, y: 10, w: 9, h: 20 }],
    ['text box shorter than 10px', { width: 100, height: 100, data: new Uint8ClampedArray(100 * 100 * 4).fill(255) }, { x: 10, y: 10, w: 20, h: 9 }],
    ['image narrower than 20px', { width: 19, height: 100, data: new Uint8ClampedArray(19 * 100 * 4).fill(255) }, { x: 0, y: 0, w: 10, h: 10 }],
    ['image shorter than 20px', { width: 100, height: 19, data: new Uint8ClampedArray(100 * 19 * 4).fill(255) }, { x: 0, y: 0, w: 10, h: 10 }],
  ])('returns null for %s', (_label, image, textBox) => {
    expect(HeuristicBubbleExtractor.extractCarrierBox(image as ImagePatchData, textBox as BoxRect)).toBeNull();
  });

  it('extracts a carrier from 3-channel RGB pixel data', () => {
    const W = 120;
    const H = 120;
    const data = new Uint8Array(W * H * 3).fill(40);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if ((x - 60) ** 2 + (y - 60) ** 2 <= 45 ** 2) {
          const idx = (y * W + x) * 3;
          data[idx] = 255;
          data[idx + 1] = 255;
          data[idx + 2] = 255;
        }
      }
    }

    const carrier = HeuristicBubbleExtractor.extractCarrierBox(
      { width: W, height: H, data },
      { x: 50, y: 50, w: 20, h: 20 }
    );

    expect(carrier).not.toBeNull();
    expect(carrier!.w).toBeGreaterThan(40);
    expect(carrier!.h).toBeGreaterThan(40);
  });

  it('downscales shape evidence to maxPatchDimension while keeping the native carrier', () => {
    const W = 300;
    const H = 300;
    const data = new Uint8ClampedArray(W * H * 4).fill(50);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if ((x - 150) ** 2 + (y - 150) ** 2 <= 60 ** 2) {
          const idx = (y * W + x) * 4;
          data.fill(255, idx, idx + 4);
        }
      }
    }
    let evidence: import('./HeuristicBubbleExtractor').BubbleShapeEvidence | undefined;

    const carrier = HeuristicBubbleExtractor.extractCarrierBox(
      { width: W, height: H, data },
      { x: 135, y: 130, w: 30, h: 40 },
      { maxPatchDimension: 40, onShapeEvidence: (shape) => { evidence = shape; } }
    );

    expect(carrier).not.toBeNull();
    expect(evidence).toBeDefined();
    expect(evidence!.width).toBeLessThanOrEqual(40);
    expect(evidence!.height).toBeLessThanOrEqual(40);
    expect(evidence!.scale).toBeLessThan(1);
  });

  it('reports accepted and rejected search diagnostics through onDiagnostics', () => {
    const W = 300;
    const H = 300;
    const bubbleData = new Uint8ClampedArray(W * H * 4).fill(50);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if ((x - 150) ** 2 + (y - 150) ** 2 <= 60 ** 2) {
          const idx = (y * W + x) * 4;
          bubbleData.fill(255, idx, idx + 4);
        }
      }
    }
    const accepted: Array<{ status: string; reason?: string; passes: number }> = [];
    HeuristicBubbleExtractor.extractCarrierBox(
      { width: W, height: H, data: bubbleData },
      { x: 135, y: 130, w: 30, h: 40 },
      { onDiagnostics: (d) => accepted.push(d) }
    );
    expect(accepted).toHaveLength(1);
    expect(accepted[0].status).toBe('accepted');
    expect(accepted[0].reason).toBeUndefined();
    expect(accepted[0].passes).toBeGreaterThanOrEqual(1);

    const rejected: Array<{ status: string; reason?: string; passes: number }> = [];
    HeuristicBubbleExtractor.extractCarrierBox(
      { width: W, height: H, data: new Uint8ClampedArray(W * H * 4).fill(255) },
      { x: 100, y: 100, w: 50, h: 50 },
      { onDiagnostics: (d) => rejected.push(d) }
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0].status).toBe('rejected');
    expect(rejected[0].reason).toBeTruthy();
  });

  it('rejects with pixel-budget when maxSearchPixels is smaller than the initial crop', () => {
    const W = 300;
    const H = 300;
    const diagnostics: Array<{ status: string; reason?: string; passes: number }> = [];
    const carrier = HeuristicBubbleExtractor.extractCarrierBox(
      { width: W, height: H, data: new Uint8ClampedArray(W * H * 4).fill(255) },
      { x: 135, y: 130, w: 30, h: 40 },
      { maxSearchPixels: 1000, onDiagnostics: (d) => diagnostics.push(d) }
    );
    expect(carrier).toBeNull();
    expect(diagnostics).toEqual([{ status: 'rejected', reason: 'pixel-budget', passes: 1 }]);
  });

  it('returns null from severTailOnBinaryMask for non-positive radius or an eroded-away mask', () => {
    const full = new Uint8Array(20 * 20).fill(1);
    expect(HeuristicBubbleExtractor.severTailOnBinaryMask(full, 20, 20, 10, 10, 0, 20, 20, 0, 0, 1, 1)).toBeNull();
    expect(HeuristicBubbleExtractor.severTailOnBinaryMask(new Uint8Array(20 * 20), 20, 20, 10, 10, 2, 20, 20, 0, 0, 1, 1)).toBeNull();
  });

  it('rejects a carrier covering at least 96% of the patch when leakGuard is enabled', () => {
    const W = 100;
    const H = 100;
    const maskOfWidth = (w: number) => {
      const mask = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < w; x++) mask[y * W + x] = 1;
      return mask;
    };
    expect(HeuristicBubbleExtractor.severTailOnBinaryMask(maskOfWidth(96), W, H, 48, 50, 2, W, H, 0, 0, 1, 1, true)).toBeNull();
    expect(HeuristicBubbleExtractor.severTailOnBinaryMask(maskOfWidth(95), W, H, 48, 50, 2, W, H, 0, 0, 1, 1, true)).not.toBeNull();
    expect(HeuristicBubbleExtractor.severTailOnBinaryMask(maskOfWidth(96), W, H, 48, 50, 2, W, H, 0, 0, 1, 1, false)).not.toBeNull();
  });

  it('returns bin 0 from sampleInteriorPolarity for an empty text box', () => {
    expect(HeuristicBubbleExtractor.sampleInteriorPolarity(
      new Uint8ClampedArray(0), 0, 0, 4, { x: 0, y: 0, w: 0, h: 0 }
    )).toBe(0);
  });

  it('preserves bubble stroke boundary and does not leak outside when text touches border stroke', () => {
    const W = 250;
    const H = 250;
    // Dark artwork background (gray 40)
    const data = new Uint8ClampedArray(W * H * 4).fill(40);
    // White bubble from x=50..150, y=50..150
    // Black border stroke (0) around x=150 (stroke width 4px: x=148..152)
    // White background outside border at x > 152
    for (let y = 50; y <= 150; y++) {
      for (let x = 50; x < 220; x++) {
        const isBorder = x >= 148 && x <= 152;
        const idx = (y * W + x) * 4;
        if (isBorder) {
          data[idx] = 0; data[idx + 1] = 0; data[idx + 2] = 0; data[idx + 3] = 255;
        } else {
          data[idx] = 255; data[idx + 1] = 255; data[idx + 2] = 255; data[idx + 3] = 255;
        }
      }
    }
    const image: ImagePatchData = { width: W, height: H, data };
    // Text box touches the black stroke border at x=148
    const textBox: BoxRect = { x: 80, y: 80, w: 68, h: 40 };

    const carrier = HeuristicBubbleExtractor.extractCarrierBox(image, textBox);
    expect(carrier).not.toBeNull();
    // Carrier must be contained within the bubble and NOT leak across the border to x > 155
    expect(carrier!.x + carrier!.w).toBeLessThanOrEqual(155);
  });
});
