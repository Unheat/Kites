import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ON_PAGE_VISIBILITY_SETTINGS,
  resolveOnPageVisibilitySettings,
} from './onPageVisibility';

describe('resolveOnPageVisibilitySettings', () => {
  it('defaults every on-page control to enabled at full opacity', () => {
    expect(resolveOnPageVisibilitySettings(undefined)).toEqual(DEFAULT_ON_PAGE_VISIBILITY_SETTINGS);
  });

  it('defaults an empty settings object to enabled at full opacity', () => {
    expect(resolveOnPageVisibilitySettings({})).toEqual(DEFAULT_ON_PAGE_VISIBILITY_SETTINGS);
  });

  it('preserves explicit off switches and a zero opacity', () => {
    expect(
      resolveOnPageVisibilitySettings({
        showTranslateButton: false,
        translateButtonOpacity: 0,
        showReaderPill: false,
        readerPillOpacity: 0,
      })
    ).toEqual({
      showTranslateButton: false,
      translateButtonOpacity: 0,
      showReaderPill: false,
      readerPillOpacity: 0,
    });
  });

  it('folds zero opacity into effective visibility for both controls', () => {
    expect(
      resolveOnPageVisibilitySettings({
        showTranslateButton: true,
        translateButtonOpacity: 0,
        showReaderPill: true,
        readerPillOpacity: 0,
      })
    ).toEqual({
      showTranslateButton: false,
      translateButtonOpacity: 0,
      showReaderPill: false,
      readerPillOpacity: 0,
    });
  });

  it('defaults non-boolean switches to enabled and clamps opacity', () => {
    expect(
      resolveOnPageVisibilitySettings({
        showTranslateButton: 'false' as unknown as boolean,
        translateButtonOpacity: 250,
        showReaderPill: 0 as unknown as boolean,
        readerPillOpacity: 250,
      })
    ).toEqual({
      showTranslateButton: true,
      translateButtonOpacity: 100,
      showReaderPill: true,
      readerPillOpacity: 100,
    });

    expect(
      resolveOnPageVisibilitySettings({
        translateButtonOpacity: -25,
      })
    ).toEqual({
      showTranslateButton: false,
      translateButtonOpacity: 0,
      showReaderPill: true,
      readerPillOpacity: 100,
    });
  });

  it.each([
    ['a numeric string', '50'],
    ['NaN', Number.NaN],
  ])('defaults %s opacity to 100', (_label, opacity) => {
    const settings = resolveOnPageVisibilitySettings({
      translateButtonOpacity: opacity as unknown as number,
      readerPillOpacity: opacity as unknown as number,
    });

    expect(settings.translateButtonOpacity).toBe(100);
    expect(settings.readerPillOpacity).toBe(100);
    expect(settings.showTranslateButton).toBe(true);
    expect(settings.showReaderPill).toBe(true);
  });

  it('keeps a switch off even with non-zero opacity', () => {
    const settings = resolveOnPageVisibilitySettings({
      showTranslateButton: false,
      translateButtonOpacity: 80,
    });

    expect(settings.showTranslateButton).toBe(false);
    expect(settings.translateButtonOpacity).toBe(80);
  });

  it('treats opacity 1 as visible', () => {
    const settings = resolveOnPageVisibilitySettings({
      translateButtonOpacity: 1,
      readerPillOpacity: 1,
    });

    expect(settings.showTranslateButton).toBe(true);
    expect(settings.showReaderPill).toBe(true);
    expect(settings.translateButtonOpacity).toBe(1);
    expect(settings.readerPillOpacity).toBe(1);
  });
});
