import { describe, expect, it } from 'vitest';
import {
  TRANSLATION_ENGINE_CAPABILITIES,
  engineSupportsStoryContext,
  getTranslationEngineCapability,
  resolveTranslationEngineKind,
} from './translationEngines';
import type { CustomApiConfig } from './types';

const optedInApi: CustomApiConfig = {
  id: 'api-1',
  provider: 'openai',
  modelName: 'gpt-4o',
  apiKey: 'key',
  storyContextEnabled: true,
};

const optedOutApi: CustomApiConfig = {
  id: 'api-2',
  provider: 'openai',
  modelName: 'gpt-4o',
  apiKey: 'key',
};

describe('translation engine capability catalog', () => {
  it('defines unique canonical ids with story context limited to Custom API', () => {
    const ids = TRANSLATION_ENGINE_CAPABILITIES.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(['custom-api', 'webllm', 'cloudflare-translate', 'gg-translate']);
    expect(TRANSLATION_ENGINE_CAPABILITIES.filter((entry) => entry.supportsStoryContext).map((entry) => entry.id))
      .toEqual(['custom-api']);
  });

  it('returns the matching capability record for every kind', () => {
    for (const entry of TRANSLATION_ENGINE_CAPABILITIES) {
      expect(getTranslationEngineCapability(entry.id)).toBe(entry);
    }
  });

  it('resolves engine kinds from ids, custom APIs, and registry entries', () => {
    expect(resolveTranslationEngineKind('api-1', [optedInApi])).toBe('custom-api');
    expect(resolveTranslationEngineKind('gg-translate', [])).toBe('gg-translate');
    expect(resolveTranslationEngineKind('cloudflare-translate', [])).toBe('cloudflare-translate');
    expect(resolveTranslationEngineKind('Qwen3.5-0.8B-q4f16_1-MLC', [])).toBe('webllm');
    expect(resolveTranslationEngineKind('custom-local-id', [], { engine: 'webllm' })).toBe('webllm');
    expect(resolveTranslationEngineKind('Xenova/archived-model', [])).toBeUndefined();
    expect(resolveTranslationEngineKind('', [])).toBeUndefined();
  });

  it('allows story context only for a Custom API that explicitly opted in', () => {
    expect(engineSupportsStoryContext('api-1', [optedInApi])).toBe(true);
    expect(engineSupportsStoryContext('api-2', [optedOutApi])).toBe(false);
    expect(engineSupportsStoryContext('api-missing', [optedInApi])).toBe(false);
  });

  it.each([
    ['gg-translate', []],
    ['cloudflare-translate', []],
    ['SmolLM2-135M-Instruct-q0f16-MLC', []],
    ['custom-local-id', [{ engine: 'webllm' }]],
    ['unknown-engine', []],
  ] as const)('never allows story context for %s', (engineId, registry) => {
    expect(engineSupportsStoryContext(engineId, [optedInApi], registry[0])).toBe(false);
  });
});
