import { describe, expect, it } from 'vitest';
import { anchorFlowCells, clipHalfPlane, flowCells } from './voronoiPartition';
import { pointInPolygon, segmentsIntersect } from './polygonMath';
import type { Point2D } from '../../../shared/utils/geometry';

/**
 * Three-lobe balloon contour measured on a real page (a tall joined bubble holding three stacked
 * utterances). The topological split returns three cells for this contour, but one of them spans two
 * lobes, so the layout used to place the middle utterance outside the balloon.
 */
const THREE_LOBE_CONTOUR: Point2D[] = [
  [1, 163], [1, 21], [3, 19], [3, 15], [9, 9], [15, 5], [19, 5], [27, 1], [53, 1], [55, 3],
  [77, 9], [94, 29], [94, 33], [100, 45], [102, 67], [100, 69], [100, 77], [98, 79], [96, 89],
  [88, 103], [88, 107], [100, 119], [110, 137], [112, 149], [114, 151], [114, 167], [116, 169],
  [114, 173], [114, 189], [112, 191], [112, 196], [110, 198], [110, 204], [108, 206], [104, 222],
  [100, 230], [92, 238], [92, 240], [104, 252], [108, 262], [108, 268], [110, 270], [108, 334],
  [106, 336], [104, 356], [102, 358], [100, 368], [96, 374], [96, 378], [88, 388], [84, 388],
  [82, 390], [15, 390], [13, 388], [9, 388], [3, 382], [3, 378], [1, 376],
].map(([x, y]) => ({ x, y }));

const THREE_ANCHORS: Point2D[] = [
  { x: 42.5, y: 58 },
  { x: 52, y: 175.5 },
  { x: 48, y: 318 },
];

/**
 * Tall joined balloon measured on image8 (three stacked utterances). Its only reflex vertices sit
 * on the right wall, so the topological split can separate the anchors with a full-height strip.
 * The donor's anchor bisectors are the intended fallback and produce horizontal bands.
 */
const TALL_BALLOON_CONTOUR: Point2D[] = [
  [20, 0], [60, 0], [70, 8], [77, 8], [92, 23], [102, 49], [102, 71], [100, 75],
  [100, 83], [87, 105], [97, 113], [107, 128], [112, 139], [115, 165], [117, 169], [115, 173],
  [115, 191], [110, 203], [110, 210], [95, 240], [100, 244], [110, 263], [110, 330], [107, 334],
  [105, 356], [97, 379], [90, 390], [0, 390], [-3, 386], [-3, 375], [0, 371], [0, 15],
].map(([x, y]) => ({ x, y }));

const TALL_BALLOON_ANCHORS: Point2D[] = [
  { x: 49, y: 320 },
  { x: 53, y: 177.5 },
  { x: 43.5, y: 60 },
];

/** Axis-aligned rectangle contour. */
function rect(width: number, height: number): Point2D[] {
  return [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
}

describe('clipHalfPlane', () => {
  const square: Point2D[] = rect(10, 10);

  it('returns an empty polygon for empty input', () => {
    expect(clipHalfPlane([], { x: 1, y: 0 }, 0)).toEqual([]);
  });

  it('keeps a polygon fully inside the half-plane', () => {
    expect(clipHalfPlane(square, { x: 1, y: 0 }, 20)).toEqual(square);
  });

  it('returns an empty polygon when every vertex is outside', () => {
    expect(clipHalfPlane(square, { x: 1, y: 0 }, -5)).toEqual([]);
  });

  it('inserts intersection points where edges cross the half-plane', () => {
    expect(clipHalfPlane(square, { x: 1, y: 0 }, 5)).toEqual([
      { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 10 }, { x: 0, y: 10 },
    ]);
  });

  it('ignores a degenerate zero-length edge when clipping', () => {
    const withDuplicate: Point2D[] = [
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 },
    ];
    expect(clipHalfPlane(withDuplicate, { x: 1, y: 0 }, 5)).toEqual([
      { x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 10 }, { x: 0, y: 10 },
    ]);
  });
});

describe('flowCells', () => {
  it('separates three stacked lobes of one joined balloon', () => {
    const cells = flowCells(118, 391, THREE_ANCHORS, THREE_LOBE_CONTOUR);
    expect(cells).toHaveLength(3);
    for (let i = 0; i < cells.length; i++) {
      expect(pointInPolygon(cells[i], THREE_ANCHORS[i])).toBe(true);
    }
    // Cells may share bounding boxes along diagonal necks; what matters is that no point of the
    // balloon is claimed by two cells.
    const xs = THREE_LOBE_CONTOUR.map((point) => point.x);
    const ys = THREE_LOBE_CONTOUR.map((point) => point.y);
    let shared = 0;
    for (let y = Math.min(...ys); y <= Math.max(...ys); y += 8) {
      for (let x = Math.min(...xs); x <= Math.max(...xs); x += 8) {
        const point = { x, y };
        if (!pointInPolygon(THREE_LOBE_CONTOUR, point)) continue;
        const owners = cells.filter((cell) => pointInPolygon(cell, point)).length;
        if (owners > 1) shared += 1;
      }
    }
    expect(shared).toBe(0);
  });

  it('falls back to horizontal anchor bands when a topological lobe spans the whole balloon', () => {
    const cells = flowCells(117, 391, TALL_BALLOON_ANCHORS, TALL_BALLOON_CONTOUR);
    expect(cells).toHaveLength(3);
    const contourHeight = Math.max(...TALL_BALLOON_CONTOUR.map((point) => point.y))
      - Math.min(...TALL_BALLOON_CONTOUR.map((point) => point.y));
    const cellCenters = cells.map((cell) => {
      const ys = cell.map((point) => point.y);
      expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(contourHeight * 0.85);
      return ys.reduce((sum, y) => sum + y, 0) / ys.length;
    });
    // Anchors are ordered bottom, middle, top; horizontal bands must follow that order.
    expect(cellCenters[0]).toBeGreaterThan(cellCenters[1]);
    expect(cellCenters[1]).toBeGreaterThan(cellCenters[2]);
    for (let i = 0; i < cells.length; i++) {
      expect(pointInPolygon(cells[i], TALL_BALLOON_ANCHORS[i])).toBe(true);
    }
  });

  it('still partitions two anchors inside a plain rectangle', () => {
    const cells = anchorFlowCells(200, 100, [{ x: 50, y: 50 }, { x: 150, y: 50 }]);
    expect(cells).toHaveLength(2);
    expect(pointInPolygon(cells[0], { x: 50, y: 50 })).toBe(true);
    expect(pointInPolygon(cells[1], { x: 150, y: 50 })).toBe(true);
  });

  it('returns no cells for zero anchors', () => {
    expect(flowCells(100, 100, [])).toEqual([]);
    expect(flowCells(100, 100, [], rect(100, 100))).toEqual([]);
  });

  it('returns the whole container for a single anchor', () => {
    const anchor = { x: 50, y: 50 };
    const plain = flowCells(100, 100, [anchor]);
    expect(plain).toHaveLength(1);
    expect(pointInPolygon(plain[0], anchor)).toBe(true);
    const contour = rect(100, 100);
    const withContour = flowCells(100, 100, [anchor], contour);
    expect(withContour).toHaveLength(1);
    expect(withContour[0]).toEqual(contour);
  });

  it('partitions anchors that sit outside the contour', () => {
    const cells = flowCells(100, 100, [{ x: -10, y: 50 }, { x: 110, y: 50 }], rect(100, 100));
    expect(cells).toHaveLength(2);
    expect(Math.max(...cells[0].map((p) => p.x))).toBeCloseTo(47, 4);
    expect(Math.min(...cells[1].map((p) => p.x))).toBeCloseTo(53, 4);
    expect(pointInPolygon(cells[0], { x: 10, y: 50 })).toBe(true);
    expect(pointInPolygon(cells[1], { x: 90, y: 50 })).toBe(true);
  });

  it.each([
    { name: 'empty contour', contour: [] as Point2D[] },
    { name: 'contour with fewer than three points', contour: [{ x: 0, y: 0 }, { x: 10, y: 10 }] },
  ])('falls back to the container rectangle for an $name', ({ contour }) => {
    const cells = flowCells(100, 100, [{ x: 25, y: 50 }, { x: 75, y: 50 }], contour);
    expect(cells).toHaveLength(2);
    expect(Math.max(...cells[0].map((p) => p.x))).toBeCloseTo(47, 4);
    expect(Math.min(...cells[1].map((p) => p.x))).toBeCloseTo(53, 4);
  });

  it('clips cells to zero-width and zero-height containers', () => {
    const zeroWidth = flowCells(0, 100, [{ x: 0, y: 25 }, { x: 0, y: 75 }]);
    expect(zeroWidth).toHaveLength(2);
    expect(zeroWidth[0].every((p) => p.y <= 47)).toBe(true);
    expect(zeroWidth[1].every((p) => p.y >= 53)).toBe(true);
    const zeroHeight = flowCells(100, 0, [{ x: 25, y: 0 }, { x: 75, y: 0 }]);
    expect(zeroHeight).toHaveLength(2);
    expect(zeroHeight[0].every((p) => p.x <= 47)).toBe(true);
    expect(zeroHeight[1].every((p) => p.x >= 53)).toBe(true);
  });

  it('treats a touching endpoint as an intersection (donor parity)', () => {
    // Donor parity: Koharu `segments_intersect` treats an endpoint on the other segment as a
    // crossing. A diagonal that touches the contour is not a valid split.
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 10 })).toBe(true);
  });

  it('reports disjoint, parallel, and collinear segments correctly', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }, { x: 10, y: 10 })).toBe(false);
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 5 }, { x: 10, y: 5 })).toBe(false);
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 15, y: 0 })).toBe(true);
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 15, y: 0 }, { x: 25, y: 0 })).toBe(false);
  });
});

describe('anchorFlowCells', () => {
  it('clips cells to the supplied contour', () => {
    const contour: Point2D[] = [
      { x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 20, y: 80 },
    ];
    const cells = anchorFlowCells(100, 100, [{ x: 35, y: 50 }, { x: 65, y: 50 }], contour);
    expect(cells).toHaveLength(2);
    expect(cells[0].every((p) => p.x >= 20 && p.x <= 47 && p.y >= 20 && p.y <= 80)).toBe(true);
    expect(cells[1].every((p) => p.x >= 53 && p.x <= 80 && p.y >= 20 && p.y <= 80)).toBe(true);
    expect(pointInPolygon(cells[0], { x: 35, y: 50 })).toBe(true);
    expect(pointInPolygon(cells[1], { x: 65, y: 50 })).toBe(true);
  });

  it('returns the whole container for a single anchor', () => {
    expect(anchorFlowCells(100, 100, [{ x: 50, y: 50 }])).toEqual([rect(100, 100)]);
  });

  it('splits coincident anchors into horizontal strips in a wide container', () => {
    const cells = anchorFlowCells(100, 100, [{ x: 50, y: 50 }, { x: 50, y: 50 }]);
    expect(cells).toHaveLength(2);
    expect(Math.max(...cells[0].map((p) => p.x))).toBeCloseTo(50, 4);
    expect(Math.min(...cells[1].map((p) => p.x))).toBeCloseTo(50, 4);
    expect(Math.min(...cells[0].map((p) => p.x))).toBeCloseTo(0, 4);
    expect(Math.max(...cells[1].map((p) => p.x))).toBeCloseTo(100, 4);
  });

  it('splits coincident anchors into vertical strips in a tall container', () => {
    const cells = anchorFlowCells(100, 200, [{ x: 50, y: 100 }, { x: 50, y: 100 }]);
    expect(cells).toHaveLength(2);
    expect(Math.max(...cells[0].map((p) => p.y))).toBeCloseTo(100, 4);
    expect(Math.min(...cells[1].map((p) => p.y))).toBeCloseTo(100, 4);
  });

  it('applies a custom siblingGap between cells', () => {
    const anchors = [{ x: 25, y: 50 }, { x: 75, y: 50 }];
    const defaultCells = anchorFlowCells(100, 100, anchors);
    const wideGapCells = anchorFlowCells(100, 100, anchors, undefined, 20);
    expect(Math.max(...defaultCells[0].map((p) => p.x))).toBeCloseTo(47, 4);
    expect(Math.min(...defaultCells[1].map((p) => p.x))).toBeCloseTo(53, 4);
    expect(Math.max(...wideGapCells[0].map((p) => p.x))).toBeCloseTo(40, 4);
    expect(Math.min(...wideGapCells[1].map((p) => p.x))).toBeCloseTo(60, 4);
  });
});
