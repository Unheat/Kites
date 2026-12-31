import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setOracleDisabledForTests } from './targetLanguageOracle';
import { WebLLMEngine, WEBLLM_FIRST_TOKEN_MS, WEBLLM_IDLE_DEADLINE_MS, WEBLLM_MAX_GENERATION_MS, WEBLLM_PRESENCE_PENALTY, WEBLLM_RECOVERY_TEMPERATURE, WEBLLM_TEMPERATURE, temperatureForAttempt } from './WebLLMEngine';

// 1. Mock the @mlc-ai/web-llm module
const mockCreate = vi.fn();
const mockUnload = vi.fn();
const mockResetChat = vi.fn();
const mockCreateEngine = vi.hoisted(() => vi.fn());
const mockModelList = vi.hoisted(() => [] as any[]);

vi.mock('@mlc-ai/web-llm', () => {
  return {
    // The engine reads the record for its preflight check, so the test controls the catalogue.
    prebuiltAppConfig: { get model_list() { return mockModelList; } },
    CreateMLCEngine: mockCreateEngine.mockImplementation(async () => {
      return {
        chat: {
          completions: {
            create: mockCreate,
          },
        },
        resetChat: mockResetChat,
        unload: mockUnload,
      };
    }),
  };
});

// Mock hardware check so tests can pass without real WebGPU
const mockProbeAdapter = vi.hoisted(() => vi.fn());
const mockCheckWebGPU = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock('../../utils/hardware', () => {
  return {
    checkWebGPUAvailability: mockCheckWebGPU,
    probeWebGPUAdapter: mockProbeAdapter,
  };
});

// Mock chrome
(globalThis as any).chrome = {
  runtime: {
    sendMessage: vi.fn().mockImplementation((msg, callback) => {
      if (msg.type === 'GET_POPUP_STATE') {
        callback({
          webgpuMaster: true,
          webgpuOverrides: { llm: true },
        });
      }
    }),
  },
  storage: {
    local: {
      get: vi.fn().mockResolvedValue({
        popupState: {
          webgpuMaster: true,
          webgpuOverrides: { llm: true },
        },
      }),
      set: vi.fn().mockResolvedValue(undefined),
    },
  },
};

describe('WebLLMEngine Keyed JSON Protocol', () => {
  let engine: WebLLMEngine;

  beforeEach(async () => {
    // Fixtures are synthetic English sent as ja -> en, so the oracle must not skip them here.
    setOracleDisabledForTests(true);
    vi.clearAllMocks();
    mockProbeAdapter.mockResolvedValue({
      supported: true,
      features: new Set(['shader-f16']),
      maxStorageBufferBindingSize: 1024 * 1024 * 1024,
    });
    mockModelList.length = 0;
    engine = new WebLLMEngine('Qwen2.5-3B-Instruct-q4f16_1-MLC');
    await engine.init();
  });

  it('should pass schema, filter empty strings, and map keyed JSON slots correctly', async () => {
    // 3 inputs, index 1 is whitespace-only, so only 2 non-empty lines are sent to model (b0, b1).
    const inputs = ['Hello', '   ', 'World'];

    mockCreate.mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({ b0: 'こんにちは', b1: '世界' }),
          },
        },
      ],
    });

    const results = await engine.translate(inputs, 'English', 'Japanese');

    // Should map back to 3 items, index 1 should remain empty string
    expect(results).toHaveLength(3);
    expect(results[0]).toBe('こんにちは');
    expect(results[1]).toBe('');
    expect(results[2]).toBe('世界');

    // No per-batch reset: the engine resets itself when the conversation changes, inside the model
    // lock. See the assertion in `WebLLM engine configuration` below.
    expect(mockResetChat).not.toHaveBeenCalled();

    // Verify completion call parameters
    const callArg = mockCreate.mock.calls[0][0];
    expect(callArg.temperature).toBe(WEBLLM_TEMPERATURE);
    expect(callArg.stop).toBeUndefined(); // \n\n\n stop sequence must not be passed
    expect(callArg.response_format.type).toBe('json_object');
    expect(callArg.response_format.schema).toContain('"b0"');
    expect(callArg.response_format.schema).toContain('"b1"');

    const userMsg = callArg.messages.find((m: any) => m.role === 'user')?.content;
    expect(userMsg).toContain('"b0":"Hello"');
    expect(userMsg).toContain('"b1":"World"');
    expect(userMsg).not.toContain('   ');
  });

  it('loads one model when two callers initialize at the same time', async () => {
    // `init()` awaits WebGPU validation and a popup-state round-trip before it sets the in-progress
    // flag, so a second caller arriving in that window used to pass the guard and load a second
    // multi-gigabyte model, with its own GPU context, that nothing ever releases.
    // A fresh engine: the shared one is already initialized by `beforeEach`, and an initialized
    // engine returns early instead of racing.
    const racing = new WebLLMEngine('Qwen2.5-3B-Instruct-q4f16_1-MLC');
    mockCreateEngine.mockClear();

    const first = racing.init();
    const second = racing.init();
    const settled = await Promise.allSettled([first, second]);

    expect(mockCreateEngine).toHaveBeenCalledTimes(1);
    const rejected = settled.filter((entry) => entry.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason.message).toContain('already initializing');
  });

  it('throws when translate is called before init', async () => {
    const uninitialized = new WebLLMEngine('Qwen2.5-3B-Instruct-q4f16_1-MLC');

    await expect(uninitialized.translate(['台詞'])).rejects.toThrow(
      'WebLLMEngine is not initialized. Call init() first.'
    );
  });

  it('destroy unloads the model and clears the engine', async () => {
    await engine.destroy();

    expect(mockUnload).toHaveBeenCalledTimes(1);
    await expect(engine.translate(['台詞'])).rejects.toThrow(
      'WebLLMEngine is not initialized. Call init() first.'
    );
  });

  it.each([
    {
      name: 'keeps a bracketed sound-effect translation instead of reading it as a JSON fragment',
      // `[sigh]`, `[SFX]`, `[Heavy breathing]` are ordinary manga translation output. The guard
      // that drops a protocol leftover like `{}` must not classify them as one just because they
      // are bracketed.
      inputs: ['ため息', '荒い息'],
      answer: { b0: '[sigh]', b1: '[Heavy breathing]' },
      expected: ['[sigh]', '[Heavy breathing]'],
    },
    {
      name: 'still refuses a bare JSON skeleton as a translation',
      inputs: ['ため息'],
      answer: { b0: '{}' },
      expected: ['ため息'],
    },
  ])('$name', async ({ inputs, answer, expected }) => {
    mockCreate.mockReset();
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }],
    });

    const results = await engine.translate(inputs);

    expect(results).toEqual(expected);
  });

  it.each([
    {
      name: 'recovers a dropped line with one follow-up',
      inputs: ['Text 1', 'Text 2'],
      firstPass: { b0: 'Translated 1' },
      recovery: { b0: 'Translated 2' },
      expected: ['Translated 1', 'Translated 2'],
      calls: 2,
    },
    {
      name: 'keeps the source text when the follow-up echoes the requested line',
      inputs: ['Text 1', 'Text 2'],
      firstPass: { b0: 'Translated 1' },
      recovery: { b0: 'Text 2' },
      expected: ['Translated 1', 'Text 2'],
      calls: 2,
    },
    {
      name: 're-asks each missing slot on its own so a large batch recovers line by line',
      inputs: ['One', 'Two', 'Three', 'Four', 'Five', 'Six'],
      firstPass: { b0: '1', b1: '2' },
      // Recovery asks for one line, so it answers one key. Grouping the four missing slots into
      // one request is the shape that came back in the source language.
      recovery: { b0: 'solo' },
      expected: ['1', '2', 'solo', 'solo', 'solo', 'solo'],
      calls: 1 + 4,
    },
    {
      name: 'keeps the source for a slot whose single-line recovery comes back empty',
      inputs: ['One', 'Two'],
      firstPass: { b0: '1' },
      recovery: {},
      expected: ['1', 'Two'],
      calls: 2,
    },
  ])('$name', async ({ inputs, firstPass, recovery, expected, calls }) => {
    mockCreate.mockReset();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: JSON.stringify(firstPass) } }],
    });
    mockCreate.mockResolvedValue({ choices: [{ message: { content: JSON.stringify(recovery) } }] });

    const result = await engine.translate(inputs);

    expect(result).toEqual(expected);
    expect(mockCreate).toHaveBeenCalledTimes(calls);
  });

  it('should return an array of empty strings immediately if all inputs are empty', async () => {
    const inputs = ['', '   ', '\n'];

    const results = await engine.translate(inputs);

    expect(results).toEqual(['', '', '']);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('handles finish_reason: length cleanly, recovering the truncated slot or keeping its source', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockCreate.mockResolvedValueOnce({
      choices: [
        {
          message: { content: JSON.stringify({ b0: 'translated' }) },
          finish_reason: 'length',
        },
      ],
    });
    // The recovery pass is not truncated: the slot that the cut-off swallowed comes back.
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: JSON.stringify({ b0: 'and the second' }) }, finish_reason: 'stop' }],
    });

    const results = await engine.translate(['First text', 'Second text']);
    expect(results).toEqual(['translated', 'and the second']);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('hit max_tokens limit')
    );
  });

  it('streams tokens through the watchdog instead of interrupting a slow but progressing batch', async () => {
    vi.useFakeTimers();
    const interruptGenerate = vi.fn();
    (engine as any).engine.interruptGenerate = interruptGenerate;

    // 100 tokens, one every 50ms: 5s of generation, far past the old 30ms-per-token deadline for
    // a small batch (4.24s) but never silent for longer than the idle window. The payload is a
    // valid keyed answer streamed character by character, not 100 identical tokens: identical
    // tokens are a repetition loop, and the engine now discards a loop instead of parsing it.
    const streamed = JSON.stringify({ b0: 'a translated line' });
    mockCreate.mockImplementation(async () => {
      async function* tokens() {
        for (let i = 0; i < streamed.length; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          yield { choices: [{ delta: { content: streamed[i] }, finish_reason: i === streamed.length - 1 ? 'stop' : null }] };
        }
      }
      return tokens();
    });

    const pending = engine.translate(['台詞'], 'ja', 'en');
    await vi.advanceTimersByTimeAsync(6_000);
    await expect(pending).resolves.toEqual(['a translated line']);

    expect(interruptGenerate).not.toHaveBeenCalled();
    expect(WEBLLM_IDLE_DEADLINE_MS).toBeLessThan(WEBLLM_MAX_GENERATION_MS);
    // The streamed answer is what the keyed parser receives, not an empty string.
    expect(mockCreate.mock.calls[0][0]).toMatchObject({ stream: true });
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('interrupts a generation that stops producing tokens', async () => {
    vi.useFakeTimers();
    // Real WebLLM fails the in-flight stream when interrupted; the stub does the same so the
    // test observes the interruption instead of hanging on a frozen generator.
    let interrupted = false;
    (engine as any).engine.interruptGenerate = vi.fn(() => { interrupted = true; });

    mockCreate.mockImplementation(async () => {
      async function* stuck() {
        yield { choices: [{ delta: { content: '{' }, finish_reason: null }] };
        while (true) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          if (interrupted) throw new Error('Generation interrupted');
        }
      }
      return stuck();
    });

    const pending = engine.translate(['台詞'], 'ja', 'en');
    const expectation = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(WEBLLM_IDLE_DEADLINE_MS + 2000);
    await expectation;

    expect(interrupted).toBe(true);
    vi.useRealTimers();
  });

  it('waits through a slow prompt prefill inside the first-token window', async () => {
    vi.useFakeTimers();
    const interruptGenerate = vi.fn();
    (engine as any).engine.interruptGenerate = interruptGenerate;

    const streamed = JSON.stringify({ b0: 'slow prefill' });
    mockCreate.mockImplementation(async () => {
      async function* tokens() {
        await new Promise((resolve) => setTimeout(resolve, 20_000));
        yield { choices: [{ delta: { content: streamed }, finish_reason: 'stop' }] };
      }
      return tokens();
    });

    const pending = engine.translate(['台詞'], 'ja', 'en');
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(pending).resolves.toEqual(['slow prefill']);

    expect(interruptGenerate).not.toHaveBeenCalled();
    expect(WEBLLM_FIRST_TOKEN_MS).toBe(30_000);
    expect(WEBLLM_IDLE_DEADLINE_MS).toBe(15_000);
    expect(WEBLLM_MAX_GENERATION_MS).toBe(120_000);
    vi.useRealTimers();
  });

  it('interrupts a generation that produces no first token inside the first-token window', async () => {
    vi.useFakeTimers();
    let interrupted = false;
    (engine as any).engine.interruptGenerate = vi.fn(() => { interrupted = true; });

    mockCreate.mockImplementation(async () => ({
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise((_resolve, reject) => {
            const check = () => {
              if (interrupted) {
                reject(new Error('Generation interrupted'));
                return;
              }
              setTimeout(check, 50);
            };
            check();
          }),
        };
      },
    }));

    const pending = engine.translate(['台詞'], 'ja', 'en');
    const expectation = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(interrupted).toBe(false);
    await vi.advanceTimersByTimeAsync(WEBLLM_FIRST_TOKEN_MS - 20_000 + 1_000);
    await expectation;

    expect(interrupted).toBe(true);
    vi.useRealTimers();
  });

  it('clears the watchdog timers when the completion fails', async () => {
    vi.useFakeTimers();
    mockCreate.mockImplementation(async () => ({
      [Symbol.asyncIterator]() {
        return {
          next: () => Promise.reject(new Error('generation failed')),
        };
      },
    }));

    try {
      await expect(
        (engine as any).requestLlm('prompt', [{ role: 'user', content: 'prompt' }])
      ).rejects.toThrow('generation failed');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('interrupts generation when the abort signal fires', async () => {
    const interruptGenerate = vi.fn();
    (engine as any).engine.interruptGenerate = interruptGenerate;
    const controller = new AbortController();
    let release!: (value: unknown) => void;
    mockCreate.mockReset();
    mockCreate.mockImplementationOnce(
      () => new Promise((resolve) => { release = resolve; })
    );

    const pending = (engine as any).requestLlm(
      'prompt',
      [{ role: 'user', content: 'prompt' }],
      undefined,
      controller.signal
    );
    controller.abort();
    release({ choices: [{ message: { content: '{"b0":"ok"}' }, finish_reason: 'stop' }] });

    await expect(pending).resolves.toBe('{"b0":"ok"}');
    expect(interruptGenerate).toHaveBeenCalledTimes(1);
  });

  it('discards a runaway repetition loop and keeps the source text', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const looped = JSON.stringify({ b0: 'squeaky '.repeat(12) });
    mockCreate.mockReset();
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: looped }, finish_reason: 'stop' }],
    });

    const results = await engine.translate(['きしむ', 'きしむ音'], 'ja', 'en');

    expect(results).toEqual(['きしむ', 'きしむ音']);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Model looped'));
    warnSpy.mockRestore();
  });

  it('samples the first pass at the base temperature and every recovery request at the recovery temperature', async () => {
    // The first pass is sampled, not greedy: measured on a realistic page shape, 0.7 finished
    // 6/57 slots untranslated against 10/57 at temperature 0. The recovery pass must sit outside
    // the first pass's neighbourhood, or it re-samples the answer it already knows is wrong.
    // Each failing line is asked once, so a line's recovery temperature must not depend on how
    // many other lines failed before it.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockCreate.mockReset();
    mockCreate.mockImplementation(async (request: any) => {
      const payload = JSON.parse(String(request.messages.at(-1).content).split('SOURCE:\n')[1]);
      // Echo every line back: all three slots fail, and every recovery request fails too.
      return { choices: [{ message: { content: JSON.stringify(payload) }, finish_reason: 'stop' }] };
    });

    const out = await engine.translate(['ああ', 'いい', 'うう'], 'ja', 'en');

    expect(out).toEqual(['ああ', 'いい', 'うう']);
    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      temperature: WEBLLM_TEMPERATURE,
      presence_penalty: WEBLLM_PRESENCE_PENALTY,
    });
    const recoveryTemperatures = mockCreate.mock.calls.slice(1).map((call: any) => call[0].temperature);
    expect(recoveryTemperatures).toHaveLength(3);
    expect(new Set(recoveryTemperatures)).toEqual(new Set([WEBLLM_RECOVERY_TEMPERATURE]));
    warnSpy.mockRestore();
    mockCreate.mockReset();
  });

  it.each([
    {
      name: 'keeps a custom prompt within the 80-token local ceiling',
      prompt: 'Natural conversational tone, keep -san honorifics.',
      kept: true,
    },
    {
      name: 'bypasses a custom prompt over the 80-token local ceiling',
      // 400 characters of text (~120+ tokens)
      prompt: 'This is an excessively detailed prompt designed to exceed eighty tokens '.repeat(5),
      kept: false,
    },
  ])('$name', async ({ prompt, kept }) => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: JSON.stringify({ b0: 'Translated' }) } }],
    });

    await engine.translate(['Hello'], 'ja', 'en', { customPrompt: prompt });

    const callArg = mockCreate.mock.calls[0][0];
    const systemContent = callArg.messages.find((m: any) => m.role === 'system')?.content;
    if (kept) {
      expect(systemContent).toContain('Additional translation guidelines:');
      expect(systemContent).toContain(prompt);
    } else {
      expect(systemContent).not.toContain('Additional translation guidelines:');
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('exceeds 80-token local ceiling')
      );
    }
    warnSpy.mockRestore();
  });
});

describe('WebLLM engine configuration', () => {
  let engine: WebLLMEngine;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockModelList.length = 0;
    mockCreate.mockReset();
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ b0: 'translated' }) }, finish_reason: 'stop' }],
    });
    engine = new WebLLMEngine('Qwen2.5-3B-Instruct-q4f16_1-MLC');
    await engine.init();
  });

  it('does not reset the chat before a batch, because the engine already does', async () => {
    // `preparePrefillInput` resets whenever the incoming conversation differs from the one in
    // memory, and our payloads always differ, so an explicit reset can only add risk: the engine
    // level `resetChat` does not take the per-model generation lock.
    await engine.translate(['台詞']);
    expect(mockResetChat).not.toHaveBeenCalled();
  });

  it('asks for exact token usage instead of estimating it', async () => {
    await engine.translate(['台詞']);
    expect(mockCreate.mock.calls[0][0]).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it('reserves a KV window that still leaves slack over the planner, not the model default', async () => {
    const chatOpts = mockCreateEngine.mock.calls[0][2];
    expect(chatOpts).toMatchObject({ context_window_size: 2048 });
  });

  it('refuses a model the adapter cannot run, before the engine is created', async () => {
    // The library enforces `required_features` itself only after fetching the wasm and the config,
    // and the storage-buffer requirement inside the pipeline constructor, once the weights are on
    // disk. The preflight exists to fail this case earlier and with a reason a user can act on.
    mockModelList.push({ model_id: 'gemma-4-E2B-it-q4f16_1-MLC', required_features: ['shader-f16'] });
    mockProbeAdapter.mockResolvedValue({
      supported: true,
      features: new Set<string>(),
      maxStorageBufferBindingSize: 1024 * 1024 * 1024,
    });
    mockCreateEngine.mockClear();

    const limited = new WebLLMEngine('gemma-4-E2B-it-q4f16_1-MLC');

    await expect(limited.init()).rejects.toThrow(/shader-f16/);
    expect(mockCreateEngine).not.toHaveBeenCalled();
  });

  it('refuses a model whose storage buffer requirement exceeds the adapter limit', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockModelList.push({
      model_id: 'gemma-4-E2B-it-q4f16_1-MLC',
      buffer_size_required_bytes: 2 * 1024 * 1024 * 1024,
    });
    mockProbeAdapter.mockResolvedValueOnce({
      supported: true,
      features: new Set(['shader-f16']),
      maxStorageBufferBindingSize: 1024 * 1024 * 1024,
    });
    mockCreateEngine.mockClear();
    const limited = new WebLLMEngine('gemma-4-E2B-it-q4f16_1-MLC');

    await expect(limited.init()).rejects.toThrow(/storage buffer/);
    expect(mockCreateEngine).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('skips preflight for a model missing from the catalogue', async () => {
    mockProbeAdapter.mockResolvedValueOnce({
      supported: true,
      features: new Set<string>(),
      maxStorageBufferBindingSize: 1024,
    });
    mockCreateEngine.mockClear();
    const local = new WebLLMEngine('custom-model-not-in-catalogue');

    await expect(local.init()).resolves.toBeUndefined();
    expect(mockCreateEngine).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'WebGPU is unsupported',
      webgpu: false,
      state: { webgpuMaster: true, webgpuOverrides: { llm: true } },
      message: /WebGPU is not supported/,
    },
    {
      name: 'the GPU acceleration master switch is off',
      webgpu: true,
      state: { webgpuMaster: false, webgpuOverrides: { llm: true } },
      message: /GPU Acceleration is turned OFF/,
    },
    {
      name: 'the LLM override is off',
      webgpu: true,
      state: { webgpuMaster: true, webgpuOverrides: { llm: false } },
      message: /GPU Acceleration is turned OFF/,
    },
  ])('init() rejects when $name', async ({ webgpu, state, message }) => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockCheckWebGPU.mockResolvedValueOnce(webgpu);
    const sendMessage = (globalThis as any).chrome.runtime.sendMessage;
    sendMessage.mockImplementationOnce((msg: any, callback: any) => {
      if (msg.type === 'GET_POPUP_STATE') callback(state);
    });
    mockCreateEngine.mockClear();
    const local = new WebLLMEngine('Qwen2.5-3B-Instruct-q4f16_1-MLC');

    await expect(local.init()).rejects.toThrow(message);
    expect(mockCreateEngine).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('forwards init progress to the caller callback', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const progressCallback = vi.fn();
    const progress = { progress: 0.5, text: 'loading weights' };
    mockCreateEngine.mockImplementationOnce(async (_modelId: string, options: any) => {
      options.initProgressCallback(progress);
      return { chat: { completions: { create: mockCreate } }, resetChat: mockResetChat, unload: mockUnload };
    });
    const local = new WebLLMEngine('Qwen2.5-3B-Instruct-q4f16_1-MLC');

    await local.init(progressCallback);

    expect(progressCallback).toHaveBeenCalledWith(progress);
    logSpy.mockRestore();
  });

  it('sends no enable_thinking flag, on any model, because it measured worse', async () => {
    // `enable_thinking: false` is the documented remedy and the library reads it only from
    // `extra_body`. Measured on this pipeline, two repeats per combo: turning it off on Qwen3.5
    // pushed Japanese to English from 11.5% to 34.6% of slots handed back untranslated (whole
    // batches echoed), and moved the Chinese combos by less than the run-to-run noise band. So no
    // template gets the flag, including the ones that support the mechanism.
    mockCreateEngine.mockClear();
    const thinkingEngine = new WebLLMEngine('Qwen3.5-0.8B-q4f16_1-MLC');
    await thinkingEngine.init();
    await thinkingEngine.translate(['台詞']);
    expect(mockCreate.mock.calls[0][0].extra_body).toBeUndefined();
  });
});

describe('temperatureForAttempt', () => {
  it('samples the first pass and every retry outside it', () => {
    expect(temperatureForAttempt()).toBe(WEBLLM_TEMPERATURE);
    expect(temperatureForAttempt({ recovery: false })).toBe(WEBLLM_TEMPERATURE);
    // A page with several failures used to escalate per request, so its third failing line was
    // retried at 1.1 while its first was retried at 0.9, and later lines drifted for reasons of
    // their own. Escalation only means something for content that is asked again.
    const recoveryTemperatures = [1, 2, 3, 8].map((attempt) =>
      temperatureForAttempt({ recovery: true, recoveryAttempt: attempt })
    );
    expect(recoveryTemperatures).toEqual([
      WEBLLM_RECOVERY_TEMPERATURE,
      WEBLLM_RECOVERY_TEMPERATURE,
      WEBLLM_RECOVERY_TEMPERATURE,
      WEBLLM_RECOVERY_TEMPERATURE,
    ]);
    expect(WEBLLM_RECOVERY_TEMPERATURE).toBeGreaterThan(WEBLLM_TEMPERATURE);
  });

  it('reports an input that cannot fit the window instead of sending it silently', async () => {
    // The 64-token floor keeps `max_tokens` legal while `input + output` overflows, so the request
    // leaves as a normal call and comes back as a context-window error that loses the whole page.
    // A single oversized segment cannot be split, so the only honest signal is the warning.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const local = new WebLLMEngine('Qwen2.5-3B-Instruct-q4f16_1-MLC');
    await local.init();
    (local as any).maxContextWindow = 120;

    await local.translate(['あ'.repeat(400)]);

    expect(warn.mock.calls.flat().join(' ')).toContain('exceeds the 120-token window');
    warn.mockRestore();
  });

  it('reports how many lines the page-level recovery budget left untranslated', async () => {
    // The budget is per page, so exhausting it leaves real lines on their source text while
    // `translate()` still returns a complete array. Without this the page looks translated.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const local = new WebLLMEngine('Qwen2.5-3B-Instruct-q4f16_1-MLC');
    await local.init();
    (local as any).recoveryRequestBudget = 1;
    // Every answer echoes the source, so both slots fail and the single retry cannot save them.
    mockCreate.mockReset();
    mockCreate.mockImplementation(async () => ({
      choices: [{ message: { content: JSON.stringify({ b0: 'ああ', b1: 'いい' }) }, finish_reason: 'stop' }],
    }));

    await local.translate(['ああ', 'いい'], 'ja', 'en');

    const said = warn.mock.calls.flat().join(' ');
    expect(said).toContain('Recovery budget exhausted');
    expect(said).toContain('2 slot(s) keep their source text');
    warn.mockRestore();
  });
});
