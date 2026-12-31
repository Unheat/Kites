import { describe, expect, it, vi } from 'vitest';
import { computeMaskCurvature, MIN_SHARED_FONT_RATIO, resolveBubbleLayouts, resolveBubbleLayoutsDetailed, significantOverlap, type BubbleLayoutInput } from './BubbleLayoutService';
import { HeuristicBubbleEngine } from '../engines/bubble/HeuristicBubbleEngine';
import type { Point2D } from '../../shared/utils/geometry';
import { computeTypesetBox, type BoxRect } from '../utils/bubbleExpansion';
import type { BubbleShapeEvidence, ImagePatchData } from '../engines/bubble/HeuristicBubbleExtractor';

const carrier = { x: 0, y: 20, w: 200, h: 300 };
const verticalPair = [{ x: 80, y: 70, w: 40, h: 40 }, { x: 80, y: 220, w: 40, h: 40 }];

/** @param boxes - Sources. @returns Defaults with shared neural proposal but no invented shape proof. */
function inputFor(boxes: BoxRect[]): BubbleLayoutInput {
  return { pageWidth: 500, boxes, carriers: boxes.map(() => carrier), proposals: boxes.map(() => carrier),
    shapes: [], directions: boxes.map(() => 'v'), pageHeight: 500, accept: () => true };
}

/** @param count - Lobes. @returns Synthetic enclosed rectangular lobes joined by narrow raw necks. */
function shapeFor(count = 2): BubbleShapeEvidence {
  const width = 201, height = 501;
  const interior = new Uint8Array(width * height);
  const eroded = new Uint8Array(width * height);
  for (let lobe = 0; lobe < count; lobe++) {
    const top = 40 + lobe * 150;
    for (let y = top; y <= top + 100; y++) {
      for (let x = 20; x <= 180; x++) {
        interior[y * width + x] = 1;
        if (y > top + 5 && y < top + 95 && x > 25 && x < 175) eroded[y * width + x] = 1;
      }
    }
    if (lobe > 0) for (let y = top - 50; y < top; y++) for (let x = 95; x <= 105; x++) interior[y * width + x] = 1;
  }
  return { x: 0, y: 0, scale: 1, width, height, interior, observedInterior: interior.slice(), eroded };
}

/** @returns Two lobes with the connecting neck removed. */
function disconnectedShape(): BubbleShapeEvidence {
  const disconnected = shapeFor();
  for (let y = 141; y < 190; y++) disconnected.interior.fill(0, y * disconnected.width, (y + 1) * disconnected.width);
  return disconnected;
}

describe('conservative bubble layouts', () => {
  it('keeps sole occupant on existing computeTypesetBox path', () => {
    const input = inputFor([verticalPair[0]]);
    const shape = shapeFor();
    shape.interior.fill(1);
    // Closed rectangular interior for the unchanged sole-occupant computation.
    for (let x = 0; x < shape.width; x++) { shape.interior[x] = 0; shape.interior[(shape.height - 1) * shape.width + x] = 0; }
    for (let y = 0; y < shape.height; y++) { shape.interior[y * shape.width] = 0; shape.interior[y * shape.width + shape.width - 1] = 0; }
    input.shapes = [shape];
    expect(resolveBubbleLayouts(input)).toEqual([computeTypesetBox(verticalPair[0], carrier, true, 500, false)]);
  });

  it.each([
    {
      name: 'partitions one smooth bubble among siblings into non-overlapping sub-chambers with sibling gap',
      shapes: [] as BubbleShapeEvidence[],
      checkAccept: false,
    },
    {
      name: 'accepts connected lobe evidence and passes experimental fit ratio to every sibling',
      shapes: [shapeFor()],
      checkAccept: true,
    },
    {
      name: 'guarantees clearance gap between partitioned siblings across carrier',
      shapes: [disconnectedShape()],
      checkAccept: false,
    },
  ])('$name', ({ shapes, checkAccept }) => {
    const accept = vi.fn((_index: number, _proposed: BoxRect, _ratio?: number) => true);
    const result = resolveBubbleLayouts({ ...inputFor(verticalPair), shapes, accept });
    expect(result.every(Boolean)).toBe(true);
    expect(result[0]!.y + result[0]!.h + 6).toBeLessThanOrEqual(result[1]!.y);
    if (checkAccept) {
      expect(accept).toHaveBeenCalledTimes(2);
      expect(accept.mock.calls[0][2]).toBe(MIN_SHARED_FONT_RATIO);
    }
  });

  it('accepts an X chain only with the same connected-neck and full-interior evidence', () => {
    const source = shapeFor();
    const width = source.height, height = source.width;
    const interior = new Uint8Array(width * height);
    const eroded = new Uint8Array(width * height);
    for (let y = 0; y < source.height; y++) for (let x = 0; x < source.width; x++) {
      interior[x * width + y] = source.interior[y * source.width + x];
      eroded[x * width + y] = source.eroded[y * source.width + x];
    }
    // X expansion budgets width rather than capped shared height; provide genuinely roomy lobes.
    for (let y = 20; y <= 180; y++) for (let x = 30; x <= 310; x++) {
      if (x <= 165 || x >= 175) interior[y * width + x] = 1;
    }
    const boxes = verticalPair.map((box) => ({ x: box.y, y: box.x, w: box.h, h: box.w }));
    const horizontalCarrier = { x: carrier.y, y: carrier.x, w: carrier.h, h: carrier.w };
    const result = resolveBubbleLayouts({ ...inputFor(boxes),
      carriers: [horizontalCarrier, horizontalCarrier], proposals: [horizontalCarrier, horizontalCarrier],
      shapes: [{ x: 0, y: 0, scale: 1, width, height, interior, observedInterior: interior.slice(), eroded }] });
    expect(result.every(Boolean)).toBe(true);
    expect(result[0]!.x + result[0]!.w + 6).toBeLessThanOrEqual(result[1]!.x);
  });

  it.each([
    {
      name: 'two siblings',
      boxes: verticalPair,
      carriers: verticalPair.map(() => carrier),
      shapes: [shapeFor()],
      accept: (i: number) => i === 0,
      expected: [undefined, undefined],
    },
    {
      name: 'three siblings',
      boxes: [...verticalPair, { x: 80, y: 370, w: 40, h: 40 }],
      carriers: [...verticalPair, { x: 80, y: 370, w: 40, h: 40 }].map(() => ({ ...carrier, h: 450 })),
      shapes: [shapeFor(3)],
      accept: (i: number) => i !== 2,
      expected: [undefined, undefined, undefined],
    },
  ])('rolls the whole group back if one translated sibling fails fit ($name)', ({ boxes, carriers, shapes, accept, expected }) => {
    const input = { ...inputFor(boxes), carriers, shapes, accept };
    expect(resolveBubbleLayouts(input)).toEqual(expected);
  });

  it.each([
    [{ x: 40, y: 70, w: 40, h: 40 }, { x: 81, y: 70, w: 40, h: 40 }],
    [{ x: 40, y: 70, w: 45, h: 40 }, { x: 81, y: 70, w: 40, h: 40 }],
    [{ x: 30, y: 70, w: 40, h: 40 }, { x: 100, y: 220, w: 40, h: 40 }]
  ])('partitions staggered boxes and true diagonals into non-overlapping sub-chambers %#', (first, second) => {
    const result = resolveBubbleLayouts({ ...inputFor([first, second]), shapes: [shapeFor()] });
    expect(result.every(Boolean)).toBe(true);
  });

  it('partitions nested heuristic carriers into sub-chambers rather than colliding or aborting', () => {
    const input = inputFor(verticalPair);
    input.proposals = [null, null];
    input.carriers = [carrier, { x: 40, y: 180, w: 120, h: 100 }];
    const result = resolveBubbleLayouts(input);
    expect(result.every(Boolean)).toBe(true);
    expect(result[0]!.y + result[0]!.h + 6).toBeLessThanOrEqual(result[1]!.y);
  });

  it('accepts a coherent chain for three siblings', () => {
    const boxes = [...verticalPair, { x: 80, y: 370, w: 40, h: 40 }];
    const input = { ...inputFor(boxes), carriers: boxes.map(() => ({ ...carrier, h: 450 })), shapes: [shapeFor(3)] };
    expect(resolveBubbleLayouts(input).every(Boolean)).toBe(true);
  });

  it('rolls a single region back to undefined when acceptance fails', () => {
    const input = { ...inputFor([verticalPair[0]]), accept: () => false };
    expect(resolveBubbleLayouts(input)).toEqual([undefined]);
  });

  it('rejects rotated group atomically and never mutates source or fallback siblings', () => {
    const input = { ...inputFor(verticalPair), shapes: [shapeFor()], angles: [0, 15] };
    const before = structuredClone(input.boxes);
    expect(resolveBubbleLayouts(input)).toEqual([undefined, undefined]);
    expect(input.boxes).toEqual(before);
  });

  describe('computeMaskCurvature', () => {
    it('detects rounded speech bubbles when corners are empty', () => {
      const width = 100, height = 100;
      const interior = new Uint8Array(width * height);
      // Inscribe a circle of radius 50 in 100x100
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const dx = x - 50;
          const dy = y - 50;
          if (dx * dx + dy * dy <= 50 * 50) {
            interior[y * width + x] = 1;
          }
        }
      }
      const shape: BubbleShapeEvidence = {
        x: 0, y: 0, scale: 1, width, height, interior, observedInterior: interior, eroded: interior,
      };
      const carrierBox = { x: 0, y: 0, w: width, h: height };
      const curvature = computeMaskCurvature(shape, carrierBox);
      expect(curvature.isRounded).toBe(true);
      expect(curvature.borderRadius).toBeGreaterThanOrEqual(40);
    });

    it('defaults to speech bubble oval curvature when no interior mask is available', () => {
      const carrierBox = { x: 0, y: 0, w: 200, h: 100 };
      const curvature = computeMaskCurvature(undefined, carrierBox);
      expect(curvature.isRounded).toBe(true);
      expect(curvature.borderRadius).toBe(50); // min(200/2, 100/2)
    });
  });

  it('rejects nonfinite or off-page geometry before font acceptance', () => {
    const accept = vi.fn(() => true);
    for (const invalid of [{ ...carrier, w: NaN }, { ...carrier, x: -1 }, { ...carrier, h: 600 }]) {
      const input = inputFor([verticalPair[0]]);
      expect(resolveBubbleLayouts({ ...input, carriers: [invalid], shapes: [shapeFor()], accept })).toEqual([undefined]);
    }
    expect(accept).not.toHaveBeenCalled();
  });

  describe('dense page and pairwise clamping resilience (XianScan expansion parity)', () => {
    it('allows slight natural rotation angle within 5 degrees', () => {
      const box = { x: 100, y: 100, w: 80, h: 40 };
      const c = { x: 70, y: 80, w: 140, h: 80 };
      const input: BubbleLayoutInput = {
        pageWidth: 800,
        pageHeight: 800,
        boxes: [box],
        carriers: [c],
        proposals: [c],
        shapes: [],
        directions: ['h'],
        angles: [3.5], // OCR detected 3.5 deg angle
        accept: () => true,
      };

      const result = resolveBubbleLayouts(input);
      expect(result[0]).toBeDefined();
      expect(result[0]!.w).toBeGreaterThan(box.w);
    });

    it('accepts an angle of exactly 8 degrees and rejects anything larger', () => {
      const box = { x: 100, y: 100, w: 80, h: 40 };
      const c = { x: 70, y: 80, w: 140, h: 80 };
      const base: BubbleLayoutInput = {
        pageWidth: 800,
        pageHeight: 800,
        boxes: [box],
        carriers: [c],
        proposals: [c],
        shapes: [],
        directions: ['h'],
        accept: () => true,
      };

      expect(resolveBubbleLayouts({ ...base, angles: [8] })[0]).toBeDefined();
      expect(resolveBubbleLayouts({ ...base, angles: [-8] })[0]).toBeDefined();
      expect(resolveBubbleLayouts({ ...base, angles: [8.1] })).toEqual([undefined]);
      expect(resolveBubbleLayouts({ ...base, angles: [-8.1] })).toEqual([undefined]);
    });

    it('handles a realistic dense page with 12 bubbles across multiple panels without cascading collapse', () => {
      // Adjacent bubbles whose carriers overlap must expand independently rather than group.
      const pairBoxes = [{ x: 50, y: 50, w: 60, h: 40 }, { x: 120, y: 70, w: 60, h: 40 }];
      const pairCarriers = [{ x: 30, y: 30, w: 110, h: 80 }, { x: 100, y: 50, w: 110, h: 80 }];
      const pairResult = resolveBubbleLayouts({
        pageWidth: 800,
        pageHeight: 800,
        boxes: pairBoxes,
        carriers: pairCarriers,
        proposals: pairCarriers.map((c) => ({ ...c })),
        shapes: [],
        directions: ['h', 'h'],
        accept: () => true,
      });
      expect(pairResult[0]).toBeDefined();
      expect(pairResult[1]).toBeDefined();
      expect(pairResult[0]!.w).toBeGreaterThan(pairBoxes[0].w);
      expect(pairResult[1]!.w).toBeGreaterThan(pairBoxes[1].w);
      expect(pairResult[0]!.x + pairResult[0]!.w).toBeLessThanOrEqual(pairResult[1]!.x);

      // 12 bubbles distributed in a 3x2 grid of comic panels (similar to the reference test image)
      const boxes: BoxRect[] = [];
      const carriers: BoxRect[] = [];
      const proposals: BoxRect[] = [];

      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 4; col++) {
          const bx = 50 + col * 200;
          const by = 50 + row * 250;
          boxes.push({ x: bx, y: by, w: 60, h: 40 });
          const c = { x: bx - 20, y: by - 15, w: 100, h: 70 };
          carriers.push(c);
          proposals.push({ ...c }); // distinct proposal objects
        }
      }

      const input: BubbleLayoutInput = {
        pageWidth: 1000,
        pageHeight: 1000,
        boxes,
        carriers,
        proposals,
        shapes: [],
        directions: new Array(12).fill('h'),
        // Let's say box 5 fails font fit
        accept: (i) => i !== 5,
      };

      const result = resolveBubbleLayouts(input);

      // 11 of the 12 bubbles MUST expand successfully!
      expect(result.filter((r) => r !== undefined).length).toBe(11);
      // Only box 5 fell back
      expect(result[5]).toBeUndefined();

      // For all expanded bubbles, verify they enlarged and maintain pairwise clearance
      for (let i = 0; i < result.length; i++) {
        if (i === 5) continue;
        const expanded = result[i]!;
        expect(expanded.w).toBeGreaterThan(boxes[i].w);
        // Check no significant collision with any other box on page
        for (let j = 0; j < boxes.length; j++) {
          if (i === j) continue;
          const obstacle = result[j] ?? boxes[j];
          expect(significantOverlap(expanded, obstacle, 0.35)).toBe(false);
        }
      }
    });

    it('reports the fallback count for regions that rolled back', () => {
      const b1 = { x: 50, y: 50, w: 60, h: 40 };
      const b2 = { x: 300, y: 50, w: 60, h: 40 };
      const c1 = { x: 30, y: 30, w: 100, h: 80 };
      const c2 = { x: 280, y: 30, w: 100, h: 80 };
      let diagnostics = { single: -1, xy: -1, fallback: -1 };

      resolveBubbleLayoutsDetailed({
        pageWidth: 800,
        pageHeight: 800,
        boxes: [b1, b2],
        carriers: [c1, c2],
        proposals: [{ ...c1 }, { ...c2 }],
        shapes: [],
        directions: ['h', 'h'],
        accept: (i) => i !== 1,
        onDiagnostics: (counts) => { diagnostics = counts; },
      });

      expect(diagnostics).toEqual({ single: 1, xy: 0, fallback: 1 });
    });

    it('expands stepped conjoined rectangular caption boxes into their respective whitespace with pairwise clearance', () => {
      // Stepped staircase caption boxes from image6.jpg (top-left)
      const boxLeft: BoxRect = { x: 36, y: 57, w: 30, h: 126 };
      const boxRight: BoxRect = { x: 96, y: 13, w: 74, h: 157 };
      const carrierLeft: BoxRect = { x: 15, y: 28, w: 100, h: 171 };
      const carrierRight: BoxRect = { x: 22, y: 10, w: 157, h: 190 };

      const input: BubbleLayoutInput = {
        pageWidth: 888,
        pageHeight: 1214,
        boxes: [boxLeft, boxRight],
        carriers: [carrierLeft, carrierRight],
        proposals: [null, null],
        shapes: [undefined, undefined],
        curvatures: [
          { isRounded: false, borderRadius: 0 },
          { isRounded: false, borderRadius: 0 },
        ],
        directions: ['v', 'v'],
        accept: () => true,
      };

      const result = resolveBubbleLayouts(input);
      expect(result[0]).toBeDefined();
      expect(result[1]).toBeDefined();

      const resLeft = result[0]!;
      const resRight = result[1]!;

      // Left box expands significantly from original 30px width (up to midpoint clearance 45px)
      expect(resLeft.w).toBeGreaterThanOrEqual(45);
      // Right box expands from original 74px width
      expect(resRight.w).toBeGreaterThan(74);

      // Pairwise non-collision: left box right edge does not collide with right box text
      expect(resLeft.x + resLeft.w).toBeLessThanOrEqual(resRight.x + resRight.w);
    });
  });

  describe('noise splitting guard (single-chamber fragments)', () => {
    /** @returns Closed 24-point oval polygon for a synthetic balloon contour. */
    function ovalContour(cx: number, cy: number, rx: number, ry: number): Point2D[] {
      const points: Point2D[] = [];
      for (let step = 0; step < 24; step++) {
        const angle = (step / 24) * Math.PI * 2;
        points.push({ x: Math.round(cx + rx * Math.cos(angle)), y: Math.round(cy + ry * Math.sin(angle)) });
      }
      return points;
    }

    const dominant: BoxRect = { x: 150, y: 160, w: 120, h: 80 };
    const fragment: BoxRect = { x: 160, y: 170, w: 20, h: 15 };
    const sharedProposal: BoxRect = { x: 120, y: 130, w: 220, h: 140 };

    function noiseInput(accept: BubbleLayoutInput['accept']): BubbleLayoutInput {
      const contour = ovalContour(230, 200, 110, 70);
      return {
        pageWidth: 500,
        pageHeight: 500,
        boxes: [dominant, fragment],
        carriers: [{ ...dominant }, { ...fragment }],
        proposals: [sharedProposal, sharedProposal],
        shapes: [],
        curvatures: [{ isRounded: true, borderRadius: 40 }, { isRounded: true, borderRadius: 40 }],
        contours: [contour, contour],
        directions: ['h', 'h'],
        accept,
      };
    }

    it('absorbs tiny fragments into the dominant chamber and marks them skipped', () => {
      const detailed = resolveBubbleLayoutsDetailed(noiseInput(() => true));
      expect(detailed.typesetBoxes[0]).toBeDefined();
      expect(detailed.contourPoints[0]?.length).toBeGreaterThanOrEqual(4);
      // The fragment must be suppressed downstream instead of double-rendering
      // its free text on top of the expanded dominant.
      expect(detailed.skipped).toEqual([false, true]);
    });

    it('leaves fragments unsuppressed when the dominant expansion fails acceptance', () => {
      const detailed = resolveBubbleLayoutsDetailed(noiseInput((i) => i !== 0));
      expect(detailed.typesetBoxes[0]).toBeUndefined();
      expect(detailed.skipped).toEqual([false, false]);
    });

    it.each([
      {
        name: 'routes substantial stacked siblings through sub-chamber partitioning instead of absorption',
        // Two similar-area boxes sharing one balloon are real utterances: the area-only
        // noise clause must not fire, and both keep their own partitioned sub-chamber.
        boxes: [{ x: 170, y: 140, w: 110, h: 60 }, { x: 180, y: 215, w: 100, h: 55 }] as BoxRect[],
        proposal: sharedProposal,
        contour: ovalContour(230, 205, 110, 75),
      },
      {
        name: 'does not absorb short dialogue lines (e.g. "HASUMI!") as noise, partitioning both subchambers',
        // Dominant box: 120x80 (area 9600); short dialogue box: 40x25 (area 1000, > 400px ceiling).
        boxes: [{ x: 150, y: 140, w: 120, h: 80 }, { x: 160, y: 230, w: 40, h: 25 }] as BoxRect[],
        proposal: { x: 120, y: 120, w: 220, h: 160 } as BoxRect,
        contour: ovalContour(230, 200, 110, 90),
      },
    ])('$name', ({ boxes, proposal, contour }) => {
      const detailed = resolveBubbleLayoutsDetailed({
        pageWidth: 500,
        pageHeight: 500,
        boxes,
        carriers: boxes.map((b) => ({ ...b })),
        proposals: [proposal, proposal],
        shapes: [],
        curvatures: [{ isRounded: true, borderRadius: 40 }, { isRounded: true, borderRadius: 40 }],
        contours: [contour, contour],
        directions: ['h', 'h'],
        accept: () => true,
      });
      expect(detailed.typesetBoxes.every(Boolean)).toBe(true);
      expect(detailed.skipped).toEqual([false, false]);
    });

    it.each([
      { label: 'exactly at the 10% noise ratio', fragmentHeight: 10, skipped: [false, true] },
      { label: 'just above the 10% noise ratio', fragmentHeight: 11, skipped: [false, false] },
    ])('treats a secondary sibling $label', ({ fragmentHeight, skipped }) => {
      const dominantBox: BoxRect = { x: 150, y: 140, w: 100, h: 100 };
      const fragmentBox: BoxRect = { x: 160, y: 250, w: 100, h: fragmentHeight };
      const proposal: BoxRect = { x: 120, y: 120, w: 200, h: 200 };
      const contour = ovalContour(200, 200, 120, 120);

      const detailed = resolveBubbleLayoutsDetailed({
        pageWidth: 500,
        pageHeight: 500,
        boxes: [dominantBox, fragmentBox],
        carriers: [{ ...dominantBox }, { ...fragmentBox }],
        proposals: [proposal, proposal],
        shapes: [],
        curvatures: [{ isRounded: true, borderRadius: 40 }, { isRounded: true, borderRadius: 40 }],
        contours: [contour, contour],
        directions: ['h', 'h'],
        accept: () => true,
      });

      expect(detailed.skipped).toEqual(skipped);
      expect(detailed.typesetBoxes[0]).toBeDefined();
      if (skipped[1]) {
        expect(detailed.typesetBoxes[1]).toBeUndefined();
      } else {
        expect(detailed.typesetBoxes[1]).toBeDefined();
      }
    });
  });

  describe('heuristic shared-chamber grouping (XianScan expansion.rs:186-194 parity)', () => {
    /** @returns Closed 24-point oval polygon around a center. */
    function ovalContour(cx: number, cy: number, rx: number, ry: number): Point2D[] {
      const points: Point2D[] = [];
      for (let step = 0; step < 24; step++) {
        const angle = (step / 24) * Math.PI * 2;
        points.push({ x: Math.round(cx + rx * Math.cos(angle)), y: Math.round(cy + ry * Math.sin(angle)) });
      }
      return points;
    }

    it('partitions heuristic utterances sharing one chamber proposal via Koharu flow cells', () => {
      const top: BoxRect = { x: 80, y: 70, w: 60, h: 40 };
      const bottom: BoxRect = { x: 75, y: 220, w: 70, h: 50 };
      // Same physical chamber extracted twice: the heuristic engine assigns the SAME
      // proposal object (see associateSharedChambers), and the tier-blind resolver
      // groups and partitions the pair through its normal flow-cell path.
      const carrierTop: BoxRect = { x: 40, y: 40, w: 140, h: 200 };
      const carrierBottom: BoxRect = { x: 60, y: 80, w: 140, h: 200 };
      const sharedProposal: BoxRect = { ...carrierTop };
      const contour = ovalContour(115, 155, 80, 120);

      let diagnostics = { single: -1, xy: -1, fallback: -1 };
      const detailed = resolveBubbleLayoutsDetailed({
        pageWidth: 400,
        pageHeight: 400,
        boxes: [top, bottom],
        carriers: [carrierTop, carrierBottom],
        proposals: [sharedProposal, sharedProposal],
        shapes: [],
        curvatures: [{ isRounded: true, borderRadius: 40 }, { isRounded: true, borderRadius: 40 }],
        contours: [contour, contour],
        directions: ['h', 'h'],
        accept: () => true,
        onDiagnostics: (counts) => { diagnostics = counts; },
      });

      // Grouped into one shared balloon (xy = 2), not treated as two independent bubbles.
      expect(diagnostics.xy).toBe(2);
      expect(diagnostics.single).toBe(0);
      expect(detailed.typesetBoxes[0]).toBeDefined();
      expect(detailed.typesetBoxes[1]).toBeDefined();
      expect(detailed.typesetBoxes[0]!.y + detailed.typesetBoxes[0]!.h).toBeLessThanOrEqual(detailed.typesetBoxes[1]!.y);
    });

    it('passes the exact contour that assignment will store to acceptance on every layout path', () => {
      // Rectangular partition path
      const left: BoxRect = { x: 60, y: 100, w: 40, h: 60 };
      const right: BoxRect = { x: 160, y: 100, w: 40, h: 60 };
      const chamber: BoxRect = { x: 40, y: 60, w: 180, h: 160 };
      const seen: Array<{ box: BoxRect; contour?: Point2D[] }> = [];
      const rectangular = resolveBubbleLayoutsDetailed({
        pageWidth: 400,
        pageHeight: 400,
        boxes: [left, right],
        carriers: [chamber, chamber],
        proposals: [chamber, chamber],
        shapes: [],
        curvatures: [{ isRounded: false, borderRadius: 0 }, { isRounded: false, borderRadius: 0 }],
        contours: [],
        directions: ['h', 'h'],
        accept: (index, proposed, _ratio, proposedContour) => {
          seen[index] = { box: proposed, contour: proposedContour };
          return true;
        },
      });

      for (let index = 0; index < 2; index++) {
        const proposed = seen[index].box;
        const contour = seen[index].contour;
        expect(contour).toBeDefined();
        // The offered polygon must describe this sibling's own partition area, not the
        // whole shared chamber: its extent stays inside the proposed box (+2px pad).
        const xs = contour!.map((p) => p.x);
        const ys = contour!.map((p) => p.y);
        expect(Math.min(...xs)).toBeGreaterThanOrEqual(-2);
        expect(Math.min(...ys)).toBeGreaterThanOrEqual(-2);
        expect(Math.max(...xs)).toBeLessThanOrEqual(proposed.w + 2);
        expect(Math.max(...ys)).toBeLessThanOrEqual(proposed.h + 2);
        // Acceptance and assignment are the same geometry — no second contour source.
        expect(rectangular.contourPoints[index]).toEqual(contour);
        expect(rectangular.typesetBoxes[index]).toEqual(proposed);
      }
      expect(seen[0].box!.x + seen[0].box!.w + 6).toBeLessThanOrEqual(seen[1].box!.x);

      // Flow-cell partition path
      const top: BoxRect = { x: 80, y: 70, w: 60, h: 40 };
      const bottom: BoxRect = { x: 75, y: 220, w: 70, h: 50 };
      const carrierTop: BoxRect = { x: 40, y: 40, w: 140, h: 200 };
      const carrierBottom: BoxRect = { x: 60, y: 80, w: 140, h: 200 };
      const sharedProposal: BoxRect = { ...carrierTop };
      const contour = ovalContour(115, 155, 80, 120);
      const offered: Array<Point2D[] | undefined> = [];
      const flowCell = resolveBubbleLayoutsDetailed({
        pageWidth: 400,
        pageHeight: 400,
        boxes: [top, bottom],
        carriers: [carrierTop, carrierBottom],
        proposals: [sharedProposal, sharedProposal],
        shapes: [],
        curvatures: [{ isRounded: true, borderRadius: 40 }, { isRounded: true, borderRadius: 40 }],
        contours: [contour, contour],
        directions: ['h', 'h'],
        accept: (index, _proposed, _ratio, proposedContour) => {
          offered[index] = proposedContour;
          return true;
        },
      });

      expect(offered[0]).toBeDefined();
      expect(offered[1]).toBeDefined();
      // Assigned contours are exactly the polygons acceptance measured against.
      expect(flowCell.contourPoints[0]).toEqual(offered[0]);
      expect(flowCell.contourPoints[1]).toEqual(offered[1]);

      // Single-region contour path
      const box: BoxRect = { x: 60, y: 80, w: 50, h: 70 };
      const singleChamber: BoxRect = { x: 40, y: 60, w: 120, h: 140 };
      const singleContour = ovalContour(100, 130, 60, 70);
      let offeredContour: Point2D[] | undefined;
      let offeredBox: BoxRect | undefined;
      const single = resolveBubbleLayoutsDetailed({
        pageWidth: 400,
        pageHeight: 400,
        boxes: [box],
        carriers: [singleChamber],
        proposals: [singleChamber],
        shapes: [],
        curvatures: [{ isRounded: true, borderRadius: 30 }],
        contours: [singleContour],
        directions: ['h'],
        accept: (_index, proposed, _ratio, proposedContour) => {
          offeredBox = proposed;
          offeredContour = proposedContour;
          return true;
        },
      });

      expect(offeredContour).toBeDefined();
      expect(single.contourPoints[0]).toEqual(offeredContour);
      expect(single.typesetBoxes[0]).toEqual(offeredBox);
      // Contour is chamber geometry translated into the assigned box's local frame.
      const shifted = singleContour.map((p) => ({ x: p.x - offeredBox!.x, y: p.y - offeredBox!.y }));
      expect(offeredContour).toEqual(shifted);
    });

    it('groups unlinked regions that extracted the same chamber contour, partitions and keeps both', () => {
      // Two side-by-side utterances in one chamber. The engine left their carriers and
      // proposals unlinked (low IoU, distinct proposals) — the historical grouping miss
      // that produced incoherent clamped slivers — but both extracted the chamber contour.
      const left: BoxRect = { x: 55, y: 120, w: 45, h: 80 };
      const right: BoxRect = { x: 150, y: 120, w: 45, h: 80 };
      const leftCarrier: BoxRect = { x: 50, y: 115, w: 55, h: 90 };
      const rightCarrier: BoxRect = { x: 145, y: 115, w: 55, h: 90 };
      const chamberContour = ovalContour(115, 155, 85, 110);
      let diagnostics = { single: -1, xy: -1, fallback: -1 };
      const detailed = resolveBubbleLayoutsDetailed({
        pageWidth: 400,
        pageHeight: 400,
        boxes: [left, right],
        carriers: [leftCarrier, rightCarrier],
        proposals: [leftCarrier, rightCarrier],
        shapes: [],
        curvatures: [{ isRounded: true, borderRadius: 40 }, { isRounded: true, borderRadius: 40 }],
        contours: [chamberContour, chamberContour.map((p) => ({ ...p }))],
        directions: ['h', 'h'],
        accept: () => true,
        onDiagnostics: (counts) => { diagnostics = counts; },
      });

      expect(diagnostics.xy).toBe(2);
      expect(diagnostics.single).toBe(0);
      expect(detailed.typesetBoxes[0]).toBeDefined();
      expect(detailed.typesetBoxes[1]).toBeDefined();
      // Siblings partition the chamber instead of clamping against each other.
      expect(detailed.typesetBoxes[0]!.x + detailed.typesetBoxes[0]!.w + 6)
        .toBeLessThanOrEqual(detailed.typesetBoxes[1]!.x);
      for (const contour of detailed.contourPoints) {
        expect(contour).toBeDefined();
      }
    });

    it('does not group regions whose contours occupy different areas', () => {
      const left: BoxRect = { x: 30, y: 120, w: 45, h: 80 };
      const right: BoxRect = { x: 250, y: 120, w: 45, h: 80 };
      let diagnostics = { single: -1, xy: -1, fallback: -1 };
      resolveBubbleLayoutsDetailed({
        pageWidth: 400,
        pageHeight: 400,
        boxes: [left, right],
        carriers: [{ x: 20, y: 110, w: 65, h: 100 }, { x: 240, y: 110, w: 65, h: 100 }],
        proposals: [{ x: 20, y: 110, w: 65, h: 100 }, { x: 240, y: 110, w: 65, h: 100 }],
        shapes: [],
        curvatures: [{ isRounded: true, borderRadius: 30 }, { isRounded: true, borderRadius: 30 }],
        contours: [ovalContour(55, 160, 35, 55), ovalContour(275, 160, 35, 55)],
        directions: ['h', 'h'],
        accept: () => true,
        onDiagnostics: (counts) => { diagnostics = counts; },
      });
      expect(diagnostics.single).toBe(2);
      expect(diagnostics.xy).toBe(0);
    });

    it('does not group distant captions into a shared bubble', () => {
      const W = 500, H = 400;
      const data = new Uint8ClampedArray(W * H * 4).fill(40);
      // Bubble 1 on left (center 100, 150, radius 40)
      // Bubble 2 on right (center 350, 150, radius 40)
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const inLeft = (x - 100) ** 2 + (y - 150) ** 2 <= 40 ** 2;
          const inRight = (x - 350) ** 2 + (y - 150) ** 2 <= 40 ** 2;
          if (inLeft || inRight) {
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
      const boxRight: BoxRect = { x: 340, y: 140, w: 20, h: 20 };
      const boxes = [boxLeft, boxRight];

      const geom = HeuristicBubbleEngine.buildGeometry(image, boxes);
      // Independent bubbles keep null proposal identities (not grouped into multi-utterance)
      expect(geom.tier).toBe('heuristic');
      expect(geom.proposals[0]).toBeNull();
      expect(geom.proposals[1]).toBeNull();
    });

  });
});

describe('contour-owned typeset box (tier-blind chamber evidence)', () => {
  /** @param radiusX - Oval half width. @param radiusY - Oval half height. @returns Synthetic 24-point oval contour. */
  function oval(radiusX: number, radiusY: number, centerX = 250, centerY = 250): Point2D[] {
    const points: Point2D[] = [];
    for (let step = 0; step < 24; step++) {
      const angle = (step / 24) * Math.PI * 2;
      points.push({
        x: Math.round(centerX + radiusX * Math.cos(angle)),
        y: Math.round(centerY + radiusY * Math.sin(angle)),
      });
    }
    return points;
  }

  it.each([
    {
      name: 'uses the traced contour for a region with no chamber proposal',
      textBox: { x: 220, y: 120, w: 60, h: 260 } as BoxRect,
      tightCarrier: { x: 218, y: 118, w: 64, h: 264 } as BoxRect,
      contour: oval(110, 170),
      minWidthFactor: 3,
      minHeightFactor: 1.2,
    },
    {
      name: 'accepts a sparse text carrier inside a large real balloon',
      // A short line in a big balloon can be >10x the carrier area without being a leak.
      // The old carrier-relative ratio rejected this and pinned text to the tight text box.
      textBox: { x: 220, y: 220, w: 60, h: 60 } as BoxRect,
      tightCarrier: { x: 218, y: 218, w: 64, h: 64 } as BoxRect,
      contour: oval(125, 125),
      minWidthFactor: 3,
      minHeightFactor: 3,
    },
  ])('$name', ({ textBox, tightCarrier, contour, minWidthFactor, minHeightFactor }) => {
    const accept = vi.fn((_index: number, _proposed: BoxRect, _ratio?: number, _contourPoints?: Point2D[]) => true);
    const detailed = resolveBubbleLayoutsDetailed({
      pageWidth: 500,
      pageHeight: 500,
      boxes: [textBox],
      carriers: [tightCarrier],
      proposals: [null],
      shapes: [],
      curvatures: [{ isRounded: true, borderRadius: 90 }],
      contours: [contour],
      directions: ['h'],
      accept,
    });

    const box = detailed.typesetBoxes[0]!;
    expect(box).toBeDefined();
    expect(box.w).toBeGreaterThan(tightCarrier.w * minWidthFactor);
    expect(box.h).toBeGreaterThan(tightCarrier.h * minHeightFactor);
    expect(accept.mock.calls[0][1]).toMatchObject({ w: box.w, h: box.h });
    expect(accept.mock.calls[0][3]).toHaveLength(contour.length);
  });

  it('rejects a contour that leaked into the page background', () => {
    const textBox: BoxRect = { x: 220, y: 120, w: 60, h: 260 };
    const tightCarrier: BoxRect = { x: 218, y: 118, w: 64, h: 264 };
    const leaked = oval(240, 240);
    const accept = vi.fn((_index: number, _proposed: BoxRect, _ratio?: number, _contour?: Point2D[]) => true);

    const detailed = resolveBubbleLayoutsDetailed({
      pageWidth: 500,
      pageHeight: 500,
      boxes: [textBox],
      carriers: [tightCarrier],
      proposals: [null],
      shapes: [],
      curvatures: [{ isRounded: true, borderRadius: 90 }],
      contours: [leaked],
      directions: ['h'],
      accept,
    });

    // Leaked components must not define the box: falls back to the carrier-derived box.
    expect(detailed.typesetBoxes[0]).toEqual(computeTypesetBox(textBox, tightCarrier, false, 500, true));
    // The rejected contour must not be forwarded to acceptance or returned for typesetting.
    expect(accept.mock.calls[0][3]).toBeUndefined();
    expect(detailed.contourPoints[0]).toBeUndefined();
  });

  it('does not group separate regions that carry the same leaked page contour', () => {
    const left: BoxRect = { x: 60, y: 80, w: 80, h: 120 };
    const right: BoxRect = { x: 300, y: 80, w: 80, h: 120 };
    const leftCarrier: BoxRect = { x: 40, y: 60, w: 120, h: 160 };
    const rightCarrier: BoxRect = { x: 280, y: 60, w: 120, h: 160 };
    const leaked = oval(240, 240);
    let diagnostics = { single: -1, xy: -1, fallback: -1 };
    const detailed = resolveBubbleLayoutsDetailed({
      pageWidth: 500,
      pageHeight: 500,
      boxes: [left, right],
      carriers: [leftCarrier, rightCarrier],
      proposals: [leftCarrier, rightCarrier],
      shapes: [],
      curvatures: [{ isRounded: true, borderRadius: 40 }, { isRounded: true, borderRadius: 40 }],
      contours: [leaked, leaked],
      directions: ['h', 'h'],
      accept: () => true,
      onDiagnostics: (counts) => { diagnostics = counts; },
    });

    expect(diagnostics).toEqual({ single: 2, xy: 0, fallback: 0 });
    expect(detailed.contourPoints[0]).toBeUndefined();
    expect(detailed.contourPoints[1]).toBeUndefined();
    expect(detailed.typesetBoxes[0]).toEqual(computeTypesetBox(left, leftCarrier, false, 500, false));
    expect(detailed.typesetBoxes[1]).toEqual(computeTypesetBox(right, rightCarrier, false, 500, false));
  });

  it('rejects a leaked shared contour on the multi-region noise-guard path', () => {
    const dominant: BoxRect = { x: 150, y: 160, w: 120, h: 80 };
    const fragment: BoxRect = { x: 160, y: 245, w: 40, h: 20 };
    const carrier: BoxRect = { x: 140, y: 150, w: 140, h: 125 };
    const sharedProposal: BoxRect = { ...carrier };
    const leaked = oval(240, 240);
    const offered: Array<Point2D[] | undefined> = [];
    const detailed = resolveBubbleLayoutsDetailed({
      pageWidth: 500,
      pageHeight: 500,
      boxes: [dominant, fragment],
      carriers: [carrier, carrier],
      proposals: [sharedProposal, sharedProposal],
      shapes: [],
      curvatures: [{ isRounded: true, borderRadius: 40 }, { isRounded: true, borderRadius: 40 }],
      contours: [leaked, leaked],
      directions: ['h', 'h'],
      accept: (index, _proposed, _ratio, proposedContour) => {
        offered[index] = proposedContour;
        return true;
      },
    });

    expect(detailed.typesetBoxes[0]).toBeDefined();
    expect(detailed.typesetBoxes[1]).toBeDefined();
    for (let index = 0; index < 2; index++) {
      const contour = offered[index];
      expect(contour).toBeDefined();
      const box = detailed.typesetBoxes[index]!;
      const xs = contour!.map((p) => p.x);
      const ys = contour!.map((p) => p.y);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(box.w + 2);
      expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(box.h + 2);
      expect(detailed.contourPoints[index]).toEqual(contour);
    }
  });

  it('produces the same box for the same contour regardless of proposal identity', () => {
    const textBox: BoxRect = { x: 220, y: 120, w: 60, h: 260 };
    const carrierBox: BoxRect = { x: 130, y: 60, w: 240, h: 380 };
    const contour = oval(110, 170);
    /** @param proposal - Chamber proposal identity for this run. @returns Resolved box. */
    const run = (proposal: BoxRect | null) => resolveBubbleLayoutsDetailed({
      pageWidth: 500,
      pageHeight: 500,
      boxes: [textBox],
      carriers: [carrierBox],
      proposals: [proposal],
      shapes: [],
      curvatures: [{ isRounded: true, borderRadius: 90 }],
      contours: [contour],
      directions: ['h'],
      accept: () => true,
    }).typesetBoxes[0];

    expect(run(null)).toEqual(run(carrierBox));
  });

  it('accepts a contour covering exactly 80% of the page and rejects one covering more', () => {
    const textBox: BoxRect = { x: 220, y: 120, w: 60, h: 260 };
    const tightCarrier: BoxRect = { x: 218, y: 118, w: 64, h: 264 };
    const atLimit: Point2D[] = [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 400 }, { x: 0, y: 400 }];
    const overLimit: Point2D[] = [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 401 }, { x: 0, y: 401 }];
    /** @param contour - Traced chamber polygon. @returns Resolved typeset box. */
    const run = (contour: Point2D[]) => resolveBubbleLayoutsDetailed({
      pageWidth: 500,
      pageHeight: 500,
      boxes: [textBox],
      carriers: [tightCarrier],
      proposals: [null],
      shapes: [],
      curvatures: [{ isRounded: true, borderRadius: 90 }],
      contours: [contour],
      directions: ['h'],
      accept: () => true,
    }).typesetBoxes[0];

    expect(run(atLimit)).toMatchObject({ w: 500, h: 400 });
    expect(run(overLimit)).toEqual(computeTypesetBox(textBox, tightCarrier, false, 500, true));
  });
});

describe('overlap helpers', () => {
  it('treats an intersection at exactly 35% of the smaller box as significant', () => {
    const a = { x: 0, y: 0, w: 100, h: 100 };
    const b = { x: 65, y: 0, w: 100, h: 100 };

    expect(significantOverlap(a, b)).toBe(true);
    expect(significantOverlap(a, { ...b, x: 66 })).toBe(false);
  });

  it('returns false for zero-area boxes and disjoint boxes', () => {
    expect(significantOverlap({ x: 0, y: 0, w: 0, h: 100 }, { x: 0, y: 0, w: 100, h: 100 })).toBe(false);
    expect(significantOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 20, w: 10, h: 10 })).toBe(false);
  });

});
