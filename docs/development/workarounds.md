# Architectural Workarounds & Upstream Library Mitigations

This document preserves the complete technical background, rationale, and implementation details for non-obvious workarounds across the Kites codebase. Always consult this document before attempting to refactor or "clean up" non-standard patterns marked with `WORKAROUND` or `HACK`.

---

## 1. Vite 8 + CRXJS Build Configuration

**Affected Files:** [`vite.config.ts`](../../vite.config.ts)  
**Related Devlog:** [`013_phase13_dev_instrumentation_and_vite8_crxjs_compatibility.md`](../dev-history/devlog/013_phase13_dev_instrumentation_and_vite8_crxjs_compatibility.md)  
**Upstream Contribution:** `scratches/reference/chrome-extension-tools` (branch `fix/vite-8-rolldown-options`, commit `28aed46`; merged as crxjs/chrome-extension-tools PR #1244 and released in `@crxjs/vite-plugin` 3.0.0)

* **Use `build.rolldownOptions` (retired workaround):**
  `@crxjs/vite-plugin` 3.0.0 reads `config.build.rolldownOptions.input` (falling back to `build.rollupOptions.input`) in its raw config hook and merges those entries with manifest-discovered content scripts, background worker, and HTML pages into `optimizeDeps.entries`. The earlier rule to keep the deprecated `build.rollupOptions` key and an explicit `optimizeDeps.entries` list is retired; Kites now uses `build.rolldownOptions` and relies on CRXJS for dev entry discovery. Do not reintroduce an explicit `optimizeDeps.entries` list unless a future CRXJS release stops merging `rolldownOptions.input` and manifest entries.
* **Keep Node/native packages in both `optimizeDeps.exclude` and `build.rolldownOptions.external`:**
  Packages: `ppu-paddle-ocr`, `ppu-paddle-ocr/node`, `@napi-rs/canvas`, `@napi-rs/canvas-darwin-arm64`, `canvas`, and `onnxruntime-node`. Without these exclusions, Rolldown may attempt to parse native `.node` binaries as UTF-8 and bundle the desktop/OpenCV fallback into the browser extension.
* **Keep `build.minify` mode-aware:**
  `minify: mode === 'production'` leaves dev output readable while production dead-code elimination removes blocks guarded by `import.meta.env.DEV`, including performance timing and diagnostic logs.
* **Expect Chrome's Local Network Access prompt only in dev builds:**
  Under `npm run dev`, the CRXJS content-script loaders (`src/content/index.tsx-loader.js`, `src/content/untaint.ts-loader.js`) import `vendor/vite-client.js`, whose Vite HMR client opens a WebSocket to the dev server on loopback port `5173`. Content-script requests are attributed to the page's web origin, so Chrome's Local Network Access prompt ("wants to access other apps and services on this device") names the visited website rather than Kites. Allow keeps HMR working on that site and Block stops it, and Chrome remembers the decision per origin. Production builds (`npm run build`, `npm run package`) contain no dev-server or Vite HMR references, so store users never see this prompt and store-submission testing should load a packaged or production build instead of the dev `dist/`.

---

## 2. Chrome Extension Runtime Messaging, Popup State, and WebGPU Invariants

**Affected Files:** [`src/popup/index.tsx`](../../src/popup/index.tsx), [`src/background/index.ts`](../../src/background/index.ts), [`src/offscreen/utils/hardware.ts`](../../src/offscreen/utils/hardware.ts)  
**Related Devlog:** [`015_phase15_offscreen_webgpu_detection_and_lama_recovery.md`](../dev-history/devlog/015_phase15_offscreen_webgpu_detection_and_lama_recovery.md)

* **Address every offscreen RPC explicitly:**
  `chrome.runtime.sendMessage()` broadcasts to all extension contexts; it is not a point-to-point background/offscreen channel. Popup and dashboard requests must specify `target: 'background'`, `source`, and `request: true`. Background must retarget forwarded requests to `target: 'offscreen'` and `source: 'background'`. Offscreen must ignore messages that do not match those markers. Never forward the original unaddressed object or remove the listener guards: competing background/offscreen responders cause `The message port closed before a response was received`, silent model downloads, and dropped processing responses.
* **Normalize popup state at the background boundary:**
  Persisted `popupState` may come from an older schema and omit GPU fields. Always merge it over `DEFAULT_POPUP_STATE` and deep-merge `webgpuOverrides` before returning it. The popup itself starts from defaults, so returning sparse state lets the UI show GPU ON while offscreen evaluates missing `webgpuMaster === true` as false and silently selects WASM.
* **Serialize complete popup writes:**
  Keep popup storage updates in one ordered promise chain and persist a complete state snapshot. Do not restore independent read-modify-write calls; rapid master/override updates previously completed out of order, leaving React UI and `chrome.storage.local` inconsistent.
* **Keep model download controls outside disabled row buttons:**
  An uninstalled local model has a disabled selection row. Its download button must be a sibling, never a descendant, because browsers suppress descendant clicks of disabled native buttons.
* **Make model downloads acknowledgement-driven:**
  Await the `START_MODEL_DOWNLOAD` response, show `Queued` immediately, and display a visible failure when routing or registration fails. Do not use fire-and-forget messaging for downloads.
* **Include provider intent in LaMa cache reuse:**
  `InferenceSession` binds its execution provider during creation. `InpaintManager` must compare the cached LaMa provider with the current requested provider and recreate the engine when they differ. A tier-only cache permanently reused a WASM session after GPU was re-enabled.
* **Keep WebGPU probes offscreen and high-performance-only:**
  Only the offscreen inference context may probe WebGPU. Cache verified `true` only; never persist transient `false`. Keep `powerPreference: 'high-performance'` in both adapter probing and ONNX Runtime configuration because an unqualified adapter previously froze LaMa on an unsuitable low-power/software adapter.
* **Do not misdiagnose heavy WASM as a popup bug:**
  LaMa WASM can monopolize the extension renderer/process for roughly 20–30 seconds and make the popup appear frozen. First inspect `Provider decision`, session-creation fallback, and runtime-fallback logs. Preserve the explicit one-way WebGPU-to-WASM recovery unless product policy is deliberately changed.

---

## 3. SPA & Responsive Image Replacement Strategy (XianScan Reference Pattern)

**Affected Files:** [`src/content/index.tsx`](../../src/content/index.tsx)  
**Related Devlog:** [`014_phase14_spa_image_replacement_and_xianscan_pattern.md`](../dev-history/devlog/014_phase14_spa_image_replacement_and_xianscan_pattern.md)

* **Always wipe `srcset` when updating `src`:**
  Per the W3C HTML5 specification, when an `<img>` has a non-empty `srcset` attribute, the browser rendering engine prioritizes `srcset` candidates over `src`. Setting `targetImg.src` alone leaves the original image visible on modern responsive sites (Twitter, Reddit, MangaDex). Always backup `data-kites-orig-srcset`, set `targetImg.srcset = ''`, and call `targetImg.removeAttribute('srcset')`.
* **Convert Base64 Data URLs to Same-Origin Blob URLs:**
  Do not assign multi-megabyte `data:image/png;base64,...` strings directly to `img.src`. Use `URL.createObjectURL(blob)` via `createSafeBlobUrlFromData()`. This prevents DOM memory bloat, avoids strict host-page CSP rejections (e.g. `img-src` omitting `data:`), and revokes cleanly on tab unload.
* **Guard Against SPA Virtual DOM Reconciliation:**
  In SPAs (React Native for Web on x.com, Reddit, Threads), framework reconciliation compares real DOM against virtual DOM props and reverts manual DOM mutations on hover, scroll, or re-render. Attach a targeted `MutationObserver` (`attachReversionShield`) that intercepts `src` and `srcset` resets, immediately restoring `data-kites-applied-src`.
* **Use `isSelfMutating` Flags:**
  When performing programmatic DOM updates (`src`, `srcset`, lazy attributes), wrap them in `runSelfMutation(() => { ... })` with an `isSelfMutating` flag. This prevents internal content-script observers from catching their own mutations and triggering infinite loops.
* **Normalize CDN Base URLs for Element Lookup:**
  CDNs dynamically swap image resolution query parameters (e.g. `name=medium` -> `name=large`). Never rely solely on exact string equality (`img.src === originalUrl`). Use `getNormalizedBaseUrl()` to match base paths as a resilient fallback.
* **Treat backing images and visible media surfaces separately:**
  Hover, Persistent, and Auto modes must use shared `MediaTarget` discovery with distinct `imgElement` and `surfaceElement`. Resolve sources through `currentSrc`, `src`, `srcset`, and lazy attributes; observe/anchor the visible surface, but replace the backing `<img>`. Never accept a hidden image without structural association to a visible ancestor surface or matching background. When revealing one after translation, preserve original inline styles, suppress only its associated background, and shield both translated visibility and background suppression against SPA reversion.

---

## 4. Neural Inpainting Architecture (LaMa & XianScan Dynamic Patch Strategy)

**Affected Files:** [`src/offscreen/engines/inpaint/LamaMangaInpaintEngine.ts`](../../src/offscreen/engines/inpaint/LamaMangaInpaintEngine.ts), [`src/offscreen/engines/inpaint/LamaBaseInpaintEngine.ts`](../../src/offscreen/engines/inpaint/LamaBaseInpaintEngine.ts)  
**Related Devlog:** [`016_phase16_xianscan_dynamic_patch_inpainting_and_lama_quality_recovery.md`](../dev-history/devlog/016_phase16_xianscan_dynamic_patch_inpainting_and_lama_quality_recovery.md)

* **Avoid Full-Canvas Inpainting on High-Res Manga:**
  Never pass entire full-resolution pages (e.g. 1280×1808, 2.3M pixels) into neural inpainters. Running FFC convolutions across untouched backgrounds and non-text margins wastes 90% of GPU compute and takes 10+ seconds. Use localized patch inpainting (`LamaMangaInpaintEngine.ts` / XianScan `inpaint_patch_mode`).
* **Snap Dynamic Patch Dimensions to 64px Buckets:**
  When using dynamic-axes ONNX models in WebGPU/DirectML (`ogkalu/lama-manga-onnx-dynamic`), always snap patch widths and heights to multiples of 64 (`Math.ceil(dim / 64) * 64`). This prevents GPU driver shader recompilation pauses across different bubble aspect ratios.
* **Never Inpaint Polygons with 0px Stroke:**
  Neural inpainters must always draw polygon masks with at least `lineWidth = 4` stroke expansion (`lineJoin = 'round'`, `lineCap = 'round'`) and keep `UNCLIP_RATIO = 1.8` in `CustomPaddleDetector.ts`. Drawing raw polygons without stroke leaves anti-aliased character boundaries and kanji radical tips untouched as dirty "crumbs" around text.
* **Zero-Resizing 1:1 Scale Invariant:**
  When cropping and inpainting patches, never squish large bounding boxes down to 512×512 and upscale them back with bilinear interpolation. Doing so produces gray blur boxes and blocky mosaic artifacts. Maintain 1:1 pixel coordinates between crop and paste.

---

## 5. PaddleOCR WebGPU Kernel Resolver & Model Format (`.ort` vs `.onnx`)

**Affected Files:** [`src/offscreen/engines/ocr/PaddleOcrEngine.ts`](../../src/offscreen/engines/ocr/PaddleOcrEngine.ts)  
**Related Devlogs:** [`webgpu_ocr_onnx_forum_report.md`](../dev-history/devlog/webgpu_ocr_onnx_forum_report.md), [`134_phase134_ppu_paddle_ocr_612_recognition_api.md`](../dev-history/devlog/134_phase134_ppu_paddle_ocr_612_recognition_api.md)

* **Always rewrite default `ppu-paddle-ocr` `.ort` URLs to `.onnx` (`toOnnxModelUrls`):**
  `ppu-paddle-ocr` defaults to pre-compiled `.ort` (ORT-format) binaries. In `onnxruntime-web` >= 1.27.0, WebGPU execution fails during session initialization with `ResolveKernelTypeStr Failed to find op_id: com.ms.internal.nhwc:Conv:1` because `.ort` bakes in fixed CPU kernel resolvers lacking NHWC operators injected by the WebGPU JSEP compiler.
* **Avoid silent single-threaded WASM CPU fallback:**
  When WebGPU session creation fails on `.ort`, the engine silently falls back to browser WASM CPU (single-threaded). On real manga pages (`image6.jpg` with `v6-medium`), recognition latency jumps from 4,177ms on GPU to 218,995ms on WASM (~52x slowdown). Serving un-baked `.onnx` models allows WebGPU JSEP to compile the graph natively.
* **Recognize crops through `readBoxes` and scope `runInference` for tensor disposal:**
  `ppu-paddle-ocr` 6.12 removed `recognizeTextViaContext`; `recognizeCropCanvas` calls `recognitor.readBoxes(canvas, [fullCropBox], dictionary)`. Because `readBoxes` builds its own context and never disposes output tensors, `scopeRecognizerForTensorDisposal` wraps `runInference` on a per-call `Object.create(recognitor)` view instead of mutating the shared recognizer, disposing the previous output tensor before the next inference and the last one in `finally`. Crops are recognized sequentially on both WebGPU and WASM paths so the scoped view's single `activeOutputTensor` is never shared by concurrent crops.

---

## 6. Studio Interactive Hotkeys & Stale Store Closures

**Affected Files:** [`src/studio/canvas/StudioCanvas.tsx`](../../src/studio/canvas/StudioCanvas.tsx)  
**Related Devlog:** [`040_phase40_codebase_audit_hotkey_closures_and_inpaint_masking.md`](../dev-history/devlog/040_phase40_codebase_audit_hotkey_closures_and_inpaint_masking.md)

* **Always read live state from `studioStore.getState().textObjects` inside keyboard listeners:**
  Canvas hotkey listeners (`Delete`, `Backspace`, `Ctrl+D`, `Space`) attach at window scope inside `useEffect`. If handlers read component-scoped `textObjects` from the React render closure, modifying or moving other text boxes leaves the listener bound to an outdated snapshot. When the user subsequently deletes or duplicates a box, the stale array silently overwrites and deletes all intervening edits.
* **Hoist store-direct mutation handlers above event listeners:**
  Wrap handlers in `useCallback` and list them explicitly in the keyboard listener's dependency array to guarantee complete lifecycle tracking without React Hook exhaustive-deps warnings.

---

## 7. Studio Localized Inpaint Masking vs Blanket Bounding Box

**Affected Files:** [`src/studio/canvas/StudioCanvas.tsx`](../../src/studio/canvas/StudioCanvas.tsx), [`src/studio/canvas/BrushEngine.ts`](../../src/studio/canvas/BrushEngine.ts), [`src/offscreen/index.ts`](../../src/offscreen/index.ts), [`src/offscreen/utils/maskPolygonExtractor.ts`](../../src/offscreen/utils/maskPolygonExtractor.ts)  
**Related Devlog:** [`040_phase40_codebase_audit_hotkey_closures_and_inpaint_masking.md`](../dev-history/devlog/040_phase40_codebase_audit_hotkey_closures_and_inpaint_masking.md)

* **Preserve the Polygon-Only Engine Contract via Mask Connected-Component Extraction:**
  Per ADR-002, all inpainting engines receive text polygons only (`maskPolygons: Point2D[][]`). For user-drawn inpaint brush strokes in Studio, never fill a blanket rectangle `fillRect(0, 0, w, h)` across the whole padded crop.
* **Extract stroke bounding polygons from the mask alpha channel:**
  Export the stroke raster via `brushEngine.getDabCanvas()` into `maskCanvas` offset by crop bounds. In offscreen `handleStudioInpaint`, parse the mask raster through `extractMaskPolygons()` to extract padded 4-point bounding polygons wrapping only the drawn stroke blobs. This confines inpainting strictly to brushed pixels and preserves context across the rest of the patch.

---

## 8. Decoupled Background Translation Job Completion

**Affected Files:** [`src/background/index.ts`](../../src/background/index.ts)  
**Related Devlog:** [`040_phase40_codebase_audit_hotkey_closures_and_inpaint_masking.md`](../dev-history/devlog/040_phase40_codebase_audit_hotkey_closures_and_inpaint_masking.md)

* **Never condition `db.translationJobs.update(jobId, { status: 'completed' })` on `tabId`:**
  `tabId` is optional across the background translation pipeline (`queueTranslation`, batch queueing, Studio operations). If the tab ID is missing or the tab closes while the pipeline is in flight, translation nevertheless succeeds and writes its baked image. Coupling the database status update to `&& tabId` leaves successful jobs permanently stuck in status `'processing'` until the 2-minute stale-job timeout forces an error. Mark database status `'completed'` unconditionally on pipeline success, and guard only the UI message dispatch with `if (tabId)`.

---

## 9. WebGPU Performance Flags & Invariant Boundaries

**Affected Files:** [`src/offscreen/utils/hardware.ts`](../../src/offscreen/utils/hardware.ts), [`src/offscreen/engines/ocr/PaddleOcrEngine.ts`](../../src/offscreen/engines/ocr/PaddleOcrEngine.ts), [`src/offscreen/engines/inpaint/LamaBaseInpaintEngine.ts`](../../src/offscreen/engines/inpaint/LamaBaseInpaintEngine.ts), [`src/offscreen/engines/bubble/NeuralBubbleDetector.ts`](../../src/offscreen/engines/bubble/NeuralBubbleDetector.ts)  
**Related Devlog:** [`041_phase41_webgpu_performance_audit_and_optimization_invariants.md`](../dev-history/devlog/041_phase41_webgpu_performance_audit_and_optimization_invariants.md)

* **Do not add `requiredLimits` to vision models:**
  WebGPU's default 128 MB storage buffer and 256 MB buffer limits easily accommodate Kites' sliced vision patches (text strips ~3 MB, LaMa 64px buckets ~1–8 MB, YOLO 640×640 ~5 MB). Unclamping limits gives zero speed gain. WebLLM automatically requests adapter limits internally in TVM.
* **Do not expect `subgroups` to accelerate vision models:**
  `onnxruntime-web` (JSEP) has no subgroup kernels for spatial 2D convolutions (`Conv2d`). Subgroups are active and automated in WebLLM (`sg32`), but provide 0% gain for PaddleOCR and LaMa.
* **Never force `preferredLayout: 'NHWC'` on NCHW vision models:**
  Forcing NHWC inserts dynamic Transpose operators or risks operator resolver crashes (e.g. `com.ms.internal.nhwc:Conv:1`). Standard NCHW runs natively with identical latency.
* **Preserve FP32 for OCR and Inpaint; reserve `shader-f16` for YOLO:**
  FP16 degrades CJK character recognition (overflows softmax across 6,000+ tokens) and introduces FFT color banding in LaMa FFC. YOLO bubble detection is the sole candidate for FP16 (<0.2% mAP drop, 50% model size reduction).

---

## 10. Native Node.js CPU vs. Browser WebGPU/WASM Precision Drift (FP64 vs. FP32)

**Affected Files:** [`src/offscreen/engines/ocr/extractPolygons.ts`](../../src/offscreen/engines/ocr/extractPolygons.ts)  
**Related Research:** [`docs/dev-history/PaddleOCR ONNX Precision Discrepancy.docx`](../dev-history/research/PaddleOCR%20ONNX%20Precision%20Discrepancy.docx)

* **Why identical models and images produce different bounding boxes in Node vs. Chrome:**
  Native C++ (`onnxruntime-node`) compiles to direct CPU machine instructions, performing internal Fused Multiply-Add (FMA) accumulations in 64-bit floating point registers (FP64 / Double). Chrome browser (`onnxruntime-web` WebGPU JSEP / WASM SIMD128) is strictly constrained to 32-bit float registers (FP32). Because floating-point addition is non-associative and intermediate sums truncate to 32 bits, a systematic numerical drift of **~0.004** occurs on output probability maps.
* **Why a 0.004 drift broke DBNet text detection:**
  DBNet's differentiable binarization uses an amplified sigmoid scaling factor $k = 50$: $\hat{B}_{i,j} = \frac{1}{1 + e^{-50(P_{i,j} - T_{i,j})}}$. The steep slope concentrates boundary pixels tightly around the decision boundary. A candidate box scoring `0.602` in Node scored `0.598` in Chrome, causing boundary pixels to drop below threshold `0.6`. Dropping boundary pixels collapsed contour area $A$ in Vatti polygon clipping ($D' = \frac{A(1 - r^2)}{L}$), causing valid text boxes to vanish in the browser.
* **The Invariant Fix (Algorithmic Hysteresis):**
  Never attempt to force FP64 emulation in the browser. Instead, use an algorithmic hysteresis buffer: `src/offscreen/engines/ocr/extractPolygons.ts` sets `BOX_THRESHOLD = 0.5` (lowered from default `0.6`). This 10% safety buffer absorbs the 0.004 browser precision drift with zero lost text blocks.

---

## 11. Alexandru Telea FMM Gradient Stabilization & Taylor Series Boundary Capping

**Affected Files:** [`src/offscreen/engines/inpaint/TeleaInpaintEngine.ts`](../../src/offscreen/engines/inpaint/TeleaInpaintEngine.ts) (the FMM helpers are defined in this engine file; there is no separate `telea.ts` module)
**Related Devlog:** [`043_phase43_real_telea_fmm_precise_fill_and_centralized_inpaint_catalog.md`](../dev-history/devlog/043_phase43_real_telea_fmm_precise_fill_and_centralized_inpaint_catalog.md)  
**Related ADR:** [`ADR-007-alexandru-telea-fmm-inpainting-and-centralized-catalog.md`](../decisions/ADR-007-alexandru-telea-fmm-inpainting-and-centralized-catalog.md)

* **Why classical Telea FMM produces Taylor gradient explosions in pure TypeScript:**
  Classical Fast Marching Method (FMM) approximates image gradients $\nabla I$ along the distance wavefront $T(x,y)$:
  $$I(p) = I(q) + \nabla I(q) \cdot (p - q)$$
  Where normalized gradient vectors $\mathbf{n} = \frac{\nabla T}{\|\nabla T\|}$ direct pixel sampling. Near sharp polygon corners or zero-distance contours, dividing by $\|\nabla T\| \to 0$ causes division by zero. In JavaScript, this yields `NaN` or `Infinity`, corrupting pixel buffers and trapping the narrow-band priority queue in an infinite loop.
* **The Invariant Fix (Epsilon Guards & Clamping):**
  Add an explicit numerical epsilon guard ($\epsilon = 10^{-6}$):
  $$\mathbf{n} = \frac{\nabla T}{\sqrt{\|\nabla T\|^2 + \epsilon}}$$
  Clamp directional offsets to $\pm 1$ pixel and discard gradient contributions that fall outside the patch canvas boundary. This guarantees stable, deterministic inpainting without browser lockup.

---

## 12. Studio Pointer Gesture State Machine & 3px Drag Deadzone

**Affected Files:** [`src/studio/canvas/StudioCanvas.tsx`](../../src/studio/canvas/StudioCanvas.tsx), [`src/studio/canvas/CanvasFurniture.ts`](../../src/studio/canvas/CanvasFurniture.ts)  
**Related Devlog:** [`048_phase48_reader_studio_runtime_improvements.md`](../dev-history/devlog/048_phase48_reader_studio_runtime_improvements.md)

* **Why rapid clicking froze Studio text dragging:**
  Native browser pointer events fire `pointerdown` and `dblclick` in rapid succession. If drag states and double-click timers are managed simultaneously inside `pointerdown`, rapid clicks on a box are misclassified as drag attempts or text-editing entries, locking mouse capture and leaving the box frozen during subsequent movements.
* **The Invariant Fix (Screen-Pixel Deadzone & PointerUp Disambiguation):**
  1. Treat mouse displacement below 3 screen pixels as stationary. Only transition to drag mode when movement exceeds 3px (`hasMoved = true`).
  2. Shift double-click inline text editing detection strictly to `handlePointerUp` when `hasMoved === false` and click delta $< 350\text{ ms}$ on the identical box ID.
  3. Clamp resize handle radii in `CanvasFurniture.ts` to `Math.max(3, Math.min(w, h) * 0.28)`. This guarantees that corner and edge resize handles never swallow the center body of narrow vertical dialogue bubbles.
  4. Throttle binary search layout recalculations to `requestAnimationFrame` ticks during box transformations to prevent 60–240 Hz UI thrashing.

---

## 13. Strict 7-Letter Hyphenation & Korean Hangul Script Invariants

**Affected Files:** [`src/offscreen/utils/typesetLayout.ts`](../../src/offscreen/utils/typesetLayout.ts), [`src/shared/utils/textCleaning.ts`](../../src/shared/utils/textCleaning.ts)  
**Related Devlog:** [`049_phase49_typesetting_text_postprocess_and_dual_engine.md`](../dev-history/devlog/049_phase49_typesetting_text_postprocess_and_dual_engine.md)  
**Related ADR:** [`ADR-008-dual-typesetting-engine-and-advanced-typography-invariants.md`](../decisions/ADR-008-dual-typesetting-engine-and-advanced-typography-invariants.md)

* **Never allow hyphenation on words shorter than 7 letters:**
  Lowering the hyphenation threshold for narrow speech bubbles (e.g. allowing 4-letter stems) produces awkward, jarring breaks in dialogue (`th-at`, `wi-th`, `fo-rce`). Stems shorter than 7 characters (`stem.length < 7`) must wrap whole to the next line or scale down via binary search font fitting. Words $\ge 7$ letters must retain at least 3 letters on the head line and 3 letters on the tail line.
* **Keep Korean Hangul in `CJK_SCRIPT_REGEX`:**
  Omitting Hangul Unicode blocks (`\uac00-\ud7af`, `\u1100-\u11ff`, `\u3130-\u318f`) routes Korean text into Latin text sanitizers, corrupting East Asian corner brackets `「` `」` into ASCII quotes and converting name-separator interpuncts `・` into periods. Always include Hangul ranges in `CJK_SCRIPT_REGEX`.

---

## 14. Canvas Untaint & Same-Origin Data URL / Blob Normalization for Studio Export

**Affected Files:** [`src/studio/canvas/StudioCanvas.tsx`](../../src/studio/canvas/StudioCanvas.tsx), [`src/studio/Studio.tsx`](../../src/studio/Studio.tsx)
**Related Devlog:** [`046_phase46_advanced_lettering_rotation_untaint_peek_shortcuts.md`](../dev-history/devlog/046_phase46_advanced_lettering_rotation_untaint_peek_shortcuts.md)

* **Why direct canvas export throws `SecurityError: The operation is insecure`:**
  Under HTML5 canvas security specifications, drawing an image loaded from a cross-origin URL without CORS headers marks the canvas as "tainted". Any subsequent call to `canvas.toDataURL()` or `canvas.toBlob()` throws a fatal `SecurityError`.
* **The Invariant Fix (Origin Isolation via Blobs):**
  Never draw raw remote web image URLs directly onto the export canvas. Always resolve source images through IndexedDB (`GET_JOB_IMAGE`) or background fetchers, converting image bytes into same-origin Blob URLs (`URL.createObjectURL(blob)`) or base64 Data URLs prior to canvas rendering.

---

## 15. Canvas Font Syntax and Contour Coordinate Contracts

**Classification:** application integration defects, not evidence of a Chromium arithmetic bug or an upstream library workaround. Corrections below supersede earlier explanations from this investigation.

**Affected Files:** [`src/offscreen/utils/contourTypeset.ts`](../../src/offscreen/utils/contourTypeset.ts), [`src/studio/canvas/studioTypeset.ts`](../../src/studio/canvas/studioTypeset.ts), [`src/offscreen/services/PipelineOrchestrator.ts`](../../src/offscreen/services/PipelineOrchestrator.ts), [`src/offscreen/services/BubbleLayoutService.ts`](../../src/offscreen/services/BubbleLayoutService.ts)
**Related Devlog:** [`078_phase78_koharu_typesetting_visual_parity_browser_canvas_discrepancy.md`](../dev-history/devlog/078_phase78_koharu_typesetting_visual_parity_browser_canvas_discrepancy.md)
**Related ADR:** [`ADR-009-on-demand-font-catalog-and-koharu-2d-contour-invariants.md`](../decisions/ADR-009-on-demand-font-catalog-and-koharu-2d-contour-invariants.md)

* **Invalid font assignment retains the previous font:**
  Wrapping the already quoted family stack in another pair of quotes produces invalid syntax such as `16px ""CC Wild Words", "WildWords", sans-serif"`. A real-Chrome probe reproduced the setter ignoring that assignment without throwing. The context retains its previous font: `10px sans-serif` on a fresh canvas, but possibly a preceding block's draw font on a reused canvas. That state dependence explains both oversized and undersized results. Measurement used one font while painting used a valid stack and another size. Node's visual runner passed `CCWildWords, sans-serif`, a different string; wrapping that whole string instead requests one family whose name contains commas. Its output therefore was not proof that it measured the registered reference font. Do not describe this as demonstrated Node tolerance of identical invalid nested quotes.
* **The Invariant Fix (Safe Font-Stack Assignment):**
  Never wrap `fontFamily` in literal quotes when assigning `ctx.font`. Sanitize and check whether the string already contains comma-separated font stacks or inner quotes before formatting:
  ```typescript
  const cleanFamily = (fontFamily || 'sans-serif').trim();
  const familyStack = cleanFamily.includes(',')
    ? cleanFamily
    : (cleanFamily.startsWith('"') || cleanFamily.startsWith("'") ? cleanFamily : `"${cleanFamily}"`);
  ctx.font = `${stylePrefix}${Math.round(size)}px ${familyStack}`;
  ```
* **Coordinate space alignment:**
  `acquireBubbleGeometry()` returns page-absolute contours. `resolveBubbleLayoutsDetailed()` returns accepted contours relative to their typeset boxes. The pipeline's acceptance probe now subtracts the candidate origin before passing raw geometry onward. This aligns contour spans with the local text anchor. `wrapTextContour()` itself derives its scanline bounds from the supplied contour, so the earlier blanket claim that absolute coordinates always yield zero intersections was incorrect. The acceptance callback still sees a full raw contour, not necessarily the eventual partition cell; a positive fitted size alone does not prove a non-overflowing final render.
* **Custom dialogue ceilings, not donor rules:**
  Current Kites constants cap dense dialogue at 18px, short dialogue at 20px, and matching single-word screams at 24px, with width/height ratios 0.85/0.40. These are local tuning choices introduced during debugging. Naming them does not establish their validity or make them a faithful port. Koharu's `automatic_maximum` uses bubble width for horizontal text, bubble height for vertical text, and 24px for **nonbubble** text. Do not cite these local caps as Koharu parity or use them to explain away invalid measurement syntax.
* **Curvature classification is heuristic:**
  `computeMaskCurvature()` now uses `fillRatio >= 0.94` for its rectangular classification. This is a local threshold, not proof that a shape is a caption. The pipeline also treats contour presence as routing evidence. `CanvasFurniture` displays available contours regardless of mode; seeing blue dashes does not establish which strategy produced the current saved lines. See the current pipeline and Studio specs for rejected-layout and persistence limitations.
## 16. Hover Target Paint Order & Measured-Rect Button Placement

**Affected Files:** [`src/content/mediaTargets.ts`](../../src/content/mediaTargets.ts), [`src/content/overlayPlacement.ts`](../../src/content/overlayPlacement.ts), [`src/content/index.tsx`](../../src/content/index.tsx)  
**Related Devlog:** [`096_phase96_pixiv_reader_hover_topmost_and_measured_placement.md`](../dev-history/devlog/096_phase96_pixiv_reader_hover_topmost_and_measured_placement.md)

* **Never rank overlapping hover candidates by rendered area:**
  Layered manga readers render the visible page in a fixed overlay above the artwork page's own `<img>`. Aspect-ratio rounding made the covered image `375.83px` wide versus `375.73px` for the visible page, so an area ranking anchored the control to the hidden page and queued it for translation no matter which page the cursor was over. The fast path must take the first usable candidate from `elementsFromPoint` paint order (`selectTopmostTarget`); area ranking stays only in the descendant fallback search, where paint order is unavailable.
* **Never rely on CSS Anchor Positioning inside nested scrollers or fixed overlays:**
  `anchor()` offsets do not update when an intermediate scroll container scrolls, and inside a fixed viewer overlay `anchor(left)` resolved against the wrong coordinate space (`0px` computed while `getBoundingClientRect()` reported `604.6px`, Chromium 148). Place the control from measured rects through one shared `requestAnimationFrame` tracker (`observeAnchorRect`) and move it with a composited `translate3d`, so placement stays correct for inner scroll, host layout shifts, transform animations, and shadow DOM. Do not write `anchor-name` onto host images; keep overlay identity in a `WeakMap` (`getOverlayId`).

## 17. Community Pool Auth: Two Google OAuth Clients, One Gateway

**Affected Files:** [`worker/src/auth/tokeninfo.ts`](../../worker/src/auth/tokeninfo.ts), [`worker/src/auth/google.ts`](../../worker/src/auth/google.ts), [`worker/src/http/auth-guard.ts`](../../worker/src/http/auth-guard.ts), [`src/background/auth/GoogleOAuthStrategy.ts`](../../src/background/auth/GoogleOAuthStrategy.ts)
**Related Devlog:** [`097_phase97_worker_dual_oauth_client_audience_and_auth_rejection_logging.md`](../dev-history/devlog/097_phase97_worker_dual_oauth_client_audience_and_auth_rejection_logging.md)

* **The extension mints tokens from two different Google clients:**
  Interactive sign-in uses the Web Application client through `chrome.identity.launchWebAuthFlow`; the silent refresh inside `GoogleOAuthStrategy.getValidToken()` uses the Chrome Extension client declared in `manifest.json`'s `oauth2.client_id`. Google stamps the minting client into the token audience, so a gateway that verifies against a single client ID rejects every token produced by the other path.
* **The Invariant Fix (Audience Allowlist):**
  The Worker must accept both project clients. `getAcceptedClientIds(env)` builds the list from `GOOGLE_CLIENT_ID` (Web Application, primary) plus `GOOGLE_EXTENSION_CLIENT_ID` (Chrome Extension, refresh), and `normalizeAndMatchAudience()` / `verifyGoogleIdToken()` accept `string | readonly string[]` while still failing closed on malformed claims or an unlisted audience. Keep both bindings in sync with `GOOGLE_WEB_CLIENT_ID` and `manifest.json`; rotating either client without updating its Worker binding silently reintroduces a `401 invalid_token` after the first hour of a session.
* **Never diagnose an auth 401 from the client message alone:**
  The client response is deliberately generic (`Authentication failed: Invalid or expired token`), and the same shape covers expiry, revocation, and audience mismatch. `auth-guard.ts` logs `{"event":"auth_rejected", "requestId", "reason"}` server-side (error string only, never the token); use `npx wrangler tail --cwd worker` and read the `reason` field before changing client code.

## 18. Story Context Storage Boundaries: `chrome.storage.session` and the Offscreen Document

**Affected Files:** [`src/shared/constants.ts`](../../src/shared/constants.ts), [`src/background/index.ts`](../../src/background/index.ts), [`src/background/storyContextResolver.ts`](../../src/background/storyContextResolver.ts), [`src/background/storyContextSession.ts`](../../src/background/storyContextSession.ts), [`src/background/storyContextHandlers.ts`](../../src/background/storyContextHandlers.ts), [`src/offscreen/index.ts`](../../src/offscreen/index.ts), [`src/offscreen/services/StudioOcr.ts`](../../src/offscreen/services/StudioOcr.ts)
**Related Devlogs:** [`134_phase134_story_context_core.md`](../dev-history/devlog/134_phase134_story_context_core.md), [`138_phase138_story_context_live_sessions.md`](../dev-history/devlog/138_phase138_story_context_live_sessions.md)

* **`chrome.storage.session` is not available to every extension context:**
  Content scripts and the offscreen document cannot read session storage reliably (the offscreen document has no `chrome.storage` at all in this build). The background service worker therefore owns every `SESSION_STORAGE_KEYS.STORY_CONTEXT_SESSION` read and write; content scripts and popup route through messages, and the live chapter session handlers (`storyContextSessionHandlers.ts`, `storyContextHandlers.ts`) live in the background. When session storage is unavailable, `isStoryContextSessionAvailable()` logs one warning and responses report `supported: false` instead of throwing.
* **Offscreen never reads story context from popup state:**
  `TranslationManager.processTranslation()` takes story context as an explicit 6th argument, and `PipelineOrchestrator.runPipeline()` / `StudioOcr` forward the payload resolved by the background. Offscreen parses `payload.storyContext` once at the message boundary (`src/offscreen/index.ts`) and never substitutes global popup state for a setting the caller already passed. This keeps the page pipeline and Studio retranslate on the same explicit contract and prevents a stale popup snapshot from leaking context to an engine that did not opt in.
* **Resolution failures degrade, never fail the job:**
  `processImageTranslation` and `enrichStudioOcrMessage` wrap story-context resolution in `try/catch` and log a warning; a Dexie or storage failure forwards the job/OCR message without story context instead of failing the translation.

## 19. jsdom 31 Test Environment Compatibility (Vitest 4.1 Blob Bridge & Canvas Backend)

**Affected Files:** [`test.setup.ts`](../../test.setup.ts), [`src/content/mediaTargets.test.ts`](../../src/content/mediaTargets.test.ts), [`src/content/overlayPlacement.test.ts`](../../src/content/overlayPlacement.test.ts), [`src/offscreen/engines/inpaint/AotInpaintEngine.test.ts`](../../src/offscreen/engines/inpaint/AotInpaintEngine.test.ts)

* **Bridge jsdom 31 Blobs into Node's `URL.createObjectURL` in tests:**
  jsdom 31 stores Blob bytes in `_bytes` behind a private impl field, while Vitest 4.1's jsdom environment compat shim reads `blob[implSymbol]._buffer` and throws `Cannot read properties of undefined (reading '_buffer')` (vitest issue #11336). `test.setup.ts` resolves the impl through jsdom's `implForWrapper` (`_bytes ?? _buffer`) and passes a Node `Blob` to Node's `URL.createObjectURL`. Production code is unaffected because browsers implement `URL.createObjectURL` natively. Remove the shim once Vitest ships the jsdom 31 fix (vitest PR #11379 and its v4 backport #11384).
* **jsdom 31 canvas backend is `@napi-rs/canvas`, not node-canvas:**
  jsdom 31 bundles `@napi-rs/canvas` for `HTMLCanvasElement` (jsdom 29 used the optional `canvas` peer). Tests that build node-canvas (`canvas` package) fixtures must not pass them into jsdom canvas contexts: cross-implementation `drawImage` throws `Illegal invocation` on Linux and segfaults on macOS. `AotInpaintEngine.test.ts` mocks `engine.createCanvas` to return node-canvas canvases matching its fixtures.
* **Detached elements have no computed style:**
  jsdom 31 follows the CSSWG resolution and returns empty `getComputedStyle()` values for elements outside a document (matching Blink/WebKit). Tests for `discoverAddedMediaTargets`/`createStyleRevealedTarget` must attach fixtures to `document.body`; production callers only receive attached MutationObserver nodes.
* **CSSOM serializes zero lengths with units:**
  jsdom 31 serializes `translate3d(208px, 108px, 0)` as `translate3d(208px, 108px, 0px)`, matching browsers. `overlayPlacement.test.ts` asserts the browser-serialized string.

---

## 20. ppu-paddle-ocr `platform.web.js` jsdelivr wasmPaths Fallback

**Affected Files:** [`vite.config.ts`](../../vite.config.ts), [`scripts/check-bundle-remote-code.mjs`](../../scripts/check-bundle-remote-code.mjs), [`src/offscreen/engines/ocr/PaddleOcrEngine.ts`](../../src/offscreen/engines/ocr/PaddleOcrEngine.ts)  
**Related Devlog:** [`175_phase175_bundle_remote_code_gate.md`](../dev-history/devlog/175_phase175_bundle_remote_code_gate.md)

* **Never let ppu-paddle-ocr's jsdelivr fallback literal reach the bundle:**
  `ppu-paddle-ocr/web/platform.web.js` (6.12.0) calls `applyDefaultWasmPaths()` at module load; when `ort.env.wasm.wasmPaths` is unset it assigns `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/` from `defaultWasmPaths()`. `PaddleOcrEngine.init()` sets `ort.env.wasm.wasmPaths = chrome.runtime.getURL('/ort-wasm/')` before `await import('ppu-paddle-ocr/web')`, so the CDN is never fetched at runtime, but the literal string still lands in the emitted `assets/web-*.js` chunk and Chrome Web Store MV3 review rejects it as remotely-hosted code. The `kites:strip-paddle-ocr-cdn-wasm-fallback` Vite plugin (`vite.config.ts`, `transform` hook on that module id) rewrites the template literal to the extension-local `/ort-wasm/` path populated by `scripts/copy-wasm.mjs`, and throws if the upstream pattern disappears so a dependency bump cannot silently reintroduce the URL. Runtime behavior is unchanged: the fallback still points at the bundled wasm files when unset, and `PaddleOcrEngine`'s explicit `chrome.runtime.getURL('/ort-wasm/')` still wins when it imports `ppu-paddle-ocr/web`.
* **Enforce with the built-bundle gate:**
  `npm run bundle:check` (`scripts/check-bundle-remote-code.mjs`) scans the built `dist/` for jsdelivr/unpkg/cdnjs/esm.sh/skypack/jspm hosts, remote `.js`/`.mjs`/`.cjs`/`.wasm` URLs, and remote `importScripts()`/`import()` calls; `npm run package` runs it before zipping, CI runs it after `Build Extension`, and `.githooks/pre-push` runs it before push. Remote model/font/data URLs (`.onnx`, `.woff2`, `.json`) are allowed. `npm run bundle:test` self-tests the gate's failure modes.
