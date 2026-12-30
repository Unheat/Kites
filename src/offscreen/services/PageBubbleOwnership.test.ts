import { describe, expect, it, vi } from 'vitest';
import { createPageBubbleOwnership, FREE_TEXT_BUCKET, resolveLineBuckets } from './PageBubbleOwnership';
import type { BubbleGeometry } from '../engines/bubble/BaseBubbleEngine';
import type { PreparedPageLine } from '../engines/ocr/BaseOcrEngine';
import type { BoxRect } from '../utils/bubbleExpansion';

const box = (x: number, y: number, w = 100, h = 100): BoxRect => ({ x, y, w, h });

/** @param x - Left edge. @param y - Top edge. @returns A prepared OCR line with a matching box. */
const line = (x: number, y: number): PreparedPageLine => ({
  box: box(x, y),
  polygon: [{ x, y }, { x: x + 100, y }, { x: x + 100, y: y + 100 }, { x, y: y + 100 }],
  text: 'text',
  score: 0.9,
  fontSize: 20,
  direction: 'h',
});

/** @param proposals - Per-line proposal boxes. @param carriers - Per-line carrier boxes. */
const geometry = (proposals: (BoxRect | null)[], carriers: (BoxRect | null)[]): BubbleGeometry => ({
  pageWidth: 1000,
  proposals,
  carriers,
  shapes: proposals.map(() => undefined),
});

describe('resolveLineBuckets', () => {
  it('assigns one bucket per shared proposal object', () => {
    const shared = box(0, 0);
    const other = box(500, 500);
    const { buckets, balloons } = resolveLineBuckets(geometry([shared, shared, other], [shared, shared, other]));
    expect(buckets).toEqual([0, 0, 1]);
    expect(balloons).toHaveLength(2);
  });

  it('falls back to the carrier for heuristic single-line chambers without a proposal', () => {
    // The heuristic tier only assigns a proposal when two or more lines share a chamber, so a
    // balloon holding one line has a carrier and no proposal.
    const carrier = box(200, 200, 95, 415);
    const { buckets, balloons } = resolveLineBuckets(geometry([null, null], [carrier, box(700, 40, 60, 60)]));
    expect(buckets[0]).toBe(0);
    expect(buckets[1]).toBe(1);
    expect(balloons[0]).toEqual(carrier);
  });

  it('treats overlapping carriers as one balloon', () => {
    const a = box(200, 200, 95, 415);
    const b = box(202, 205, 93, 410);
    const { buckets } = resolveLineBuckets(geometry([null, null], [a, b]));
    expect(buckets).toEqual([0, 0]);
  });

  it('treats a chamber that closes around part of the same balloon as the same balloon', () => {
    // Two columns of one bubble can each close their own chamber, so IoU stays low even though one
    // centre sits inside the other. They must share an identity or the sentence is split in two.
    const wide = box(100, 100, 260, 400);
    const part = box(120, 150, 90, 300);
    const { buckets, balloons } = resolveLineBuckets(geometry([null, null], [wide, part]));
    expect(buckets).toEqual([0, 0]);
    expect(balloons).toHaveLength(1);
  });

  it('keeps distinct overlapping balloon proposals as separate identities', () => {
    // Two YOLO proposals can overlap on a page. One proposal's centre sitting inside the other's
    // box does not make them one balloon: centre containment is the heuristic-tier chamber rule,
    // where a shared proposal is absent.
    const wide = box(100, 100, 260, 400);
    const part = box(120, 150, 90, 300);
    const { buckets, balloons } = resolveLineBuckets(geometry([wide, part], [wide, part]));
    expect(buckets).toEqual([0, 1]);
    expect(balloons).toEqual([wide, part]);
  });

  it('puts lines with no balloon evidence in the free-text bucket', () => {
    const { buckets } = resolveLineBuckets(geometry([null, null], [null, null]));
    expect(buckets).toEqual([FREE_TEXT_BUCKET, FREE_TEXT_BUCKET]);
  });

  it('reports nothing for a page whose tier produced no geometry', () => {
    expect(resolveLineBuckets(undefined)).toEqual({ buckets: [], balloons: [] });
  });

  it('reports nothing for empty geometry arrays', () => {
    expect(resolveLineBuckets(geometry([], []))).toEqual({ buckets: [], balloons: [] });
  });

  it('merges a proposal anchor with a carrier anchor that sits inside it', () => {
    const proposal = box(100, 100, 200, 200);
    const carrier = box(150, 150, 100, 100);
    const { buckets, balloons } = resolveLineBuckets(geometry([proposal, null], [proposal, carrier]));

    expect(buckets).toEqual([0, 0]);
    expect(balloons).toEqual([proposal]);
  });
});

describe('createPageBubbleOwnership', () => {
  it('runs the tier once, partitions lines, and projects region geometry', async () => {
    const image = { width: 1000, height: 1000, data: new Uint8ClampedArray(4) };
    const imageSupplier = vi.fn(() => image);
    const shared = box(100, 100, 200, 200);
    const other = box(600, 600, 150, 150);
    const geometry: BubbleGeometry = {
      pageWidth: 1000,
      proposals: [shared, shared, other],
      carriers: [shared, shared, other],
      shapes: [undefined, undefined, undefined],
    };
    const acquireGeometry = vi.fn().mockResolvedValue(geometry);
    const release = vi.fn();
    const ownership = createPageBubbleOwnership({
      acquireEngine: vi.fn().mockResolvedValue({ engine: { acquireGeometry } as any, release }),
      canvas: {} as any,
      image: imageSupplier,
      pageWidth: 1000,
      pageHeight: 1000,
      bubbleMode: 'heuristic',
      popupState: undefined,
    });

    const buckets = await ownership.partition([line(100, 100), line(120, 120), line(600, 600)]);

    expect(buckets).toEqual([0, 0, 1]);
    expect(ownership.balloonCount).toBe(2);
    expect(acquireGeometry).toHaveBeenCalledWith(
      expect.anything(),
      image,
      [box(100, 100), box(120, 120), box(600, 600)],
      { preferGpu: false }
    );
    expect(imageSupplier).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);

    const regionGeometry = ownership.geometryForRegions([[0, 1], [2]]);
    expect(regionGeometry?.proposals).toEqual([shared, other]);
    expect(regionGeometry?.carriers).toEqual([shared, other]);
    expect(regionGeometry?.pageWidth).toBe(1000);
  });

  it('returns free-text buckets when the tier has no engine', async () => {
    const release = vi.fn();
    const onUnavailable = vi.fn();
    const ownership = createPageBubbleOwnership({
      acquireEngine: vi.fn().mockResolvedValue({ engine: null, release }),
      canvas: {} as any,
      image: { width: 10, height: 10, data: new Uint8ClampedArray(4) },
      pageWidth: 1000,
      pageHeight: 1000,
      bubbleMode: 'off',
      popupState: undefined,
      onUnavailable,
    });

    const buckets = await ownership.partition([line(0, 0), line(200, 200)]);

    expect(buckets).toEqual([FREE_TEXT_BUCKET, FREE_TEXT_BUCKET]);
    expect(ownership.balloonCount).toBe(0);
    expect(ownership.geometryForRegions([[0], [1]])).toBeUndefined();
    expect(release).toHaveBeenCalledTimes(1);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it.each([
    { mode: 'neural' as const, unavailableCalls: 1 },
    { mode: 'heuristic' as const, unavailableCalls: 0 },
  ])('degrades to free-text buckets when acquiring the $mode engine throws', async ({ mode, unavailableCalls }) => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onUnavailable = vi.fn();
    const ownership = createPageBubbleOwnership({
      acquireEngine: vi.fn().mockRejectedValue(new Error('engine unavailable')),
      canvas: {} as any,
      image: { width: 10, height: 10, data: new Uint8ClampedArray(4) },
      pageWidth: 1000,
      pageHeight: 1000,
      bubbleMode: mode,
      popupState: undefined,
      onUnavailable,
    });

    const buckets = await ownership.partition([line(0, 0)]);

    expect(buckets).toEqual([FREE_TEXT_BUCKET]);
    expect(onUnavailable).toHaveBeenCalledTimes(unavailableCalls);
    warnSpy.mockRestore();
  });

  it('releases the engine and degrades to free-text buckets when detection throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const release = vi.fn();
    const ownership = createPageBubbleOwnership({
      acquireEngine: vi.fn().mockResolvedValue({
        engine: { acquireGeometry: vi.fn().mockRejectedValue(new Error('detect failed')) } as any,
        release,
      }),
      canvas: {} as any,
      image: { width: 10, height: 10, data: new Uint8ClampedArray(4) },
      pageWidth: 1000,
      pageHeight: 1000,
      bubbleMode: 'heuristic',
      popupState: undefined,
    });

    const buckets = await ownership.partition([line(0, 0)]);

    expect(buckets).toEqual([FREE_TEXT_BUCKET]);
    expect(release).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it('resolves the image supplier lazily and only once per page', async () => {
    const image = { width: 10, height: 10, data: new Uint8ClampedArray(4) };
    const imageSupplier = vi.fn(() => image);
    const geometry: BubbleGeometry = {
      pageWidth: 1000,
      proposals: [box(0, 0)],
      carriers: [box(0, 0)],
      shapes: [undefined],
    };
    const acquireGeometry = vi.fn().mockResolvedValue(geometry);
    const ownership = createPageBubbleOwnership({
      acquireEngine: vi.fn().mockResolvedValue({ engine: { acquireGeometry } as any, release: vi.fn() }),
      canvas: {} as any,
      image: imageSupplier,
      pageWidth: 1000,
      pageHeight: 1000,
      bubbleMode: 'heuristic',
      popupState: undefined,
    });

    expect(imageSupplier).not.toHaveBeenCalled();
    await ownership.partition([line(0, 0)]);
    await ownership.partition([line(0, 0)]);

    expect(imageSupplier).toHaveBeenCalledTimes(1);
  });

  it('returns free-text buckets without resolving the image when no canvas is supplied', async () => {
    const imageSupplier = vi.fn();
    const acquireGeometry = vi.fn();
    const release = vi.fn();
    const ownership = createPageBubbleOwnership({
      acquireEngine: vi.fn().mockResolvedValue({ engine: { acquireGeometry } as any, release }),
      canvas: null,
      image: imageSupplier,
      pageWidth: 1000,
      pageHeight: 1000,
      bubbleMode: 'heuristic',
      popupState: undefined,
    });

    const buckets = await ownership.partition([line(0, 0)]);

    expect(buckets).toEqual([FREE_TEXT_BUCKET]);
    expect(imageSupplier).not.toHaveBeenCalled();
    expect(acquireGeometry).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });
});
