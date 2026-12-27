import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRANSLATE_BUTTON_OPACITY,
  MAX_TRANSLATE_BUTTON_OPACITY,
  MIN_TRANSLATE_BUTTON_OPACITY,
  TRANSLATE_BUTTON_OPACITY_STATES,
  TRANSLATE_BUTTON_OPACITY_STEP,
  clampTranslateButtonOpacity,
  getTranslateButtonOpacityLabel,
  getTranslateButtonOpacityState,
  isTranslateButtonInteractive,
  translateButtonOpacityFraction,
} from './onPageVisibility';

describe('on-page visibility opacity catalog', () => {
  it('exposes the requested slider bounds and default', () => {
    expect(DEFAULT_TRANSLATE_BUTTON_OPACITY).toBe(100);
    expect(MIN_TRANSLATE_BUTTON_OPACITY).toBe(0);
    expect(MAX_TRANSLATE_BUTTON_OPACITY).toBe(100);
    expect(TRANSLATE_BUTTON_OPACITY_STEP).toBe(5);
  });

  it.each([
    [0, 'invisible', 'Invisible'],
    [1, 'dim', 'Dim'],
    [49, 'dim', 'Dim'],
    [50, 'faint', 'Faint'],
    [99, 'faint', 'Faint'],
    [100, 'visible', 'Visible'],
  ] as const)('maps %i%% to %s (%s)', (opacity, stateId, label) => {
    expect(getTranslateButtonOpacityState(opacity)).toBe(stateId);
    expect(getTranslateButtonOpacityLabel(opacity)).toBe(label);
  });

  it('clamps out-of-range opacity to the nearest state', () => {
    expect(getTranslateButtonOpacityState(-20)).toBe('invisible');
    expect(getTranslateButtonOpacityState(140)).toBe('visible');
    expect(getTranslateButtonOpacityLabel(Number.NaN)).toBe('Visible');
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
    expect(clampTranslateButtonOpacity(raw)).toBe(expected);
  });

  it('treats only zero opacity as non-interactive', () => {
    expect(isTranslateButtonInteractive(0)).toBe(false);
    expect(isTranslateButtonInteractive(1)).toBe(true);
    expect(isTranslateButtonInteractive(100)).toBe(true);
    expect(isTranslateButtonInteractive(-5)).toBe(false);
  });

  it('converts percentages to CSS opacity fractions', () => {
    expect(translateButtonOpacityFraction(0)).toBe(0);
    expect(translateButtonOpacityFraction(50)).toBe(0.5);
    expect(translateButtonOpacityFraction(100)).toBe(1);
    expect(translateButtonOpacityFraction(250)).toBe(1);
  });

  it('keeps catalog ranges contiguous and ordered from invisible to visible', () => {
    expect(TRANSLATE_BUTTON_OPACITY_STATES.map((state) => state.id)).toEqual([
      'invisible',
      'dim',
      'faint',
      'visible',
    ]);
    for (let index = 1; index < TRANSLATE_BUTTON_OPACITY_STATES.length; index += 1) {
      expect(TRANSLATE_BUTTON_OPACITY_STATES[index].min).toBe(
        TRANSLATE_BUTTON_OPACITY_STATES[index - 1].max + 1
      );
    }
  });
});
