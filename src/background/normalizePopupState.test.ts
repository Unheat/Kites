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
  it('normalizes missing or invalid renderFontPresetId to standard and flags changed', () => {
    const legacyState = {
      ...DEFAULT_POPUP_STATE,
      renderFontPresetId: undefined as any,
    } as PopupState;

    const result = normalizePopupState(legacyState);
    expect(result.changed).toBe(true);
    expect(result.state.renderFontPresetId).toBe('standard');

    const invalidState = {
      ...DEFAULT_POPUP_STATE,
      renderFontPresetId: 'comic-sans-fake' as any,
    } as PopupState;

    const invalidResult = normalizePopupState(invalidState);
    expect(invalidResult.changed).toBe(true);
    expect(invalidResult.state.renderFontPresetId).toBe('standard');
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

  it('normalizes missing or invalid activeColorId to none', () => {
    const invalidState = {
      ...DEFAULT_POPUP_STATE,
      activeColorId: 'invalid-color' as any,
    } as PopupState;

    const result = normalizePopupState(invalidState);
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

  it('normalizes missing or invalid bubbleMode to neural', () => {
    const legacyState = {
      ...DEFAULT_POPUP_STATE,
      bubbleMode: undefined as any,
    } as PopupState;

    const result = normalizePopupState(legacyState);
    expect(result.changed).toBe(true);
    expect(result.state.bubbleMode).toBe('neural');

    const invalidState = {
      ...DEFAULT_POPUP_STATE,
      bubbleMode: 'invalid-mode' as any,
    } as PopupState;

    const invalidResult = normalizePopupState(invalidState);
    expect(invalidResult.changed).toBe(true);
    expect(invalidResult.state.bubbleMode).toBe('neural');
  });

  it('preserves an explicitly saved off bubble mode', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, bubbleMode: 'off' });
    expect(result.changed).toBe(false);
    expect(result.state.bubbleMode).toBe('off');
  });

  it('preserves valid bubbleMode options without flagging changed', () => {
    const heuristicState: PopupState = {
      ...DEFAULT_POPUP_STATE,
      bubbleMode: 'heuristic',
    };
    expect(normalizePopupState(heuristicState).changed).toBe(false);
    expect(normalizePopupState(heuristicState).state.bubbleMode).toBe('heuristic');

    const neuralState: PopupState = {
      ...DEFAULT_POPUP_STATE,
      bubbleMode: 'neural',
    };
    expect(normalizePopupState(neuralState).changed).toBe(false);
    expect(normalizePopupState(neuralState).state.bubbleMode).toBe('neural');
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

  it('migrates legacy settings without historyRetention to the seven-day default', () => {
    const { historyRetention: _historyRetention, ...legacyState } = DEFAULT_POPUP_STATE;
    const result = normalizePopupState(legacyState);

    expect(result.state.historyRetention).toBe('1week');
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
    [-20, 0],
    [0, 0],
    [37.6, 38],
    [100, 100],
    [150, 100],
    [Number.NaN, 100],
    ['50', 100],
    [undefined, 100],
  ])('normalizes translateButtonOpacity %s to %i', (translateButtonOpacity, expected) => {
    const saved = { ...DEFAULT_POPUP_STATE, translateButtonOpacity } as unknown as PopupState;
    const result = normalizePopupState(saved);

    expect(result.state.translateButtonOpacity).toBe(expected);
  });

  it.each([
    [-20, 0],
    [0, 0],
    [37.6, 38],
    [100, 100],
    [150, 100],
    [Number.NaN, 100],
    ['50', 100],
    [undefined, 100],
  ])('normalizes readerPillOpacity %s to %i', (readerPillOpacity, expected) => {
    const saved = { ...DEFAULT_POPUP_STATE, readerPillOpacity } as unknown as PopupState;
    const result = normalizePopupState(saved);

    expect(result.state.readerPillOpacity).toBe(expected);
  });

  it('flags changed when clamping an out-of-range translateButtonOpacity', () => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, translateButtonOpacity: 150 });

    expect(result.state.translateButtonOpacity).toBe(100);
    expect(result.changed).toBe(true);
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

  it.each(['auto', 'en', 'vi', 'zh-CN'] as const)('preserves valid uiLanguage %s without flagging changed', (uiLanguage) => {
    const result = normalizePopupState({ ...DEFAULT_POPUP_STATE, uiLanguage });

    expect(result.state.uiLanguage).toBe(uiLanguage);
    expect(result.changed).toBe(false);
  });

  it.each([undefined, null, '', 'zh', 'zh-TW', 'vi-VN', 'fr', 42])('defaults invalid or missing uiLanguage %s to auto', (uiLanguage) => {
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
});
