import { describe, it, expect, vi } from 'vitest';
import { WarpMesh, type WarpPreset } from './WarpMesh';

describe('WarpMesh Bilinear Quad Interpolation', () => {
  const quad: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];

  it.each([
    { u: 0, v: 0, expected: { x: 0, y: 0 } },
    { u: 1, v: 0, expected: { x: 100, y: 0 } },
    { u: 1, v: 1, expected: { x: 100, y: 100 } },
    { u: 0, v: 1, expected: { x: 0, y: 100 } },
    { u: 0.5, v: 0.5, expected: { x: 50, y: 50 } },
  ])('evaluates bilinear point at ($u, $v)', ({ u, v, expected }) => {
    expect(WarpMesh.mapBilinear(quad, u, v)).toEqual(expected);
  });

  it('evaluates the bilinear cross-term on a non-rectangular quad', () => {
    const trapezoid: typeof quad = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 50 },
    ];
    expect(WarpMesh.mapBilinear(trapezoid, 0.25, 0.5)).toEqual({ x: 25, y: 31.25 });
  });

  it.each([
    { u: -0.5, expected: { x: -50, y: 50 } },
    { u: 1.5, expected: { x: 150, y: 50 } },
  ])('extrapolates outside the unit square for u=$u', ({ u, expected }) => {
    expect(WarpMesh.mapBilinear(quad, u, 0.5)).toEqual(expected);
  });

  it('collapses a degenerate quad to its shared point', () => {
    const point = { x: 10, y: 10 };
    expect(WarpMesh.mapBilinear([point, point, point, point], 0.3, 0.7)).toEqual(point);
  });

  it('generates parametric arch quad with non-zero bend', () => {
    const archQuad = WarpMesh.generatePresetQuad(200, 100, 'arch', 0.5);
    expect(archQuad[0].y).toBeGreaterThan(0);
    expect(archQuad[1].y).toBeGreaterThan(0);
    expect(archQuad[2].y).toBe(100);
    expect(archQuad[3].y).toBe(100);
  });

  it.each([
    ['none', [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }]],
    ['arch', [{ x: 0, y: 20 }, { x: 200, y: 20 }, { x: 200, y: 100 }, { x: 0, y: 100 }]],
    ['squeeze', [{ x: 20, y: 0 }, { x: 180, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }]],
    ['bulge', [{ x: 0, y: -20 }, { x: 200, y: -20 }, { x: 220, y: 120 }, { x: -20, y: 120 }]],
    ['wave', [{ x: 0, y: -20 }, { x: 200, y: 20 }, { x: 200, y: 120 }, { x: 0, y: 80 }]],
    ['twist', [{ x: 20, y: -20 }, { x: 200, y: 0 }, { x: 180, y: 120 }, { x: 0, y: 100 }]],
  ] as Array<[WarpPreset, Array<{ x: number; y: number }>]>)('generates the %s preset quad', (preset, expected) => {
    expect(WarpMesh.generatePresetQuad(200, 100, preset, 0.5)).toEqual(expected);
  });

  it('returns the default quad when bend is zero', () => {
    expect(WarpMesh.generatePresetQuad(200, 100, 'arch', 0)).toEqual([
      { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 },
    ]);
  });

  it('uses a default bend of 0.5 when omitted', () => {
    expect(WarpMesh.generatePresetQuad(200, 100, 'arch')).toEqual(
      WarpMesh.generatePresetQuad(200, 100, 'arch', 0.5),
    );
  });

  it('mirrors the arch displacement for negative bend', () => {
    expect(WarpMesh.generatePresetQuad(200, 100, 'arch', -0.5)).toEqual([
      { x: 0, y: -20 }, { x: 200, y: -20 }, { x: 200, y: 100 }, { x: 0, y: 100 },
    ]);
  });
});

describe('WarpMesh mesh rasterization', () => {
  it('subdivides the source into 20 slices with bilinear transforms and drawImage strips', () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      transform: vi.fn(),
      drawImage: vi.fn(),
    };
    const source = { width: 40, height: 20 } as unknown as CanvasImageSource;
    const quad: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }] = [
      { x: 0, y: 0 },
      { x: 40, y: 10 },
      { x: 40, y: 20 },
      { x: 0, y: 20 },
    ];

    WarpMesh.renderWarpedMesh(ctx as unknown as CanvasRenderingContext2D, source, quad);

    expect(ctx.save).toHaveBeenCalledTimes(20);
    expect(ctx.restore).toHaveBeenCalledTimes(20);
    expect(ctx.transform).toHaveBeenCalledTimes(20);
    expect(ctx.drawImage).toHaveBeenCalledTimes(20);

    const first = ctx.transform.mock.calls[0];
    expect(first[0]).toBeCloseTo(1);
    expect(first[1]).toBeCloseTo(0.25);
    expect(first[2]).toBeCloseTo(0);
    expect(first[3]).toBeCloseTo(1);
    expect(first[4]).toBeCloseTo(0);
    expect(first[5]).toBeCloseTo(0);
    expect(ctx.drawImage).toHaveBeenNthCalledWith(1, source, 0, 0, 40, 1, 0, 0, 40, 1);

    const last = ctx.transform.mock.calls[19];
    expect(last[0]).toBeCloseTo(1);
    expect(last[1]).toBeCloseTo(0.0125);
    expect(last[2]).toBeCloseTo(0);
    expect(last[3]).toBeCloseTo(1);
    expect(last[4]).toBeCloseTo(0);
    expect(last[5]).toBeCloseTo(19);
    expect(ctx.drawImage).toHaveBeenNthCalledWith(20, source, 0, 19, 40, 1, 0, 0, 40, 1);
  });
});
