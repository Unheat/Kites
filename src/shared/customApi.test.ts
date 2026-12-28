import { describe, expect, it } from 'vitest';
import {
  CUSTOM_API_DEFAULT_CONTEXT_WINDOW,
  CUSTOM_API_MAX_CONTEXT_WINDOW,
  CUSTOM_API_MIN_CONTEXT_WINDOW,
  clampCustomApiContextWindow,
  detectStructuredOutputMode,
  isStructuredOutputModeId,
  normalizeCustomApiConfig,
  resolveStructuredOutputMode,
  supportsStructuredOutputSelection,
  validateCompatibleBaseUrl,
} from './customApi';

describe('customApi validation', () => {
  it.each([
    ['openai', { id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key' }],
    ['gemini', { id: 'api-2', provider: 'gemini', modelName: 'gemini-1.5', apiKey: 'key' }],
    ['claude', { id: 'api-claude', provider: 'claude', modelName: 'claude-3', apiKey: 'key' }],
  ])('accepts a valid %s configuration', (_provider, config) => {
    expect(normalizeCustomApiConfig(config)).toEqual(config);
  });

  it('normalizes trailing slashes and validates compatible URLs', () => {
    expect(validateCompatibleBaseUrl('https://openrouter.ai/api/v1/')).toEqual({ normalized: 'https://openrouter.ai/api/v1' });
    expect(validateCompatibleBaseUrl('http://insecure.example.com')).toHaveProperty('error');
    expect(validateCompatibleBaseUrl('https://user:pass@example.com')).toHaveProperty('error');
    expect(validateCompatibleBaseUrl('http://localhost:8080')).toEqual({ normalized: 'http://localhost:8080' });
  });

  it('strips a /chat/completions suffix and trims surrounding whitespace', () => {
    expect(validateCompatibleBaseUrl('https://openai.com/v1/chat/completions')).toEqual({ normalized: 'https://openai.com/v1' });
    expect(validateCompatibleBaseUrl('  https://openrouter.ai/api/v1/  ')).toEqual({ normalized: 'https://openrouter.ai/api/v1' });
  });

  it('accepts HTTP loopback variants and rejects malformed URLs', () => {
    expect(validateCompatibleBaseUrl('http://127.0.0.1:8080/v1')).toEqual({ normalized: 'http://127.0.0.1:8080/v1' });
    expect(validateCompatibleBaseUrl('http://[::1]:8080')).toEqual({ normalized: 'http://[::1]:8080' });
    expect(validateCompatibleBaseUrl('not-a-url')).toEqual({
      error: 'Base URL must be an absolute HTTP(S) URL.',
      errorCode: 'invalid-url',
    });
  });

  it.each([
    ['null', null],
    ['empty id', { id: '', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key' }],
    ['whitespace id', { id: '   ', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key' }],
    ['whitespace modelName', { id: 'api-3', provider: 'openai', modelName: '  ', apiKey: 'key' }],
    ['whitespace apiKey', { id: 'api-3', provider: 'openai', modelName: 'gpt-4o', apiKey: '  ' }],
    ['unsupported provider', { id: 'api-3', provider: 'unsupported', modelName: 'model', apiKey: 'key' }],
    ['missing compatible baseUrl', { id: 'api-4', provider: 'openai-compatible', modelName: 'model', apiKey: 'key' }],
    ['invalid compatible baseUrl', { id: 'api-4', provider: 'openai-compatible', modelName: 'model', apiKey: 'key', baseUrl: 'http://insecure.example.com' }],
    ['non-string compatible baseUrl', { id: 'api-4', provider: 'openai-compatible', modelName: 'model', apiKey: 'key', baseUrl: 123 }],
    ['string primitive', 'not-an-object'],
    ['number primitive', 42],
    ['array primitive', []],
  ])('rejects malformed configs (%s)', (_name, value) => {
    expect(normalizeCustomApiConfig(value)).toBeUndefined();
  });

  it('trims and caps customPrompt while dropping whitespace-only prompts', () => {
    const long = normalizeCustomApiConfig({
      id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', customPrompt: `  ${'x'.repeat(4100)}  `,
    });
    expect(long?.customPrompt).toHaveLength(4000);
    const blank = normalizeCustomApiConfig({
      id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', customPrompt: '   ',
    });
    expect(blank).toEqual({ id: 'api-1', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key' });
  });
});

describe('structured output catalog', () => {
  it('validates structured output mode ids', () => {
    expect(isStructuredOutputModeId('json-schema')).toBe(true);
    expect(isStructuredOutputModeId('json_schema')).toBe(false);
    expect(isStructuredOutputModeId(undefined)).toBe(false);
  });

  it('supports explicit selection only for OpenAI-shaped providers', () => {
    expect(supportsStructuredOutputSelection('openai')).toBe(true);
    expect(supportsStructuredOutputSelection('openai-compatible')).toBe(true);
    expect(supportsStructuredOutputSelection('gemini')).toBe(false);
    expect(supportsStructuredOutputSelection('claude')).toBe(false);
  });

  it('detects a tier per provider without a base URL', () => {
    expect(detectStructuredOutputMode('openai')).toBe('json-schema');
    // Anthropic Messages and Google generateContent carry no response_format in this engine.
    expect(detectStructuredOutputMode('claude')).toBe('prompt-only');
    expect(detectStructuredOutputMode('gemini')).toBe('prompt-only');
    expect(detectStructuredOutputMode('openai-compatible')).toBe('prompt-only');
  });

  it('returns prompt-only for missing, empty, or whitespace base URLs', () => {
    expect(detectStructuredOutputMode('openai-compatible', '')).toBe('prompt-only');
    expect(detectStructuredOutputMode('openai-compatible', '   ')).toBe('prompt-only');
  });

  it('matches hostnames case-insensitively', () => {
    expect(detectStructuredOutputMode('openai-compatible', 'https://API.GROQ.COM/openai/v1')).toBe('json-schema');
  });

  it('throws for an unsupported provider', () => {
    expect(() => detectStructuredOutputMode('unsupported' as never)).toThrow('Unsupported Custom API provider: unsupported');
  });

  it.each([
    ['https://api.groq.com/openai/v1', 'json-schema'],
    ['https://openrouter.ai/api/v1', 'json-schema'],
    ['https://api.mistral.ai/v1', 'json-schema'],
    ['https://api.x.ai/v1', 'json-schema'],
    ['https://api.deepseek.com/v1', 'json-object'],
    ['https://api.novita.ai/v3/openai', 'json-object'],
    // Subdomains inherit the table entry.
    ['https://eu.api.deepseek.com/v1', 'json-object'],
    // Proxies, self-hosted servers, and search endpoints must never be sent response_format.
    ['https://my-proxy.example.com/v1', 'prompt-only'],
    ['http://localhost:11434/v1', 'prompt-only'],
    ['not-a-url', 'prompt-only'],
  ])('detects %s as %s', (baseUrl, expected) => {
    expect(detectStructuredOutputMode('openai-compatible', baseUrl)).toBe(expected);
  });

  it('lets an explicit choice override detection and ignores an invalid stored value', () => {
    // Users may know their host better than the table does, in either direction.
    expect(resolveStructuredOutputMode('openai-compatible', 'https://my-proxy.example.com/v1', 'json-schema')).toBe('json-schema');
    expect(resolveStructuredOutputMode('openai-compatible', 'https://api.groq.com/openai/v1', 'prompt-only')).toBe('prompt-only');
    expect(resolveStructuredOutputMode('openai-compatible', 'https://api.groq.com/openai/v1', 'banana')).toBe('json-schema');
    // Gemini and Claude cannot express the field, so a stored tier is ignored rather than sent.
    expect(resolveStructuredOutputMode('gemini', undefined, 'json-schema')).toBe('prompt-only');
    expect(resolveStructuredOutputMode('claude', undefined, 'json-schema')).toBe('prompt-only');
  });

  it('falls back to detection when the explicit mode is undefined or null', () => {
    expect(resolveStructuredOutputMode('openai-compatible', 'https://api.groq.com/openai/v1', undefined)).toBe('json-schema');
    expect(resolveStructuredOutputMode('openai-compatible', 'https://api.groq.com/openai/v1', null)).toBe('json-schema');
  });

  it('persists an explicit tier but never invents one for incompatible providers', () => {
    expect(normalizeCustomApiConfig({
      id: 'api-5', provider: 'openai-compatible', modelName: 'deepseek-chat', apiKey: 'key',
      baseUrl: 'https://api.deepseek.com/v1', outputMode: 'json-object',
    })).toEqual({
      id: 'api-5', provider: 'openai-compatible', modelName: 'deepseek-chat', apiKey: 'key',
      baseUrl: 'https://api.deepseek.com/v1', outputMode: 'json-object',
    });

    // A retired or hand-edited value is dropped, not trusted and not fatal.
    expect(normalizeCustomApiConfig({
      id: 'api-6', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', outputMode: 'json_schema',
    })).toEqual({ id: 'api-6', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key' });

    // Configs saved before the field existed keep working unchanged.
    expect(normalizeCustomApiConfig({
      id: 'api-7', provider: 'claude', modelName: 'claude-3', apiKey: 'key', outputMode: 'json-schema',
    })).toEqual({ id: 'api-7', provider: 'claude', modelName: 'claude-3', apiKey: 'key' });
  });
});

describe('story context and context window configuration', () => {
  it('keeps storyContextEnabled only when explicitly true', () => {
    expect(normalizeCustomApiConfig({
      id: 'api-8', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true,
    })).toEqual({
      id: 'api-8', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: true,
    });
    // False, absent, and non-boolean values stay omitted so old snapshots keep their shape.
    expect(normalizeCustomApiConfig({
      id: 'api-9', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: false,
    })).toEqual({ id: 'api-9', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key' });
    expect(normalizeCustomApiConfig({
      id: 'api-10', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextEnabled: 'yes',
    })).toEqual({ id: 'api-10', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key' });
  });

  it('clamps contextWindow to 2048..131072 and drops invalid values', () => {
    expect(CUSTOM_API_DEFAULT_CONTEXT_WINDOW).toBe(8192);
    expect(CUSTOM_API_MIN_CONTEXT_WINDOW).toBe(2048);
    expect(CUSTOM_API_MAX_CONTEXT_WINDOW).toBe(131072);
    expect(clampCustomApiContextWindow(1024)).toBe(2048);
    expect(clampCustomApiContextWindow(32768)).toBe(32768);
    expect(clampCustomApiContextWindow(999_999)).toBe(131072);
    expect(clampCustomApiContextWindow(Number.NaN)).toBeUndefined();
    expect(clampCustomApiContextWindow('8192')).toBeUndefined();

    expect(normalizeCustomApiConfig({
      id: 'api-11', provider: 'openai-compatible', modelName: 'local', apiKey: 'key',
      baseUrl: 'http://localhost:11434/v1', contextWindow: 1000,
    })).toEqual({
      id: 'api-11', provider: 'openai-compatible', modelName: 'local', apiKey: 'key',
      baseUrl: 'http://localhost:11434/v1', contextWindow: 2048,
    });
    expect(normalizeCustomApiConfig({
      id: 'api-12', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', contextWindow: 'big',
    })).toEqual({ id: 'api-12', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key' });
  });

  it('clamps storyContextTokenBudget to 512..65536 and drops invalid values', () => {
    expect(normalizeCustomApiConfig({
      id: 'api-13', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key',
      storyContextEnabled: true, storyContextTokenBudget: 100,
    })).toEqual({
      id: 'api-13', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key',
      storyContextEnabled: true, storyContextTokenBudget: 512,
    });
    expect(normalizeCustomApiConfig({
      id: 'api-14', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key',
      storyContextTokenBudget: 999_999,
    })).toEqual({
      id: 'api-14', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key',
      storyContextTokenBudget: 65536,
    });
    expect(normalizeCustomApiConfig({
      id: 'api-15', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key', storyContextTokenBudget: 'lots',
    })).toEqual({ id: 'api-15', provider: 'openai', modelName: 'gpt-4o', apiKey: 'key' });
  });
});
