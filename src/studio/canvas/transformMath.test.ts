import { describe, it, expect } from 'vitest';
import { computeRotatedBounds, getHandleCursor } from './transformMath';
import type { TransformHandle } from '../types';

describe('transformMath', () => {
  const initial = {
    x: 100,
    y: 100,
    width: 200,
    height: 100,
    rotation: 0,
  };

  describe('Unrotated (rotation = 0)', () => {
    it('drags move handle correctly', () => {
      const res = computeRotatedBounds(initial, 'move', 20, 30);
      expect(res).toEqual({ x: 120, y: 130, width: 200, height: 100 });
    });

    it.each([
      { name: 'east', handle: 'e' as const, dx: 50, dy: 0, expected: { x: 100, y: 100, width: 250, height: 100 } },
      { name: 'west', handle: 'w' as const, dx: 50, dy: 0, expected: { x: 150, y: 100, width: 150, height: 100 } },
      { name: 'south', handle: 's' as const, dx: 0, dy: 40, expected: { x: 100, y: 100, width: 200, height: 140 } },
      { name: 'north', handle: 'n' as const, dx: 0, dy: 30, expected: { x: 100, y: 130, width: 200, height: 70 } },
    ])('drags $name handle', ({ handle, dx, dy, expected }) => {
      expect(computeRotatedBounds(initial, handle, dx, dy)).toEqual(expected);
    });

    it.each([
      { name: 'nw', handle: 'nw' as const, expected: { x: 120, y: 110, width: 180, height: 90 } },
      { name: 'ne', handle: 'ne' as const, expected: { x: 100, y: 110, width: 220, height: 90 } },
      { name: 'se', handle: 'se' as const, expected: { x: 100, y: 100, width: 220, height: 110 } },
      { name: 'sw', handle: 'sw' as const, expected: { x: 120, y: 100, width: 180, height: 110 } },
      { name: 'wrap', handle: 'wrap' as const, expected: { x: 100, y: 100, width: 220, height: 100 } },
    ])('drags $name handle', ({ handle, expected }) => {
      expect(computeRotatedBounds(initial, handle, 20, 10)).toEqual(expected);
    });

    it.each([
      { name: 'west handle past the left edge', handle: 'w' as const, dx: 300, dy: 0, minSize: 20, expected: { x: 280, y: 100, width: 20, height: 100 } },
      { name: 'east handle past the left edge with default minSize', handle: 'e' as const, dx: -300, dy: 0, minSize: undefined, expected: { x: 100, y: 100, width: 20, height: 100 } },
      { name: 'north handle past the bottom edge', handle: 'n' as const, dx: 0, dy: 300, minSize: undefined, expected: { x: 100, y: 180, width: 200, height: 20 } },
      { name: 'south handle past the top edge', handle: 's' as const, dx: 0, dy: -300, minSize: undefined, expected: { x: 100, y: 100, width: 200, height: 20 } },
      { name: 'nw corner past the opposite corner', handle: 'nw' as const, dx: 300, dy: 300, minSize: undefined, expected: { x: 280, y: 180, width: 20, height: 20 } },
      { name: 'se corner past the opposite corner', handle: 'se' as const, dx: -300, dy: -300, minSize: undefined, expected: { x: 100, y: 100, width: 20, height: 20 } },
      { name: 'east handle with custom minSize', handle: 'e' as const, dx: -300, dy: 0, minSize: 50, expected: { x: 100, y: 100, width: 50, height: 100 } },
    ])('clamps $name', ({ handle, dx, dy, minSize, expected }) => {
      expect(computeRotatedBounds(initial, handle, dx, dy, minSize)).toEqual(expected);
    });
  });

  describe('Rotated 90 degrees clockwise', () => {
    const rotated90 = { ...initial, rotation: 90 };
    // Center is at (200, 150).
    // For 90 deg clockwise:
    // Local X points DOWN in world (+Y).
    // Local Y points LEFT in world (-X).

    it('drags east handle along local X (moving mouse in world +Y)', () => {
      // Mouse moves down by 50px in world space -> this is +50 along local X (the East handle)!
      const res = computeRotatedBounds(rotated90, 'e', 0, 50);
      expect(res.width).toBe(250);
      expect(res.height).toBe(100);
      // In 90deg, initial left edge was at localX = -100 (which is worldY = 150 - 100 = 50).
      // That anchored edge should still be at worldY = 50!
      const newCenterY = res.y + res.height / 2;
      // Center moved down by 25px in world space
      expect(newCenterY).toBe(150 + 25);
    });

    it('drags south handle along local Y (moving mouse in world -X)', () => {
      // Mouse moves left by 40px in world space -> this is +40 along local Y (South handle)!
      const res = computeRotatedBounds(rotated90, 's', -40, 0);
      expect(res.width).toBe(200);
      expect(res.height).toBe(140);
    });

    it.each([
      { name: 'nw', handle: 'nw' as const, expected: { x: 115, y: 95, width: 190, height: 120 } },
      { name: 'ne', handle: 'ne' as const, expected: { x: 105, y: 95, width: 210, height: 120 } },
      { name: 'se', handle: 'se' as const, expected: { x: 105, y: 115, width: 210, height: 80 } },
      { name: 'sw', handle: 'sw' as const, expected: { x: 115, y: 115, width: 190, height: 80 } },
      { name: 'wrap', handle: 'wrap' as const, expected: { x: 95, y: 105, width: 210, height: 100 } },
    ])('drags $name handle on a rotated object', ({ handle, expected }) => {
      expect(computeRotatedBounds(rotated90, handle, 20, 10)).toEqual(expected);
    });

    it('moves a rotated object without changing its dimensions', () => {
      expect(computeRotatedBounds(rotated90, 'move', 20, 30)).toEqual({ x: 120, y: 130, width: 200, height: 100 });
    });
  });

  describe('Other rotations', () => {
    it.each([
      { rotation: 45, dx: 10, dy: 10, expected: { x: 98, y: 105, width: 214, height: 100 } },
      { rotation: 180, dx: 50, dy: 0, expected: { x: 150, y: 100, width: 150, height: 100 } },
      { rotation: 270, dx: 0, dy: 50, expected: { x: 125, y: 125, width: 150, height: 100 } },
      { rotation: -90, dx: 0, dy: 50, expected: { x: 125, y: 125, width: 150, height: 100 } },
    ])('drags the east handle at rotation $rotation', ({ rotation, dx, dy, expected }) => {
      const res = computeRotatedBounds({ ...initial, rotation }, 'e', dx, dy);
      expect(res).toEqual(expected);
    });
  });

  describe('getHandleCursor', () => {
    it.each([
      { handle: 'rot' as const, rotation: 0, expected: 'grab' },
      { handle: 'move' as const, rotation: 0, expected: 'move' },
      { handle: 'font-size' as const, rotation: 0, expected: 'ns-resize' },
      { handle: 'wrap' as const, rotation: 0, expected: 'ew-resize' },
      { handle: 'e' as const, rotation: 0, expected: 'ew-resize' },
      { handle: 'w' as const, rotation: 0, expected: 'ew-resize' },
      { handle: 's' as const, rotation: 0, expected: 'ns-resize' },
      { handle: 'n' as const, rotation: 0, expected: 'ns-resize' },
      { handle: 'se' as const, rotation: 0, expected: 'nwse-resize' },
      { handle: 'nw' as const, rotation: 0, expected: 'nwse-resize' },
      { handle: 'ne' as const, rotation: 0, expected: 'nesw-resize' },
      { handle: 'sw' as const, rotation: 0, expected: 'nesw-resize' },
      { handle: 'e' as const, rotation: 90, expected: 'ns-resize' },
      { handle: 's' as const, rotation: 90, expected: 'ew-resize' },
      { handle: 'e' as const, rotation: 45, expected: 'nwse-resize' },
      { handle: 'e' as const, rotation: 180, expected: 'ew-resize' },
      { handle: 'e' as const, rotation: 270, expected: 'ns-resize' },
      { handle: 'e' as const, rotation: -90, expected: 'ns-resize' },
      { handle: 'e' as const, rotation: 22.5, expected: 'nwse-resize' },
      { handle: 'e' as const, rotation: 67.5, expected: 'ns-resize' },
      { handle: 'e' as const, rotation: 112.5, expected: 'nesw-resize' },
      { handle: 'e' as const, rotation: 157.5, expected: 'ew-resize' },
      { handle: 'unknown' as TransformHandle, rotation: 0, expected: 'default' },
    ])('returns $expected for $handle handle at rotation $rotation', ({ handle, rotation, expected }) => {
      expect(getHandleCursor(handle, rotation)).toBe(expected);
    });
  });
});
