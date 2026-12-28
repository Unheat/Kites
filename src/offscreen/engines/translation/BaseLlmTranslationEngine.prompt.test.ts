import { describe, it, expect, beforeEach } from 'vitest';
import { BaseLlmTranslationEngine, AUTO_SOURCE_NAME } from './BaseLlmTranslationEngine';
import { setOracleDisabledForTests } from './targetLanguageOracle';
import type { GlossaryEntry } from '../../../shared/glossary';
import type { StoryContextPayload } from '../../../shared/storyContext';

/** Engine that only needs the prompt, so the prompt rules can be asserted in isolation. */
class PromptOnlyEngine extends BaseLlmTranslationEngine {
  protected async requestLlm(): Promise<string> {
    return '{}';
  }

  /**
   * @param sourceLang - Source language name handed to the prompt.
   * @param targetLang - Target language name handed to the prompt.
   * @param storyContext - Optional story context payload.
   * @param glossary - Optional glossary entries.
   * @returns The system prompt a real request would carry.
   */
  public promptFor(
    sourceLang: string,
    targetLang: string,
    storyContext?: StoryContextPayload,
    glossary: readonly GlossaryEntry[] = []
  ): string {
    return this.buildSystemPrompt(sourceLang, targetLang, glossary, undefined, storyContext);
  }

  /**
   * @param sourceLang - Source language name handed to the prompt.
   * @param targetLang - Target language name handed to the prompt.
   * @param texts - Segment texts to encode into the SOURCE payload.
   * @param storyContext - Optional story context payload.
   * @param glossary - Optional glossary entries.
   * @returns The user turn a real request would carry.
   */
  public userTurnFor(
    sourceLang: string,
    targetLang: string,
    texts: string[],
    storyContext?: StoryContextPayload,
    glossary: readonly GlossaryEntry[] = []
  ): string {
    const messages = this.buildJsonMessages(
      texts.map((text) => ({ text })) as never,
      sourceLang,
      targetLang,
      glossary,
      undefined,
      storyContext
    );
    return messages[1].content;
  }

  /**
   * @param sourceLang - Source language name handed to the prompt.
   * @param targetLang - Target language name handed to the prompt.
   * @param texts - Segment texts to encode into the SOURCE payload.
   * @param storyContext - Optional story context payload.
   * @param glossary - Optional glossary entries.
   * @returns The legacy flat prompt a fallback request would carry.
   */
  public flatPromptFor(
    sourceLang: string,
    targetLang: string,
    texts: string[],
    storyContext?: StoryContextPayload,
    glossary: readonly GlossaryEntry[] = []
  ): string {
    return this.buildPrompt(
      texts.map((text) => ({ text })) as never,
      sourceLang,
      targetLang,
      glossary,
      undefined,
      storyContext
    );
  }

  /**
   * @param sourceLang - Source language name handed to the prompt.
   * @param targetLang - Target language name handed to the prompt.
   * @returns The instruction line used by the batch-sizing estimate.
   */
  public estimateInstructionFor(sourceLang: string, targetLang: string): string {
    return this.buildUserInstruction(sourceLang, targetLang);
  }

  /**
   * @param lang - Language code or name to resolve.
   * @param role - Whether this is the source or the target language.
   * @returns The name the prompt will carry.
   */
  public resolveFor(lang: string | undefined, role: 'source' | 'target'): string {
    return this.resolveLanguage(lang, role);
  }

  /**
   * @param texts - Segment texts to encode into the legacy flat prompt.
   * @param sourceLang - Source language name handed to the prompt.
   * @param targetLang - Target language name handed to the prompt.
   * @param glossary - Glossary entries for the legacy prompt.
   * @param customPrompt - Optional custom prompt for the legacy prompt.
   * @returns The legacy flat prompt string.
   */
  public legacyPromptFor(
    texts: string[],
    sourceLang: string,
    targetLang: string,
    glossary: any[] = [],
    customPrompt?: string
  ): string {
    return this.buildPrompt(texts.map((text) => ({ text })) as never, sourceLang, targetLang, glossary, customPrompt);
  }
}

describe('copy rule in the system prompt', () => {
  it('asks for a translation of every value without escape hatches for debris or hard lines', () => {
    const prompt = new PromptOnlyEngine().promptFor('Japanese', 'English');

    expect(prompt).toContain('Translate every value.');
    expect(prompt).not.toContain('cannot be usefully translated');
    expect(prompt).toContain('no words at all');
    expect(prompt).toContain('already in English');
    expect(prompt).not.toContain('debris');
    expect(prompt).toContain('translate damaged or garbled text as best you can');
  });
});

describe('user instruction', () => {
  it('names the resolved direction and carries the SOURCE payload', () => {
    const userTurn = new PromptOnlyEngine().userTurnFor('Japanese', 'Vietnamese', ['こんにちは']);

    expect(userTurn).toBe('Translate SOURCE from Japanese to Vietnamese.\n\nSOURCE:\n{"b0":"こんにちは"}');
  });

  it('renders the same instruction the batch-size estimate is computed from', () => {
    const engine = new PromptOnlyEngine();
    const instruction = engine.estimateInstructionFor('Chinese', 'Thai');
    const userTurn = engine.userTurnFor('Chinese', 'Thai', ['你好']);

    // A drifted estimate describes a prompt that is never sent, so every batch is sized against
    // the wrong context budget. Exact prefix equality is the contract.
    expect(userTurn.startsWith(`${instruction}\n\nSOURCE:`)).toBe(true);
    expect(instruction).toBe('Translate SOURCE from Chinese to Thai.');
  });
});

describe('language resolution', () => {
  it('names the target the user actually picked', () => {
    const engine = new PromptOnlyEngine();

    expect(engine.resolveFor('en', 'target')).toBe('English');
    expect(engine.resolveFor('vi', 'target')).toBe('Vietnamese');
    expect(engine.resolveFor('ja', 'target')).toBe('Japanese');
  });

  it('treats an undeclared source as auto', () => {
    const engine = new PromptOnlyEngine();

    expect(engine.resolveFor('auto', 'source')).toBe('the detected source language');
    expect(engine.resolveFor(undefined, 'source')).toBe('the detected source language');
  });

  it('refuses an auto or missing target instead of silently picking English', () => {
    const engine = new PromptOnlyEngine();

    // 'auto' means "you decide" for a source only. Quietly answering "English" here would
    // translate the entire page into a language nobody asked for, with no error to notice.
    expect(() => engine.resolveFor('auto', 'target')).toThrow(/concrete language/);
    expect(() => engine.resolveFor('', 'target')).toThrow(/concrete language/);
    expect(() => engine.resolveFor(undefined, 'target')).toThrow(/concrete language/);
  });

  it('falls back to the raw code for unknown and region-code languages', () => {
    const engine = new PromptOnlyEngine();

    expect(engine.resolveFor('xx-YY', 'target')).toBe('xx-YY');
    expect(engine.resolveFor('xx-YY', 'source')).toBe('xx-YY');
    expect(engine.resolveFor('en-US', 'target')).toBe('en-US');
    expect(engine.resolveFor('zh-CN', 'target')).toBe('Chinese (Simplified)');
  });

  it('keeps a pinned source language name as given', () => {
    expect(new PromptOnlyEngine().resolveFor('Japanese', 'source')).toBe('Japanese');
  });
});

describe('legacy flat prompt', () => {
  it('includes custom guidelines and glossary rules when provided', () => {
    const prompt = new PromptOnlyEngine().legacyPromptFor(
      ['猫が好き'],
      'Japanese',
      'English',
      [{ source: '猫', target: 'cat' }],
      'Keep it casual.'
    );

    expect(prompt).toContain('Additional translation guidelines:\nKeep it casual.');
    expect(prompt).toContain('Terminology preferences:');
    expect(prompt).toContain('GLOSSARY_JSON:');
    expect(prompt).toContain('"cat"');
    expect(prompt).toContain('SOURCE:\n{"b0":"猫が好き"}');
  });

  it('omits custom guidelines and glossary rules when they are absent', () => {
    const prompt = new PromptOnlyEngine().legacyPromptFor(['猫が好き'], 'Japanese', 'English');

    expect(prompt).not.toContain('Additional translation guidelines:');
    expect(prompt).not.toContain('Terminology preferences:');
    expect(prompt).not.toContain('GLOSSARY_JSON:');
  });
});

describe('what the prompt is told about the source language', () => {
  /**
   * Records the prompt a real `translate()` call builds, so the rule can be asserted on the path
   * that actually runs rather than on `buildSystemPrompt` in isolation.
   */
  class RecordingEngine extends BaseLlmTranslationEngine {
    public readonly prompts: string[] = [];

    protected async requestLlm(
      prompt: string,
      messages?: { role: string; content: string }[]
    ): Promise<string> {
      this.prompts.push([prompt, ...(messages ?? []).map((message) => message.content)].join('\n'));
      // Answer every slot the caller asked for, or the batch is reported as omitted.
      const keys = [...prompt.matchAll(/"b(\d+)"/g)].map((match) => Number(match[1]));
      const slots = new Set<number>();
      for (const line of (messages?.[1]?.content ?? '').split('\n')) {
        for (const match of line.matchAll(/"b(\d+)"/g)) slots.add(Number(match[1]));
      }
      for (const key of keys) slots.add(key);
      return JSON.stringify(Object.fromEntries([...slots].map((index) => [`b${index}`, 'Hello'])));
    }
  }

  // The fixtures are English, so the already-target oracle must not answer for them.
  beforeEach(() => setOracleDisabledForTests(true));

  it.each([
    ['a page the page-level counter resolves confidently', ['お前、何してるんだ？', 'やめてくれ']],
    ['a kana-heavy page', ['ああ、そうか', 'もう遅い', 'なぜだ']],
  ])('does not name a guessed source language for %s', async (_label, texts) => {
    const engine = new RecordingEngine();

    await engine.translate(texts, 'auto', 'en');

    const prompt = engine.prompts.join('\n');
    expect(prompt).toContain(AUTO_SOURCE_NAME);
    expect(prompt).not.toContain('Japanese');
  });

  it('still names a source language the user pinned', async () => {
    const engine = new RecordingEngine();

    await engine.translate(['お前、何してるんだ？', 'やめてくれ'], 'ja', 'en');

    expect(engine.prompts.join('\n')).toContain('Japanese');
  });
});

describe('story context prompt parity', () => {
  const storyContext: StoryContextPayload = {
    manualNote: 'Hero is a knight.',
    previousPages: [{ page: 1, lines: ['Hello there.'] }],
  };

  it('appends the story block after SOURCE and before GLOSSARY_JSON in the user turn', () => {
    const engine = new PromptOnlyEngine();
    const userTurn = engine.userTurnFor(
      'Japanese',
      'Vietnamese',
      ['こんにちは'],
      storyContext,
      [{ source: 'こんにちは', target: 'Xin chào' }]
    );

    expect(userTurn.startsWith('Translate SOURCE from Japanese to Vietnamese.\n\nSOURCE:\n{"b0":"こんにちは"}')).toBe(true);
    expect(userTurn.indexOf('SOURCE:')).toBeLessThan(userTurn.indexOf('STORY_CONTEXT_JSON:'));
    expect(userTurn.indexOf('STORY_CONTEXT_JSON:')).toBeLessThan(userTurn.indexOf('GLOSSARY_JSON:'));
    expect(userTurn).toContain('"manual_note":"Hero is a knight."');
    expect(userTurn).toContain('"previous_pages":[{"page":1,"lines":["Hello there."]}]');
  });

  it('keeps story rules in the system prompt and never the story data', () => {
    const engine = new PromptOnlyEngine();
    const system = engine.promptFor('Japanese', 'Vietnamese', storyContext, [
      { source: 'こんにちは', target: 'Xin chào' },
    ]);

    expect(system).toContain('Story context:');
    expect(system).toContain('If STORY_CONTEXT_JSON conflicts with GLOSSARY_JSON, follow GLOSSARY_JSON.');
    expect(system).toContain('Terminology preferences:');
    expect(system).not.toContain('Hero is a knight.');
    expect(system).not.toContain('Hello there.');
    // Story rules come before glossary rules.
    expect(system.indexOf('Story context:')).toBeLessThan(system.indexOf('Terminology preferences:'));
  });

  it('renders the same rules and block in the legacy flat prompt', () => {
    const engine = new PromptOnlyEngine();
    const flat = engine.flatPromptFor('Japanese', 'Vietnamese', ['こんにちは'], storyContext, [
      { source: 'こんにちは', target: 'Xin chào' },
    ]);

    expect(flat).toContain('Story context:');
    expect(flat).toContain('STORY_CONTEXT_JSON:');
    expect(flat.indexOf('SOURCE:')).toBeLessThan(flat.indexOf('STORY_CONTEXT_JSON:'));
    expect(flat.indexOf('STORY_CONTEXT_JSON:')).toBeLessThan(flat.indexOf('GLOSSARY_JSON:'));
    expect(flat).toContain('"manual_note":"Hero is a knight."');
  });

  it('leaves the user turn byte-identical when no story context is supplied', () => {
    const engine = new PromptOnlyEngine();
    expect(engine.userTurnFor('Japanese', 'Vietnamese', ['こんにちは'])).toBe(
      'Translate SOURCE from Japanese to Vietnamese.\n\nSOURCE:\n{"b0":"こんにちは"}'
    );
    expect(engine.promptFor('Japanese', 'Vietnamese')).not.toContain('Story context:');
  });
});
