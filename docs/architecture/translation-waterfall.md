# Translation Waterfall & the WebLLM Request Path

How a page's OCR text becomes a translation: engine selection, the waterfall loop, the WebLLM
request path traced end to end, how an undeclared (`auto`) source language is handled, and the
target-language oracle that keeps already-translated lines away from the model.

Companion pages: [Pipeline](pipeline.md) (all five stages, keyed-JSON protocol) and
[Models and runtimes](models-and-runtimes.md) (registries, WebGPU execution, cache lifecycle).
The keyed-JSON wire format itself is specified in [ADR-003](../decisions/ADR-003-keyed-json-protocol-for-llm-translation.md).

## 1. Engine selection (popup)

`ModelRegistry.getAvailableEngines()` (`src/popup/services/ModelRegistry.ts`) reads the bundled
`src/shared/models-registry.json`, filters records with `engine === 'webllm'`, and prepends the two
always-ready API engines (`gg-translate`, `cloudflare-translate`). `EngineSelectionPanel` orders the
dropdown through `src/shared/engineOrdering.ts`: defaults pinned first, then installed models, then
not-installed models with the curated `RECOMMENDED_TRANSLATION_MODEL_ENTRIES` (small / medium / big
size tiers) pinned above the alphabetical tail.

The choice persists as `activeEngineId` plus an ordered `fallbackChain` in popup state; the
background boundary normalizes both (`normalizePopupState`). Curated model recommendations have a
single source of truth in `engineOrdering.ts` — dropdowns and docs derive from it, never re-declare it.
When popup state does not name an active engine, both `DEFAULT_POPUP_STATE` and the offscreen
pipeline use `DEFAULT_TRANSLATION_ENGINE_ID` (`gg-translate`), so the engine that runs matches the
`translationEngineId` recorded on the completed job.

## 2. The waterfall (`TranslationManager`)

`PipelineOrchestrator` runs OCR first and hands the translatable text blocks to
`TranslationManager.processTranslation()` (`src/offscreen/services/TranslationManager.ts`). The
manager builds `engineSequence = [activeEngineId, ...fallbackChain]` and tries one engine at a time.

Every engine change runs inside a serialized **lifecycle queue**: wait until all active leases are
released, destroy the resident engine, initialize the requested one. The resident engine is keyed by
its engine id plus a fingerprint of the Custom API configuration it was built from, so editing the
active Custom API (base URL, model, key, prompt, or token budgets) reinitializes it on the next
translation instead of reusing the stale instance. In-flight translations hold a **lease**
(reference count), so a page that is mid-translation is never dropped by a concurrent engine switch,
preload, or model deletion. The same path serves `preload()` and `downloadModel()`.

```mermaid
flowchart TD
    subgraph P1["1 · Popup — engine selection"]
        A["ModelRegistry.getAvailableEngines()<br>models-registry.json filtered to engine === 'webllm'<br>+ gg-translate, cloudflare-translate"]
        B["EngineSelectionPanel dropdown<br>orderEngines(): defaults pinned → installed →<br>recommended WebLLM tiers (small / medium / big)"]
        C["background normalizePopupState()<br>persists activeEngineId + fallbackChain"]
        A --> B --> C
    end

    subgraph P2["2 · Pipeline entry — offscreen document"]
        D["PipelineOrchestrator<br>OcrManager detects + reads bubbles first<br>→ translatable text blocks"]
        E["TranslationManager.processTranslation()<br>(texts, sourceLang, targetLang, popupState)"]
        D --> E
    end

    subgraph P3["3 · Waterfall — one attempt per engine"]
        F["engineSequence = [activeEngineId, ...fallbackChain]"]
        G["acquireEngine() — serialized lifecycle queue<br>wait all leases idle → destroy old engine → init new<br>lease refcount protects in-flight translations"]
        H{"engine id routes to?"}
        F --> G --> H
        H -->|"'-MLC' or registry engine === 'webllm'"| I["WebLLMEngine(modelId)"]
        H -->|"custom API / gg-translate / cloudflare"| J["other engine classes<br>(same waterfall, different transport)"]
    end

    subgraph P4["4 · WebLLM init — once per engine"]
        K["init() guard ladder, in order:<br>isInitializing race guard<br>→ checkWebGPUAvailability()<br>→ popup gates: webgpuMaster + webgpuOverrides.llm<br>→ probeWebGPUAdapter()<br>→ checkModelLoadability() preflight"]
        L["CreateMLCEngine(modelId)<br>downloads weight shards into Cache Storage:<br>webllm/model · webllm/config · webllm/wasm<br>compiles WebGPU shaders; progress % streamed to popup"]
        K -->|"all pass"| L
        K -->|"WebGPU off / model not loadable"| FAIL["candidate destroyed<br>waterfall falls to next engine"]
    end

    subgraph P5["5 · translate() — BaseLlmTranslationEngine, per page"]
        M["resolveLanguage(target)<br>target 'auto' throws — auto is source-only"]
        N{"sourceLang === 'auto'?"}
        N -->|"yes"| N2["resolvePageSourceLanguage() over whole page:<br>kana+hiragana → ja · hangul → ko · Han-only → zh · else abstain<br>resolves script pruning ONLY —<br>prompt keeps 'the detected source language'"]
        N -->|"no"| N3["user-pinned source name goes into the prompt"]
        N2 --> O
        N3 --> O
        O["eld oracle: findAlreadyTargetLines()<br>skips lines already written in target language<br>(Latin→Latin pages only — see §7)"]
        O --> P["filterRelevantGlossary() + custom prompt<br>WebLLM cap: custom prompt ≤ 80 tokens"]
        P --> Q["partitionIntoChunks()<br>batch = 8 lines · input budget 550 tokens<br>planner context window 1024"]
        Q --> R["per chunk: keyed JSON protocol<br>slots b0..bN requested + parsed<br>XGrammar schema via response_format json_object"]
        R --> S["requestLlm()<br>temp 0.7 · top_p 0.8 · top_k 20 · presence_penalty 1.5<br>streamed tokens feed ProgressWatchdog:<br>30 s first-token window · 15 s token silence · 120 s ceiling → interruptGenerate()"]
        S --> T["parse + validate slots<br>slot returned source unchanged = failed"]
        T --> U{"failed slots<br>and retry budget left?"}
        U -->|"yes"| V["recovery pass<br>1 line per request · budget 8 requests · temp 0.9"]
        U -->|"no"| W["merge results, return to manager"]
        V --> W
    end

    subgraph P6["6 · Echo guard + waterfall decision (manager side)"]
        CAS["normalizeTargetCasing() per line"]
        X{"returnedPageUntranslated()?<br>every translatable line came back unchanged<br>(under 'auto', every non-passthrough line counts)"}
        X -->|"no — real translation"| DONE["results go back to orchestrator<br>inpaint + typesetting render the page"]
        X -->|"yes"| Y["findAlreadyTargetLines() re-run<br>eld names lines already in target"]
        Y --> Y2{"every unchanged line<br>already in target language?"}
        Y2 -->|"yes — page was already target"| DONE
        Y2 -->|"no"| Z{"last engine in chain?"}
        Z -->|"no — release lease"| G
        Z -->|"yes — keep result"| DONE2["untranslated page beats error<br>last engine result kept"]
        CAS --> X
    end

    subgraph P7["7 · Teardown + cache"]
        UN["destroy() → engine.unload()<br>frees WebGPU VRAM"]
        DEL["WebLlmCacheManager.deleteModel()<br>wipes webllm/model · config · wasm<br>serialized via TranslationManager.deleteModel"]
        UN -.-> DEL
    end

    C --> D
    E --> F
    I --> K
    J -.-> CAS
    FAIL --> G
    L --> M
    W --> CAS
    DONE -.-> UN
```

An engine that throws — initialization failure, network error, protocol failure — releases its lease
and the loop advances. Only the exhaustion of the whole sequence raises
`All engines in the waterfall chain failed`.

**Story context gating.** `processTranslation()` accepts an explicit 6th argument
`providedStoryContext` (normalized and frozen before awaits). It forwards
`{ storyContextEnabled: true, storyContext }` only to engines where
`engineSupportsStoryContext(engineId, popupState.customApis)` is true — Custom API with
`storyContextEnabled === true` — and only when the global `PopupState.storyContextFeatureEnabled`
toggle is on (resolvers return `undefined` while it is off). WebLLM, Google Translate and the Cloudflare shared pool are stripped
by the manager even when a fallback chain contains an opted-in Custom API. See
[story-context.md](story-context.md).

**Casing normalization.** Before the engine loop, `normalizeSourceCasingForMt()` converts all-caps
bicameral comic lettering to sentence case; after translation, `normalizeTargetCasing()` heals
mixed uppercase runs and sentence-cases all-uppercase targets of three or more words. Protected
acronyms are preserved only when the token is already uppercase, and ordinary-word collisions
(`US`, `WHO`, `AM`, `MR`, `PIN`, `ID`) are not protected, so `WHO ARE YOU?` / `TELL US…` become
`Who are you?` / `Tell us…` while all-uppercase targets containing acronyms (`THE FBI AND CIA…`)
still reach `toSentenceCase()`.

### Google Translate in-tier fallback (`GoogleTranslateEngine`)

The `gg-translate` tier has its own internal fallback, separate from the waterfall loop. For each
chunk (or single text), `GoogleTranslateEngine` first POSTs the minimal `f.req` form to
`https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?rpcids=MkEWBc` with model
flag `1` (Advanced / Gemini). It accepts that result only when the response parses and, for a
delimited chunk, splits back into the expected number of blocks. On network error, non-200,
malformed or empty response, or delimiter mismatch, it falls back to the existing
`translate.googleapis.com/translate_a/single` path (`dict-chrome-ex`, then `gtx`) for that chunk.
Once Gemini fails, the rest of the same `translate()` call skips it and goes straight to the
classic path; the next page retries Gemini. The engine still chunks at 1,800 characters with
`⟦n⟧` delimiters and keeps the individual-translation fallback when both endpoints drop delimiters.

Google's Advanced model is A/B-gated for anonymous web sessions: the flag is accepted and echoed,
but the backend may return Classic-quality output. The in-tier fallback is therefore about
availability and transport, not a guarantee that every request is served by Gemini.

## 3. WebLLM initialization (`WebLLMEngine.init`)

`src/offscreen/engines/translation/WebLLMEngine.ts`. Guards run in a fixed order:

1. `isInitializing` is claimed **before the first await** — WebGPU validation and the popup-state
   round-trip both yield, so a second caller used to pass the guard in that window and load two
   models into two GPU contexts.
2. `checkWebGPUAvailability()` — no WebGPU, no WebLLM tier.
3. Popup gates: `webgpuMaster` must be on and `webgpuOverrides.llm` not disabled.
4. `probeWebGPUAdapter()` — one probe serves both the capability check and loadability.
5. `checkModelLoadability(record, adapter)` — compares a registry record's `required_features` and
   `buffer_size_required_bytes` against the adapter. There is no VRAM gate: `vram_required_MB` is a
   catalogue literal no WebGPU API can confirm.

`CreateMLCEngine(modelId, …, WEBLLM_CHAT_OPTIONS)` downloads the weight shards into the Cache API
under the three scopes WebLLM owns — `webllm/model` (tensor shards, `tensor-cache.json`, tokenizer),
`webllm/config` (`mlc-chat-config.json`), `webllm/wasm` (compiled `model_lib`) — then compiles the
WebGPU shaders. Initialization progress streams to the popup through the
`InitializationLifecycleCallback`. The load-time KV window is 2048 tokens (`WEBLLM_CONTEXT_WINDOW_SIZE`):
the catalogue pins 4096 on 53 of 59 records while the planner never exceeds 1024, so a default load
would otherwise reserve four times the slots it can use.

## 4. `translate()` internals (`BaseLlmTranslationEngine`)

Shared by every LLM-backed engine; WebLLM only overrides the transport (`requestLlm`) and the
budget constants.

1. **Target resolution.** `resolveLanguage(target)` throws when the target is missing or `'auto'` —
   auto has meaning only for a source, and a guessed target would translate the page into a language
   the user never picked.
2. **Source resolution under `auto`.** See §6. The prompt keeps the literal phrase
   `the detected source language` (`AUTO_SOURCE_NAME`); the page-level guess is used for script
   pruning only.
3. **Target-language oracle.** Lines already written in the target language are skipped before
   batching — see §7.
4. **Glossary and custom prompt.** `filterRelevantGlossary` keeps only entries whose source or alias
   matches page text; zero matches cost zero prompt tokens. `buildGlossaryPrompt` omits empty optional
   fields and bounds the escaped `GLOSSARY_JSON` block to `MAX_GLOSSARY_PROMPT_CHARS` (512), keeping
   the glossary inside Cloudflare's 2048-char cumulative prompt cap and WebLLM's 1024-token window;
   a full 512-char glossary plus the system prompt can still exceed WebLLM's 550-token soft input
   target and shrink bubble headroom. WebLLM bypasses a custom prompt above
   `MAX_WEBLLM_CUSTOM_PROMPT_TOKENS` (80) rather than risk KV exhaustion.
5. **Story context (Custom API opt-in only).** `resolveStoryContext(options)` snapshots the payload
   before any await; only `CustomApiEngine` with `storyContextEnabled === true` returns one. Base
   overhead is computed without story context, then `storyHeadroom = max(0, maxInputTokens -
   baseOverhead - 1024)` bounds `fitStoryContextToBudget(raw, { tokenBudget:
   storyContextTokenBudget, maxTokens: storyHeadroom })`. The fitted payload adds
   `STORY_CONTEXT_PROMPT_RULES` to the system prompt and `STORY_CONTEXT_JSON` to the user message
   after `SOURCE` and before `GLOSSARY_JSON`. A drop-when-tight loop drops previous pages, then the
   summary, then truncates the manual note, then drops all story context; glossary is never dropped.
   The full drop order is applied earlier by `fitStoryContextToBudget`. Story context is narrative
   only; a legacy `directive` field is ignored and never serialized.
   The kept payload is reused by every chunk and recovery request. See
   [story-context.md](story-context.md).
6. **Chunking.** `partitionIntoChunks` bounds each request by segment count and an estimated token
   budget. WebLLM: 8 segments (`DEFAULT_WEBLLM_BATCH_SIZE`) and 550 input tokens
   (`DEFAULT_WEBLLM_MAX_INPUT_TOKENS`) against a 1024-token planner window. Remote engines keep the
   base 15-segment default (`DEFAULT_LLM_BATCH_SIZE`) — the small budgets exist because measured
   tokenizers run high, and a prompt that crosses the hard window throws
   `ContextWindowSizeExceededError`, losing the whole batch. `dynamicOverhead` includes the story
   rules and block, so story context shrinks chunks instead of overflowing the window.
7. **Keyed JSON request.** Each chunk asks for slots `b0..bN` and passes a strict JSON schema to
   `response_format: { type: 'json_object', schema }` — XGrammar-constrained generation on WebLLM.
   **Strict parsing (Cloudflare, Custom API).** `strictKeyedParsing` rejects any reply that does
   not parse as a keyed JSON object — malformed JSON or marker-less prose, plain or fenced — before
   the legacy `bN:` regex and positional/newline delimiter parser. With `throwOnCountMismatch`
   (Custom API) the parse failure throws so the waterfall advances to the next engine; with
   `throwOnCountMismatch = false` (Cloudflare) every slot keeps its source text and enters the
   recovery pass. WebLLM (`strictKeyedParsing = false`) keeps the legacy regex and delimited
   fallbacks.
8. **Transport (`requestLlm`).** Sampling: temperature 0.7, `top_p` 0.8, `top_k` 20,
   `presence_penalty` 1.5 (measured echo-suppression lever: 0 → 75 % of short-line slots came back
   unchanged, 1.5 → 41.7 %, 2.0 → 59.4 %). Streaming is requested so the `ProgressWatchdog` sees
   per-token progress: a 30 s first-token window (`WEBLLM_FIRST_TOKEN_MS`, covering prompt prefill;
   model download and shader compilation run in `init()`, outside the watchdog), then 15 s of token
   silence (`WEBLLM_IDLE_DEADLINE_MS`) or a 120 s ceiling (`WEBLLM_MAX_GENERATION_MS`) triggers
   `interruptGenerate()`. Abort signals map to the same interrupt. All tiers' bounds are specified in
   [llm-timeouts.md](llm-timeouts.md).
9. **Slot validation and recovery.** A slot that returns its source text unchanged counts as failed.
   Failed slots get a recovery pass: one line per request (`WEBLLM_RECOVERY_SEGMENT_LIMIT` = 1) with
   a budget of 8 requests per `translate()` call (`WEBLLM_RECOVERY_REQUEST_BUDGET`) at temperature
   0.9 (`WEBLLM_RECOVERY_TEMPERATURE`). Measured on an eight-line short-line chunk, single-line
   recovery cut the unchanged share from 75 % to 18.8 %; the hotter sampling escapes the copy-back
   attractor that greedy decoding walks into.

### Custom API transport (`CustomApiEngine`)

OpenAI and OpenAI-compatible profiles send `stream: true` to `/chat/completions` and parse SSE
`data:` lines, accumulating `choices[0].delta.content` and capturing `finish_reason`. The same
`ProgressWatchdog` bounds each attempt: 60 s to the first content chunk
(`CUSTOM_API_FIRST_TOKEN_MS`), 30 s of silence between chunks (`CUSTOM_API_IDLE_MS`) and a 120 s
absolute ceiling (`CUSTOM_API_CEILING_MS`). Expiry aborts the fetch and raises a
`CustomApiTimeoutError` naming the bound that fired; the error is non-transient. A 200 response
whose content type is not `text/event-stream` is treated as a normal non-streaming JSON completion
(the endpoint ignored `stream: true`). An endpoint that rejects streaming with HTTP 400/404/422/501
is retried once without streaming under the fixed 90 s `CUSTOM_API_FALLBACK_TIMEOUT_MS`; a stream
that dies after content arrived fails without falling back, and the one transient 408/429/5xx retry
only runs before any content arrived. Claude and Gemini use AI SDK `streamText` with
`timeout: { firstChunkMs: 60 000, chunkMs: 30 000, totalMs: 120 000 }`, falling back to `generateText`
with `timeout: { totalMs: 90 000 }` when streaming is rejected. See
[devlog 173](../dev-history/devlog/173_phase173_two_bound_streaming_timeouts.md).

## 5. Echo guard and waterfall decision

`returnedPageUntranslated()` (`TranslationManager.ts`) catches the failure users actually see: an
engine that "succeeds" while handing the source text back. An engine that answers every translatable
line with an echo has failed, however cleanly it responded — letting that through used to paint the
original text as the translation and skip the fallback chain.

Two disambiguations run before declaring failure:

- **Already-target pages.** A page that is entirely in the target language looks exactly like an
  untranslated echo. `findAlreadyTargetLines()` distinguishes the two so a remote engine in the
  chain is not paid for a page that needed no work.
- **Last-engine rule.** With no engine left to try, an untranslated page beats an error: the last
  engine's result is kept and logged, not thrown.

## 6. Handling `auto` source

`auto` is valid only for the source (`LanguageRegistry` marks it source-only; the default popup
state carries `sourceLang: 'auto'`). Two consumers need different things from it:

| Consumer | Gets | Why |
|---|---|---|
| The prompt (model-facing) | the literal phrase `the detected source language` | The model sees the actual characters and self-detects better than the page counter; measured, asserting the guessed language bought nothing (`zh-en-zh` 0/36 either way, `ja-en-ja` 5/52 either way), and a wrong assertion poisons every batch |
| Pipeline internals (script math) | the page-level guess `ja` / `ko` / `zh`, or abstain | `hasNativeScriptForLang` needs a concrete id to prune OCR noise from recovery re-asks |

`resolvePageSourceLanguage()` (`src/shared/utils/sourceLanguageHint.ts`) decides once per page from
writing-system evidence, cheapest and most certain first:

1. Kana above `KANA_SHARE_FOR_JAPANESE` (0.01) **with Japanese evidence** — hiragana anywhere, or a
   katakana-only page above `KATAKANA_SHARE_FOR_JAPANESE` (0.15) — resolves `ja`. The share is
   computed over all page letters (Han, Hangul, kana, Latin, …), and punctuation `・`/`゠` is not
   counted as kana, so a Hangul-dominant page with one stray kana or middle dot stays Korean.
   Hiragana is uniquely Japanese; katakana is not (a Chinese manhua naming a product `コーヒー` must
   not relabel the page).
2. Hangul resolves `ko`.
3. Han characters without any Japanese evidence resolve `zh` — the one assumption kept on purpose,
   protected by the kana gates above it.
4. Anything else abstains, leaving the undeclared path untouched.

The guess is trusted for pruning and not for the prompt because the costs are asymmetric: a wrong
assertion in the prompt poisons every batch, while a wrong pruning decision leaves one line
untranslated, visibly, recoverable on a re-run. Under an abstained (or unknown) source, every failed
slot is recovery-eligible — no script can be assumed, so nothing is pruned.

## 7. The target-language oracle (`eld`)

`src/offscreen/engines/translation/targetLanguageOracle.ts` wraps the
[`eld`](https://github.com/bsolomon1124/eld) Efficient Language Detector (`eld/large`, `^2.1.1`)
behind one question: *is this line already written in the target language?* It answers it for
`findAlreadyTargetLines()`, called before batching and again by the echo guard. The oracle may only
**skip work** — it never rejects a translation, never marks a page untranslated, never reaches the
prompt. A wrong skip stays visibly untranslated and a second run translates it; a wrong reject would
silently lose content.

The name "oracle" is the general CS term — a component whose answer to one specific question is
treated as trusted input. Callers never see eld, the guards, or the thresholds; the detector could be
swapped without touching them.

Four guards run before the detector is consulted, each fixing a measured problem:

1. **Latin-to-Latin pairs only** (`shouldConsultOracle`). The problem the oracle solves exists only
   when source and target share a script: Japanese→English is separated by script alone, but French
   and English lines are shape-identical. The target must match one of the 41 Latin-script ids in
   `LATIN_TARGET_IDS` (prefix matching accepts `en-US`-style tags).
2. **Page ≥ 50 % Latin letters** (`MIN_PAGE_LATIN_SHARE_FOR_ORACLE`). `eld/large` is a 4.6 MB chunk
   (1.27 MB gzipped) costing ~585 ms to parse; on a CJK page no line can ever qualify, so a cheap
   letter count keeps the model off that path entirely. A Japanese page with one `Chapter 12` bubble
   measures ~10 % Latin and never loads it.
3. **Line ≥ 4 Latin letters** (`MIN_LATIN_LETTERS_FOR_ORACLE`). Measured at confidence 0.6, the only
   lines `eld/large` wrongly called English were 2–3 character bubbles (`Yes` 0.80, `Ah` 0.68) —
   missing information, not a classification error, so they are excluded rather than threshold-tuned.
4. **Lazy, memoized load.** The `eld/large` import is dynamic: content scripts and the popup never
   pull the bundle, and the model parses once per offscreen-document lifetime.

A line counts as already-target when the detector names the target language at
`TARGET_LANGUAGE_CONFIDENCE` (0.6) or above; measured recall at that threshold: 22/22 English lines
skipped, zero lines from French, German, Spanish, Vietnamese or romanised-Japanese fixtures.

**Relation to `auto`:** the oracle deliberately runs under an undeclared source. Page-level
resolution only names `ja`/`ko`/`zh`, so a European page under `auto` gets no script pruning at all —
`hasNativeScriptForLang` answers yes for every Latin line. The oracle is the only protection those
pages have against spending model requests on lines that are already in the target language.

## 8. Teardown and model deletion

`destroy()` calls `engine.unload()`, releasing the WebGPU context and VRAM. Deleting a model's files
is `WebLlmCacheManager.deleteModel()` (`src/offscreen/services/WebLlmCacheManager.ts`), which removes
the three Cache API scopes; the library's own `deleteModelAllInfoInCache()` is not used because it
sweeps every WebLLM model, not one. The deletion runs inside `TranslationManager.deleteModel()`'s
lifecycle queue — in-flight translations finish, a resident engine is unloaded first, and if the
unload rejects, nothing is removed (deleting files under a live engine would leave the model
half-present for the session).

## 9. Constants reference

Every threshold in this page, with its definition site:

| Constant | Value | Defined in | Measured basis |
|---|---|---|---|
| `DEFAULT_LLM_BATCH_SIZE` | 15 | `BaseLlmTranslationEngine.ts` | Base default; remote engines |
| `DEFAULT_WEBLLM_BATCH_SIZE` | 8 | `WebLLMEngine.ts` | Bounds keyed-JSON size against small-model attention degradation |
| `DEFAULT_WEBLLM_MAX_INPUT_TOKENS` | 550 | `WebLLMEngine.ts` | Tokenizer measured ~37 % over the estimate on a real 20-bubble page |
| Planner context window | 1024 | `WebLLMEngine` constructor | Hard ceiling; crossing it throws `ContextWindowSizeExceededError` |
| `WEBLLM_CONTEXT_WINDOW_SIZE` | 2048 | `WebLLMEngine.ts` | Load-time KV reservation: 2× planner slack, ½ catalogue default |
| `MAX_WEBLLM_CUSTOM_PROMPT_TOKENS` | 80 | `WebLLMEngine.ts` | WebGPU KV cache protection |
| `WEBLLM_TEMPERATURE` / `TOP_P` / `TOP_K` | 0.7 / 0.8 / 20 | `WebLLMEngine.ts` | Qwen non-thinking recommendation; greedy echoed 8/8 runs |
| `WEBLLM_PRESENCE_PENALTY` | 1.5 | `WebLLMEngine.ts` | 0 → 75 % echo, 1.5 → 41.7 %, 2.0 → 59.4 % |
| `WEBLLM_RECOVERY_SEGMENT_LIMIT` / `REQUEST_BUDGET` | 1 / 8 | `WebLLMEngine.ts` | 8-line recovery echoed 75 %, single-line 18.8 % |
| `WEBLLM_RECOVERY_TEMPERATURE` | 0.9 | `WebLLMEngine.ts` | Echoed lines translated 3/3 at 0.3+ sampling, 0/3 at temperature 0 |
| `WEBLLM_FIRST_TOKEN_MS` | 30 000 | `WebLLMEngine.ts` | Prompt-prefill window before the first streamed token |
| `WEBLLM_IDLE_DEADLINE_MS` / `MAX_GENERATION_MS` | 15 000 / 120 000 | `WebLLMEngine.ts` | Token-stall detection vs absolute GPU hold ceiling |
| `CUSTOM_API_FIRST_TOKEN_MS` / `IDLE_MS` / `CEILING_MS` | 60 000 / 30 000 / 120 000 | `CustomApiEngine.ts` | SSE first-chunk, inter-chunk and total attempt bounds |
| `CUSTOM_API_FALLBACK_TIMEOUT_MS` | 90 000 | `CustomApiEngine.ts` | Fixed timeout for the one non-streaming retry |
| `KANA_SHARE_FOR_JAPANESE` / `KATAKANA_SHARE_FOR_JAPANESE` | 0.01 / 0.15 | `sourceLanguageHint.ts` | `コーヒー` ≈ 0.12 share must not relabel a Han page |
| `MIN_PAGE_LATIN_SHARE_FOR_ORACLE` | 0.5 | `targetLanguageOracle.ts` | Oracle skips 0/186 lines on CJK fixtures; parse costs ~585 ms |
| `MIN_LATIN_LETTERS_FOR_ORACLE` | 4 | `targetLanguageOracle.ts` | `Yes` 0.80 / `Ah` 0.68 false positives below it |
| `TARGET_LANGUAGE_CONFIDENCE` | 0.6 | `targetLanguageOracle.ts` | 22/22 English skipped, 0 false across 5 fixture languages; 0.8 halves recall |
| `STORY_CONTEXT_DEFAULT_TOKEN_BUDGET` | 8192 | `storyContext.ts` | Default per-API story budget; bounded by model input headroom |
| `STORY_CONTEXT_MIN_TOKEN_BUDGET` / `MAX_TOKEN_BUDGET` | 512 / 65536 | `storyContext.ts` | Clamp for `CustomApiConfig.storyContextTokenBudget` |
| `STORY_CONTEXT_MANUAL_NOTE_MAX_TOKENS` | 2048 | `storyContext.ts` | Manual note cap `min(2048, floor(budget/4))` |
| `MAX_STORY_CONTEXT_CHARS` | 4000 | `storyContext.ts` | Stored note/summary character cap |
| `PREVIOUS_PAGES_WINDOW_MAX` / `LINES_PER_PAGE` / `MAX_LINE_CHARS` | 30 / 8 / 200 | `storyContext.ts` | Previous-pages hard caps; per-project span selects 1..30 pages / 1..8 lines per page |
| `STORY_CONTEXT_BUBBLE_RESERVE_TOKENS` / `MIN_BUBBLE_HEADROOM_TOKENS` | 1024 / 64 | `storyContext.ts` | Bubble headroom kept before story context is dropped |
| `CUSTOM_API_DEFAULT_CONTEXT_WINDOW` | 8192 | `customApi.ts` | Default when `CustomApiConfig.contextWindow` is unset |
| `CUSTOM_API_MIN_CONTEXT_WINDOW` / `MAX_CONTEXT_WINDOW` | 2048 / 131072 | `customApi.ts` | Clamp for explicit `contextWindow` |
| `CUSTOM_API_DEFAULT_MAX_INPUT_TOKENS` / `CUSTOM_API_DEFAULT_MAX_OUTPUT_TOKENS` | 4000 / 4096 | `customApi.ts` | Defaults when `contextWindow`, `maxInputTokens`, and `maxOutputTokens` are unset |
| `CUSTOM_API_MIN_INPUT_TOKENS` / `CUSTOM_API_MAX_INPUT_TOKENS` | 512 / 131072 | `customApi.ts` | Clamp for explicit `maxInputTokens` |
| `CUSTOM_API_MIN_OUTPUT_TOKENS` / `CUSTOM_API_MAX_OUTPUT_TOKENS` | 64 / 65536 | `customApi.ts` | Clamp for explicit `maxOutputTokens` |
| `CUSTOM_API_OUTPUT_RESERVE_TOKENS` / `CUSTOM_API_MIN_COMPLETION_TOKENS` | 4096 / 512 | `customApi.ts` | Explicit-window derivation; `maxInputTokens = max(512, window - reserve - 16)` |
| `CHATML_FRAMING_TOKENS` | 16 | `tokenEstimation.ts` | ChatML framing subtracted from input/output budgets |
| `MAX_CHUNK_CHAR_LIMIT` | 1800 | `GoogleTranslateEngine.ts` | Keeps payloads below Google's ~2000-character web limit |
| `GOOGLE_TRANSLATE_TIMEOUT_MS` | 8 000 | `GoogleTranslateEngine.ts` | Per-attempt abort before fallback handling |

Dependencies: `@mlc-ai/web-llm` 0.2.89, `eld` ^2.1.1 (`package.json`).
