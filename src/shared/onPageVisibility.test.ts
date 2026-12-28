import { describe, expect, it } from 'vitest';
import {
  ON_PAGE_FLOATING_CONTROLS,
  ON_PAGE_OPACITY_STATES,
  clampOnPageOpacity,
  getOnPageOpacityLabel,
  getOnPageOpacityState,
  isOnPageControlVisible,
  isOnPageOpacityInteractive,
  onPageOpacityFraction,
} from './onPageVisibility';

describe('on-page visibility opacity catalog', () => {
  it.each([
    [0, 'hidden', 'Hidden'],
    [1, 'dim', 'Dim'],
    [49, 'dim', 'Dim'],
    [50, 'faint', 'Faint'],
    [99, 'faint', 'Faint'],
    [100, 'visible', 'Visible'],
  ] as const)('maps %i%% to %s (%s)', (opacity, stateId, label) => {
    expect(getOnPageOpacityState(opacity)).toBe(stateId);
    expect(getOnPageOpacityLabel(opacity)).toBe(label);
  });

  it('clamps out-of-range opacity to the nearest state', () => {
    expect(getOnPageOpacityState(-20)).toBe('hidden');
    expect(getOnPageOpacityState(140)).toBe('visible');
    expect(getOnPageOpacityLabel(Number.NaN)).toBe('Visible');
  });

  it.each([
    [undefined, 100],
    [null, 100],
    ['50', 100],
    [Number.NaN, 100],
    [Number.POSITIVE_INFINITY, 100],
    [-10, 0],
    [0, 0],
    [37.6, 38],
    [100, 100],
    [150, 100],
  ])('clamps %s to %i', (raw, expected) => {
    expect(clampOnPageOpacity(raw)).toBe(expected);
  });

  it.each([
    [0.4, 0],
    [49.5, 50],
    [99.5, 100],
  ])('rounds fractional opacity %s to %i before clamping', (raw, expected) => {
    expect(clampOnPageOpacity(raw)).toBe(expected);
  });

  it.each([
    [true, 100],
    [{}, 100],
    [[], 100],
  ])('falls back to the default for non-number opacity %s', (raw, expected) => {
    expect(clampOnPageOpacity(raw)).toBe(expected);
  });

  it('resolves state boundaries after rounding fractional opacity', () => {
    expect(getOnPageOpacityState(0.4)).toBe('hidden');
    expect(getOnPageOpacityState(49.5)).toBe('faint');
    expect(getOnPageOpacityState(99.5)).toBe('visible');
  });

  it('treats only zero opacity as non-interactive', () => {
    expect(isOnPageOpacityInteractive(0)).toBe(false);
    expect(isOnPageOpacityInteractive(1)).toBe(true);
    expect(isOnPageOpacityInteractive(100)).toBe(true);
    expect(isOnPageOpacityInteractive(-5)).toBe(false);
    expect(isOnPageOpacityInteractive(Number.NaN)).toBe(true);
  });

  it('converts percentages to CSS opacity fractions', () => {
    expect(onPageOpacityFraction(0)).toBe(0);
    expect(onPageOpacityFraction(50)).toBe(0.5);
    expect(onPageOpacityFraction(100)).toBe(1);
    expect(onPageOpacityFraction(250)).toBe(1);
    expect(onPageOpacityFraction(-10)).toBe(0);
    expect(onPageOpacityFraction(Number.NaN)).toBe(1);
  });

  it.each([
    [false, 100, false],
    [true, 0, false],
    [true, 1, true],
    [true, 100, true],
    [false, 0, false],
    [true, -10, false],
    [true, Number.NaN, true],
  ])('isOnPageControlVisible(%s, %i) is %s', (show, opacity, expected) => {
    expect(isOnPageControlVisible(show, opacity)).toBe(expected);
  });

  it('keeps catalog ranges contiguous and ordered from hidden to visible', () => {
    expect(ON_PAGE_OPACITY_STATES.map((state) => state.id)).toEqual([
      'hidden',
      'dim',
      'faint',
      'visible',
    ]);
    for (let index = 1; index < ON_PAGE_OPACITY_STATES.length; index += 1) {
      expect(ON_PAGE_OPACITY_STATES[index].min).toBe(
        ON_PAGE_OPACITY_STATES[index - 1].max + 1
      );
    }
  });

  it('defines unique ids, fields and element ids for both floating controls', () => {
    expect(ON_PAGE_FLOATING_CONTROLS.map((control) => control.id)).toEqual([
      'translateButton',
      'readerPill',
    ]);
    for (const key of ['id', 'showField', 'opacityField', 'switchId', 'sliderId'] as const) {
      const values = ON_PAGE_FLOATING_CONTROLS.map((control) => control[key]);
      expect(new Set(values).size).toBe(values.length);
    }
    expect(ON_PAGE_FLOATING_CONTROLS.map((control) => control.switchId)).toEqual([
      'show-translate-button',
      'show-reader-pill',
    ]);
    expect(ON_PAGE_FLOATING_CONTROLS.map((control) => control.sliderId)).toEqual([
      'translate-button-opacity',
      'reader-pill-opacity',
    ]);
    expect(ON_PAGE_FLOATING_CONTROLS.map((control) => control.defaultOpacity)).toEqual([100, 100]);
  });
});
