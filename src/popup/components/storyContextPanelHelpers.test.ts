import { describe, expect, it } from 'vitest';
import { resolveStoryContextEngineStatus } from './storyContextPanelHelpers';
import type { CustomApiConfig } from '../../shared/types';

const optedInApi: CustomApiConfig = {
  id: 'api-1',
  provider: 'openai',
  modelName: 'gpt-4o',
  apiKey: 'key',
  storyContextEnabled: true,
};

const optedOutApi: CustomApiConfig = {
  id: 'api-2',
  provider: 'claude',
  modelName: 'claude-sonnet-4',
  apiKey: 'key',
  storyContextEnabled: false,
};

describe('resolveStoryContextEngineStatus', () => {
  it('reports the target API when the active Custom API opted in', () => {
    expect(resolveStoryContextEngineStatus('api-1', [optedInApi])).toEqual({
      kind: 'sent',
      apiId: 'api-1',
      apiLabel: 'openai/gpt-4o',
    });
  });

  it('reports the API-off state when the active Custom API has the toggle off or unset', () => {
    expect(resolveStoryContextEngineStatus('api-2', [optedInApi, optedOutApi])).toEqual({
      kind: 'api-off',
      apiId: 'api-2',
      apiLabel: 'claude/claude-sonnet-4',
    });
    const { storyContextEnabled: _omitted, ...unsetApi } = optedInApi;
    expect(resolveStoryContextEngineStatus('api-1', [unsetApi])).toEqual({
      kind: 'api-off',
      apiId: 'api-1',
      apiLabel: 'openai/gpt-4o',
    });
  });

  it.each([
    ['gg-translate', 'Google Translate'],
    ['cloudflare-translate', 'Cloud Shared Pool'],
    ['Qwen2.5-3B-Instruct-q4f16_1-MLC', 'Qwen2.5-3B-Instruct-q4f16_1-MLC'],
    ['Llama-3.1-8B-Instruct-q4f16_1-MLC-1k', 'Llama-3.1-8B-Instruct-q4f16_1-MLC-1k'],
    ['mystery-engine', 'mystery-engine'],
    ['', 'Unknown engine'],
  ])('labels the unsupported engine %s as %s', (engineId, engineLabel) => {
    expect(resolveStoryContextEngineStatus(engineId, [])).toEqual({
      kind: 'unsupported',
      engineId,
      engineLabel,
    });
  });

  it('offers the first opted-in Custom API as a switch target and ignores opted-out APIs', () => {
    expect(resolveStoryContextEngineStatus('gg-translate', [optedOutApi, optedInApi])).toEqual({
      kind: 'unsupported',
      engineId: 'gg-translate',
      engineLabel: 'Google Translate',
      optedInApi: { id: 'api-1', label: 'openai/gpt-4o' },
    });
    expect(resolveStoryContextEngineStatus('gg-translate', [optedOutApi])).toEqual({
      kind: 'unsupported',
      engineId: 'gg-translate',
      engineLabel: 'Google Translate',
    });
  });

  it('handles missing custom API lists', () => {
    expect(resolveStoryContextEngineStatus('gg-translate', undefined)).toEqual({
      kind: 'unsupported',
      engineId: 'gg-translate',
      engineLabel: 'Google Translate',
    });
  });
});
