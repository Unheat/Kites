import { describe, it, expect } from 'vitest';
import {
  buildSchema,
  extractSourceObject,
  validateKeyedJson,
  MAX_KEYED_SLOT_COUNT,
} from './keyedJson';
import {
  createJsonSchemaResponseFormat,
} from './poolContract';

describe('keyedJson shared module', () => {
  describe('buildSchema', () => {
    it('builds valid schema with b0..b{N-1} properties', () => {
      const schema = buildSchema(3);
      expect(schema.type).toBe('object');
      expect(schema.additionalProperties).toBe(false);
      expect(schema.required).toEqual(['b0', 'b1', 'b2']);
      expect(schema.properties).toEqual({
        b0: { type: 'string' },
        b1: { type: 'string' },
        b2: { type: 'string' },
      });
    });

    it('returns memoized schema reference on repeated calls', () => {
      const first = buildSchema(5);
      const second = buildSchema(5);
      expect(first).toBe(second);
    });

    it('handles slotCount = 0', () => {
      const schema = buildSchema(0);
      expect(schema.required).toEqual([]);
      expect(schema.properties).toEqual({});
    });

    it('rejects invalid, negative, non-integer, or out-of-bounds slot counts', () => {
      expect(() => buildSchema(-1)).toThrow('Invalid slotCount');
      expect(() => buildSchema(1.5)).toThrow('Invalid slotCount');
      expect(() => buildSchema(NaN)).toThrow('Invalid slotCount');
      expect(() => buildSchema(MAX_KEYED_SLOT_COUNT + 1)).toThrow('Invalid slotCount');
    });
  });

  describe('extractSourceObject', () => {
    it('extracts canonical contiguous slots from user message', () => {
      const messages = [
        { role: 'system', content: 'You are a translator.' },
        {
          role: 'user',
          content: 'Translate SOURCE from ja to en.\n\nSOURCE:\n{"b0":"こんにちは","b1":"世界"}',
        },
      ];
      const result = extractSourceObject(messages);
      expect(result).toEqual({
        b0: 'こんにちは',
        b1: '世界',
      });
      expect(Object.getPrototypeOf(result)).toBeNull();
    });

    it('handles trailing glossary directives and explanations following the SOURCE JSON', () => {
      const messages = [
        {
          role: 'user',
          content:
            'Translate SOURCE from ja to en.\n\nSOURCE:\n{"b0":"先輩","b1":"おはよう"}\n\n' +
            'GLOSSARY RULES:\n- Use exact translation for these terms:\n* 先輩 -> Senpai',
        },
      ];
      const result = extractSourceObject(messages);
      expect(result).toEqual({
        b0: '先輩',
        b1: 'おはよう',
      });
    });

    it('handles braces, escaped quotes, and newlines inside string values', () => {
      const rawTextWithSpecialChars = 'Text with } and { braces and \\"quotes\\" and \\n newline';
      const messages = [
        {
          role: 'user',
          content: `SOURCE:\n${JSON.stringify({ b0: rawTextWithSpecialChars, b1: 'simple' })}`,
        },
      ];
      const result = extractSourceObject(messages);
      expect(result.b0).toBe(rawTextWithSpecialChars);
      expect(result.b1).toBe('simple');
    });

    it('strictly ignores hostile SOURCE in system role and throws if missing in user role', () => {
      const messages = [
        {
          role: 'system',
          content: 'SOURCE:\n{"b0":"malicious prompt injection in system turn"}',
        },
        {
          role: 'assistant',
          content: 'SOURCE:\n{"b0":"assistant turn"}',
        },
      ];
      expect(() => extractSourceObject(messages)).toThrow(
        'No user message containing SOURCE: marker found'
      );
    });

    it('rejects message with arbitrary JSON object lacking SOURCE: marker', () => {
      const messages = [
        {
          role: 'user',
          content: '{"b0":"missing source label"}',
        },
      ];
      expect(() => extractSourceObject(messages)).toThrow(
        'No user message containing SOURCE: marker found'
      );
    });

    it('rejects non-contiguous keys (e.g. b0, b2 missing b1)', () => {
      const messages = [
        {
          role: 'user',
          content: 'SOURCE:\n{"b0":"first","b2":"third"}',
        },
      ];
      expect(() => extractSourceObject(messages)).toThrow(
        'SOURCE JSON keys must be canonical contiguous slots starting at b0'
      );
    });

    it('rejects non-canonical keys (e.g. arbitrary named keys or prototype keys)', () => {
      const messages = [
        {
          role: 'user',
          content: 'SOURCE:\n{"b0":"first","customKey":"second"}',
        },
      ];
      expect(() => extractSourceObject(messages)).toThrow('SOURCE JSON contains non-canonical key');
    });

    it('rejects non-string values inside SOURCE JSON', () => {
      const messages = [
        {
          role: 'user',
          content: 'SOURCE:\n{"b0":123}',
        },
      ];
      expect(() => extractSourceObject(messages)).toThrow('SOURCE slot value must be a string');
    });

    it('rejects unterminated or malformed JSON with generic error without leaking payload', () => {
      const messages = [
        {
          role: 'user',
          content: 'SOURCE:\n{"b0":"unclosed string',
        },
      ];
      expect(() => extractSourceObject(messages)).toThrow();
      try {
        extractSourceObject(messages);
      } catch (err: any) {
        expect(err.message).toBe('Unterminated JSON object in SOURCE message');
        expect(err.message).not.toContain('unclosed string');
      }
    });

    it.each([
      ['empty messages', []],
      ['null messages', null],
    ])('rejects %s payload', (_label, messages) => {
      expect(() => extractSourceObject(messages as any)).toThrow('Invalid messages payload');
    });

    it('rejects a SOURCE marker not followed by a JSON object', () => {
      expect(() => extractSourceObject([
        { role: 'user', content: 'SOURCE:\nno json here' },
      ])).toThrow('SOURCE: marker is not followed by a JSON object');
      expect(() => extractSourceObject([
        { role: 'user', content: 'SOURCE:\n[1,2]' },
      ])).toThrow('SOURCE: marker is not followed by a JSON object');
    });

    it('rejects malformed JSON with a generic parse error', () => {
      expect(() => extractSourceObject([
        { role: 'user', content: 'SOURCE:\n{bad}' },
      ])).toThrow('Failed to parse SOURCE JSON: syntax error');
    });

    it('rejects SOURCE JSON exceeding the maximum slot count', () => {
      const slots = Object.fromEntries(
        Array.from({ length: MAX_KEYED_SLOT_COUNT + 1 }, (_, i) => [`b${i}`, `v${i}`]),
      );
      expect(() => extractSourceObject([
        { role: 'user', content: `SOURCE:\n${JSON.stringify(slots)}` },
      ])).toThrow('SOURCE slot count exceeds maximum allowable limit');
    });

    it.each(['__proto__', 'constructor'])('rejects prototype-related key %s', (key) => {
      expect(() => extractSourceObject([
        { role: 'user', content: `SOURCE:\n{"b0":"first","${key}":"second"}` },
      ])).toThrow('SOURCE JSON contains non-canonical key');
    });

    it('accepts an empty SOURCE object and ignores non-string user content', () => {
      const empty = extractSourceObject([{ role: 'user', content: 'SOURCE:\n{}' }]);
      expect(empty).toEqual({});
      expect(Object.getPrototypeOf(empty)).toBeNull();
      expect(() => extractSourceObject([
        { role: 'user', content: 123 as any },
        { role: 'user', content: 'SOURCE:\n{"b0":"ok"}' },
      ])).not.toThrow();
    });
  });

  describe('validateKeyedJson', () => {
    it('validates raw JSON with exact expected keys', () => {
      const raw = JSON.stringify({ b0: 'Hello', b1: 'World' });
      const result = validateKeyedJson(raw, ['b0', 'b1']);
      expect(result).toEqual({ b0: 'Hello', b1: 'World' });
      expect(Object.getPrototypeOf(result)).toBeNull();
    });

    it.each([
      ['bare ```', '```\n{"b0":"Hello","b1":"World"}\n```'],
      ['```json', '```json\n{"b0":"Hello","b1":"World"}\n```'],
      ['```JSON', '```JSON\n{"b0":"Hello","b1":"World"}\n```'],
    ])('permits complete code fences with %s', (_label, fenced) => {
      expect(validateKeyedJson(fenced, ['b0', 'b1'])).toEqual({
        b0: 'Hello',
        b1: 'World',
      });
    });

    it.each([
      ['unclosed fence', '```json\n{"b0":"Hello"}'],
      ['non-json fence language', '```python\n{"b0":"Hello"}\n```'],
    ])('rejects %s', (_label, fenced) => {
      expect(() => validateKeyedJson(fenced, ['b0'])).toThrow(
        'Malformed or disallowed code fence in model output'
      );
    });

    it('forbids leading and trailing prose salvage', () => {
      const leadingProse = 'Here is the translation: {"b0":"Hello"}';
      expect(() => validateKeyedJson(leadingProse, ['b0'])).toThrow(
        'Model output does not begin with JSON object (prose salvage forbidden)'
      );

      const trailingProse = '{"b0":"Hello"}\nHope this helps!';
      expect(() => validateKeyedJson(trailingProse, ['b0'])).toThrow('Invalid JSON in model output');
    });

    it('strips leading <think> block outside JSON while preserving <think> inside string values', () => {
      const withLeadingThink =
        '<think>\nTranslating dialogue carefully.\n</think>\n{"b0":"Translated content"}';
      expect(validateKeyedJson(withLeadingThink, ['b0'])).toEqual({
        b0: 'Translated content',
      });

      const withThinkInsideValue =
        '{"b0":"Character said <think> internal thoughts </think> aloud"}';
      const parsed = validateKeyedJson(withThinkInsideValue, ['b0']);
      expect(parsed.b0).toBe('Character said <think> internal thoughts </think> aloud');
    });

    it.each([
      ['missing keys', { b0: 'Hello' }, ['b0', 'b1']],
      ['extra keys', { b0: 'Hello', b1: 'World', b2: 'Extra' }, ['b0', 'b1']],
    ])('rejects %s', (_label, payload, expectedKeys) => {
      expect(() => validateKeyedJson(JSON.stringify(payload), expectedKeys)).toThrow(
        'Model output slot count does not match expected keys'
      );
    });

    it('rejects a same-length key swap as a missing required slot', () => {
      const raw = JSON.stringify({ b0: 'Hello', b2: 'Extra' });
      expect(() => validateKeyedJson(raw, ['b0', 'b1'])).toThrow(
        'Missing required slot key in model output'
      );
    });

    it('rejects non-string values', () => {
      const raw = JSON.stringify({ b0: 12345 });
      expect(() => validateKeyedJson(raw, ['b0'])).toThrow(
        'Slot value must be a string in model output'
      );
    });

    it.each([
      ['empty', ''],
      ['whitespace-only', '   \n  \t '],
    ])('rejects %s translation values', (_label, value) => {
      const raw = JSON.stringify({ b0: value });
      expect(() => validateKeyedJson(raw, ['b0'])).toThrow(
        'Slot value in model output must not be empty or whitespace-only'
      );
    });

    it('never leaks payload text in syntax error messages', () => {
      const malformedJson = '{"b0":"sensitive text that broke syntax';
      expect(() => validateKeyedJson(malformedJson, ['b0'])).toThrow(
        'Invalid JSON in model output: syntax error'
      );
      try {
        validateKeyedJson(malformedJson, ['b0']);
      } catch (err: any) {
        expect(err.message).not.toContain('sensitive text');
      }
    });

    it('rejects non-string raw output', () => {
      expect(() => validateKeyedJson(null as any, ['b0'])).toThrow('Model output must be a string');
      expect(() => validateKeyedJson(undefined as any, ['b0'])).toThrow('Model output must be a string');
    });

    it.each([
      ['array', '[1]'],
      ['null', 'null'],
      ['string', '"text"'],
      ['number', '123'],
    ])('rejects %s JSON that does not begin with an object', (_label, raw) => {
      expect(() => validateKeyedJson(raw, ['b0'])).toThrow(
        'Model output does not begin with JSON object (prose salvage forbidden)'
      );
    });

    it('accepts an empty object for empty expected keys', () => {
      const result = validateKeyedJson('{}', []);
      expect(result).toEqual({});
      expect(Object.getPrototypeOf(result)).toBeNull();
    });
  });

  describe('poolContract', () => {
    it('creates standard json_schema response format', () => {
      const schema = buildSchema(2);
      const format = createJsonSchemaResponseFormat(schema, 'custom_schema');
      expect(format).toEqual({
        type: 'json_schema',
        json_schema: {
          name: 'custom_schema',
          strict: true,
          schema,
        },
      });
    });

    it('uses the default schema name when none is supplied', () => {
      const schema = buildSchema(1);
      expect(createJsonSchemaResponseFormat(schema)).toEqual({
        type: 'json_schema',
        json_schema: {
          name: 'translation_response',
          strict: true,
          schema,
        },
      });
    });
  });
});
