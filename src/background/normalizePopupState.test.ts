import { describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  const stubListener = { addListener: vi.fn() };
  (globalThis as any).chrome = {
    ...((globalThis as any).chrome || {}),
    contextMenus: {
      removeAll: vi.fn((cb) => cb?.()),
      create: vi.fn(),
      onClicked: stubListener,
    },
    runtime: {
      ...((globalThis as any).chrome?.runtime ?? {}),
      onMessage: stubListener,
      onStartup: stubListener,
      onInstalled: stubListener,
    },
  };
});

import type { PopupState } from '../shared/types';
import { DEFAULT_POPUP_STATE } from '../shared/types';
import { normalizePopupState } from './index';

describe('normalizePopupState', () => {
  it.each([undefined, 'comic-sans-fake'])('normalizes invalid renderFontPresetId %s to standard and flags changed', (renderFontPresetId) => {
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      renderFontPresetId: renderFontPresetId as any,
    } as PopupState);

    expect(result.changed).toBe(true);
    expect(result.state.renderFontPresetId).toBe('standard');
  });

  it('completes legacy state and deep-merges WebGPU overrides', () => {
    const result = normalizePopupState({
      activeEngineId: 'gg-translate',
      webgpuOverrides: { inpaint: false } as PopupState['webgpuOverrides'],
    });

    expect(result.changed).toBe(true);
    expect(result.state.webgpuOverrides).toEqual({ llm: true, inpaint: false, ocr: true, bubble: true, color: true });
    expect(result.state.activeOcrId).toBe(DEFAULT_POPUP_STATE.activeOcrId);
    expect(result.state.customApis).toEqual([]);
  });

  it.each([undefined, '', 'invalid-color'])('normalizes missing or invalid activeColorId %j to none', (activeColorId) => {
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      activeColorId: activeColorId as any,
    } as PopupState);

    expect(result.changed).toBe(true);
    expect(result.state.activeColorId).toBe('none');
  });

  it('preserves valid renderFontPresetId without flagging changed', () => {
    const validState: PopupState = {
      ...DEFAULT_POPUP_STATE,
      renderFontPresetId: 'comic',
    };

    const result = normalizePopupState(validState);
    expect(result.changed).toBe(false);
    expect(result.state.renderFontPresetId).toBe('comic');
  });

  it.each([undefined, 'invalid-mode'])('normalizes missing or invalid bubbleMode %j to neural', (bubbleMode) => {
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      bubbleMode: bubbleMode as any,
    } as PopupState);

    expect(result.changed).toBe(true);
    expect(result.state.bubbleMode).toBe('neural');
  });

  it.each(['off', 'heuristic', 'neural'] as const)('preserves valid bubbleMode %s without flagging changed', (bubbleMode) => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, bubbleMode });

    expect(result.changed).toBe(false);
    expect(result.state.bubbleMode).toBe(bubbleMode);
  });

  it.each([undefined, null, 'invalid', '', 0, 7, 'toString'])('defaults invalid or missing historyRetention %s to 1week', (historyRetention) => {
    const savedState = { ...DEFAULT_POPUP_STATE, historyRetention } as unknown as PopupState;
    const result = normalizePopupState(savedState);

    expect(result.state.historyRetention).toBe('1week');
    expect(result.changed).toBe(true);
  });

  it.each(['1day', '1week', '1month', 'never'] as const)('preserves valid historyRetention %s without flagging changed', (historyRetention) => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, historyRetention });

    expect(result.state.historyRetention).toBe(historyRetention);
    expect(result.changed).toBe(false);
  });

  it('defaults missing glossary settings to disabled and empty', () => {
    const result = normalizePopupState({ activeEngineId: 'gg-translate' });
    expect(result.state.glossaryEnabled).toBe(false);
    expect(result.state.glossaryEntries).toEqual([]);
  });

  it('normalizes glossary data at the background storage boundary', () => {
    const saved = {
      ...DEFAULT_POPUP_STATE,
      glossaryEnabled: 'true',
      glossaryEntries: [
        { source: '  先輩 ', target: ' Senpai ' },
        { source: '', target: 'ignored' },
        null,
      ],
    } as unknown as PopupState;
    const result = normalizePopupState(saved);
    expect(result.state.glossaryEnabled).toBe(false);
    expect(result.state.glossaryEntries).toEqual([{ source: '先輩', target: 'Senpai' }]);
    expect(result.changed).toBe(true);
  });

  it('preserves valid glossary preferences', () => {
    const saved: PopupState = {
      ...DEFAULT_POPUP_STATE,
      glossaryEnabled: true,
      glossaryEntries: [{ source: '先輩', target: 'Senpai' }],
    };
    expect(normalizePopupState(saved)).toEqual({ state: saved, changed: false });
  });

  it('preserves richer glossary fields at the storage boundary', () => {
    const saved: PopupState = {
      ...DEFAULT_POPUP_STATE,
      glossaryEnabled: true,
      glossaryEntries: [{
        source: '先輩',
        target: 'Senpai',
        category: 'character',
        gender: 'male',
        aliases: ['せんぱい'],
        description: 'Upperclassman',
        origin: 'ai',
      }],
    };
    expect(normalizePopupState(saved)).toEqual({ state: saved, changed: false });
  });

  it('drops invalid optional glossary fields at the storage boundary', () => {
    const saved = {
      ...DEFAULT_POPUP_STATE,
      glossaryEnabled: true,
      glossaryEntries: [{
        source: '先輩',
        target: 'Senpai',
        category: 5,
        gender: '',
        aliases: ['せんぱい', 42],
        description: '  ',
        origin: 'robot',
      }],
    } as unknown as PopupState;
    const result = normalizePopupState(saved);
    expect(result.state.glossaryEntries).toEqual([
      { source: '先輩', target: 'Senpai', aliases: ['せんぱい'] },
    ]);
    expect(result.changed).toBe(true);
  });

  it('normalizes disabledDomains and siteRules at storage boundary', () => {
    const raw = {
      ...DEFAULT_POPUP_STATE,
      disabledDomains: [' MangaDex.Org ', 'mangadex.org', 'https://bato.to/read', 123],
      siteRules: [
        { domain: 'MangaDex.Org', selector: ' #readerarea img ', enabled: true },
        { domain: '', selector: 'img', enabled: true },
        { domain: 'bato.to', selector: '{bad}', enabled: true },
        null,
      ],
    } as unknown as PopupState;

    const result = normalizePopupState(raw);
    expect(result.state.disabledDomains).toEqual(['mangadex.org', 'bato.to']);
    expect(result.state.siteRules).toEqual([
      { domain: 'mangadex.org', selector: '#readerarea img', enabled: true },
    ]);
    expect(result.changed).toBe(true);
  });

  it('normalizes customPrompt and clamps to 250 characters', () => {
    const longPrompt = 'A'.repeat(300);
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      customPrompt: longPrompt,
    });

    expect(result.state.customPrompt).toHaveLength(250);
    expect(result.changed).toBe(true);
  });

  it('preserves customPrompt in custom API configurations up to 4000 characters', () => {
    const longApiPrompt = 'B'.repeat(4500);
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      customApis: [
        {
          id: 'api-1',
          provider: 'openai',
          modelName: 'gpt-4o',
          apiKey: 'key-1',
          customPrompt: longApiPrompt,
        },
      ],
    });

    expect(result.state.customApis[0].customPrompt).toHaveLength(4000);
  });

  it('defaults missing on-page visibility controls to enabled at full opacity', () => {
    const {
      showTranslateButton: _showTranslateButton,
      translateButtonOpacity: _translateButtonOpacity,
      showReaderPill: _showReaderPill,
      readerPillOpacity: _readerPillOpacity,
      ...legacyState
    } = DEFAULT_POPUP_STATE;
    const result = normalizePopupState(legacyState);

    expect(result.state.showTranslateButton).toBe(true);
    expect(result.state.translateButtonOpacity).toBe(100);
    expect(result.state.showReaderPill).toBe(true);
    expect(result.state.readerPillOpacity).toBe(100);
    expect(result.changed).toBe(true);
  });

  it('preserves explicit on-page visibility settings without flagging changed', () => {
    const saved: PopupState = {
      ...DEFAULT_POPUP_STATE,
      showTranslateButton: false,
      translateButtonOpacity: 0,
      showReaderPill: false,
      readerPillOpacity: 0,
    };
    expect(normalizePopupState(saved)).toEqual({ state: saved, changed: false });
  });

  it('keeps the stored opacity when a control is switched off', () => {
    const saved: PopupState = {
      ...DEFAULT_POPUP_STATE,
      showTranslateButton: false,
      translateButtonOpacity: 50,
      showReaderPill: false,
      readerPillOpacity: 25,
    };
    expect(normalizePopupState(saved)).toEqual({ state: saved, changed: false });
  });

  it.each([
    ['translateButtonOpacity', -20, 0, true],
    ['translateButtonOpacity', 0, 0, true],
    ['translateButtonOpacity', 37.6, 38, true],
    ['translateButtonOpacity', 100, 100, false],
    ['translateButtonOpacity', 150, 100, true],
    ['translateButtonOpacity', Number.NaN, 100, true],
    ['translateButtonOpacity', '50', 100, true],
    ['translateButtonOpacity', undefined, 100, true],
    ['readerPillOpacity', -20, 0, true],
    ['readerPillOpacity', 0, 0, true],
    ['readerPillOpacity', 37.6, 38, true],
    ['readerPillOpacity', 100, 100, false],
    ['readerPillOpacity', 150, 100, true],
    ['readerPillOpacity', Number.NaN, 100, true],
    ['readerPillOpacity', '50', 100, true],
    ['readerPillOpacity', undefined, 100, true],
  ] as const)('normalizes %s %s to %i (changed: %s)', (field, value, expected, changed) => {
    const saved = { ...DEFAULT_POPUP_STATE, [field]: value } as unknown as PopupState;
    const result = normalizePopupState(saved);

    expect(result.state[field]).toBe(expected);
    expect(result.changed).toBe(changed);
  });

  it('folds zero opacity into off for both controls', () => {
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      showTranslateButton: true,
      translateButtonOpacity: 0,
      showReaderPill: true,
      readerPillOpacity: 0,
    });

    expect(result.state.showTranslateButton).toBe(false);
    expect(result.state.translateButtonOpacity).toBe(0);
    expect(result.state.showReaderPill).toBe(false);
    expect(result.state.readerPillOpacity).toBe(0);
    expect(result.changed).toBe(true);
  });

  it('defaults non-boolean on-page visibility switches to enabled', () => {
    const saved = {
      ...DEFAULT_POPUP_STATE,
      showTranslateButton: 'false',
      showReaderPill: 0,
    } as unknown as PopupState;
    const result = normalizePopupState(saved);

    expect(result.state.showTranslateButton).toBe(true);
    expect(result.state.showReaderPill).toBe(true);
    expect(result.changed).toBe(true);
  });

  it('preserves custom API story-context opt-in and clamps its context window and budget', () => {
    const saved: PopupState = {
      ...DEFAULT_POPUP_STATE,
      customApis: [
        {
          id: 'api-1',
          provider: 'openai',
          modelName: 'gpt-4o',
          apiKey: 'key',
          storyContextEnabled: true,
          contextWindow: 4096,
          storyContextTokenBudget: 2048,
        },
        {
          id: 'api-2',
          provider: 'openai',
          modelName: 'gpt-4o',
          apiKey: 'key',
          storyContextEnabled: false,
          contextWindow: 999999,
          storyContextTokenBudget: 10,
        },
      ],
    };
    const result = normalizePopupState(saved);

    expect(result.state.customApis[0]).toMatchObject({
      storyContextEnabled: true,
      contextWindow: 4096,
      storyContextTokenBudget: 2048,
    });
    // Explicit false is dropped so the default-off opt-in stays absent on disk.
    expect(result.state.customApis[1].storyContextEnabled).toBeUndefined();
    expect(result.state.customApis[1].contextWindow).toBe(131072);
    expect(result.state.customApis[1].storyContextTokenBudget).toBe(512);
  });

  it('clamps custom API max input and max output tokens at the storage boundary', () => {
    const saved: PopupState = {
      ...DEFAULT_POPUP_STATE,
      customApis: [
        {
          id: 'api-1',
          provider: 'openai',
          modelName: 'gpt-4o',
          apiKey: 'key',
          maxInputTokens: 100,
          maxOutputTokens: 999_999,
        },
        {
          id: 'api-2',
          provider: 'openai',
          modelName: 'gpt-4o',
          apiKey: 'key',
          maxInputTokens: 2048,
          maxOutputTokens: 1024,
        },
      ],
    };
    const result = normalizePopupState(saved);

    expect(result.state.customApis[0].maxInputTokens).toBe(512);
    expect(result.state.customApis[0].maxOutputTokens).toBe(65536);
    expect(result.state.customApis[1].maxInputTokens).toBe(2048);
    expect(result.state.customApis[1].maxOutputTokens).toBe(1024);
  });

  it.each(['auto', 'en', 'vi', 'zh-CN', 'ja', 'ko', 'es', 'pt-BR', 'id'] as const)(
    'preserves valid uiLanguage %s without flagging changed',
    (uiLanguage) => {
      const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, uiLanguage });

      expect(result.state.uiLanguage).toBe(uiLanguage);
      expect(result.changed).toBe(false);
    }
  );

  it.each([
    undefined,
    null,
    '',
    'zh',
    'zh-TW',
    'vi-VN',
    'pt',
    'pt-PT',
    'ja-JP',
    'ko-KR',
    'es-ES',
    'in',
    'id-ID',
    'fr',
    42,
  ])('defaults invalid or missing uiLanguage %s to auto', (uiLanguage) => {
    const saved = { ...DEFAULT_POPUP_STATE, uiLanguage } as unknown as PopupState;
    const result = normalizePopupState(saved);

    expect(result.state.uiLanguage).toBe('auto');
    expect(result.changed).toBe(true);
  });

  it('keeps story context out of the global popup state', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE });

    expect(result.state).not.toHaveProperty('storyContext');
    expect(result.state).not.toHaveProperty('storyContextEnabled');
  });

  it('normalizes the global story-context feature toggle to explicit true only', () => {
    expect(normalizePopupState({ ...DEFAULT_POPUP_STATE }).state.storyContextFeatureEnabled).toBe(false);
    expect(
      normalizePopupState({ ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true }).state.storyContextFeatureEnabled,
    ).toBe(true);
    for (const value of [undefined, null, 'true', 1, false]) {
      const saved = { ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: value } as unknown as PopupState;
      expect(normalizePopupState(saved).state.storyContextFeatureEnabled).toBe(false);
    }
  });

  it('returns defaults with changed true for undefined input', () => {
    const result = normalizePopupState(undefined);

    expect(result.state).toEqual(DEFAULT_POPUP_STATE);
    expect(result.changed).toBe(true);
  });

  it('falls back to the default engine when activeEngineId is unsupported', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, activeEngineId: 'unknown-engine' });

    expect(result.state.activeEngineId).toBe(DEFAULT_POPUP_STATE.activeEngineId);
    expect(result.changed).toBe(true);
  });

  it('allows cloudflare-translate only when the user is signed in', () => {
    const signedOut = normalizePopupState({ ...DEFAULT_POPUP_STATE, activeEngineId: 'cloudflare-translate' });
    expect(signedOut.state.activeEngineId).toBe(DEFAULT_POPUP_STATE.activeEngineId);

    const signedIn = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      activeEngineId: 'cloudflare-translate',
      userAccount: { provider: 'google', email: 'a@b.c', name: 'A', sub: 's', signedIn: true },
    });
    expect(signedIn.state.activeEngineId).toBe('cloudflare-translate');
  });

  it('keeps a custom API engine id that exists in customApis', () => {
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      activeEngineId: 'api_1',
      customApis: [{ id: 'api_1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key-1' }],
    });

    expect(result.state.activeEngineId).toBe('api_1');
  });

  it('filters fallbackChain to supported engines excluding the active engine and duplicates', () => {
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      activeEngineId: 'gg-translate',
      fallbackChain: [
        'gg-translate',
        'cloudflare-translate',
        'unknown-engine',
        'Llama-3.2-1B-Instruct-q4f16_1-MLC',
        'Llama-3.2-1B-Instruct-q4f16_1-MLC',
      ],
    });

    expect(result.state.fallbackChain).toEqual(['Llama-3.2-1B-Instruct-q4f16_1-MLC']);
  });

  it.each([
    ['lama-base', 'lama-manga'],
    ['lama-manga-fast', 'lama-manga'],
    ['aot', 'aotgan'],
  ])('migrates legacy activeInpaintId %s to %s', (legacyId, expected) => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, activeInpaintId: legacyId as any });

    expect(result.state.activeInpaintId).toBe(expected);
    expect(result.changed).toBe(true);
  });

  it('falls back to the default inpaint tier for an unsupported id', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, activeInpaintId: 'unknown-inpaint' as any });

    expect(result.state.activeInpaintId).toBe(DEFAULT_POPUP_STATE.activeInpaintId);
  });

  it('migrates legacy neural-mask bubbleMode to neural', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, bubbleMode: 'neural-mask' as any });

    expect(result.state.bubbleMode).toBe('neural');
    expect(result.changed).toBe(true);
  });

  it('falls back to the default OCR tier for an unsupported activeOcrId', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, activeOcrId: 'unknown-ocr' as any });

    expect(result.state.activeOcrId).toBe(DEFAULT_POPUP_STATE.activeOcrId);
  });

  it('falls back to the default sfxPolicy for an unsupported value', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, sfxPolicy: 'explode' as any });

    expect(result.state.sfxPolicy).toBe(DEFAULT_POPUP_STATE.sfxPolicy);
  });

  it('normalizes an invalid renderFontAlignment to auto', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, renderFontAlignment: 'justify' as any });

    expect(result.state.renderFontAlignment).toBe('auto');
  });

  it.each([
    [4, 4],
    [24, 24],
    [3, 6],
    [25, 6],
    [Number.NaN, 6],
    ['12', 6],
  ])('normalizes renderFontMinSize %s to %i', (renderFontMinSize, expected) => {
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      renderFontMinSize: renderFontMinSize as any,
    });

    expect(result.state.renderFontMinSize).toBe(expected);
  });

  it('normalizes non-true render font flags to false', () => {
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      renderFontBold: 1 as any,
      renderFontItalic: 'true' as any,
      renderFontStrokeDisabled: null as any,
    });

    expect(result.state.renderFontBold).toBe(false);
    expect(result.state.renderFontItalic).toBe(false);
    expect(result.state.renderFontStrokeDisabled).toBe(false);
  });

  it('drops invalid custom API entries and deduplicates by id', () => {
    const result = normalizePopupState({
      ...DEFAULT_POPUP_STATE,
      customApis: [
        { id: 'api_1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key-1' },
        { id: 'api_bad', provider: 'openai', modelName: 'gpt-4o', apiKey: '' },
        { id: 'api_1', provider: 'openai', modelName: 'gpt-4o-mini', apiKey: 'key-2' },
      ] as any,
    });

    expect(result.state.customApis).toEqual([
      { id: 'api_1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key-1' },
    ]);
  });

  it('defaults non-array customApis to an empty list', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, customApis: 'not-an-array' as any });

    expect(result.state.customApis).toEqual([]);
  });

  it('defaults non-string customPrompt to an empty string', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, customPrompt: 123 as any });

    expect(result.state.customPrompt).toBe('');
  });

  it('normalizes non-true webgpuSupported to null', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, webgpuSupported: 'yes' as any });

    expect(result.state.webgpuSupported).toBeNull();
  });
});
