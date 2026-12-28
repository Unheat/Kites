import { describe, it, expect } from 'vitest';
import {
  clientToImage,
  imageToClient,
  calculateFitWidth,
  calculateFitHeight,
  calculateFitWindow,
} from './CanvasViewport';

describe('CanvasViewport Coordinate Transformations', () => {
  const canvasRect = {
    left: 200,
    top: 100,
    width: 600,
    height: 900,
    right: 800,
    bottom: 1000,
    x: 200,
    y: 100,
    toJSON: () => ({}),
  } as DOMRect;

  it('maps client coordinates accurately to image pixels', () => {
    // Middle of the canvasRect: clientX = 500, clientY = 550
    const pt = clientToImage(500, 550, canvasRect, 1200, 1800);
    expect(pt.x).toBe(600);
    expect(pt.y).toBe(900);
  });

  it('inverts horizontal coordinates when canvas is flipped', () => {
    // clientX = 200 (leftmost edge) -> normalizedX = 0 -> flipped: 1200 - 0 = 1200
    const pt = clientToImage(200, 100, canvasRect, 1200, 1800, true);
    expect(pt.x).toBe(1200);
    expect(pt.y).toBe(0);
  });

  it('symmetrically converts image coordinates back to client coordinates', () => {
    const originalImgX = 350;
    const originalImgY = 720;

    const client = imageToClient(originalImgX, originalImgY, canvasRect, 1200, 1800);
    const roundTrip = clientToImage(client.x, client.y, canvasRect, 1200, 1800);

    expect(Math.round(roundTrip.x)).toBe(originalImgX);
    expect(Math.round(roundTrip.y)).toBe(originalImgY);
  });

  it.each([
    { name: 'zero width', rect: { ...canvasRect, width: 0 } },
    { name: 'zero height', rect: { ...canvasRect, height: 0 } },
    { name: 'zero width and height', rect: { ...canvasRect, width: 0, height: 0 } },
  ])('returns the origin for a canvas rect with $name', ({ rect }) => {
    expect(clientToImage(500, 550, rect, 1200, 1800)).toEqual({ x: 0, y: 0 });
  });

  it('skips horizontal flip when imageWidth is not positive', () => {
    expect(clientToImage(500, 550, canvasRect, 0, 1800, true)).toEqual({ x: 0, y: 900 });
    expect(clientToImage(500, 550, canvasRect, -100, 1800, true)).toEqual({ x: -50, y: 900 });
  });

  it('maps negative client coordinates to negative image coordinates', () => {
    expect(clientToImage(100, 50, canvasRect, 1200, 1800)).toEqual({ x: -200, y: -100 });
  });

  it('inverts horizontal coordinates when converting image coordinates to client space', () => {
    expect(imageToClient(350, 720, canvasRect, 1200, 1800, true)).toEqual({ x: 625, y: 460 });
  });

  it.each([
    { name: 'zero width', imageWidth: 0, imageHeight: 1800 },
    { name: 'zero height', imageWidth: 1200, imageHeight: 0 },
    { name: 'negative width', imageWidth: -10, imageHeight: 1800 },
  ])('returns the canvas origin for $name', ({ imageWidth, imageHeight }) => {
    expect(imageToClient(10, 10, canvasRect, imageWidth, imageHeight)).toEqual({ x: 200, y: 100 });
  });
});

describe('CanvasViewport Fit Calculations', () => {
  it.each([
    { name: 'calculateFitWidth', compute: () => calculateFitWidth(1032, 1000, 32), expected: 1.0 },
    { name: 'calculateFitHeight', compute: () => calculateFitHeight(632, 1200, 32), expected: 0.5 },
    { name: 'calculateFitWindow', compute: () => calculateFitWindow(1032, 632, 1000, 1200, 32), expected: 0.5 },
  ])('$name fits with padding', ({ compute, expected }) => {
    expect(compute()).toBeCloseTo(expected, 3);
  });

  it.each([
    { name: 'zero image width', compute: () => calculateFitWidth(1000, 0) },
    { name: 'zero container width', compute: () => calculateFitWidth(0, 1000) },
    { name: 'negative image width', compute: () => calculateFitWidth(1000, -10) },
    { name: 'zero image height', compute: () => calculateFitHeight(1000, 0) },
    { name: 'zero container height', compute: () => calculateFitHeight(0, 1000) },
    { name: 'negative container height', compute: () => calculateFitHeight(-10, 1000) },
  ])('returns 1.0 for $name', ({ compute }) => {
    expect(compute()).toBe(1.0);
  });

  it('floors the available extent at 10 pixels when padding exceeds the container', () => {
    expect(calculateFitWidth(20, 100, 32)).toBe(0.1);
    expect(calculateFitHeight(20, 100, 32)).toBe(0.1);
  });

  it('clamps fit scales to the minimum and maximum zoom levels', () => {
    expect(calculateFitWidth(100, 10000)).toBe(0.1);
    expect(calculateFitWidth(100000, 1000)).toBe(5.0);
    expect(calculateFitHeight(100, 10000)).toBe(0.1);
    expect(calculateFitHeight(100000, 1000)).toBe(5.0);
  });

  it('picks the width-limited scale in calculateFitWindow', () => {
    expect(calculateFitWindow(632, 1200, 1000, 1200, 32)).toBeCloseTo(0.6, 3);
  });
});
