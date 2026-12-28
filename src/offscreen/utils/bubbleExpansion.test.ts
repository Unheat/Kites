import { describe, it, expect } from 'vitest';
import {
  bubbleCore,
  deriveCarrierBoxGeometric,
  validTailCutCarrier,
  dampedSlackExpansion,
  computeTypesetBox,
  partitionSharedContainer,
  partitionBalloonFlowCells,
  groupBoxesBySharedContainer,
  pairwiseClampBox,
  applySiblingBoundaryConstraints,
  boxIoU,
  SHARED_CHAMBER_MAX_V_GROWTH,
  SIBLING_GAP,
  type BoxRect
} from './bubbleExpansion';
import { subChamberCore, clampBoxToCore } from './geometry/sharedContainerPartition';
import {
  turn,
  distSq,
  pointSegmentDistance,
  polygonArea,
  pointInPolygon,
  ccw,
  segmentsIntersect,
  convexHull,
  distanceToPolygonBoundary,
  splitPolygon,
  validDiagonal,
  simplifyChainIndices,
  simplifyClosedIndices,
  polygonAreaFromIndices,
  decomposeLobes,
  topologicalFlowCells,
  MAX_CONTOUR_POINTS
} from './geometry/polygonMath';

describe('bubbleExpansion', () => {
  describe('bubbleCore', () => {
    it.each([
      { name: '100x100 box uses 12% inset', box: { x: 50, y: 50, w: 100, h: 100 }, expected: { left: 62, right: 138, top: 62, bottom: 138 } },
      { name: '500x500 box clamps inset to 48px', box: { x: 0, y: 0, w: 500, h: 500 }, expected: { left: 48, right: 452, top: 48, bottom: 452 } },
      { name: '30x30 box clamps inset to 8px', box: { x: 10, y: 10, w: 30, h: 30 }, expected: { left: 18, right: 32, top: 18, bottom: 32 } },
      { name: '8x8 box returns null', box: { x: 0, y: 0, w: 8, h: 8 }, expected: null },
    ])('insets by 12% clamped between 8 and 48: $name', ({ box, expected }) => {
      expect(bubbleCore(box)).toEqual(expected);
    });

    it('expands the core toward a text reference but keeps the 8px minimum inset', () => {
      const core = bubbleCore({ x: 0, y: 0, w: 100, h: 100 }, { x: 0, y: 0, w: 10, h: 10 });
      expect(core).toEqual({ left: 8, right: 88, top: 8, bottom: 88 });
    });

    it('returns null when the inset core is exactly 8px or smaller', () => {
      expect(bubbleCore({ x: 0, y: 0, w: 24, h: 24 })).toBeNull();
      expect(bubbleCore({ x: 0, y: 0, w: 25, h: 25 })).toEqual({ left: 8, right: 17, top: 8, bottom: 17 });
    });

    it('returns null for zero or negative dimensions', () => {
      expect(bubbleCore({ x: 0, y: 0, w: 0, h: 0 })).toBeNull();
      expect(bubbleCore({ x: 0, y: 0, w: -10, h: 50 })).toBeNull();
    });
  });

  describe('deriveCarrierBoxGeometric & validTailCutCarrier', () => {
    it('detects and trims downward pointing tail', () => {
      // Bubble 100x160 with text at top (top margin 20px, bottom margin 80px)
      const bubble: BoxRect = { x: 100, y: 100, w: 100, h: 160 };
      const text: BoxRect = { x: 130, y: 120, w: 40, h: 60 };
      const pageH = 1200;

      const carrier = deriveCarrierBoxGeometric(bubble, text, pageH);
      expect(carrier.h).toBeLessThan(bubble.h);
      expect(validTailCutCarrier(carrier, bubble, pageH)).toBe(true);
    });

    it('rejects carrier tail cut for edge-sliced bubbles', () => {
      // Bubble touching top edge of page (y = 5)
      const edgeBubble: BoxRect = { x: 100, y: 5, w: 100, h: 160 };
      const text: BoxRect = { x: 130, y: 25, w: 40, h: 60 };
      const pageH = 1200;

      const carrier = deriveCarrierBoxGeometric(edgeBubble, text, pageH);
      expect(validTailCutCarrier(carrier, edgeBubble, pageH)).toBe(false);
    });

    it('trims an upward pointing tail', () => {
      const bubble: BoxRect = { x: 100, y: 100, w: 100, h: 160 };
      const text: BoxRect = { x: 130, y: 200, w: 40, h: 40 };
      const carrier = deriveCarrierBoxGeometric(bubble, text, 1200);
      expect(carrier).toEqual({ x: 100, y: 180, w: 100, h: 80 });
      expect(validTailCutCarrier(carrier, bubble, 1200)).toBe(true);
    });

    it('trims a right pointing tail', () => {
      const bubble: BoxRect = { x: 100, y: 100, w: 160, h: 100 };
      const text: BoxRect = { x: 120, y: 130, w: 40, h: 40 };
      const carrier = deriveCarrierBoxGeometric(bubble, text, 1200);
      expect(carrier).toEqual({ x: 100, y: 100, w: 80, h: 100 });
    });

    it('trims a left pointing tail', () => {
      const bubble: BoxRect = { x: 100, y: 100, w: 160, h: 100 };
      const text: BoxRect = { x: 220, y: 130, w: 40, h: 40 };
      const carrier = deriveCarrierBoxGeometric(bubble, text, 1200);
      expect(carrier).toEqual({ x: 208, y: 100, w: 52, h: 100 });
    });

    it('leaves a centered text box untrimmed', () => {
      const bubble: BoxRect = { x: 100, y: 100, w: 100, h: 160 };
      const text: BoxRect = { x: 130, y: 150, w: 40, h: 60 };
      const carrier = deriveCarrierBoxGeometric(bubble, text, 1200);
      expect(carrier).toEqual(bubble);
      expect(validTailCutCarrier(carrier, bubble, 1200)).toBe(false);
    });

    it('rejects tail cuts for bottom-edge-sliced bubbles', () => {
      const bubble: BoxRect = { x: 100, y: 1040, w: 100, h: 160 };
      const text: BoxRect = { x: 130, y: 1060, w: 40, h: 60 };
      const carrier = deriveCarrierBoxGeometric(bubble, text, 1200);
      expect(carrier).toEqual(bubble);
      expect(validTailCutCarrier(carrier, bubble, 1200)).toBe(false);
      expect(validTailCutCarrier({ x: 100, y: 1040, w: 100, h: 100 }, bubble, 1200)).toBe(false);
    });

    it('leaves a bubble whose text is taller than the bubble untrimmed', () => {
      const bubble: BoxRect = { x: 100, y: 100, w: 100, h: 60 };
      const text: BoxRect = { x: 110, y: 90, w: 80, h: 80 };
      const carrier = deriveCarrierBoxGeometric(bubble, text, 1200);
      expect(carrier).toEqual(bubble);
      expect(validTailCutCarrier(carrier, bubble, 1200)).toBe(false);
    });

    it('rejects carriers narrower or shorter than 20px', () => {
      const bubble: BoxRect = { x: 100, y: 100, w: 100, h: 160 };
      expect(validTailCutCarrier({ x: 100, y: 100, w: 19, h: 100 }, bubble, 1200)).toBe(false);
      expect(validTailCutCarrier({ x: 100, y: 100, w: 100, h: 19 }, bubble, 1200)).toBe(false);
    });
  });

  describe('dampedSlackExpansion', () => {
    it('expands narrow vertical text up to 2.20x when slack is available', () => {
      // Narrow vertical text (w=20, h=80) inside wide limits (0 to 200)
      const text: BoxRect = { x: 90, y: 50, w: 20, h: 80 };
      const expanded = dampedSlackExpansion(text, 10, 190, 20, 160, true);

      // Width expanded significantly beyond original 20
      expect(expanded.w).toBeGreaterThan(text.w);
      expect(expanded.w / text.w).toBeLessThanOrEqual(2.21);
      // Centroid remains approximately centered
      expect(Math.abs((expanded.x + expanded.w / 2) - (text.x + text.w / 2))).toBeLessThanOrEqual(1);
    });

    it('caps vertical expansion at exactly 2.20x even with large slack', () => {
      const text: BoxRect = { x: 90, y: 50, w: 20, h: 80 };
      const expanded = dampedSlackExpansion(text, 0, 200, 0, 200, true);
      expect(expanded.w).toBe(44);
    });

    it('caps horizontal expansion at 1.45x for regular horizontal text', () => {
      const text: BoxRect = { x: 60, y: 60, w: 60, h: 30 };
      const expanded = dampedSlackExpansion(text, 10, 190, 20, 160, false);

      expect(expanded.w).toBeGreaterThan(text.w);
      expect(expanded.w).toBe(88); // 2 * round(30 * 1.45) = 88
    });

    it('does not expand if unused slack is under 15%', () => {
      // Text already fills nearly all available width
      const text: BoxRect = { x: 15, y: 20, w: 90, h: 30 };
      const expanded = dampedSlackExpansion(text, 10, 110, 10, 60, false);
      expect(expanded.w).toBe(text.w);
      expect(expanded.x).toBe(text.x);
    });

    it('does not expand vertical text when slack is under 15% or zero', () => {
      const tight: BoxRect = { x: 12, y: 20, w: 90, h: 30 };
      expect(dampedSlackExpansion(tight, 10, 110, 10, 60, true).w).toBe(90);
      const zeroSlack: BoxRect = { x: 10, y: 20, w: 100, h: 30 };
      const expanded = dampedSlackExpansion(zeroSlack, 10, 110, 10, 60, true);
      expect(expanded.w).toBe(100);
      expect(expanded.x).toBe(10);
    });

    it('leaves a zero-width text box unchanged in width', () => {
      const text: BoxRect = { x: 100, y: 50, w: 0, h: 80 };
      const expanded = dampedSlackExpansion(text, 0, 200, 0, 200, true);
      expect(expanded.w).toBe(0);
      expect(expanded.x).toBe(100);
      expect(expanded.h).toBe(116);
    });
  });

  describe('computeTypesetBox', () => {
    it('produces a centered, expanded typeset box within carrier bounds', () => {
      const bubble: BoxRect = { x: 100, y: 100, w: 200, h: 150 };
      const text: BoxRect = { x: 180, y: 130, w: 30, h: 70 }; // off-center vertical text
      const pageH = 1000;

      const typesetBox = computeTypesetBox(text, bubble, true, pageH);

      // Width expanded from 30
      expect(typesetBox.w).toBeGreaterThan(30);
      // Stays inside bubble bounds
      expect(typesetBox.x).toBeGreaterThanOrEqual(bubble.x);
      expect(typesetBox.x + typesetBox.w).toBeLessThanOrEqual(bubble.x + bubble.w);
      expect(typesetBox.y).toBeGreaterThanOrEqual(bubble.y);
      expect(typesetBox.y + typesetBox.h).toBeLessThanOrEqual(bubble.y + bubble.h);
    });

    it('uses the balloon width when a welded text box puts the text center outside the core', () => {
      // Measured page: a misread column welded onto a vertical balloon column, so the merged box
      // (191 wide) sits mostly left of the 95-wide balloon. Anchoring on the merged center and then
      // clamping edges collapsed the frame to a 32px sliver; the balloon offers ~79px.
      const carrier: BoxRect = { x: 1184, y: 1338, w: 95, h: 415 };
      const mergedText: BoxRect = { x: 1089, y: 1369, w: 191, h: 290 };

      const typesetBox = computeTypesetBox(mergedText, carrier, true, 1808);

      expect(typesetBox.w).toBeGreaterThanOrEqual(70);
      expect(typesetBox.x).toBeGreaterThanOrEqual(carrier.x);
      expect(typesetBox.x + typesetBox.w).toBeLessThanOrEqual(carrier.x + carrier.w);
    });

    it('keeps donor centroid anchoring when the text center is already inside the core', () => {
      // Same geometry, but the text sits inside its balloon: no re-anchoring allowed.
      const carrier: BoxRect = { x: 1184, y: 1338, w: 95, h: 415 };
      const text: BoxRect = { x: 1200, y: 1390, w: 60, h: 300 };

      const typesetBox = computeTypesetBox(text, carrier, true, 1808);

      expect(Math.abs(typesetBox.x + typesetBox.w / 2 - (text.x + text.w / 2))).toBeLessThanOrEqual(8);
    });

    it('anchors off-center vertical text to its own text centroid, avoiding conjoined seam drift', () => {
      // Wide conjoined carrier encompassing two stepped boxes
      const carrier: BoxRect = { x: 20, y: 10, w: 160, h: 200 };
      // Text box sits on the right side of the carrier (e.g. top-right staircase box)
      const textBox: BoxRect = { x: 100, y: 20, w: 70, h: 150 };
      const textCx = textBox.x + textBox.w / 2; // 135

      const result = computeTypesetBox(textBox, carrier, true, 1000);
      const resultCx = result.x + result.w / 2;

      // Must remain anchored close to original text centroid, NOT dragged to carrier center (100)
      expect(Math.abs(resultCx - textCx)).toBeLessThanOrEqual(8);
      expect(result.x).toBeGreaterThanOrEqual(textBox.x - 15);
    });

    it('anchors horizontal text to its own centroid where vertical text would use the carrier center', () => {
      const carrier: BoxRect = { x: 0, y: 0, w: 200, h: 200 };
      const text: BoxRect = { x: 70, y: 60, w: 40, h: 80 };
      expect(computeTypesetBox(text, carrier, false, 1000)).toEqual({ x: 29, y: 31, w: 122, h: 137 });
      expect(computeTypesetBox(text, carrier, true, 1000)).toEqual({ x: 39, y: 31, w: 122, h: 137 });
    });

    it('returns the text box unchanged when the carrier has no usable core', () => {
      const bubble: BoxRect = { x: 0, y: 0, w: 8, h: 8 };
      const text: BoxRect = { x: 1, y: 1, w: 4, h: 4 };
      expect(computeTypesetBox(text, bubble, true, 1000)).toEqual(text);
    });

    it('caps vertical growth inside a shared territory', () => {
      const territory: BoxRect = { x: 0, y: 0, w: 300, h: 300 };
      const text: BoxRect = { x: 130, y: 130, w: 40, h: 30 };

      const sub = computeTypesetBox(text, territory, false, 1200, true, true);
      expect(sub.h).toBeLessThanOrEqual(Math.round(30 * SHARED_CHAMBER_MAX_V_GROWTH));
      expect(sub.h).toBeGreaterThanOrEqual(30);
      // Far smaller than the whole-container 70% core-height fill
      const whole = computeTypesetBox(text, territory, false, 1200, true);
      expect(sub.h).toBeLessThan(whole.h);
      // Still strictly inside the territory
      expect(sub.x).toBeGreaterThanOrEqual(territory.x);
      expect(sub.y).toBeGreaterThanOrEqual(territory.y);
      expect(sub.x + sub.w).toBeLessThanOrEqual(territory.x + territory.w);
      expect(sub.y + sub.h).toBeLessThanOrEqual(territory.y + territory.h);
    });

    it('anchors vertical text to its own territory center, not the parent container center', () => {
      // Parent figure-8 container spans x 0-300; this utterance lives in the RIGHT lobe territory.
      const territory: BoxRect = { x: 160, y: 0, w: 140, h: 400 };
      const text: BoxRect = { x: 170, y: 150, w: 30, h: 80 };

      const sub = computeTypesetBox(text, territory, true, 1200, true, true);
      const subCx = sub.x + sub.w / 2;
      expect(Math.abs(subCx - (territory.x + territory.w / 2))).toBeLessThanOrEqual(1);
    });

    it('spans the full territory width for horizontal sub-chamber text', () => {
      const territory: BoxRect = { x: 0, y: 0, w: 300, h: 300 };
      const text: BoxRect = { x: 130, y: 130, w: 40, h: 30 };
      expect(computeTypesetBox(text, territory, false, 1200, true, true)).toEqual({ x: 0, y: 129, w: 300, h: 41 });
    });
  });

  describe('partitionSharedContainer', () => {
    it('builds a vertical divider for staggered diagonal lobes (Y overlap, X separated)', () => {
      // Figure-8 / C&C style: upper-right utterance (y 40-160) and lower-left utterance (y 120-220)
      // stamp over each other in Y but are cleanly separated in X.
      const container: BoxRect = { x: 0, y: 0, w: 300, h: 300 };
      const upperRight: BoxRect = { x: 160, y: 40, w: 100, h: 120 };
      const lowerLeft: BoxRect = { x: 40, y: 120, w: 110, h: 100 };

      const [chamberA, chamberB] = partitionSharedContainer(container, [upperRight, lowerLeft]);

      // Chambers separated by the X midpoint (155) with exactly one sibling gap between them
      expect(chamberA.x - (chamberB.x + chamberB.w)).toBe(6);
      // Divider sits at the midpoint between the two original boxes
      expect(chamberB.x + chamberB.w).toBeLessThanOrEqual(155);
      expect(chamberA.x).toBeGreaterThanOrEqual(155);
      // Each chamber fully contains its own original utterance
      expect(chamberA.x).toBeLessThanOrEqual(upperRight.x);
      expect(chamberA.y).toBeLessThanOrEqual(upperRight.y);
      expect(chamberA.x + chamberA.w).toBeGreaterThanOrEqual(upperRight.x + upperRight.w);
      expect(chamberA.y + chamberA.h).toBeGreaterThanOrEqual(upperRight.y + upperRight.h);
      expect(chamberB.x).toBeLessThanOrEqual(lowerLeft.x);
      expect(chamberB.y).toBeLessThanOrEqual(lowerLeft.y);
      expect(chamberB.x + chamberB.w).toBeGreaterThanOrEqual(lowerLeft.x + lowerLeft.w);
      expect(chamberB.y + chamberB.h).toBeGreaterThanOrEqual(lowerLeft.y + lowerLeft.h);
    });

    it('builds stacked horizontal dividers for a 3-utterance vertical chain (image8 telephone bubble)', () => {
      const container: BoxRect = { x: 0, y: 0, w: 200, h: 400 };
      const u1: BoxRect = { x: 40, y: 30, w: 120, h: 80 }; // y 30-110
      const u2: BoxRect = { x: 30, y: 180, w: 140, h: 90 }; // y 180-270
      const u3: BoxRect = { x: 50, y: 300, w: 100, h: 70 }; // y 300-370

      const [c1, c2, c3] = partitionSharedContainer(container, [u1, u2, u3]);

      // Chambers stack without overlap, divided at the midpoints (145 and 285) with gaps
      expect(c1.y + c1.h).toBeLessThanOrEqual(c2.y);
      expect(c2.y + c2.h).toBeLessThanOrEqual(c3.y);
      expect(c2.y).toBeGreaterThanOrEqual(148); // u1/u2 midpoint + half gap
      expect(c2.y + c2.h).toBeLessThanOrEqual(282); // u2/u3 midpoint - half gap
      // Each chamber fully contains its own original utterance
      expect(c1.y).toBeLessThanOrEqual(u1.y);
      expect(c1.y + c1.h).toBeGreaterThanOrEqual(u1.y + u1.h);
      expect(c2.y).toBeLessThanOrEqual(u2.y);
      expect(c2.y + c2.h).toBeGreaterThanOrEqual(u2.y + u2.h);
      expect(c3.y).toBeLessThanOrEqual(u3.y);
      expect(c3.y + c3.h).toBeGreaterThanOrEqual(u3.y + u3.h);
    });

    it('keeps chambers >= original utterances when originals overlap on both axes (floor invariant)', () => {
      const container: BoxRect = { x: 0, y: 0, w: 200, h: 200 };
      const a: BoxRect = { x: 30, y: 30, w: 120, h: 100 };
      const b: BoxRect = { x: 60, y: 90, w: 110, h: 90 }; // overlaps a on both axes -> no divider

      const [ca, cb] = partitionSharedContainer(container, [a, b]);

      for (const [chamber, orig] of [[ca, a], [cb, b]] as const) {
        expect(chamber.x).toBeLessThanOrEqual(orig.x);
        expect(chamber.y).toBeLessThanOrEqual(orig.y);
        expect(chamber.x + chamber.w).toBeGreaterThanOrEqual(orig.x + orig.w);
        expect(chamber.y + chamber.h).toBeGreaterThanOrEqual(orig.y + orig.h);
      }
    });

    it('returns a passthrough copy for a single utterance', () => {
      const u: BoxRect = { x: 10, y: 10, w: 50, h: 30 };
      const [chamber] = partitionSharedContainer({ x: 0, y: 0, w: 100, h: 100 }, [u]);
      expect(chamber).toEqual(u);
      expect(chamber).not.toBe(u); // copy, not the same reference
    });

    it('falls back to utterance copies for a degenerate container', () => {
      const u1: BoxRect = { x: 0, y: 0, w: 20, h: 20 };
      const u2: BoxRect = { x: 30, y: 0, w: 20, h: 20 };
      const out = partitionSharedContainer({ x: 0, y: 0, w: 8, h: 8 }, [u1, u2]);
      expect(out[0]).toEqual(u1);
      expect(out[1]).toEqual(u2);
    });

    it('returns an empty array for no utterances', () => {
      expect(partitionSharedContainer({ x: 0, y: 0, w: 100, h: 100 }, [])).toEqual([]);
    });

    it('keeps every chamber containing its own utterance for three mixed-overlap utterances', () => {
      const container: BoxRect = { x: 0, y: 0, w: 300, h: 300 };
      const u1: BoxRect = { x: 20, y: 20, w: 80, h: 60 };
      const u2: BoxRect = { x: 20, y: 40, w: 80, h: 60 };
      const u3: BoxRect = { x: 200, y: 200, w: 60, h: 60 };
      const chambers = partitionSharedContainer(container, [u1, u2, u3]);
      expect(chambers).toHaveLength(3);
      [u1, u2, u3].forEach((orig, i) => {
        const chamber = chambers[i];
        expect(chamber.x).toBeLessThanOrEqual(orig.x);
        expect(chamber.y).toBeLessThanOrEqual(orig.y);
        expect(chamber.x + chamber.w).toBeGreaterThanOrEqual(orig.x + orig.w);
        expect(chamber.y + chamber.h).toBeGreaterThanOrEqual(orig.y + orig.h);
      });
    });

    it('keeps the floor invariant when utterances are larger than the container', () => {
      const container: BoxRect = { x: 0, y: 0, w: 50, h: 50 };
      const u1: BoxRect = { x: 0, y: 0, w: 100, h: 100 };
      const u2: BoxRect = { x: 120, y: 0, w: 100, h: 100 };
      const [c1, c2] = partitionSharedContainer(container, [u1, u2]);
      expect(c1).toEqual(u1);
      expect(c2.x).toBeLessThanOrEqual(u2.x);
      expect(c2.x + c2.w).toBeGreaterThanOrEqual(u2.x + u2.w);
      expect(c2.y).toBeLessThanOrEqual(u2.y);
      expect(c2.y + c2.h).toBeGreaterThanOrEqual(u2.y + u2.h);
      expect(c2.x).toBeGreaterThanOrEqual(c1.x + c1.w);
    });
  });

  describe('groupBoxesBySharedContainer', () => {
    it('groups identical and near-identical carriers, skipping nulls and distinct carriers', () => {
      const a: BoxRect = { x: 0, y: 0, w: 100, h: 100 };
      const a2: BoxRect = { x: 2, y: 2, w: 100, h: 100 }; // IoU ~0.92 with a (same merged chamber)
      const far: BoxRect = { x: 400, y: 400, w: 80, h: 80 };
      const groups = groupBoxesBySharedContainer([null, a, a2, far]);
      expect(groups).toEqual([[1, 2]]);
    });

    it('groups transitively through overlapping carriers', () => {
      const a: BoxRect = { x: 0, y: 0, w: 100, h: 100 };
      const b: BoxRect = { x: 10, y: 0, w: 100, h: 100 }; // IoU(a,b) ~0.82
      const c: BoxRect = { x: 20, y: 0, w: 100, h: 100 }; // IoU(b,c) ~0.82, IoU(a,c) ~0.67 < 0.7
      const far: BoxRect = { x: 500, y: 0, w: 50, h: 50 };
      const groups = groupBoxesBySharedContainer([a, b, c, far]);
      expect(groups).toEqual([[0, 1, 2]]);
    });

    it('returns no groups for empty, all-null, or single-carrier input', () => {
      expect(groupBoxesBySharedContainer([])).toEqual([]);
      expect(groupBoxesBySharedContainer([null, undefined])).toEqual([]);
      expect(groupBoxesBySharedContainer([{ x: 0, y: 0, w: 10, h: 10 }])).toEqual([]);
    });

    it('groups carriers at exactly the 0.7 IoU threshold and skips just below it', () => {
      const a: BoxRect = { x: 0, y: 0, w: 10, h: 10 };
      const atThreshold: BoxRect = { x: 0, y: 0, w: 10, h: 7 }; // 70 / 100 = 0.7
      const below: BoxRect = { x: 0, y: 0, w: 10, h: 6.9 };
      expect(groupBoxesBySharedContainer([a, atThreshold])).toEqual([[0, 1]]);
      expect(groupBoxesBySharedContainer([a, below])).toEqual([]);
    });
  });

  describe('pairwiseClampBox (XianScan expansion.rs clearance parity)', () => {
    it('clamps candidate box from expanding into a right-hand neighbor with SIBLING_GAP clearance', () => {
      const orig1: BoxRect = { x: 50, y: 100, w: 40, h: 30 };
      const orig2: BoxRect = { x: 120, y: 100, w: 40, h: 30 };
      // Candidate 1 tried to balloon wide to x=40, w=100 (right edge at 140, which would invade box 2)
      const candidate: BoxRect = { x: 40, y: 95, w: 100, h: 40 };

      const clamped = pairwiseClampBox(candidate, orig1, [orig1, orig2], 0, SIBLING_GAP);

      // Clamped right edge must not exceed orig2.x - SIBLING_GAP (120 - 6 = 114)
      expect(clamped.x + clamped.w).toBeLessThanOrEqual(orig2.x - SIBLING_GAP);
      // Still larger than original width (40)
      expect(clamped.w).toBeGreaterThanOrEqual(orig1.w);
      expect(clamped.x).toBe(candidate.x);
    });

    it('clamps candidate box from expanding into a left-hand neighbor with SIBLING_GAP clearance', () => {
      const orig1: BoxRect = { x: 50, y: 100, w: 40, h: 30 };
      const orig2: BoxRect = { x: 130, y: 100, w: 40, h: 30 };
      // Candidate 2 tried to expand leftward to x=60 (invading orig1's right edge at 90)
      const candidate: BoxRect = { x: 60, y: 95, w: 100, h: 40 };

      const clamped = pairwiseClampBox(candidate, orig2, [orig1, orig2], 1, SIBLING_GAP);

      // Clamped left edge must not be less than orig1.x + orig1.w + SIBLING_GAP (50 + 40 + 6 = 96)
      expect(clamped.x).toBeGreaterThanOrEqual(orig1.x + orig1.w + SIBLING_GAP);
      // Width must preserve at least the original text box
      expect(clamped.w).toBeGreaterThanOrEqual(orig2.w);
    });

    it('clamps candidate box vertically against an upper or lower neighbor', () => {
      const origTop: BoxRect = { x: 100, y: 50, w: 50, h: 40 };
      const origBot: BoxRect = { x: 100, y: 140, w: 50, h: 40 };
      // Candidate bottom tried to expand upward to y=70 (invading origTop which ends at y=90)
      const candidate: BoxRect = { x: 90, y: 70, w: 70, h: 100 };

      const clamped = pairwiseClampBox(candidate, origBot, [origTop, origBot], 1, SIBLING_GAP);

      // Clamped top must stay below origTop.y + origTop.h + SIBLING_GAP (50 + 40 + 6 = 96)
      expect(clamped.y).toBeGreaterThanOrEqual(origTop.y + origTop.h + SIBLING_GAP);
      expect(clamped.h).toBeGreaterThanOrEqual(origBot.h);
    });

    it('leaves candidate untouched when neighbor has no spatial overlap', () => {
      const orig1: BoxRect = { x: 50, y: 50, w: 40, h: 30 };
      const farAway: BoxRect = { x: 500, y: 500, w: 40, h: 30 };
      const candidate: BoxRect = { x: 30, y: 40, w: 80, h: 50 };

      const clamped = pairwiseClampBox(candidate, orig1, [orig1, farAway], 0, SIBLING_GAP);
      expect(clamped).toEqual(candidate);
    });

    it('leaves candidate untouched when a neighbor overlaps in X but not in Y', () => {
      const orig1: BoxRect = { x: 50, y: 50, w: 40, h: 30 };
      const below: BoxRect = { x: 120, y: 200, w: 40, h: 30 };
      const candidate: BoxRect = { x: 40, y: 45, w: 100, h: 40 };
      expect(pairwiseClampBox(candidate, orig1, [orig1, below], 0, SIBLING_GAP)).toEqual(candidate);
    });

    it('floors clamped width at the original text box width', () => {
      const orig1: BoxRect = { x: 50, y: 100, w: 40, h: 30 };
      const orig2: BoxRect = { x: 120, y: 100, w: 40, h: 30 };
      const candidate: BoxRect = { x: 100, y: 95, w: 40, h: 40 };
      const clamped = pairwiseClampBox(candidate, orig1, [orig1, orig2], 0, SIBLING_GAP);
      expect(clamped.x).toBe(100);
      expect(clamped.w).toBe(40);
    });

    it('clamps against neighbors on both sides in one pass', () => {
      const left: BoxRect = { x: 0, y: 100, w: 30, h: 30 };
      const orig: BoxRect = { x: 50, y: 100, w: 40, h: 30 };
      const right: BoxRect = { x: 120, y: 100, w: 40, h: 30 };
      const candidate: BoxRect = { x: 20, y: 95, w: 120, h: 40 };
      expect(pairwiseClampBox(candidate, orig, [left, orig, right], 1, SIBLING_GAP))
        .toEqual({ x: 36, y: 95, w: 78, h: 40 });
    });

    it('clamps candidate to container bounds with a 20px floor', () => {
      const orig: BoxRect = { x: 50, y: 50, w: 40, h: 30 };
      const candidate: BoxRect = { x: 80, y: 80, w: 50, h: 50 };
      expect(pairwiseClampBox(candidate, orig, [orig], 0, { x: 0, y: 0, w: 100, h: 100 }))
        .toEqual({ x: 80, y: 80, w: 20, h: 20 });
    });
  });

  describe('partitionBalloonFlowCells', () => {
    it('topologically decomposes an hourglass figure-8 bubble at reflex-vertex constriction necks', () => {
      // 10-point hourglass polygon with inward reflex notches at (60, 50) and (40, 50)
      const hourglass = [
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 },
        { x: 60, y: 50 }, // reflex 3
        { x: 100, y: 60 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 60 },
        { x: 40, y: 50 }, // reflex 8
        { x: 0, y: 40 }
      ];
      const container: BoxRect = { x: 0, y: 0, w: 100, h: 100 };
      const boxes: BoxRect[] = [
        { x: 30, y: 10, w: 40, h: 20 },
        { x: 30, y: 70, w: 40, h: 20 }
      ];

      const res = partitionBalloonFlowCells(container, boxes, hourglass);
      expect(res.subChambers).toHaveLength(2);
      expect(res.cellContours).toHaveLength(2);

      // Top lobe stays in upper half (y <= 50)
      expect(res.subChambers[0].y).toBe(0);
      expect(res.subChambers[0].y + res.subChambers[0].h).toBeLessThanOrEqual(51);

      // Bottom lobe stays in lower half (y >= 50)
      expect(res.subChambers[1].y).toBeGreaterThanOrEqual(49);
      expect(res.subChambers[1].y + res.subChambers[1].h).toBe(100);
    });

    it('returns the container as a single sub-chamber for one box', () => {
      const container: BoxRect = { x: 10, y: 20, w: 100, h: 80 };
      const res = partitionBalloonFlowCells(container, [{ x: 30, y: 40, w: 20, h: 20 }]);
      expect(res.subChambers).toEqual([container]);
      expect(res.cellContours).toHaveLength(1);
      expect(res.cellContours[0]).toEqual([
        { x: 10, y: 20 }, { x: 110, y: 20 }, { x: 110, y: 100 }, { x: 10, y: 100 },
      ]);
    });

    it('returns the supplied contour for a single box', () => {
      const contour = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }];
      const res = partitionBalloonFlowCells({ x: 0, y: 0, w: 50, h: 50 }, [{ x: 10, y: 10, w: 10, h: 10 }], contour);
      expect(res.cellContours).toEqual([contour]);
    });

    it('partitions two boxes without a contour using the container rectangle', () => {
      const container: BoxRect = { x: 0, y: 0, w: 200, h: 100 };
      const boxes: BoxRect[] = [{ x: 20, y: 20, w: 40, h: 40 }, { x: 140, y: 20, w: 40, h: 40 }];
      const res = partitionBalloonFlowCells(container, boxes);
      expect(res.subChambers).toHaveLength(2);
      expect(res.cellContours).toHaveLength(2);
      expect(res.subChambers[0].x).toBeLessThanOrEqual(20);
      expect(res.subChambers[1].x - (res.subChambers[0].x + res.subChambers[0].w)).toBe(SIBLING_GAP);
    });

    it('clamps anchors of boxes outside the container to the container edges', () => {
      const container: BoxRect = { x: 0, y: 0, w: 100, h: 100 };
      const boxes: BoxRect[] = [{ x: -50, y: -50, w: 20, h: 20 }, { x: 150, y: 150, w: 20, h: 20 }];
      const res = partitionBalloonFlowCells(container, boxes);
      expect(res.cellContours).toHaveLength(2);
      for (const cell of res.cellContours) {
        for (const point of cell) {
          expect(point.x).toBeGreaterThanOrEqual(0);
          expect(point.x).toBeLessThanOrEqual(100);
          expect(point.y).toBeGreaterThanOrEqual(0);
          expect(point.y).toBeLessThanOrEqual(100);
        }
      }
    });

    it('treats a degenerate contour with fewer than three points as no contour', () => {
      const container: BoxRect = { x: 0, y: 0, w: 200, h: 100 };
      const boxes: BoxRect[] = [{ x: 20, y: 20, w: 40, h: 40 }, { x: 140, y: 20, w: 40, h: 40 }];
      const res = partitionBalloonFlowCells(container, boxes, [{ x: 0, y: 0 }, { x: 10, y: 10 }]);
      expect(res.subChambers).toHaveLength(2);
      expect(res.cellContours).toHaveLength(2);
    });
  });

  describe('shared-container helpers', () => {
    it('subChamberCore returns the territory bounds and rejects territories 8px or smaller', () => {
      const territory: BoxRect = { x: 5, y: 6, w: 100, h: 80 };
      expect(subChamberCore(territory, { x: 20, y: 20, w: 10, h: 10 }))
        .toEqual({ left: 5, right: 105, top: 6, bottom: 86 });
      expect(subChamberCore({ x: 0, y: 0, w: 8, h: 50 }, { x: 1, y: 1, w: 2, h: 2 })).toBeNull();
    });

    it('clampBoxToCore keeps an inside box and clamps boxes crossing core edges', () => {
      expect(clampBoxToCore({ x: 10, y: 10, w: 20, h: 20 }, 0, 100, 0, 100))
        .toEqual({ x: 10, y: 10, w: 20, h: 20 });
      expect(clampBoxToCore({ x: 90, y: 90, w: 30, h: 30 }, 0, 100, 0, 100))
        .toEqual({ x: 90, y: 90, w: 10, h: 10 });
      expect(clampBoxToCore({ x: -10, y: -10, w: 20, h: 20 }, 0, 100, 0, 100))
        .toEqual({ x: 0, y: 0, w: 10, h: 10 });
    });

    it('clampBoxToCore collapses a box fully outside the core to a 1px sliver at the edge', () => {
      expect(clampBoxToCore({ x: 150, y: 10, w: 20, h: 20 }, 0, 100, 0, 100))
        .toEqual({ x: 99, y: 10, w: 1, h: 20 });
    });

    it('applySiblingBoundaryConstraints clamps a box that crosses the midpoint divider', () => {
      const originals: BoxRect[] = [{ x: 0, y: 0, w: 50, h: 50 }, { x: 100, y: 0, w: 50, h: 50 }];
      const typeset: (BoxRect | undefined)[] = [{ x: 0, y: 0, w: 80, h: 50 }, { x: 100, y: 0, w: 50, h: 50 }];
      applySiblingBoundaryConstraints(originals, typeset);
      expect(typeset[0]).toEqual({ x: 0, y: 0, w: 72, h: 50 });
      expect(typeset[1]).toEqual({ x: 100, y: 0, w: 50, h: 50 });
    });

    it('applySiblingBoundaryConstraints skips grouped pairs and undefined boxes', () => {
      const originals: BoxRect[] = [{ x: 0, y: 0, w: 50, h: 50 }, { x: 100, y: 0, w: 50, h: 50 }];
      const grouped: (BoxRect | undefined)[] = [{ x: 0, y: 0, w: 80, h: 50 }, { x: 100, y: 0, w: 50, h: 50 }];
      applySiblingBoundaryConstraints(originals, grouped, SIBLING_GAP, [[0, 1]]);
      expect(grouped[0]).toEqual({ x: 0, y: 0, w: 80, h: 50 });

      const withUndefined: (BoxRect | undefined)[] = [undefined, { x: 100, y: 0, w: 50, h: 50 }];
      applySiblingBoundaryConstraints(originals, withUndefined);
      expect(withUndefined[0]).toBeUndefined();
      expect(withUndefined[1]).toEqual({ x: 100, y: 0, w: 50, h: 50 });
    });

    it('applySiblingBoundaryConstraints clamps vertically stacked boxes at the midpoint divider', () => {
      const originals: BoxRect[] = [{ x: 0, y: 0, w: 50, h: 50 }, { x: 0, y: 100, w: 50, h: 50 }];
      const typeset: (BoxRect | undefined)[] = [{ x: 0, y: 0, w: 50, h: 80 }, { x: 0, y: 100, w: 50, h: 50 }];
      applySiblingBoundaryConstraints(originals, typeset);
      expect(typeset[0]).toEqual({ x: 0, y: 0, w: 50, h: 72 });
    });

    it('boxIoU returns 1 for identical boxes, 0 for disjoint or zero-area boxes, and the overlap ratio otherwise', () => {
      const a: BoxRect = { x: 0, y: 0, w: 10, h: 10 };
      expect(boxIoU(a, { ...a })).toBe(1);
      expect(boxIoU(a, { x: 20, y: 0, w: 10, h: 10 })).toBe(0);
      expect(boxIoU({ x: 0, y: 0, w: 0, h: 0 }, { x: 0, y: 0, w: 0, h: 0 })).toBe(0);
      expect(boxIoU(a, { x: 5, y: 0, w: 10, h: 10 })).toBeCloseTo(1 / 3, 10);
    });
  });

  describe('polygonMath helpers', () => {
    it('turn and ccw report signed orientation of three points', () => {
      expect(turn({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 })).toBe(1);
      expect(turn({ x: 0, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 0 })).toBe(-1);
      expect(turn({ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 })).toBe(0);
      expect(ccw({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 })).toBe(1);
    });

    it('distSq and pointSegmentDistance measure squared and segment-clamped distances', () => {
      expect(distSq({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(25);
      expect(pointSegmentDistance({ x: 0, y: 5 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5);
      expect(pointSegmentDistance({ x: 15, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5);
      expect(pointSegmentDistance({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBe(5);
    });

    it('polygonArea is signed: positive for counter-clockwise and negative for clockwise rings', () => {
      const ccwSquare = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
      expect(polygonArea(ccwSquare)).toBe(100);
      expect(polygonArea([...ccwSquare].reverse())).toBe(-100);
    });

    it('pointInPolygon accepts interior and boundary points and rejects exterior points', () => {
      const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
      expect(pointInPolygon(square, { x: 5, y: 5 })).toBe(true);
      expect(pointInPolygon(square, { x: 0, y: 5 })).toBe(true);
      expect(pointInPolygon(square, { x: 11, y: 5 })).toBe(false);
    });

    it('segmentsIntersect handles crossing, disjoint, parallel, and collinear-overlap pairs', () => {
      expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBe(true);
      expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 5 }, { x: 10, y: 5 })).toBe(false);
      expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 1 }, { x: 10, y: 1 })).toBe(false);
      expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 15, y: 0 })).toBe(true);
      expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 15, y: 0 }, { x: 25, y: 0 })).toBe(false);
    });

    it('convexHull returns counter-clockwise hull vertices and handles degenerate inputs', () => {
      const hull = convexHull([
        { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 5, y: 5 },
      ]);
      expect(hull).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]);
      expect(convexHull([{ x: 2, y: 2 }, { x: 1, y: 1 }])).toEqual([{ x: 1, y: 1 }, { x: 2, y: 2 }]);
      expect(convexHull([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }]))
        .toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }]);
    });

    it('distanceToPolygonBoundary returns the nearest edge distance', () => {
      const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
      expect(distanceToPolygonBoundary({ x: 5, y: 5 }, square)).toBe(5);
      expect(distanceToPolygonBoundary({ x: 0, y: 0 }, square)).toBe(0);
    });

    it('splitPolygon returns both inclusive chains regardless of index order', () => {
      const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
      const [part1, part2] = splitPolygon(square, 0, 2);
      expect(part1).toEqual([square[0], square[1], square[2]]);
      expect(part2).toEqual([square[2], square[3], square[0]]);
      expect(splitPolygon(square, 2, 0)).toEqual([part1, part2]);
    });

    it('validDiagonal rejects adjacent, same, and exterior diagonals and accepts interior ones', () => {
      const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
      expect(validDiagonal(square, 0, 2, 0.1)).toBe(true);
      expect(validDiagonal(square, 0, 1, 0.1)).toBe(false);
      expect(validDiagonal(square, 0, 0, 0.1)).toBe(false);
      const lShape = [
        { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 },
        { x: 5, y: 5 }, { x: 5, y: 10 }, { x: 0, y: 10 },
      ];
      expect(validDiagonal(lShape, 1, 5, 0.1)).toBe(false);
    });

    it('simplifyChainIndices keeps endpoints and drops collinear interior points', () => {
      const line = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }];
      expect(simplifyChainIndices(line, [0, 1, 2], 0.1)).toEqual([0, 2]);
      expect(simplifyChainIndices(line, [0, 2], 0.1)).toEqual([0, 2]);
    });

    it('simplifyClosedIndices reduces a square with collinear edge midpoints to its corners', () => {
      const polygon = [
        { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 },
        { x: 10, y: 10 }, { x: 5, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 5 },
      ];
      expect(simplifyClosedIndices(polygon, 0.1)).toEqual([0, 2, 4, 6]);
    });

    it('polygonAreaFromIndices computes the signed area of the selected sub-polygon', () => {
      const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
      expect(polygonAreaFromIndices(square, [0, 1, 2, 3])).toBe(100);
      expect(polygonAreaFromIndices(square, [0, 1, 2])).toBe(50);
    });

    it('decomposeLobes returns one lobe per anchor for an hourglass and null for a convex square', () => {
      const hourglass = [
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 },
        { x: 60, y: 50 }, { x: 100, y: 60 }, { x: 100, y: 100 },
        { x: 0, y: 100 }, { x: 0, y: 60 }, { x: 40, y: 50 }, { x: 0, y: 40 },
      ];
      const anchors = [{ index: 0, pt: { x: 50, y: 20 } }, { index: 1, pt: { x: 50, y: 80 } }];
      const lobes = decomposeLobes(hourglass, anchors, 0.75);
      expect(lobes).not.toBeNull();
      expect(lobes!.map((lobe) => lobe.index).sort()).toEqual([0, 1]);
      const lobe0 = lobes!.find((lobe) => lobe.index === 0)!;
      const lobe1 = lobes!.find((lobe) => lobe.index === 1)!;
      expect(pointInPolygon(lobe0.poly, anchors[0].pt)).toBe(true);
      expect(pointInPolygon(lobe1.poly, anchors[1].pt)).toBe(true);

      const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
      expect(decomposeLobes(square, anchors, 0.75)).toBeNull();
      expect(decomposeLobes(hourglass, [anchors[0]], 0.75)).toEqual([{ index: 0, poly: hourglass }]);
    });

    it('topologicalFlowCells rejects invalid contours and anchors and splits a valid hourglass', () => {
      const hourglass = [
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 },
        { x: 60, y: 50 }, { x: 100, y: 60 }, { x: 100, y: 100 },
        { x: 0, y: 100 }, { x: 0, y: 60 }, { x: 40, y: 50 }, { x: 0, y: 40 },
      ];
      const anchors = [{ x: 50, y: 20 }, { x: 50, y: 80 }];
      expect(topologicalFlowCells(hourglass, anchors)).toHaveLength(2);
      expect(topologicalFlowCells([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], anchors)).toBeNull();
      expect(topologicalFlowCells([...hourglass, { x: NaN, y: 0 }], anchors)).toBeNull();
      expect(topologicalFlowCells(hourglass, [{ x: NaN, y: 20 }, anchors[1]])).toBeNull();
      const dense = Array.from({ length: MAX_CONTOUR_POINTS + 1 }, (_, i) => ({ x: i, y: 0 }));
      expect(topologicalFlowCells(dense, anchors)).toBeNull();
    });
  });
});
