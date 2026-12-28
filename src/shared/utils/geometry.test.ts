import { describe, it, expect } from 'vitest';
import type { Point2D } from './geometry';
import {
  calculateBoundingBox,
  calculateAabb,
  calculateBoxTiltDegrees,
  calculateRotationAngle,
  computeConvexHull,
  computeMinAreaRect,
  distanceToSegment,
  getQuadrilateralFontSize,
  getQuadrilateralStructure,
  Graph,
  polygonArea,
  polygonDistance,
  polygonsIntersect,
  quadrilateralCanMergeRegion,
  rectDistance,
  sortQuadPoints,
  splitTextRegion,
  Quadrilateral,
} from './geometry';

const rotatedBox = (cx: number, cy: number, w: number, h: number, deg: number): Point2D[] => {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y]) => ({
    x: cx + x * cos - y * sin,
    y: cy + x * sin + y * cos,
  }));
};

const rect = (x: number, y: number, w = 20, h = 20): Quadrilateral =>
  new Quadrilateral([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]);

describe('Geometry Utilities', () => {
  describe('calculateBoundingBox', () => {
    it('calculates bounds for a perfectly straight box', () => {
      const straightBox: Point2D[] = [
        {x: 0, y: 0},    // top-left
        {x: 100, y: 0},  // top-right
        {x: 100, y: 50}, // bottom-right
        {x: 0, y: 50}    // bottom-left
      ];
      
      const box = calculateBoundingBox(straightBox);
      expect(box.x).toBe(0);
      expect(box.y).toBe(0);
      expect(box.width).toBe(100);
      expect(box.height).toBe(50);
      expect(box.centerX).toBe(50);
      expect(box.centerY).toBe(25);
    });

    it('calculates bounds for a slanted box (45 degrees)', () => {
      // Math.sqrt(50^2 + 50^2) = ~70.71
      const slantedBox: Point2D[] = [
        {x: 50, y: 0},     // top-left (tilted up)
        {x: 100, y: 50},   // top-right
        {x: 50, y: 100},   // bottom-right
        {x: 0, y: 50}      // bottom-left
      ];
      
      const box = calculateBoundingBox(slantedBox);
      expect(box.width).toBeCloseTo(70.71, 1);
      expect(box.height).toBeCloseTo(70.71, 1);
      expect(box.centerX).toBe(50);
      expect(box.centerY).toBe(50);
    });

    it('returns a zero box for fewer than three points or null', () => {
      const zero = { x: 0, y: 0, width: 0, height: 0, centerX: 0, centerY: 0 };
      expect(calculateBoundingBox([])).toEqual(zero);
      expect(calculateBoundingBox([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toEqual(zero);
      expect(calculateBoundingBox(null as unknown as Point2D[])).toEqual(zero);
    });

    it('uses the AABB branch for more than four points', () => {
      const box = calculateBoundingBox([
        { x: 10, y: 20 }, { x: 50, y: 10 }, { x: 70, y: 60 }, { x: 30, y: 80 }, { x: 5, y: 40 },
      ]);
      expect(box).toEqual({ x: 5, y: 10, width: 65, height: 70, centerX: 37.5, centerY: 45 });
    });

    it('takes the longer top/bottom and left/right edges', () => {
      const box = calculateBoundingBox([
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 120, y: 50 }, { x: 0, y: 50 },
      ]);
      expect(box.x).toBe(0);
      expect(box.y).toBe(0);
      expect(box.width).toBe(120);
      expect(box.height).toBeCloseTo(Math.hypot(20, 50), 5);
      expect(box.centerX).toBe(55);
      expect(box.centerY).toBe(25);
    });
  });

  describe('calculateBoxTiltDegrees (XianScan calculate_box_angle port)', () => {
    const uprightColumn: Point2D[] = [
      { x: 100, y: 100 }, { x: 140, y: 100 }, { x: 140, y: 400 }, { x: 100, y: 400 },
    ];

    it('reports an upright column as level', () => {
      expect(calculateBoxTiltDegrees(uprightColumn)).toBe(0);
    });

    it('reports a tilted vertical column as level, never as its complement', () => {
      // Exactly what the detector emits for a 15 degree column: `orderRectCorners` labels the
      // leftmost corner TL, which for a rotated column is its physical bottom-left, so the leading
      // edge is the long edge and a raw atan2 returns the ~75 degree complement.
      const tilted: Point2D[] = [
        { x: 22.4, y: 389.8 }, { x: 100, y: 100 }, { x: 138.6, y: 110.4 }, { x: 61.0, y: 400.2 },
      ];
      expect(Math.abs(calculateRotationAngle(tilted) * 180 / Math.PI)).toBeGreaterThan(45);
      expect(calculateBoxTiltDegrees(tilted)).toBe(0);
    });

    it('reports a tilted horizontal row as its real tilt', () => {
      const tiltedRow: Point2D[] = [
        { x: 100, y: 100 }, { x: 296.9, y: 134.7 }, { x: 289.9, y: 174.5 }, { x: 93.0, y: 139.8 },
      ];
      expect(Math.abs(calculateBoxTiltDegrees(tiltedRow))).toBeCloseTo(10, 0);
    });

    it('reports diagonal artwork as level so it cannot trigger the tilt filters', () => {
      const diagonal: Point2D[] = [
        { x: 100, y: 100 }, { x: 140, y: 106 }, { x: -50, y: 390 }, { x: -90, y: 384 },
      ];
      expect(calculateBoxTiltDegrees(diagonal)).toBe(0);
    });

    it('is independent of the corner the polygon starts at', () => {
      const row: Point2D[] = [
        { x: 100, y: 100 }, { x: 296.9, y: 134.7 }, { x: 289.9, y: 174.5 }, { x: 93.0, y: 139.8 },
      ];
      const rotatedStart = [row[2], row[3], row[0], row[1]];
      expect(calculateBoxTiltDegrees(rotatedStart)).toBeCloseTo(calculateBoxTiltDegrees(row), 6);
    });

    it('ignores baseline jitter below the measurement floor', () => {
      const almostLevel: Point2D[] = [
        { x: 0, y: 0 }, { x: 200, y: 1 }, { x: 200, y: 41 }, { x: 0, y: 40 },
      ];
      expect(calculateBoxTiltDegrees(almostLevel)).toBe(0);
    });

    it('measures tilt in the vertical branch and damps jitter only on compact columns', () => {
      expect(calculateBoxTiltDegrees(rotatedBox(150, 250, 40, 300, 5))).toBeCloseTo(5, 5);
      expect(calculateBoxTiltDegrees(rotatedBox(150, 250, 40, 300, -5))).toBeCloseTo(-5, 5);
      expect(calculateBoxTiltDegrees(rotatedBox(150, 250, 100, 300, 5))).toBe(0);
      expect(calculateBoxTiltDegrees(rotatedBox(150, 250, 300 / 3.5, 300, 5))).toBe(0);
      expect(calculateBoxTiltDegrees(rotatedBox(150, 250, 300 / 3.6, 300, 5))).toBeCloseTo(5, 5);
    });

    it('damps horizontal jitter on compact rows but keeps elongated rows', () => {
      expect(calculateBoxTiltDegrees(rotatedBox(150, 150, 100, 100, 5))).toBe(0);
      expect(calculateBoxTiltDegrees(rotatedBox(150, 150, 300, 40, 5))).toBeCloseTo(5, 5);
    });

    it('applies the measurable tilt floor and the 45-degree diagonal clamp', () => {
      expect(calculateBoxTiltDegrees(rotatedBox(150, 150, 300, 40, 1.4))).toBe(0);
      expect(calculateBoxTiltDegrees(rotatedBox(150, 150, 300, 40, 1.6))).toBeCloseTo(1.6, 5);
      expect(calculateBoxTiltDegrees(rotatedBox(150, 150, 300, 40, 45))).toBeCloseTo(45, 5);
      expect(calculateBoxTiltDegrees(rotatedBox(150, 150, 300, 40, 46))).toBe(0);
    });

    it('returns 0 for non-quad or null input', () => {
      expect(calculateBoxTiltDegrees([])).toBe(0);
      expect(calculateBoxTiltDegrees(null as unknown as Point2D[])).toBe(0);
      expect(calculateBoxTiltDegrees([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }, { x: 2, y: 2 }])).toBe(0);
    });
  });

  describe('calculateRotationAngle', () => {
    it('returns 0 for a straight horizontal line', () => {
      const box: Point2D[] = [{x: 0, y: 0}, {x: 100, y: 0}, {x: 100, y: 50}, {x: 0, y: 50}];
      expect(calculateRotationAngle(box)).toBe(0);
    });

    it.each([
      ['45 degrees', [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 20 }, { x: -10, y: 10 }], Math.PI / 4],
      ['-45 degrees', [{ x: 0, y: 10 }, { x: 10, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 20 }], -Math.PI / 4],
    ])('calculates the correct angle for %s tilt', (_label, box, expected) => {
      expect(calculateRotationAngle(box)).toBeCloseTo(expected, 3);
    });

    it('returns 0 for non-quad or null input', () => {
      expect(calculateRotationAngle([])).toBe(0);
      expect(calculateRotationAngle(null as unknown as Point2D[])).toBe(0);
      expect(calculateRotationAngle([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 0 }])).toBe(0);
    });

    it('returns pi for a 180-degree flipped box', () => {
      const box: Point2D[] = [{ x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 50 }, { x: 100, y: 50 }];
      expect(calculateRotationAngle(box)).toBeCloseTo(Math.PI, 5);
    });
  });

  describe('splitTextRegion (Kruskal MST)', () => {
    it('splits disconnected regions accurately based on Cotrans algorithm', () => {
      // Box 1 and Box 2 are very close (should merge)
      const b1 = [{x: 0, y: 0}, {x: 20, y: 0}, {x: 20, y: 20}, {x: 0, y: 20}];
      const b2 = [{x: 22, y: 0}, {x: 42, y: 0}, {x: 42, y: 20}, {x: 22, y: 20}];
      
      // Box 3 is very far away (should be split)
      const b3 = [{x: 200, y: 200}, {x: 220, y: 200}, {x: 220, y: 220}, {x: 200, y: 220}];

      const polygons = [b1, b2, b3];
      const quads = polygons.map(p => new Quadrilateral(p));
      const connectedIndices = new Set([0, 1, 2]);

      const groups = splitTextRegion(quads, connectedIndices);
      
      // Expect it to split into two groups: [0, 1] and [2]
      expect(groups.length).toBe(2);
      
      const groupArrays = groups.map(g => Array.from(g).sort((a, b) => a - b));
      // Sort by first element to ensure consistent test order
      groupArrays.sort((a, b) => a[0] - b[0]);
      
      expect(groupArrays[0]).toEqual([0, 1]);
      expect(groupArrays[1]).toEqual([2]);
    });
    
    it('keeps a single box as one region', () => {
      const b1 = [{x: 0, y: 0}, {x: 20, y: 0}, {x: 20, y: 20}, {x: 0, y: 20}];
      const quads = [new Quadrilateral(b1)];
      const connectedIndices = new Set([0]);

      const groups = splitTextRegion(quads, connectedIndices);
      expect(groups.length).toBe(1);
      expect(Array.from(groups[0])).toEqual([0]);
    });

    it('splits a far two-box pair and merges a close pair', () => {
      const far = splitTextRegion([rect(0, 0), rect(200, 200)], new Set([0, 1]));
      expect(far.map((g) => Array.from(g))).toEqual([[0], [1]]);

      const close = splitTextRegion([rect(0, 0), rect(22, 0)], new Set([0, 1]));
      expect(close.map((g) => Array.from(g))).toEqual([[0, 1]]);
    });

    it('merges three close boxes into one region', () => {
      const groups = splitTextRegion([rect(0, 0), rect(22, 0), rect(44, 0)], new Set([0, 1, 2]));
      expect(groups.map((g) => Array.from(g))).toEqual([[0, 1, 2]]);
    });

    it('honors a custom gamma for a two-box pair', () => {
      const quads = [rect(0, 0), rect(40, 0)];
      expect(splitTextRegion(quads, new Set([0, 1])).map((g) => Array.from(g))).toEqual([[0], [1]]);
      expect(splitTextRegion(quads, new Set([0, 1]), 2).map((g) => Array.from(g))).toEqual([[0, 1]]);
    });

    it('honors a custom sigma on a three-box component', () => {
      const quads = [rect(0, 0, 20, 200), rect(0, 150, 20, 200), rect(22, 0, 20, 200)];
      expect(splitTextRegion(quads, new Set([0, 1, 2])).map((g) => Array.from(g))).toEqual([[0, 1, 2]]);
      expect(splitTextRegion(quads, new Set([0, 1, 2]), 0.5, 0.5).map((g) => Array.from(g))).toEqual([[0, 2], [1]]);
    });

    it('throws on an empty connected index set', () => {
      expect(() => splitTextRegion([rect(0, 0)], new Set())).toThrow(TypeError);
    });
  });

  describe('polygonDistance (shapely-equivalent)', () => {
    it('returns 0 for overlapping polygons', () => {
      const a: Point2D[] = [{x: 0, y: 0}, {x: 20, y: 0}, {x: 20, y: 20}, {x: 0, y: 20}];
      const b: Point2D[] = [{x: 10, y: 10}, {x: 30, y: 10}, {x: 30, y: 30}, {x: 10, y: 30}];
      expect(polygonDistance(a, b)).toBe(0);
    });

    it('returns 0 for a fully contained polygon', () => {
      const outer: Point2D[] = [{x: 0, y: 0}, {x: 100, y: 0}, {x: 100, y: 100}, {x: 0, y: 100}];
      const inner: Point2D[] = [{x: 40, y: 40}, {x: 60, y: 40}, {x: 60, y: 60}, {x: 40, y: 60}];
      expect(polygonDistance(outer, inner)).toBe(0);
    });

    it('returns the gap for separated polygons', () => {
      const a: Point2D[] = [{x: 0, y: 0}, {x: 20, y: 0}, {x: 20, y: 20}, {x: 0, y: 20}];
      const b: Point2D[] = [{x: 30, y: 0}, {x: 50, y: 0}, {x: 50, y: 20}, {x: 30, y: 20}];
      expect(polygonDistance(a, b)).toBeCloseTo(10, 5);
    });

    it('returns 0 for polygons touching on an edge or a vertex', () => {
      const a: Point2D[] = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }];
      const sharedEdge: Point2D[] = [{ x: 20, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 20, y: 20 }];
      const sharedVertex: Point2D[] = [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }];
      expect(polygonDistance(a, sharedEdge)).toBe(0);
      expect(polygonDistance(a, sharedVertex)).toBe(0);
    });

    it('returns the diagonal corner-to-corner gap', () => {
      const a: Point2D[] = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }];
      const b: Point2D[] = [{ x: 30, y: 30 }, { x: 50, y: 30 }, { x: 50, y: 50 }, { x: 30, y: 50 }];
      expect(polygonDistance(a, b)).toBeCloseTo(Math.hypot(10, 10), 5);
    });

    it('measures distance from a degenerate polygon', () => {
      const point: Point2D[] = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
      const box: Point2D[] = [{ x: 10, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }];
      expect(polygonDistance(point, box)).toBe(10);
    });

    it('returns Infinity for two empty polygons', () => {
      expect(polygonDistance([], [])).toBe(Infinity);
    });
  });

  describe('Quadrilateral (Cotrans port)', () => {
    it.each([
      ['vertical', [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 100 }, { x: 0, y: 100 }], 'v'],
      ['horizontal', [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }, { x: 0, y: 20 }], 'h'],
    ])('detects %s text line direction and computes font size from the short axis', (_label, pts, direction) => {
      const q = new Quadrilateral(pts);
      expect(q.direction).toBe(direction);
      expect(q.font_size).toBeCloseTo(20, 5);
    });

    it('normalizes unsorted corner points to [tl, tr, br, bl]', () => {
      const q = new Quadrilateral([{x: 100, y: 20}, {x: 0, y: 0}, {x: 0, y: 20}, {x: 100, y: 0}]);
      expect(q.pts[0]).toEqual({x: 0, y: 0});
      expect(q.pts[1]).toEqual({x: 100, y: 0});
      expect(q.pts[2]).toEqual({x: 100, y: 20});
      expect(q.pts[3]).toEqual({x: 0, y: 20});
    });

    it('reports the structure-vector angle in radians', () => {
      expect(rect(0, 0, 100, 20).angle).toBeCloseTo(Math.PI / 2, 5);
      const diamond = new Quadrilateral([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 20 }, { x: -10, y: 10 }]);
      expect(diamond.angle).toBeCloseTo((3 * Math.PI) / 4, 5);
    });

    it('detects approximate axis alignment and treats degenerate structure as aligned', () => {
      expect(rect(0, 0, 100, 20).isApproximateAxisAligned).toBe(true);
      const diamond = new Quadrilateral([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 20 }, { x: -10, y: 10 }]);
      expect(diamond.isApproximateAxisAligned).toBe(false);
      const degenerate = new Quadrilateral([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }]);
      expect(degenerate.isApproximateAxisAligned).toBe(true);
    });

    it('computes polygon distance between quads', () => {
      expect(rect(0, 0).polyDistance(rect(10, 10))).toBe(0);
      expect(rect(0, 0).polyDistance(rect(30, 0))).toBeCloseTo(10, 5);
    });

    it('measures horizontal left-aligned lines by their top-left corners', () => {
      const a = rect(0, 0, 100, 20);
      const b = rect(0, 30, 100, 20);
      a.assignedDirection = 'h';
      b.assignedDirection = 'h';
      expect(a.distance(b)).toBeCloseTo(30, 5);
    });

    it('measures horizontal right-aligned lines by their top-right corners', () => {
      const a = rect(0, 0, 100, 20);
      const b = rect(-15, 30, 120, 20);
      a.assignedDirection = 'h';
      b.assignedDirection = 'h';
      expect(a.distance(b)).toBeCloseTo(Math.hypot(5, 30), 5);
    });

    it('measures horizontal center-aligned lines by their top midpoints', () => {
      const a = rect(0, 0, 100, 20);
      const b = rect(20, 30, 60, 20);
      a.assignedDirection = 'h';
      b.assignedDirection = 'h';
      expect(a.distance(b)).toBeCloseTo(30, 5);
    });

    it('measures vertical top-aligned lines by their top-left corners', () => {
      const a = rect(0, 0, 20, 100);
      const b = rect(30, 0, 20, 100);
      expect(a.distance(b)).toBeCloseTo(30, 5);
    });

    it('measures vertical bottom-aligned lines by their bottom-right corners', () => {
      const a = rect(0, 0, 20, 100);
      const b = rect(30, -20, 20, 100);
      expect(a.distance(b)).toBeCloseTo(Math.hypot(30, 20), 5);
    });

    it('computes aspect ratio, centroid, and true AABB', () => {
      const horizontal = rect(0, 0, 100, 20);
      expect(horizontal.aspect_ratio).toBeCloseTo(5, 5);
      expect(horizontal.centroid).toEqual({ x: 50, y: 10 });
      expect(horizontal.aabb).toEqual({ x: 0, y: 0, width: 100, height: 20, centerX: 50, centerY: 10 });
      expect(rect(0, 0, 20, 100).aspect_ratio).toBeCloseTo(0.2, 5);
    });

    it('falls back to AABB metrics for non-four-point input', () => {
      const tri = new Quadrilateral([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 }]);
      expect(tri.direction).toBe('h');
      expect(tri.aspect_ratio).toBeCloseTo(0.5, 5);
      expect(tri.font_size).toBe(10);
      expect(tri.centroid).toEqual({ x: 20 / 3, y: 20 / 3 });
      expect(tri.aabb).toEqual({ x: 0, y: 0, width: 10, height: 20, centerX: 5, centerY: 10 });

      const flat = new Quadrilateral([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }]);
      expect(flat.aspect_ratio).toBe(1);
      expect(flat.font_size).toBe(0);
    });
  });

  describe('quadrilateralCanMergeRegion', () => {
    it('merges stacked axis-aligned lines with aligned centers', () => {
      expect(quadrilateralCanMergeRegion(rect(0, 0, 100, 20), rect(0, 22, 100, 20))).toBe(true);
    });

    it('rejects lines beyond the connection gap', () => {
      expect(quadrilateralCanMergeRegion(rect(0, 0, 100, 20), rect(500, 0, 100, 20))).toBe(false);
    });

    it('rejects lines whose font sizes differ beyond the ratio tolerance', () => {
      expect(quadrilateralCanMergeRegion(rect(0, 0, 100, 20), rect(0, 22, 100, 60))).toBe(false);
    });

    it('rejects a wide line paired with a tall line', () => {
      expect(quadrilateralCanMergeRegion(rect(0, 0, 100, 20), rect(102, 0, 20, 100))).toBe(false);
    });

    it('merges rotated lines within 15 degrees and rejects larger angle differences', () => {
      const a = new Quadrilateral(rotatedBox(100, 100, 100, 20, 30));
      const close = new Quadrilateral(rotatedBox(100, 130, 100, 20, 30));
      const farAngle = new Quadrilateral(rotatedBox(100, 130, 100, 20, 60));
      expect(quadrilateralCanMergeRegion(a, close)).toBe(true);
      expect(quadrilateralCanMergeRegion(a, farAngle)).toBe(false);
    });

    it('rejects rotated lines with a font size difference over 25% or a large polygon gap', () => {
      const a = new Quadrilateral(rotatedBox(100, 100, 100, 20, 30));
      const larger = new Quadrilateral(rotatedBox(100, 130, 100, 40, 30));
      const far = new Quadrilateral(rotatedBox(400, 400, 100, 20, 30));
      expect(quadrilateralCanMergeRegion(a, larger)).toBe(false);
      expect(quadrilateralCanMergeRegion(a, far)).toBe(false);
    });
  });

  describe('exported geometry helpers', () => {
    it('calculateAabb returns the coordinate extrema and a zero box for empty input', () => {
      expect(calculateAabb([{ x: 5, y: 10 }, { x: 20, y: 0 }, { x: 10, y: 30 }])).toEqual({
        x: 5, y: 0, width: 15, height: 30, centerX: 12.5, centerY: 15,
      });
      expect(calculateAabb([])).toEqual({ x: 0, y: 0, width: 0, height: 0, centerX: 0, centerY: 0 });
    });

    it('computeConvexHull returns small inputs unchanged and drops interior points', () => {
      const triangle = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }];
      expect(computeConvexHull(triangle)).toEqual(triangle);
      expect(computeConvexHull([
        { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 5, y: 5 },
      ])).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]);
    });

    it('distanceToSegment projects inside the segment and clamps to endpoints', () => {
      expect(distanceToSegment({ x: 5, y: 5 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(5, 5);
      expect(distanceToSegment({ x: -5, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(5, 5);
      expect(distanceToSegment({ x: 15, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(5, 5);
      expect(distanceToSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBeCloseTo(5, 5);
    });

    it('polygonsIntersect detects overlap, containment, touching, and disjoint pairs', () => {
      const a: Point2D[] = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }];
      const overlapping: Point2D[] = [{ x: 10, y: 10 }, { x: 30, y: 10 }, { x: 30, y: 30 }, { x: 10, y: 30 }];
      const contained: Point2D[] = [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }, { x: 5, y: 15 }];
      const touching: Point2D[] = [{ x: 20, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 20, y: 20 }];
      const disjoint: Point2D[] = [{ x: 30, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 20 }, { x: 30, y: 20 }];
      expect(polygonsIntersect(a, overlapping)).toBe(true);
      expect(polygonsIntersect(a, contained)).toBe(true);
      expect(polygonsIntersect(a, touching)).toBe(true);
      expect(polygonsIntersect(a, disjoint)).toBe(false);
    });

    it('polygonArea computes the shoelace area and returns 0 for fewer than three points', () => {
      expect(polygonArea([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }])).toBe(400);
      expect(polygonArea([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toBe(50);
      expect(polygonArea([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toBe(0);
    });

    it('sortQuadPoints orders horizontal and vertical quads and passes non-quads through', () => {
      const horizontal = sortQuadPoints([{ x: 100, y: 20 }, { x: 0, y: 0 }, { x: 0, y: 20 }, { x: 100, y: 0 }]);
      expect(horizontal.isVertical).toBe(false);
      expect(horizontal.pts).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 20 }, { x: 0, y: 20 }]);

      const vertical = sortQuadPoints([{ x: 0, y: 100 }, { x: 20, y: 0 }, { x: 0, y: 0 }, { x: 20, y: 100 }]);
      expect(vertical.isVertical).toBe(true);
      expect(vertical.pts).toEqual([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 100 }, { x: 0, y: 100 }]);

      const nonQuad = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
      expect(sortQuadPoints(nonQuad)).toEqual({ pts: nonQuad, isVertical: false });
    });

    it('getQuadrilateralStructure returns edge midpoints and passes non-quads through', () => {
      expect(getQuadrilateralStructure([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }])).toEqual([
        { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 25 }, { x: 0, y: 25 },
      ]);
      const nonQuad = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
      expect(getQuadrilateralStructure(nonQuad)).toEqual(nonQuad);
    });

    it('getQuadrilateralFontSize returns the shorter structure vector and 0 for non-quads', () => {
      expect(getQuadrilateralFontSize([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }])).toBe(50);
      expect(getQuadrilateralFontSize([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toBe(0);
    });

    it('computeMinAreaRect returns an empty list for no polygons', () => {
      expect(computeMinAreaRect([])).toEqual([]);
    });

    it('computeMinAreaRect returns the axis-aligned rectangle at zero degrees', () => {
      expect(computeMinAreaRect([[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]])).toEqual([
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 },
      ]);
    });

    it('computeMinAreaRect un-rotates by the given angle and rotates the rectangle back', () => {
      const rotated = rotatedBox(100, 100, 100, 20, 30);
      expect(computeMinAreaRect([rotated], 30)).toEqual([
        { x: 62, y: 66 }, { x: 148, y: 116 }, { x: 138, y: 134 }, { x: 52, y: 84 },
      ]);
      expect(computeMinAreaRect([rotated], 0)).toEqual([
        { x: 52, y: 66 }, { x: 148, y: 66 }, { x: 148, y: 134 }, { x: 52, y: 134 },
      ]);
    });

    it('rectDistance returns 0 for intersecting rectangles and the axis gap otherwise', () => {
      expect(rectDistance(0, 0, 10, 10, 5, 5, 15, 15)).toBe(0);
      expect(rectDistance(0, 0, 10, 10, 20, 0, 30, 10)).toBe(10);
      expect(rectDistance(0, 0, 10, 10, -20, 0, -10, 10)).toBe(10);
      expect(rectDistance(0, 0, 10, 10, 0, 20, 10, 30)).toBe(10);
      expect(rectDistance(0, 0, 10, 10, 0, -20, 10, -10)).toBe(10);
    });

    it.each([
      ['top-left', -30, -30, -20, -20, Math.hypot(20, 20)],
      ['top-right', 20, -30, 30, -20, Math.hypot(10, 20)],
      ['bottom-right', 20, 20, 30, 30, Math.hypot(10, 10)],
      ['bottom-left', -30, 20, -20, 30, Math.hypot(20, 10)],
    ])('rectDistance measures the %s diagonal gap', (_label, x2, y2, x2b, y2b, expected) => {
      expect(rectDistance(0, 0, 10, 10, x2, y2, x2b, y2b)).toBeCloseTo(expected, 5);
    });

    it('Graph.kruskalMST returns the minimum spanning tree and defaults edge weight to 0', () => {
      const graph = new Graph();
      [1, 2, 3, 4].forEach((n) => graph.addNode(n));
      graph.addEdge(1, 2, 1);
      graph.addEdge(2, 3, 2);
      graph.addEdge(1, 3, 5);
      graph.addEdge(3, 4, 1);
      expect(graph.kruskalMST()).toEqual([
        { u: 1, v: 2, weight: 1 },
        { u: 3, v: 4, weight: 1 },
        { u: 2, v: 3, weight: 2 },
      ]);
      const defaultWeight = new Graph();
      defaultWeight.addEdge(1, 2);
      expect(defaultWeight.edges[0].weight).toBe(0);
    });

    it('Graph.connectedComponents groups connected nodes and isolates unconnected ones', () => {
      const graph = new Graph();
      [1, 2, 3, 4].forEach((n) => graph.addNode(n));
      graph.addEdge(1, 2, 1);
      graph.addEdge(2, 3, 2);
      graph.addEdge(3, 4, 1);
      expect(graph.connectedComponents().map((s) => Array.from(s))).toEqual([[1, 2, 3, 4]]);

      const split = new Graph();
      [1, 2, 3].forEach((n) => split.addNode(n));
      split.addEdge(1, 2);
      expect(split.connectedComponents().map((s) => Array.from(s))).toEqual([[1, 2], [3]]);
    });
  });
});
