import { describe, it, expect } from 'vitest';
import { CanvasFurniture } from './CanvasFurniture';
import type { TextObject } from '../types';

describe('Studio Gesture & Furniture Usability', () => {
  const sampleBox: TextObject = {
    id: 'box-1',
    x: 100,
    y: 100,
    width: 30, // Narrow vertical manga speech bubble
    height: 80,
    text: 'Hello',
    fontSize: 14,
    fontFamily: 'WildWords',
    color: '#000000',
  };

  const bigBox: TextObject = {
    ...sampleBox,
    id: 'box-big',
    x: 0,
    y: 0,
    width: 200,
    height: 100,
  };

  it('preserves interior body area for dragging on narrow speech bubbles', () => {
    // Center of the narrow bubble: (x: 115, y: 140)
    const centerPoint = { x: 115, y: 140 };

    // Handle hit test must NOT hijack the center point of the bubble!
    const handleHit = CanvasFurniture.hitTestHandles(centerPoint, sampleBox);
    expect(handleHit).toBeNull();

    // Body hit test must succeed on the center point for move dragging
    const bodyHit = CanvasFurniture.hitTestBody(centerPoint, sampleBox);
    expect(bodyHit).toBe(true);
  });

  it.each([
    { name: 'top-left corner', point: { x: 100, y: 100 }, expected: 'nw' },
    { name: 'bottom-right corner', point: { x: 130, y: 180 }, expected: 'se' },
    { name: 'rotation handle above top edge', point: { x: 115, y: 76 }, expected: 'rot' },
  ])('hits $name handle within clamped radius', ({ point, expected }) => {
    expect(CanvasFurniture.hitTestHandles(point, sampleBox)).toBe(expected);
  });

  it.each([
    { name: 'font-size', point: { x: 130, y: 100 }, expected: 'font-size' },
    { name: 'wrap', point: { x: 130, y: 140 }, expected: 'wrap' },
    { name: 'n', point: { x: 115, y: 100 }, expected: 'n' },
    { name: 's', point: { x: 115, y: 180 }, expected: 's' },
    { name: 'sw', point: { x: 100, y: 180 }, expected: 'sw' },
    { name: 'w', point: { x: 100, y: 140 }, expected: 'w' },
  ])('hits the $name handle', ({ point, expected }) => {
    expect(CanvasFurniture.hitTestHandles(point, sampleBox)).toBe(expected);
  });

  it.each([
    { name: 'nw corner', point: { x: 155, y: 125 }, expected: 'nw' },
    { name: 'rotation handle', point: { x: 179, y: 140 }, expected: 'rot' },
  ])('hits the $name handle on a rotated object', ({ point, expected }) => {
    expect(CanvasFurniture.hitTestHandles(point, { ...sampleBox, rotation: 90 })).toBe(expected);
  });

  it.each([
    { name: 'exactly on the effective radius', point: { x: 9, y: 0 }, expected: 'nw' },
    { name: 'just beyond the effective radius', point: { x: 9.1, y: 0 }, expected: null },
  ])('respects the handle radius boundary when $name', ({ point, expected }) => {
    expect(CanvasFurniture.hitTestHandles(point, bigBox)).toBe(expected);
  });

  it('clamps the handle radius to 3px on tiny boxes', () => {
    const tinyBox: TextObject = { ...sampleBox, id: 'tiny-10', x: 50, y: 50, width: 10, height: 10 };
    expect(CanvasFurniture.hitTestHandles({ x: 52.1, y: 52.1 }, tinyBox)).toBe('nw');
    expect(CanvasFurniture.hitTestHandles({ x: 53, y: 53 }, tinyBox)).toBeNull();
  });

  it('safely bounds handle hit radius to never swallow small boxes', () => {
    const tinyBox: TextObject = {
      id: 'tiny-1',
      x: 50,
      y: 50,
      width: 16,
      height: 16,
      text: '!',
      fontSize: 10,
      fontFamily: 'WildWords',
      color: '#000000',
    };

    // Center is (58, 58)
    const centerHit = CanvasFurniture.hitTestHandles({ x: 58, y: 58 }, tinyBox);
    expect(centerHit).toBeNull();

    const bodyHit = CanvasFurniture.hitTestBody({ x: 58, y: 58 }, tinyBox);
    expect(bodyHit).toBe(true);
  });

  it('detects hit inside object body', () => {
    const bodyBox: TextObject = { ...sampleBox, id: 'body', x: 100, y: 100, width: 200, height: 100 };
    expect(CanvasFurniture.hitTestBody({ x: 150, y: 150 }, bodyBox)).toBe(true);
    expect(CanvasFurniture.hitTestBody({ x: 50, y: 50 }, bodyBox)).toBe(false);
  });

  it('handles rotated object hit-testing accurately', () => {
    const rotatedObj: TextObject = { ...sampleBox, id: 'body', x: 100, y: 100, width: 200, height: 100, rotation: 90 };
    expect(CanvasFurniture.hitTestBody({ x: 200, y: 150 }, rotatedObj)).toBe(true);
  });

  it.each([
    { name: 'left edge', point: { x: 100, y: 140 } },
    { name: 'right edge', point: { x: 130, y: 140 } },
    { name: 'top edge', point: { x: 115, y: 100 } },
    { name: 'bottom edge', point: { x: 115, y: 180 } },
  ])('treats the $name as inside the body', ({ point }) => {
    expect(CanvasFurniture.hitTestBody(point, sampleBox)).toBe(true);
  });

  it('rejects points outside a rotated body', () => {
    const rotatedObj: TextObject = { ...sampleBox, rotation: 90 };
    expect(CanvasFurniture.hitTestBody({ x: 160, y: 140 }, rotatedObj)).toBe(false);
    expect(CanvasFurniture.hitTestBody({ x: 155, y: 140 }, rotatedObj)).toBe(true);
  });

  it('handles negative object coordinates', () => {
    const negativeObj: TextObject = { ...sampleBox, x: -50, y: -30, width: 100, height: 60 };
    expect(CanvasFurniture.hitTestBody({ x: -40, y: -20 }, negativeObj)).toBe(true);
    expect(CanvasFurniture.hitTestBody({ x: -60, y: -20 }, negativeObj)).toBe(false);
  });
});
