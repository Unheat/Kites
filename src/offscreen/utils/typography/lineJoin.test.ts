import { describe, it, expect } from 'vitest';
import { WRAP_HYPHEN_MARKER, rejoinHyphenatedBreaks, unwrapSoftLines } from './lineJoin';
import { tokenizeDialogue } from './tokenizer';

describe('unwrapSoftLines', () => {
  it.each([
    { name: 'lowercase marked splits', input: `com${WRAP_HYPHEN_MARKER}\nmunity is im${WRAP_HYPHEN_MARKER}\nportant`, expected: 'community is important' },
    { name: 'uppercase marked splits', input: `EVERY${WRAP_HYPHEN_MARKER}\nONE else is here`, expected: 'EVERYONE else is here' },
    { name: 'legacy plain-hyphen uppercase splits', input: 'EVERY-\nONE else', expected: 'EVERYONE else' },
  ])('removes inserted soft hyphens and heals $name', ({ input, expected }) => {
    expect(unwrapSoftLines(input)).toBe(expected);
  });

  it.each([
    { name: 'Latin lines', input: 'Hello\nworld\nthis is a\ntest', expected: 'Hello world this is a test' },
    { name: 'continuous-script lines', input: 'ここで持ちこたえる\nのは私です。', expected: 'ここで持ちこたえるのは私です。' },
  ])('unwraps single soft newlines to spaces for $name', ({ input, expected }) => {
    expect(unwrapSoftLines(input)).toBe(expected);
  });

  it('preserves multi-newline paragraph breaks', () => {
    const text = 'Paragraph 1.\n\nParagraph 2.';
    expect(unwrapSoftLines(text)).toBe('Paragraph 1.\n\nParagraph 2.');
  });

  it('handles empty or blank string gracefully', () => {
    expect(unwrapSoftLines('')).toBe('');
    expect(unwrapSoftLines('   ')).toBe('');
  });

  it('keeps authored inline dashes intact (no line break after the hyphen)', () => {
    expect(unwrapSoftLines('a well-known fact')).toBe('a well-known fact');
  });

  it('tokenizes CJK and unspaced scripts cleanly without inserting artificial whitespace', () => {
    const jaText = 'ここで持ちこたえるのは私です。';
    const tokens = tokenizeDialogue(jaText);
    expect(tokens.length).toBeGreaterThan(1);
    // Punctuation 。 must be bound to previous character
    expect(tokens[tokens.length - 1]).toContain('。');
    expect(tokens.every((t) => !/\s/.test(t))).toBe(true);
  });

  it('unwraps CRLF line endings', () => {
    expect(unwrapSoftLines('Hello\r\nworld')).toBe('Hello world');
  });

  it('strips leading and trailing newlines', () => {
    expect(unwrapSoftLines('\nHello world\n')).toBe('Hello world');
  });

  it('collapses a triple newline into one paragraph break', () => {
    expect(unwrapSoftLines('A\n\n\nB')).toBe('A\n\nB');
  });

  it('heals a lowercase plain-hyphen split', () => {
    expect(unwrapSoftLines('com-\nmunity')).toBe('community');
  });

  it('heals a hyphen split with trailing whitespace before the newline', () => {
    expect(unwrapSoftLines('com- \nmunity')).toBe('community');
  });

  it('strips a trailing wrap marker or bare word joiner at end of string', () => {
    expect(unwrapSoftLines(`Hello${WRAP_HYPHEN_MARKER}`)).toBe('Hello');
    expect(unwrapSoftLines('Hello\u2060')).toBe('Hello');
  });
});

describe('rejoinHyphenatedBreaks', () => {
  it('rejoins marked and plain hyphen splits while preserving line structure', () => {
    expect(rejoinHyphenatedBreaks('Summer at the\ncom-\nmunity pool')).toBe('Summer at the\ncommunity pool');
    expect(rejoinHyphenatedBreaks(`Every${WRAP_HYPHEN_MARKER}\none else`)).toBe('Everyone else');
  });

  it('leaves non-Latin line breaks untouched', () => {
    expect(rejoinHyphenatedBreaks('这里不热吗\n我们走吧')).toBe('这里不热吗\n我们走吧');
  });

  it('returns an empty string unchanged', () => {
    expect(rejoinHyphenatedBreaks('')).toBe('');
  });

  it('rejoins multiple hyphen splits in one string', () => {
    expect(rejoinHyphenatedBreaks('com-\nmunity is im-\nportant')).toBe('community is important');
  });

  it('leaves a trailing hyphen at end of text untouched', () => {
    expect(rejoinHyphenatedBreaks('Hello-')).toBe('Hello-');
    expect(rejoinHyphenatedBreaks('Hello-\n')).toBe('Hello-\n');
  });

  it('preserves a Latin non-hyphen newline', () => {
    expect(rejoinHyphenatedBreaks('Hello\nworld')).toBe('Hello\nworld');
  });

  it('rejoins CRLF hyphen splits and normalizes CRLF to LF', () => {
    expect(rejoinHyphenatedBreaks('com-\r\nmunity')).toBe('community');
    expect(rejoinHyphenatedBreaks('Hello\r\nworld')).toBe('Hello\nworld');
  });
});

describe('tokenizeDialogue', () => {
  it.each([
    { input: '', expected: [''] },
    { input: '   ', expected: ['   '] },
    { input: 'Wait    what', expected: ['Wait', 'what'] },
    { input: '... !', expected: ['... !'] },
    { input: '! ...', expected: ['!', '...'] },
    { input: 'He said "stop"', expected: ['He', 'said', '"stop"'] },
    { input: 'Wait\nwhat', expected: ['Wait', 'what'] },
  ])('tokenizes $input', ({ input, expected }) => {
    expect(tokenizeDialogue(input)).toEqual(expected);
  });
});
