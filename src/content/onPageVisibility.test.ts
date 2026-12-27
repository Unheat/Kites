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
    });
    expect(resolveOnPageVisibilitySettings(undefined)).toEqual(DEFAULT_ON_PAGE_VISIBILITY_SETTINGS);
  });

  it('preserves explicit off switches and a zero opacity', () => {
    expect(
      resolveOnPageVisibilitySettings({
        showTranslateButton: false,
        translateButtonOpacity: 0,
        showReaderPill: false,
      })
    ).toEqual({
      showTranslateButton: false,
      translateButtonOpacity: 0,
      showReaderPill: false,
    });
  });

  it('defaults non-boolean switches to enabled and clamps opacity', () => {
    expect(
      resolveOnPageVisibilitySettings({
        showTranslateButton: 'false' as unknown as boolean,
        translateButtonOpacity: 250,
        showReaderPill: 0 as unknown as boolean,
      })
    ).toEqual({
      showTranslateButton: true,
      translateButtonOpacity: 100,
      showReaderPill: true,
    });

    expect(
      resolveOnPageVisibilitySettings({
        translateButtonOpacity: -25,
      })
    ).toEqual({
      showTranslateButton: true,
      translateButtonOpacity: 0,
      showReaderPill: true,
    });
  });
});
