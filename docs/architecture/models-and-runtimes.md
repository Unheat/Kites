# AI Models, Runtimes & Hardware Acceleration
Kites combines modern computer vision, neural inpainting, and large language models (LLMs) to perform spatial comic translation directly in the user's browser. This document details the underlying neural architectures, execution providers, weight distribution, and cache lifecycles.

---

## Hardware Acceleration Matrix

```mermaid
graph TD
    HardwareProbe["Hardware Detector (hardware.ts)"] --> Check{"navigator.gpu<br/>available?"}
    Check -->|Yes| RequestAdapter["requestAdapter(powerPreference: 'high-performance')"]
    Check -->|No| ForceWasm["Force WASM SIMD Runtime"]

    RequestAdapter --> AdapterValid{"Adapter Acquired?"}
    AdapterValid -->|Yes| WebGPU["WebGPU JSEP Execution Provider<br/>(Full GPU Shaders)"]
    AdapterValid -->|No| ForceWasm

    WebGPU --> PaddleGPU["PaddleOCR ONNX (WebGPU)"]
    WebGPU --> InpaintGPU["LaMa / AOT-GAN (WebGPU)"]
    WebGPU --> LLMGPU["WebLLM MLC (WebGPU Shaders)"]

    ForceWasm --> PaddleWASM["PaddleOCR (WASM SIMD)"]
    ForceWasm --> InpaintWASM["LaMa / Telea / Simple (WASM/CPU)"]
    ForceWasm --> RemoteLLM["Cloud / Remote Translation Fallback"]
```

### 1. WebGPU (JSEP) Execution Provider
Kites leverages **ONNX Runtime Web (`onnxruntime-web` 1.30.0)** with the JavaScript Execution Provider (JSEP) for WebGPU:
- Direct shader dispatch for matrix multiplications, convolutions, and attention kernels.
- Bypasses WebGL overhead and CPU round-trips.
- Preference: `powerPreference: 'high-performance'` to engage discrete GPUs on dual-GPU laptops.
- **WebGPU Precision Invariant:** FP32 precision is strictly preserved for OCR text recognition and LaMa Fast Fourier Convolutions to prevent character recognition drift and FFT color banding. Experimental `shader-f16` is reserved exclusively for YOLO bubble detection ($<0.2\%$ mAP impact, $50\%$ model size reduction).

### 2. WebAssembly (WASM SIMD) Fallback
If WebGPU is disabled by enterprise policy, unsupported by hardware, or encounters driver errors:
- Kites gracefully falls back to multi-threaded WASM SIMD (`ort-wasm-simd-threaded.wasm`).
- Inpainting falls back to Alexandru Telea Fast Marching (FMM) or Instant Simple Fill.
- Translation switches to the Cloudflare Shared Pool or remote APIs.

---

## Text Detection & Recognition (PaddleOCR Engine)

Kites employs an optimized TypeScript port of Baidu's **PaddleOCR (PP-OCR)** pipeline.

### 1. DBNet Scene Text Detection
- **Architecture:** Differentiable Binarization Network (DBNet) with a lightweight MobileNetV3 / Student backbone.
- **Output:** Approximate text probability map $\to$ contour extraction $\to$ unclipped quadrilateral bounding boxes (`dt_polys`).
- **Dynamic 1D Tiler:** For tall webtoons ($H \ge 2500\text{ px}$), splits images into $1000\text{ px}$ slices with $300\text{ px}$ overlap, re-projecting coordinates and deduplicating boundary polygons via IoU.

### 2. SVTR / CRNN Text Recognition
- **Architecture:** Single Visual Model for Text Recognition (SVTR) combined with Connectionist Temporal Classification (CTC) beam search.
- **Input:** Projectively rectified text crops ($32\text{ px}$ fixed height, rotated $90^\circ$ for vertical text lines).
- **Character Dictionaries:** Mapped character lookup tables (`ppocrv6_dict.txt`, `japan_dict.txt`, etc.).

### 3. OCR Registry Tiers (`ocrRegistry.ts`)

Detection paths are relative to `detection/` and recognition paths to `recognition/`.

| Tier ID | Model Name | Role & Trade-offs | Detection ONNX | Recognition ONNX |
| :--- | :--- | :--- | :--- | :--- |
| `v6-small` *(Default)* | PP-OCRv6 Small | Fastest, balanced accuracy; optimal for most manga | `PP-OCRv6_small_det.onnx` | `PP-OCRv6_small_rec.onnx` |
| `v6-medium` | PP-OCRv6 Medium | Higher capacity for stylized fonts and dense pages | `PP-OCRv6_medium_det.onnx` | `PP-OCRv6_medium_rec.onnx` |
| `v6-tiny` | PP-OCRv6 Tiny | Ultra-lightweight for memory-constrained environments | `PP-OCRv6_tiny_det.onnx` | `PP-OCRv6_tiny_rec.onnx` |
| `v5-mobile` | PP-OCRv5 Mobile | General multilingual v5 mobile model | `PP-OCRv5_mobile_det_infer.onnx` | `PP-OCRv5_mobile_rec_infer.onnx` |
| `v5-server` | PP-OCRv5 Server | High-precision server weights from v5 series | `PP-OCRv5_server_det_infer.onnx` | `PP-OCRv5_server_rec_infer.onnx` |
| `v5-en-mobile` | PP-OCRv5 English | Specialized for Latin/English comics | `PP-OCRv5_mobile_det_infer.onnx` | `multi/en/v5/en_PP-OCRv5_mobile_rec_infer.onnx` |
| `v4-mobile` | PP-OCRv4 Mobile | Legacy v4 lightweight mobile model | `PP-OCRv4_mobile_det_infer.onnx` | `PP-OCRv4_mobile_rec_infer.onnx` |
| `v4-server` | PP-OCRv4 Server | Legacy v4 high-accuracy server model | `PP-OCRv4_server_det_infer.onnx` | `PP-OCRv4_server_rec_infer.onnx` |
| `v3-mobile` | PP-OCRv3 Mobile | Legacy v3 mobile recognition paired with v5 mobile detection | `PP-OCRv5_mobile_det_infer.onnx` | `PP-OCRv3_mobile_rec_infer.onnx` |
| `v3-japanese-mobile` | PP-OCRv3 Japanese Mobile | Legacy v3 Japanese recognition paired with v5 mobile detection | `PP-OCRv5_mobile_det_infer.onnx` | `multi/japan/v3/japan_PP-OCRv3_mobile_rec_infer.onnx` |

All registry URLs are pinned to commit `60c7c79a407c434c4dee94221703fd3278471f57` of `PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models` instead of the moving `main` branch. Each tier also downloads its character dictionary from `recognition/` (`ppocrv6_dict.txt`, `ppocrv6_tiny_dict.txt`, `ppocrv5_dict.txt`, `multi/en/v5/ppocrv5_en_dict.txt`, `ppocrv4_dict.txt`, `ppocrv3_dict.txt`, `multi/japan/v3/japan_dict.txt`). `OcrCacheManager` downloads from the pinned GitHub URL first and falls back to the pinned Hugging Face mirror (`snowfluke/ppu-paddle-ocr-models`, snapshot `b703cc4d45acb2fd6efa0f1de1abc2c6d2938730`, byte-identical for every asset) when GitHub fails; the Cache API entry is always keyed by the primary registry URL.

---

## Inpainting Models & Patch Architecture

```mermaid
flowchart TD
    PolygonMask["Character Polygon Mask"] --> Binarizer["Binarizer (Otsu Thresholding + 2-5px Dilation)"]
    Binarizer --> StrokeMask["Text Stroke Mask"]

    PolygonMask --> PatchCrop["Dynamic 64px Bucket Crop<br/>(min 128px, snapped to 64px)"]
    PatchCrop --> EngineSelect{"Selected Engine"}

    EngineSelect -->|LaMa Manga| LaMaONNX["LaMa Manga ONNX (WebGPU)<br/>Fast Fourier Convolutions"]
    EngineSelect -->|AOT-GAN| AOTONNX["AOT-GAN ONNX + .data (WebGPU)<br/>Contextual Transformations"]
    EngineSelect -->|Simple Fill| SimpleHist["16-Bin Luminance Histogram<br/>Adaptive Polarity Fill (Instant CPU)"]
    EngineSelect -->|Precise Fill| PreciseFill["StrokeFillInpaintEngine<br/>(Binarizer Stroke + Paper Flood)"]
    EngineSelect -->|Telea FMM| TeleaDiffusion["TeleaInpaintEngine<br/>(Binarizer Stroke + Fast Marching)"]

    StrokeMask -.-> PreciseFill
    StrokeMask -.-> TeleaDiffusion

    LaMaONNX --> PasteBack["1:1 Coordinate Paste-Back<br/>(Zero-Resizing Invariant)"]
    AOTONNX --> PasteBack
    SimpleHist --> PasteBack
    PreciseFill --> PasteBack
    TeleaDiffusion --> PasteBack
```

### 1. The Binarizer & Stroke Extraction (`Binarizer.ts`)
- **Pixel-Level Stroke Isolation:** Implements Otsu's bimodal adaptive thresholding on grayscale image luminance ($Y = 0.299R + 0.587G + 0.114B$) to isolate actual text characters from speech balloon background paper.
- **Dynamic Cotrans Dilation:** Scaled to $12\%$ of estimated font size (clamped between $2\text{ px}$ and $5\text{ px}$). Swallows artist white boundary halos (*fuchidori*) and anti-aliased character edges without merging neighboring vertical text lines.
- **Context Isolation:** Clamps generated stroke masks strictly within detected text bounding polygons.

### 2. Precise Fill (`StrokeFillInpaintEngine.ts`, 0 MB Built-in)
- Combines the `Binarizer` stroke mask with `SimpleInpaintEngine` median background color sampling.
- Replaces strictly text glyph strokes, leaving surrounding line art, bubble paper, and screentones intact with microsecond CPU execution.

### 3. Telea Fast Marching Diffusion (`TeleaInpaintEngine.ts`, 0 MB Built-in)
- Pure TypeScript implementation of Alexandru Telea's Fast Marching Method (FMM) solving the Eikonal equation $|\nabla T| = 1$ via a binary min-heap narrow band.
- Diffuses surrounding image colors inward across the `Binarizer` stroke mask.
- **Taylor Series Gradient Stabilization:** Incorporates an epsilon guard ($\epsilon = 10^{-6}$) and clamped gradient vectors, eliminating numerical overflow (`NaN`/`Infinity`) and runaway narrow-band loops (ADR-007).

### 4. LaMa Manga (`ogkalu/lama-manga-onnx-dynamic`, ~50 MB)
- **Architecture:** Resolution-robust Large Mask Inpainting (LaMa) using Fast Fourier Convolutions (FFC).
- **Domain Fine-Tuning:** Trained on manga, anime line art, screentones, and speech balloon textures.
- **Dynamic 64px Patching:** Slices out the local bubble cluster, snaps dimensions to multiples of 64 ($\lceil\text{dim}/64\rceil \times 64$, minimum $128\text{ px}$), and pastes back at 1:1 pixel coordinates without resolution loss.

### 5. AOT-GAN (`Unhead/aotgan`, ~60 MB)
- **Architecture:** Aggregated Contextual Transformations GAN.
- **Weights:** Ships split weights (`aotgan.onnx` graph + `aotgan-dynamic.onnx.data` external tensors).
- **Capability:** Reconstructs complex screentone patterns, halftone dots, and speedline backgrounds when erasing sound effects (SFX).

### 6. Simple Inpaint (Adaptive Polarity Fill, 0 MB Built-in)
- **Zero-Model CPU Algorithm:** Instant execution for clean dialogue bubbles.
- **16-Bin Luminance Histogram:** Evaluates interior bubble luminance to detect white vs dark bubble polarity, sampling margin pixels and flooding the entire character polygon envelope with the polarity-adapted background color.

---

## Translation Engines & Large Language Models

Kites provides multiple translation tiers depending on user preference, hardware, and privacy requirements:

```mermaid
graph TD
    InputTexts["Grouped Dialogue Segments [b0...bN]"] --> Routing{"Engine Choice"}
    Routing -->|On-Device WebGPU| WebLLM["WebLLM (MLC-AI)<br/>Zero Data Leaves Browser"]
    Routing -->|Community Pool| CloudflarePool["Cloudflare Shared Pool<br/>(api.12094852.xyz)"]
    Routing -->|Zero-Setup Cloud| Google["Google Translate API"]
    Routing -->|"BYOK (Own Keys)"| CustomAPI["Custom API<br/>(OpenAI / Claude / Gemini)"]
```

### 1. WebLLM (On-Device WebGPU Inference)
- **Framework:** `@mlc-ai/web-llm` (v0.2.89) running TVM/Relax compiled WebGPU shaders.
- **Privacy Guarantee:** Complete on-device execution. Model weights are cached locally in the browser's Cache API / IndexedDB.
- **KV cache is the library's:** allocated once at load, never grown, and reset by the engine whenever the incoming conversation differs from the one in memory. Kites does **not** call `resetChat()` between batches: that call takes no per-model lock, so it could clear KV under a stream that is still unwinding, and the engine resets anyway. `maxContextWindow` here is a planning budget only; the GPU window is set at load through `WEBLLM_CHAT_OPTIONS` (2048 tokens — 4096 is the catalogue default on 53 of 59 records, and 1024 would leave no slack over an estimated input budget).
- **Thinking models get no flag. `enable_thinking: false` is deliberately not sent, including to `Qwen3`/`Qwen3.5` templates that support the mechanism: measured on this pipeline it pushed Japanese→English from 11.5% to 34.6% of slots handed back untranslated and moved the Chinese combos inside the noise band. The runtime never checks the template, and with the flag off it prefills `\n\n` into the prompt *and* the returned content, which the keyed-JSON parser strips — so the mechanism is available if a future model measures better, but nothing depends on it.
- **Exact usage:** requests set `stream_options: { include_usage: true }`; the runtime only emits `usage` when asked (it arrives on a terminal chunk with empty `choices`), which is what makes the dev-mode tokens-per-second line exact rather than counted.
- **Storage:** the manifest requests `unlimitedStorage`. WebLLM's default cache backend is the Cache API, so multi-gigabyte weights live in the extension origin, which also holds Studio project data; without the permission the origin is quota-managed and eviction is whole-origin, not per-file.
- **Preflight:** before `CreateMLCEngine`, `checkModelLoadability` compares a record's `required_features` and `buffer_size_required_bytes` with the adapter reported by `probeWebGPUAdapter`. 17 of the 59 registry entries declare one of those fields; the Qwen records declare none. There is no VRAM gate: `vram_required_MB` is a catalogue literal, and no WebGPU API reports device memory.
- **Curated 2026 Model Registry:**
  - `Qwen2.5-1.5B-Instruct-q4f16_1-MLC` & `Qwen3-1.7B-Instruct-q4f16_1-MLC` (Leading multilingual performance for Japanese, Korean, and Chinese manga).
  - `Llama-3.2-1B-Instruct-q4f16_1-MLC` (Fast, high-quality Latin/Western dialogue).
  - `Gemma-3-1B-it-q4f16_1-MLC` (Compact Google vision/text architecture).
  - `Ministral-3B-Instruct-q4f16_1-MLC` (High reasoning capacity for dense literary prose).
  - `SmolLM2-135M-Instruct-q0f16-MLC` (Ultra-lightweight pipeline verification tier).

  The registry ships these and more; the curated dropdown recommendations per size tier are
  maintained in `src/shared/engineOrdering.ts` (`RECOMMENDED_TRANSLATION_MODEL_ENTRIES`), which
  dropdowns derive from. The complete request path through this engine — waterfall lifecycle,
  chunking, recovery, echo guard — is traced in [translation-waterfall.md](translation-waterfall.md).

### 2. Cloudflare Shared Pool (`worker/`)
- Edge-hosted community pool with multi-provider failover:
  - **Groq:** Qwen 2.5 72B / GPT-OSS 120B.
  - **Typhoon:** Typhoon 2.5 30B A3B.
  - **Google AI Studio:** Gemma 4 26B / 31B.
  - **OpenRouter Free:** routed free model.
  - **Cloudflare Workers AI:** Granite 4.0 Micro (emergency).
- Streaming transport with commit-on-first-chunk. `CloudflareTranslateEngine` requests SSE by default under a 100 s first-token / 35 s idle / 120 s ceiling `ProgressWatchdog` and names the bound that fired in `CloudflarePoolTimeoutError`; only non-empty content or reasoning deltas count as progress, and only `delta.content` accumulates. The Worker streams provider SSE (OpenAI-compatible, Gemini, Workers AI) through a 95 s waterfall with a 60 s per-route first-chunk EMA budget, 30 s idle and 115 s stream ceiling, retries once non-streaming under a 90 s fallback when streaming is rejected, commits the response to the first route that forwards content or reasoning, and settles quota exactly once (commit with final usage or estimate on success, release on error or disconnect). Thinking routes get 2048 reasoning tokens on top of the 1024 answer budget (3072 hard cap), and the provider-health probe runs at 60 s. Released clients keep the legacy non-streaming path. See [llm-timeouts.md](llm-timeouts.md) and [devlog 174](../dev-history/devlog/174_phase174_pool_streaming_timeouts.md).

### 3. Custom API & Google Translate
- Direct user-configured endpoints supporting OpenAI GPT-4o, Anthropic Claude 3.5 Sonnet, and Google Gemini 1.5 Pro.
- Per-profile structured-output tier (`prompt-only`, `json-object`, `json-schema`). The tier is auto-detected from the endpoint host and can be overridden per profile; OpenAI-shaped endpoints send it as `response_format`, and an endpoint that answers 400 is downgraded to `prompt-only` once per engine instance instead of failing the page. Anthropic and Gemini are pinned to `prompt-only` because this engine does not send their provider-specific schema fields. See [devlog 093](../dev-history/devlog/093_phase93_custom_api_structured_output_tiers.md).
- Streaming transport with two-bound timeouts. OpenAI-shaped endpoints request `stream: true` and parse SSE deltas; `ProgressWatchdog` bounds time to the first content chunk (`CUSTOM_API_FIRST_TOKEN_MS` 60 s), silence between chunks (`CUSTOM_API_IDLE_MS` 30 s) and the whole attempt (`CUSTOM_API_CEILING_MS` 120 s), aborting with a `CustomApiTimeoutError` naming the bound. A 200 response whose content type is not `text/event-stream` is treated as a normal non-streaming JSON completion (the endpoint ignored `stream: true`). An endpoint that rejects streaming with HTTP 400/404/422/501 is retried once without streaming under the fixed 90 s `CUSTOM_API_FALLBACK_TIMEOUT_MS`; a stream that dies after content arrived fails without duplicating the request, and the single 408/429/5xx retry only runs before any content arrived. Claude and Gemini use AI SDK `streamText` with `timeout: { firstChunkMs: 60 000, chunkMs: 30 000, totalMs: 120 000 }` and fall back to `generateText` with `timeout: { totalMs: 90 000 }` when streaming is rejected. See [devlog 173](../dev-history/devlog/173_phase173_two_bound_streaming_timeouts.md).
- Built-in Google Translate tier (`gg-translate`) for instant, zero-configuration setup. `GoogleTranslateEngine` tries the web Advanced (Gemini) `MkEWBc` batchexecute endpoint first (`FLAG=1`) and falls back in-tier to the classic `translate_a/single` endpoint (`dict-chrome-ex`, then `gtx`) on network error, non-200, parse failure, empty result, or delimiter mismatch. Google may serve Classic output for anonymous sessions while Advanced is A/B-gated; the fallback keeps the tier working either way. See [devlog 140](../dev-history/devlog/140_phase140_google_translate_gemini_advanced.md).

---

## Speech Bubble Detection & Layout Subsystem (current 2026-10-28)

Current runtime modes are `off`, `heuristic`, and `neural`; `neural` is the default. A missing model or failed YOLO initialization degrades that run to the `off` route without silently switching to heuristic, and startup retries model installation. The former separate `neural-mask` choice was removed in cumulative `origin/main..main` through `656d720`. Neural detection with OCR boxes consumes prototype mask evidence when available; it is not a box-only tier followed by a separate active smart-mask tier.

```mermaid
flowchart TD
    Source["Source pixels + OCR boxes"] --> Mode{"Bubble mode"}
    Mode -->|off| Free["Free OCR-region Auto Balloon route"]
    Mode -->|heuristic| Heuristic["Morphological carrier and mask evidence; no model"]
    Mode -->|neural| Neural["Class-0 proposals; optional per-box mask evidence"]
    Heuristic --> Acquire["HeuristicBubbleEngine.buildGeometry: curvature and closed mask contour"]
    Neural --> Acquire["NeuralBubbleEngine.buildGeometry: matched proposals and mask shapes"]
    Acquire --> Coordinates["Source coordinates with separate scaleX / scaleY"]
    Coordinates --> Resolve["Contour bounds / computed safe boxes; shared flow-cell partitioning"]
    Resolve --> Validate["Caller gate, collision rollback and sibling clearance"]
    Validate --> Layout["Accepted box-local contours / fixed typeset boxes, or free fallback"]
```

A 12% safe core applies to computed-box paths, not every contour route. Closed shape contours and topological/shared flow-cell partitioning are already implemented in CPU TypeScript; they do not require a future segmentation-model tier. Detection availability is not proof of accepted layout, persisted contour use, or pixel parity. See [pipeline](pipeline.md#stage-5-bubble-container-extraction--layout-resolution) and [DB/Studio lifecycle](studio-and-typesetting.md#bubble-geometry-database--studio-lifecycle).

### 1. Tier 1: Heuristic Bubble Extractor (0 MB, CPU)
- **Zero-Download Footprint:** Operates on offscreen source `ImageData`; runtime depends on patch size and device, not a universal per-bubble guarantee.
- **Adaptive Luminance Sampling:** 16-sample median ring $4\text{ px}$ outside the text bounding box computes $L_{bg}$ and sets threshold $\text{max}(130, L_{bg} - 35)$, allowing translucent balloons to be extracted without premature cutoff.
- **Morphological Opening:** Disk erosion ($R \approx 14\text{ px}$) severs pointing tails; 4-connected BFS flood-fill recovers the main balloon chamber; constrained dilation restores true borders.
- **Leak Guard:** Bounding patch fill ratio $\ge 96\%$ in both dimensions flags unbounded page margins, falling back to tight text bounds.

### 2. Tier 2: Neural Bubble Detector (`bubble-yolo`)
- **Active registry:** `src/offscreen/engines/bubble/bubbleRegistry.ts` selects `mednasserallah/manga109-segmentation-bubble-onnx`, file `manga109_segmentation_bubble_1024.onnx`.
- **Input:** 1024 × 1024; YOLO11n box predictions and prototype segmentation masks. `NeuralBubbleEngine` converts matched masks into per-text-box shape evidence before contour extraction.
- **Execution provider:** requested WebGPU uses `powerPreference: 'high-performance'`, with WASM fallback. The registry does not select a separate FP16 model, and browser thread availability must not be assumed.
- **Caching:** `BubbleCacheManager` checks `kites-bubble-models-v1`; install runs on extension startup/update and uses the shared retrying, length-checked ONNX downloader. Failure leaves this run on the `off` route and startup retries later. The UI tier and a successful script exit are not proof that neural inference ran.

### 3. Historical detector and tier taxonomy
The previous 640px detector-v4 model and separate `neural-mask` choice are historical. Current public modes are `off`, `heuristic`, and `neural`; legacy `neural-mask` selections normalize to `neural`. Segmentation is already part of the active neural implementation, not a deferred extra tier.

---

## Model Caching, Lifecycle Management & Tensor Disposal

1. **Persistent Browser Cache API (one cache per model family):**
   - `kites-ocr-models-v2`, `kites-inpaint-models-v1`, `kites-bubble-models-v1` and `kites-color-models-v1` are opened by the matching `*CacheManager`. The cache name is a versioned constant in each manager; bumping it invalidates previous downloads.
   - ONNX model buffers (`.onnx`), external tensor blobs (`.data`), and character dictionaries (`.txt`) are cached on first download.
   - Subsequent extension launches load models from the local disk cache with zero network requests.
2. **ONNX Download Integrity and Retry:** `OnnxModelCache` checks `Response.ok`, consumes the full body before committing, compares received bytes with `Content-Length` when available, and retries failed fetch/body attempts up to three times with bounded delay. OCR downloads pass the pinned Hugging Face mirror as a fallback URL; when the primary URL fails after its retries, the mirror is tried and the bytes are cached under the primary URL key. Cached ONNX responses are checked against retained length metadata when present; truncated responses are evicted. A failed attempt is reported to the UI, and a later extension/browser startup requests the model again.
4. **Multi-Stage Cold-Start Lifecycle Feedback:**
   - Cold model initialization across `ocr`, `inpaint`, `translation`, and `bubble` managers triggers `ModelInitializationMessage` events.
   - UI status indicators display informative badges (e.g. `"Preparing OCR (v6-medium)…"`) with a snappy 150ms debounce, giving instant feedback when switching tiers.
5. **Explicit Tensor Ownership & Memory Disposal:**
   - All ONNX inference blocks (`NeuralBubbleDetector`, `CustomPaddleDetector`, `PaddleOcrEngine`) execute inside `try ... finally` blocks.
   - Input tensors (`tensorImages`, `orig_target_sizes`) and all returned output tensors explicitly call `.dispose()` immediately after reading data, preventing WebGPU VRAM leaks.
   - `PaddleOcrEngine.recognizeCropsFromCanvas` recognizes crops sequentially on both the WebGPU and WASM paths, so the scoped recognizer's single `activeOutputTensor` is never shared across concurrent crops.
6. **Monotonic Progress Reporting & Session Eviction:**
   - Background downloads emit `MODEL_DOWNLOAD_PROGRESS` events to update extension UI progress bars.
   - When users switch OCR or Inpainting tiers in settings, previous ONNX sessions or WebLLM instances are cleanly disposed of via `engine.destroy()`, releasing GPU buffers and WebGPU VRAM.
7. **Deleting Downloaded Models:**
   - `webllm/model` (tensor shards, `tensor-cache.json` manifest, tokenizer), `webllm/config` (`mlc-chat-config.json`) and `webllm/wasm` (compiled `model_lib`) are the three caches WebLLM owns; the names live in `WEBLLM_CACHE_SCOPES` (`src/shared/constants.ts`) because they are the library's on-disk contract.
   - `WebLlmCacheManager.deleteModel()` sweeps every key under the model's `cleanModelUrl()` prefix (always `.../resolve/main/`, so a `-MLC-1k` sibling never matches a `-MLC` prefix) and never touches the network. The library's `deleteModelAllInfoInCache()` is deliberately unused: it never deletes the manifest, and `ArtifactCache.addToCache` only writes missing keys, so it leaves a stale manifest that a later download would reuse.
   - A `model_lib` is deleted only when no other installable registry model references it (11 of the 59 registry models are shared-library pairs), so deleting one model cannot break another model's offline cold start.
   - The deletion runs inside `TranslationManager`'s lifecycle queue: in-flight translations finish, a resident engine is unloaded first, and files are left untouched if the unload rejects. A download that is running or queued refuses the request, because WebLLM exposes no cancellation and the stream would re-populate the cache after the sweep.
   - The popup resets `activeEngineId` to `gg-translate` when the deleted model was selected and always prunes the deleted model from `fallbackChain`, so `PRELOAD_ACTIVE_ENGINE` on the next browser start cannot silently re-download the freed gigabytes.
   - `DELETE_MODEL` dispatches by model category. OCR and color deletions first finish active inference and unload their family manager, then remove URLs from that family Cache API store. The popup offers these delete controls with inline confirmation and resets a selected OCR/color tier to its built-in/default choice. YOLO deletion is rejected so the new bubble default is not user-removable, and the default OCR tier (`DEFAULT_OCR_TIER_ID`) is undeletable for the same reason: startup re-downloads it and deletion repair falls back to it, so removing its files would be silently undone. Inpainting deletion is not exposed. WebLLM retains its separate cache-scope and shared-file logic above.
   - Deletion is per-model only. A whole-cache sweep is not exposed; a registry entry that has drifted out of the bundled catalog surfaces an explicit error instead.
