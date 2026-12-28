import { describe, expect, it } from 'vitest';
import type { ImagePatchData } from './HeuristicBubbleExtractor';
import { discoverHeuristicRegion, initialSearchBounds } from './heuristicRegionSearch';
import { fillEnclosedInk, paperCoverage, samplePaperPatch, selectPaperComponent } from './heuristicPaperComponents';

/** @param width Page width. @param height Page height. @param background Gray tone. @returns Native RGBA fixture. */
function image(width: number, height: number, background: number): ImagePatchData {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(background) };
}
/** @param target Fixture. @param x Left. @param y Top. @param w Width. @param h Height. @param value Gray tone. @returns Nothing. */
function rect(target: ImagePatchData, x: number, y: number, w: number, h: number, value: number): void {
  for (let py = y; py < y + h; py++) for (let px = x; px < x + w; px++) {
    target.data.fill(value, (py * target.width + px) * 4, (py * target.width + px) * 4 + 4);
  }
}

describe('heuristic paper discovery topology', () => {
  it('expands an incomplete local ROI to discover an entire long shared balloon', () => {
    const source = image(350, 600, 30);
    rect(source, 80, 50, 150, 480, 245);
    const text = { x: 120, y: 90, w: 50, h: 50 };
    const result = discoverHeuristicRegion(source, text, { threshold: 200, dark: false });
    expect(result.status).toBe('accepted');
    if (result.status !== 'accepted') return;
    expect(result.passes).toBeGreaterThan(1);
    expect(result.component.bounds).toEqual({ x: 80, y: 50, w: 150, h: 480 });
  });

  it('rejects open gray artwork that escapes horizontally but has a panel line below', () => {
    const source = image(500, 500, 160);
    rect(source, 0, 320, 500, 4, 0);
    const result = discoverHeuristicRegion(source, { x: 180, y: 140, w: 90, h: 40 }, { threshold: 130, dark: false });
    expect(result.status).toBe('rejected');
  });

  it('does not accept computational budget exhaustion as bubble closure', () => {
    const source = image(800, 800, 255);
    const result = discoverHeuristicRegion(source, { x: 300, y: 300, w: 40, h: 40 }, { threshold: 200, dark: false, maxPixels: 30_000 });
    expect(result).toMatchObject({ status: 'rejected', reason: 'pixel-budget' });
  });

  it('fills an enclosed glyph island without replacing a border touched by OCR bounds', () => {
    const source = image(240, 200, 255);
    rect(source, 20, 20, 120, 140, 0);
    rect(source, 24, 24, 112, 132, 245);
    rect(source, 50, 70, 12, 25, 0);
    const result = discoverHeuristicRegion(source, { x: 40, y: 60, w: 103, h: 45 }, { threshold: 200, dark: false });
    expect(result.status).toBe('accepted');
    if (result.status !== 'accepted') return;
    expect(result.component.bounds.x + result.component.bounds.w).toBe(136);
    const glyph = (80 - result.patch.bounds.y) * result.patch.bounds.w + 55 - result.patch.bounds.x;
    expect(result.component.mask[glyph]).toBe(0);
    expect(result.filled[glyph]).toBe(1);
  });

  it('does not whiten glyphs attached to the outer outline', () => {
    const source = image(160, 160, 255);
    rect(source, 20, 20, 120, 120, 0);
    rect(source, 24, 24, 112, 112, 245);
    rect(source, 100, 65, 36, 12, 0);
    const patch = samplePaperPatch(source, { x: 0, y: 0, w: 160, h: 160 }, 200, false);
    const component = selectPaperComponent(patch, { x: 70, y: 50, w: 60, h: 40 })!;
    const filled = fillEnclosedInk(component.mask, 160);
    expect(filled[70 * 160 + 120]).toBe(0);
  });

  it('preserves dark balloons and light glyph holes without a light-only ink rule', () => {
    const source = image(250, 250, 245);
    rect(source, 50, 50, 150, 150, 20);
    rect(source, 100, 100, 10, 30, 255);
    const result = discoverHeuristicRegion(source, { x: 85, y: 85, w: 50, h: 60 }, { threshold: 60, dark: true });
    expect(result.status).toBe('accepted');
  });

  it('clamps initialSearchBounds at page edges and for text larger than the page', () => {
    expect(initialSearchBounds(image(200, 100, 0), { x: 5, y: 5, w: 40, h: 20 })).toEqual({ x: 0, y: 0, w: 95, h: 75 });
    expect(initialSearchBounds(image(100, 80, 0), { x: -20, y: -10, w: 200, h: 150 })).toEqual({ x: 0, y: 0, w: 100, h: 80 });
  });

  it('rejects with pass-budget when the paper frontier never closes within ten passes', () => {
    const source = image(7000, 200, 255);
    const result = discoverHeuristicRegion(source, { x: 50, y: 50, w: 10, h: 10 }, { threshold: 200, dark: false });
    expect(result).toEqual({ status: 'rejected', reason: 'pass-budget', passes: 10 });
  });

  it('rejects with no-observed-paper when no pixel matches the paper threshold', () => {
    const source = image(200, 200, 30);
    const result = discoverHeuristicRegion(source, { x: 80, y: 80, w: 40, h: 40 }, { threshold: 200, dark: false });
    expect(result).toEqual({ status: 'rejected', reason: 'no-observed-paper', passes: 1 });
  });

  it('rejects with unstable-paper when a small threshold shift changes the cavity', () => {
    const source = image(300, 300, 200);
    rect(source, 100, 100, 100, 100, 255);
    const result = discoverHeuristicRegion(source, { x: 130, y: 130, w: 40, h: 40 }, { threshold: 220, dark: false });
    expect(result).toEqual({ status: 'rejected', reason: 'unstable-paper', passes: 1 });
  });

  it('samplePaperPatch supports dark polarity with an inclusive threshold', () => {
    const source = image(100, 100, 240);
    rect(source, 20, 20, 60, 60, 20);
    const patch = samplePaperPatch(source, { x: 0, y: 0, w: 100, h: 100 }, 60, true);
    expect(patch.mask[50 * 100 + 50]).toBe(1);
    expect(patch.mask[5 * 100 + 5]).toBe(0);

    const boundary = image(10, 10, 60);
    expect(samplePaperPatch(boundary, { x: 0, y: 0, w: 10, h: 10 }, 60, true).mask[0]).toBe(1);
    const above = image(10, 10, 61);
    expect(samplePaperPatch(above, { x: 0, y: 0, w: 10, h: 10 }, 60, true).mask[0]).toBe(0);
  });

  it('samplePaperPatch reads 3-channel RGB data', () => {
    const data = new Uint8Array(10 * 10 * 3).fill(200);
    data.fill(250, (5 * 10 + 5) * 3, (5 * 10 + 5) * 3 + 3);
    const patch = samplePaperPatch({ width: 10, height: 10, data }, { x: 0, y: 0, w: 10, h: 10 }, 220, false);
    expect(patch.mask[5 * 10 + 5]).toBe(1);
    expect(patch.mask[0]).toBe(0);
  });

  it('selectPaperComponent returns null when paper exists only outside the text box', () => {
    const mask = new Uint8Array(100 * 100);
    for (let y = 0; y < 100; y++) for (let x = 0; x < 10; x++) mask[y * 100 + x] = 1;
    const patch = { bounds: { x: 0, y: 0, w: 100, h: 100 }, mask };
    expect(selectPaperComponent(patch, { x: 50, y: 50, w: 10, h: 10 })).toBeNull();
  });

  it('fillEnclosedInk fills an observed island only when its area is within maxCounterArea', () => {
    const component = new Uint8Array(25).fill(1);
    component[2 * 5 + 2] = 0;
    const observed = new Uint8Array(25).fill(1);
    expect(fillEnclosedInk(component, 5, observed, 0)[2 * 5 + 2]).toBe(0);
    expect(fillEnclosedInk(component, 5, observed, 1)[2 * 5 + 2]).toBe(1);

    const large = new Uint8Array(100).fill(1);
    for (let y = 3; y <= 5; y++) for (let x = 3; x <= 5; x++) large[y * 10 + x] = 0;
    const observedLarge = new Uint8Array(100).fill(1);
    expect(fillEnclosedInk(large, 10, observedLarge, 4)[4 * 10 + 4]).toBe(0);
    expect(fillEnclosedInk(large, 10, observedLarge, 9)[4 * 10 + 4]).toBe(1);
  });

  it('paperCoverage clamps the text box to bounds and returns 0 for an empty box', () => {
    const mask = new Uint8Array(100).fill(1);
    const bounds = { x: 0, y: 0, w: 10, h: 10 };
    expect(paperCoverage(mask, bounds, { x: 5, y: 5, w: 10, h: 10 })).toBe(0.25);
    expect(paperCoverage(mask, bounds, { x: 5, y: 5, w: 0, h: 0 })).toBe(0);
    expect(paperCoverage(mask, bounds, { x: 20, y: 20, w: 5, h: 5 })).toBe(0);
  });

  it('rejects smooth threshold contours unsupported by a drawn edge', () => {
    const source = image(260, 260, 0);
    for (let y = 0; y < 260; y++) for (let x = 0; x < 260; x++) {
      const value = Math.max(0, Math.round(220 - Math.hypot(x - 130, y - 130)));
      source.data.fill(value, (y * 260 + x) * 4, (y * 260 + x) * 4 + 4);
    }
    const result = discoverHeuristicRegion(source, { x: 110, y: 110, w: 40, h: 40 }, { threshold: 160, dark: false });
    expect(result).toMatchObject({ status: 'rejected', reason: 'unsupported-boundary' });
  });
});
