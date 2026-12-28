import { describe, expect, it } from 'vitest';
import { resolveStudioOperationOverrides } from './studioRouteSettings';

describe('Studio operation overrides', () => {
  it('forwards every selected engine tier to offscreen operations', () => {
    expect(resolveStudioOperationOverrides({
      selectedOcrEngineId: 'v6-medium',
      selectedInpaintEngineId: 'telea',
      selectedTranslationEngineId: 'cloudflare-translate',
    })).toEqual({
      ocrEngineId: 'v6-medium',
      inpaintEngineId: 'telea',
      translationEngineId: 'cloudflare-translate',
    });
  });

  it('passes empty and undefined engine ids through unchanged', () => {
    expect(resolveStudioOperationOverrides({
      selectedOcrEngineId: '',
      selectedInpaintEngineId: undefined as any,
      selectedTranslationEngineId: '',
    })).toEqual({
      ocrEngineId: '',
      inpaintEngineId: undefined,
      translationEngineId: '',
    });
  });

  it('returns a fresh object that does not alias the state', () => {
    const state = {
      selectedOcrEngineId: 'v6-medium',
      selectedInpaintEngineId: 'telea',
      selectedTranslationEngineId: 'cloudflare-translate',
    };
    const overrides = resolveStudioOperationOverrides(state);
    expect(overrides).not.toBe(state);
    overrides.ocrEngineId = 'changed';
    expect(state.selectedOcrEngineId).toBe('v6-medium');
  });
});