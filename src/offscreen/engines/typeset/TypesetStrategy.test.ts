import { describe, it, expect } from 'vitest';
import { TypesetStrategyFactory } from './TypesetStrategyFactory';
import { ContourDpTypesetter } from './ContourDpTypesetter';
import { SimpleRectTypesetter } from './SimpleRectTypesetter';
import { AutoBalloonTypesetter } from './AutoBalloonTypesetter';

describe('TypesetStrategyFactory', () => {
  it.each([
    ['explicit contour mode', { typesetMode: 'contour', isFixed: true }],
    ['fixed rounded balloon', { isFixed: true, isRounded: true }],
    ['fixed balloon with contour', { isFixed: true, hasContour: true }],
  ])('resolves ContourDpTypesetter for %s', (_label, params) => {
    const strategy = TypesetStrategyFactory.resolve(params);
    expect(strategy.mode).toBe('contour');
    expect(strategy).toBeInstanceOf(ContourDpTypesetter);
  });

  it('resolves SimpleRectTypesetter for rectangular fixed captions', () => {
    const s = TypesetStrategyFactory.resolve({ typesetMode: 'simple', isFixed: true });
    expect(s.mode).toBe('simple');
    expect(s).toBeInstanceOf(SimpleRectTypesetter);
  });

  it('resolves AutoBalloonTypesetter for unfixed/disabled balloon mode', () => {
    const s1 = TypesetStrategyFactory.resolve({ typesetMode: 'balloon', isFixed: false });
    expect(s1.mode).toBe('auto-balloon');
    expect(s1).toBeInstanceOf(AutoBalloonTypesetter);

    const s2 = TypesetStrategyFactory.resolve({});
    expect(s2.mode).toBe('auto-balloon');
  });

  it('resolves the balloon alias to AutoBalloonTypesetter', () => {
    expect(TypesetStrategyFactory.getByMode('balloon')).toBeInstanceOf(AutoBalloonTypesetter);
  });

  it('throws for an unknown mode in getByMode', () => {
    expect(() => TypesetStrategyFactory.getByMode('unknown' as any)).toThrow('Unhandled TypesetMode: unknown');
  });

  it('resolves simple mode even when the balloon is rounded', () => {
    const strategy = TypesetStrategyFactory.resolve({ typesetMode: 'simple', isFixed: true, isRounded: true });
    expect(strategy).toBeInstanceOf(SimpleRectTypesetter);
  });

  it('resolves auto-balloon when balloon mode is explicitly fixed', () => {
    const strategy = TypesetStrategyFactory.resolve({ typesetMode: 'balloon', isFixed: true });
    expect(strategy).toBeInstanceOf(AutoBalloonTypesetter);
  });

  it('infers isFixed when contour mode is requested without isFixed', () => {
    const strategy = TypesetStrategyFactory.resolve({ typesetMode: 'contour' });
    expect(strategy).toBeInstanceOf(ContourDpTypesetter);
  });
});
