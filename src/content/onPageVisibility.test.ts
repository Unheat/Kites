import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ON_PAGE_VISIBILITY_SETTINGS,
  resolveOnPageVisibilitySettings,
} from './onPageVisibility';

describe('resolveOnPageVisibilitySettings', () => {
  it('defaults every on-page control to enabled at full opacity', () => {
    expect(DEFAULT_ON_PAGE_VISIBILITY_SETTINGS).toEqual({
      showTranslateButton: true,
      translateButtonOpacity: 100,
      showReaderPill: true,
      readerPillOpacity: 100,
    });
    expect(resolveOnPageVisibilitySettings(undefined)).toEqual(DEFAULT_ON_PAGE_VISIBILITY_SETTINGS);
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
});
