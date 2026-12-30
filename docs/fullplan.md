# Full Stack Spatial Image & Manga Translator (Personal Project Plan)

## Current implementation overlay — 2026-10-30

This document preserves the original plan, phase record and historical diagrams below. Statements about React-Konva/DOM, FastAPI/PostgreSQL, two YOLO modes, no hyphenation, intermediate text bitmaps, and “perfect” output describe earlier proposals/checkpoints, not current guarantees. This overlay takes precedence for cumulative `origin/main..main` through `c5cf3a0` (v1.3.0); it does not claim end-to-end pixel parity.

**Overlay update, 2026-11-15 (v1.4.1, `5f69526`).** 99 commits landed after `c5cf3a0`; the items below are additive, nothing above is retracted.
- Queue semantics changed: the background worker runs exactly one image pipeline at a time (WebGPU/JSEP reject recursive kernel invocation), and the popup's `concurrency` value (1–5, labelled _Max Capacity_) now bounds **queue capacity**, not parallelism. Batch scanning uses a fixed capacity of 100.
- Chapter export budgets are two separate constants: `CHAPTER_ZIP_BYTE_LIMIT = 256 MiB` for ZIP output and `SESSION_IMAGE_BYTE_LIMIT = 128 MiB` for the content-side session asset pool.
- Model downloads use four versioned Cache API stores (`kites-ocr-models-v2`, `kites-inpaint-models-v1`, `kites-bubble-models-v1`, `kites-color-models-v1`); there is no single `kites-model-cache`.
- Provider request parameters and the Gemini schema field are catalog-driven (ADR-013), and documentation is gated in CI (`npm run docs:check`, `npm run docs:api`).

- **Current rendering:** `src/studio/Studio.tsx` and Canvas 2D `TextRenderer`; no SVG final text renderer or React-Konva dependency is implied by the historical plan. Live pages receive a baked PNG; Dexie stores the clean background and editable text data separately.
- **Current typesetting:** `TypesetStrategyFactory` resolves Contour DP, backend Simple Rect (rectangle through shared DP), and Auto Balloon (`balloon`/`auto-balloon` aliases). `ellipse` is retired/normalized on restore. Studio offers Contour / Auto Balloon / Caption Box; its simple edit branch retains the user font size instead of backend font fitting. Hyphenation routes all trie-backed languages through the shared vendored hypher patterns (identical on the Contour and main routes), keeps legacy Liang dictionaries only for Indonesian/Malay/Romanian and arithmetic rules for Nepali/Azerbaijani/Uzbek, with marker-aware healing on Studio edits.
- **Current bubble modes:** `off`, `heuristic`, `neural`; the separate `neural-mask` mode is retired. Active geometry extracts closed contours, separates anisotropic mask scales, partitions connected chambers/flow cells, suppresses tiny absorbed fragments, checks collisions and preserves fixed geometry. Erasers still receive original text polygons, not expanded balloon geometry or OCR raw-mask canvases.
- **Current font policy:** bundled CC Wild Words, Anime Ace and Patrick Hand SC; searchable on-demand catalog/import library, Dexie v6 `fonts`, per-document registration and explicit selected-family loading for live measurement. Missing fonts can still fall back. Font ceilings are unified with the Studio slider maximum (`FONT_SIZE_SLIDER_MAX = 120`, PR #47) across balanced fit, vertical CJK, and the canvas drag handle.
- **Current persistence limitations:** stored lines/positioned placements preserve initial layout when eligible, but rejected detailed layouts can still fall back to raw acquisition contours/mode evidence during saving. Studio may reflow a contour that the bake did not use. `CanvasFurniture` shows stored contours regardless of mode, not solver proof. `originalContourPoints` and detected dimensions are transient, reseeded from current saved data; Reset to Bubble Frame restores dimensions/contour only, not position or rotation.
- **Other cumulative changes:** project-owned jobs are protected from retention cleanup; uploads carry project identity; Studio retranslation/colorization discards stale page results and undo resets on page changes. Parser/glossary safeguards and batch/PSD export hardening are implemented checkpoints, not reasons to erase earlier plans.
- **v1.3.0 window (post-`656d720`):** the Koharu contour core was ported for source parity and its shared-chamber acceptance restored (PRs #39, #40); contour fill sizing policy with a cut-count tax, exact selection geometry, slider-gesture undo, and manual fontSize pinning landed (PRs #42, #44, #45); detection input now downscales with explicit Lanczos3 (PR #43); edge-flush native-script and portrait-column text is exempt from the OcrManager margin-flush rule (PR #46); the same-column punctuation split floor was raised (`1a9ac47`); Studio preloads resolved preset font stacks before overlay repaint (`1f18e29`); and OCR registry model URL validation runs in CI (`021934e`).

Current source-oriented explanations and Mermaid flows: [pipeline](architecture/pipeline.md), [Studio and DB lifecycle](architecture/studio-and-typesetting.md), and [font resolution/measurement/draw](architecture/cotrans-default-renderer.md). The remaining phase list is historical; in particular Phase 6's dual-YOLO wording and Phase 15's dual-mode wording are superseded, not a request to restore removed routes.

---

## 1. Project Overview & Flow
A Chrome Extension-first web application that allows users to translate text within images (like manga panels, blueprints, or diagrams), overlaying translated text in real-time, and letting users edit the result on a dynamic, local-first canvas. The core philosophy is "Local-First Storage, Dual-Compute" where all user data is stored locally, and the user can choose to compute translations locally (free) or via a cloud server (premium).

**User Flow:**
1. **Onboarding / Installation:** User installs the extension. The extension is the "Main Brain".
2. **Model Setup (Local Mode):** On first run, the extension downloads the local translation models (~100MB) from a CDN (Hugging Face) and caches them.
3. **Capture / Scrape (Option A + Manual):** User clicks "Translate" on a detected `<img>` tag via a Content Script overlay. For protected sites (Canvas/DRM), the user can take an OS screenshot and manually upload it via the Dashboard.
4. **Compute (Dual-Mode):** The image is translated via the selected mode (Local Wasm/WebGPU or Premium Cloud API).
5. **Local DB Save:** The image, OCR boxes, and translated text are saved directly to the extension's local `IndexedDB` history (user's machine).
6. **Canvas Editing:** The user opens the extension Dashboard to edit the text boxes (change font, size, text content, position), and mark images as favorites.
7. **Export:** User exports the project as a flattened translated image or raw JSON/PSD coordinates.

## 2. Tech Stack
- **Frontend / Extension Page:** React.js (Vite) + Tailwind CSS, packaged inside a Manifest V3 Chrome Extension.
- **Backend (Cloud API Compute):** FastAPI (Python) or Express.js (RESTful API) strictly for cloud translation processing and Auth.
- **Local Database (Data & Images):** `IndexedDB` (using `Dexie.js` ORM) running inside the browser to store images as Blobs and translation history.
- **Cloud Database (Auth Only):** PostgreSQL (for managing premium user accounts/subscriptions).
- **Local AI Compute:** `WebLLM`, Google Translate, and `PaddleOCR` (ONNX Runtime Web) running in an Offscreen Document.
- **Image Editor/Canvas:** `react-konva` for handling the interactive canvas (moving text boxes, changing fonts).

## 3. Database System Design (Schema Draft)

### Local Database (IndexedDB / Dexie.js)
This schema lives entirely in the user's browser storage:
- **ProjectFolders:** `++id`, `title`, `timestamp`, `isFavorite` (Formerly Workspaces/Projects)
- **TranslationJobs:** `++id`, `folderId`, `rawImageBlob`, `translatedImageBlob`, `createdAt`, `updatedAt` (Formerly Images)
- **TextBlocks:** `++id`, `jobId`, `originalText`, `translatedText`, `posX`, `posY`, `width`, `height`, `fontSize`, `fontFamily`, `color`
- **Tags/Categories:** `++id`, `tagName`
- **ImageTags (Join):** `++id`, `jobId`, `tagId` 

*Crucial Architecture Constraint (Cascading Deletes):* Dexie.js is a NoSQL store and does not auto-delete children. To prevent massive local storage bloat, we must register a `db.folders.hook('deleting')` lifecycle event on initialization that manually force-deletes all orphaned TranslationJobs and TextBlocks whenever a folder is removed. 

### Cloud Database (PostgreSQL)
Only used for authentication and subscription management when the user opts for "Cloud Mode":
- **Users Table:** `id`, `email`, `password_hash`, `subscription_status`, `jwt_token_version`

## 4. Tackling Technical Unknowns (Deep Dive)

### A. How to run AI locally for Non-Tech Users (Zero Setup)
*The Problem:* We want users to translate locally without installing Python, Docker, or external keys.
*The Solution:* Kites uses WebLLM for users with capable WebGPU hardware. Google Translate is the default online option. The former Transformers.js / NLLB model path is archived and is not an active engine.

**Supported translation engines:**
1. **WebLLM (WebGPU):** Runs supported MLC models locally through WebGPU. Models are bundled in the static registry because they must match the installed WebLLM runtime.
2. **Google Translate:** Provides the online translation route and the default engine.

**The User Flow (Extension Dashboard & Setup):**
1. **Instant Access:** The default engine is Google Translate.
2. **Lazy-Loading:** Selecting a WebLLM model displays progress while its model weights download.
3. **VRAM/RAM Resident Singleton:** Once loaded, `TranslationManager` keeps the active engine in memory to avoid repeated WebGPU initialization.

#### VRAM/Memory Lifetime & Storage Matrix

| Model Category | Download Source | Disk Caching | Memory Residency | Runtime |
| :--- | :--- | :--- | :--- | :--- |
| **WebLLM** | MLC CDN (auto-resolved by ID) | WebLLM-managed browser cache | Kept in VRAM via `WebLLMEngine` | WebGPU only |
| **PaddleOCR** | Preset registry URLs | Cache API | Kept in RAM/VRAM via `PaddleOcrEngine` | WebGPU/WASM |
| **LaMa / AOT-GAN** | Preset registry URLs | Cache API | Kept in RAM/VRAM via `InpaintManager` | WebGPU/WASM |
| **Google Translate** | Google service | No local model cache | Stateless requests | Online API |

### B. The OCR & Detection Breakthrough (PaddleOCR ONNX)
*The Problem:* We need a robust tool that does TWO things: finds the exact X/Y coordinates of text (detection) AND reads it accurately (recognition) across multiple popular languages (not just Japanese manga), all while running locally in the browser without Python.
*The Breakthrough Solution (100% Browser Local):* We will use **PaddleOCR** compiled to **ONNX WebAssembly**. 
Instead of piecing together separate complex models, we will use a pre-packaged SDK like `client-ocr` or `ppu-paddle-ocr`. 
1.  **Multi-Language:** PaddleOCR supports over 80 languages out-of-the-box (English, Japanese, Korean, Chinese, etc.).
2.  **All-in-One:** It handles both finding the bounding boxes (DB model) and reading the text (CRNN model) in a single optimized pass.
3.  **Low Complexity:** By using an NPM wrapper around the ONNX models, we avoid writing custom WebGL/WebGPU tensor logic ourselves.
*Handling Rotated Text (Polygons):* PaddleOCR returns `dt_polys` (4-point polygons) rather than simple rectangles. Because manga text is often tilted, we will use a small geometry utility to calculate the rotation angle from the polygon and apply it to our HTML overlays via CSS `transform: rotate(Xdeg)`. This ensures text perfectly aligns with slanted speech bubbles.
*Result:* We get the exact relative positions AND highly accurate multi-language text, allowing us to perfectly overlay editable text boxes over the original image. It runs entirely in the user's browser, caching the model after the first download.

*Future Implementation (Manga-Specific OCR):* While PaddleOCR is excellent for general-purpose text, future updates will introduce an optional `MangaOcrEngine.ts`. This engine will use manga-finetuned DBNet and CTC ONNX models (e.g., from `Skepsun/manga-translator-ui-onnx`). Because these models share the same DBNet architecture, their raw probability heatmaps can be fed directly into our existing pure-JS `extractPolygons()` logic to yield identical 4-point polygons, perfectly satisfying our `IOcrEngine` interface without architectural rewrites.

### C. The Chrome Extension Architecture (Web Scraping & Capture)
*The Goal:* Provide frictionless translation with two distinct modes (Auto vs Manual) controlled via a setting, while gracefully handling DRM and long WebToon strips.

*1. Auto Translate Mode (The Queue System):*
When enabled, the extension automatically finds all normal `<img>` tags on the page and begins translating them without user interaction.
- **Concurrency Control:** To prevent crashing the browser on pages with many images, we implement a Promise-based concurrency queue. It processes a maximum of `N` images at a time (default `peak = 3`, adjustable in settings). As one image finishes, the next starts.
- **The Canvas Limitation:** Auto Mode *does not* run on protected `<canvas>` elements (like WebToons). Automatically firing `captureVisibleTab()` every time a user scrolls a pixel would rate-limit the browser and cause severe stuttering. For `<canvas>`, the extension gracefully degrades to Manual Mode.

*2. Extraction Methods (MVP vs Future):*
To keep the foundation clean (YAGNI), we will build the extraction UI in stages:
- **Method 1: Sticky Image Button (MVP FOCUS):** 
  - First option (Consistent Mode): A fast loop (via `MutationObserver`) scrapes normal `<img>` tags and injects a "Translate" button absolutely positioned at the top-left of the image. Clicking it sends the `srcUrl` to the Background Worker. This is the sole focus for Phase 1/2.   
  - Second option: we use the native Chrome Context Menu API (`chrome.contextMenus`). The user right-clicks any standard `<img>` and selects "Translate Image". The Background Worker natively receives the `srcUrl` and processes it.
  - Third option (Hover Mode): Instead of querying all images constantly, a global `mouseover` listener tracks the cursor. When hovering over an `<img>`, a single floating "Translate" button appears. Both Consistent and Hover modes place that button from measured `getBoundingClientRect()` values through one shared `requestAnimationFrame` tracker (`overlayPlacement.ts`), so it follows nested scroll containers, fixed viewer overlays, and host layout shifts without mutating the host page's Virtual DOM. (CSS Anchor Positioning was tried first and abandoned: `anchor()` offsets go stale inside intermediate scrollers and can resolve against the wrong coordinate space inside fixed overlays — see devlog 096.)
- **Advanced Extraction (Viewport Slicing for Canvas) - deferred:** Because WebToon `<canvas>` elements can be 20,000px tall, injecting a button at the top is useless. Instead, the user right-clicks anywhere on the canvas and selects "Translate Viewport". This triggers `chrome.tabs.captureVisibleTab()` to capture and translate *only* the slice of the canvas currently visible on their screen. The translated text overlay is locked to those exact absolute scroll coordinates.
- **Method 3: The Magic Lens Crop (Future):** A draggable, resizable dashed rectangle placed anywhere on the screen. Clicking "Translate" on the box captures that specific screen slice, translates it, and overlays the result directly inside the box (with an "X" to close). Future iteration: An auto-mode that seamlessly re-translates the box contents every 5 seconds.

*The Orchestrator Pattern (Fixing Memory Limits & DB Write Constraints):*
Content Scripts run on the host website and **cannot** write to the extension's local `IndexedDB`. Data flow must strictly be: Content Script -> Service Worker -> Offscreen Document -> DB. 
Crucially, the Background Service Worker acts *only* as a lightweight traffic cop. It handles the volatile lifecycle of the Offscreen Document (which Chrome kills when idle), queuing messages until the document boots. It fetches the image buffer and passes it directly to the **Offscreen Document**, which has full DOM access and high memory limits, to execute the heavy ONNX translation and save the results to the database. This guarantees Chrome will not kill the Service Worker.

```mermaid
sequenceDiagram
    participant CS as Content Script
    participant SW as Background Service Worker
    participant OD as Offscreen Document (DOM Context & IndexedDB)

    CS->>SW: chrome.runtime.sendMessage({ action: "TRANSLATE_IMAGE", data: imageData })
    Note over SW: Queues message & ensures<br/>Offscreen Document is active
    SW->>OD: chrome.runtime.sendMessage({ action: "EXECUTE_TRANSLATION", data: imageData })
    Note over OD: Performs heavy OCR, Inpainting & Translation<br/>Writes project/image results to IndexedDB
    OD->>SW: chrome.runtime.sendMessage({ action: "TRANSLATION_RESULT", results: boundingBoxes })
    SW->>CS: Relay translation results / Base64 image
```


*Model Syncing (Website vs Extension & The Communication Bottleneck):*
Due to browser security, `your-website.com` and `chrome-extension://...` cannot share the same `IndexedDB` file. To solve this without hitting the **Web-to-Extension Communication Bottleneck** (passing heavy Base64 image blobs via `postMessage` crashes memory and breaks on navigation): 
1. The website will pass only the **Image URL** or use **Transferable Objects (`ArrayBuffer`)** via `window.postMessage` to the extension. Transferable objects are zero-copy and do not duplicate memory.
2. The Extension handles the heavy processing in the Offscreen Document independently of the webpage's lifecycle, returning only lightweight JSON back to the website.

### D. Editable Export (Photoshop/PSD)
*The Solution:* To allow users to download their edits, we will export a `.json` "Project File" containing the base image URL and an array of text objects (X, Y, Text). We can also include a script using `ag-psd` to compile this into a `.psd` file for Photoshop users.

### E. The "Out of Bounds" Translation Problem (Auto-Scaling Font Size)
*The Problem:* As you noted by looking at the PP-OCRv6 JSON, the OCR only gives us the bounding box coordinates (`rec_boxes` / `dt_polys`) of the *original* Japanese text. English translations are usually much longer and will overflow the original box. The OCR does not tell us what font size to use for the new text.
*The Solution (The Dual-Architecture Typesetting Engine & 1:1 Cotrans Math Alignment):* 
Because our architecture serves two different contexts—Live Web Translation vs. the Interactive Dashboard—we must use a dual-render approach to solve the problem of CSS layout interference (z-index clipping, sticky headers):
1. **For the Live Web (Content Script):** We do **not** use HTML DOM Overlays because floating text nodes over the page will clip on top of sticky website navigation bars (e.g., Facebook, Twitter) and break CSS flexbox layouts. Instead, we use Canvas `context.measureText()` and `fillText()` inside the Offscreen Document to burn the English text directly into the inpainted image pixels. We then replace the website's original `<img>` `src` with the new Base64 image. This guarantees **0% chance of breaking host website layouts** while obeying all native scroll and z-index bounds.
2. **For the Canvas Dashboard (React-Konva/DOM):** When a user opens their Dashboard to manually edit an image, they do not want baked-in pixels. The Database saves both the *clean inpainted image* and the *raw JSON text blocks*. The Dashboard uses React-Konva or DOM overlays so the user can interactively click, resize, and rewrite the text boxes over the clean image.
3. **Centering, Rotation & 1:1 Cotrans Math Alignment:**
   - **No Word Hyphenation (`merge_seg_eng`):** Words are never sliced across lines with hyphens (e.g. `hat-ful`). English sentences are split into whole words using `segEng`.
   - **Dynamic Width Expansion:** Matching Cotrans `text_render_pillow_eng.py`, target width expands for Western text: `targetWidth = Math.max(width * 0.85, maxWordWidth * 1.15)`, allowing English sentences to render cleanly without being squished into 8px single-word vertical columns.
   - **Kruskal MST Region Splitting:** Speech bubble merging uses Cotrans 1:1 Kruskal Minimum Spanning Tree splitting (`splitTextRegion` with `gamma = 0.5`, `sigma = 2.0`, and `getCotransDistance` top/bottom alignment distance), preventing separate adjacent speech bubbles from over-merging into double bubbles.
   - **PaddleOCR Tensor Padding Unscaling:** `extractPolygons.ts` unscales probability maps using exact PaddleOCR `1 / resizeRatio`, cropping out 32px tensor padding to ensure text bounding boxes and overlays align 1:1 with source pixels.
   - **XianScan-Style Hybrid Typeset Engine (`typesetLayout.ts`):** Implements 6-stage morphological hyphenation (`findHyphenationPoints`) with stem protection (length >= 7), balanced diamond line envelope wrapping (`balancedWrapText`), 4-pass binary search font fitting with tall-narrow aspect ratio floor (`fitFontSizeWithLines`), logical paragraph detection, and box decollision (`decollideBoxes`).
   - **1:1 Cotrans Default Affine-Warp Renderer (`cotransDefaultRenderer.ts`):** Matches the reference Cotrans Touhou renderer: expands detection regions via `resizeRegionToFontSize` (using the 2023 grid shrink model), computes wrapped lines via `calcHorizontal`, renders lines onto an intermediate canvas (`putTextLines`), and affine-warps the text canvas directly onto the destination quad.
*Result:* The text will perfectly wrap and scale to fit inside speech bubbles. The live web remains 100% stable without DOM clipping bugs, and the Dashboard remains fully editable.

### F. Removing the Original Text Cleanly (Inpainting)

*The Problem:* Before we can overlay the translated English text, we must cleanly erase the original text from the image so it doesn't bleed through. We need a solution that works for any image (manga, photos, diagrams) and runs fast locally. We must also prevent erasing speech bubble outlines, panel borders, and background line drawings.

*The Solution (6-Tier Extensible Architecture & Stroke Masking):*
To solve this, we implement a **6-Tier Hybrid Inpainting Pipeline** wrapped in a Strategy Pattern (`IInpaintEngine`), which selects the active eraser mode based on settings.

> [!NOTE]
> **Architectural Note (Deliberate Exception to Cotrans Alignment):**
> Inpainting is the **explicit architectural exception** where Kites does NOT strictly follow Cotrans Python. While Cotrans hardcodes a single heavy Python inpainting model, Kites provides a flexible 6-Tier hybrid engine where **Tier 1 (Direct 4-Point Polygon Patching & Dominant Edge Color Fill)** is used by default for 0MB download footprint and instant microsecond execution. Users can optionally select Tier 2 (Telea Math) or Tiers 3–4 (AOT-GAN / LaMa ONNX) depending on their device capabilities, balancing speed vs visual hallucination quality.

> [!WARNING]
> **LOCKED DECISION — Polygon-Only Engine Contract (do not change without user approval):**
> Engines receive **only text polygons** and build their own masks from them. The DBNet probability-map canvas (`ocrResult.maskRawCanvas`) is deliberately **NOT forwarded** to engines. This exact design was tried and stripped twice: it existed in early v1, was cut because the neural blob-shaped fills looked worse than clean polygon fills, was accidentally re-revived during the v2 algorithm porting session (causing bubble-shaped gray fills), and was reverted again (`InpaintManager._maskRawCanvas` is an intentionally unused parameter — it is NOT a bug to fix). The reasons it keeps losing:
> 1. For **flat fills** (simple tier), the polygon envelope is strictly better — it covers anti-aliased glyph fringes and produces clean straight text-box-shaped edges.
> 2. Neural tiers (LaMa) synthesize their own dilated polygon masks tuned to the model's expectations.
> 3. The DBNet raw mask is a per-detection segmentation blob, not a text box — filling it paints neural shapes, not text regions.
> Tier responsibilities stay in their lanes: **simple = dumb and fast** (inside-polygon bright-pixel sampling, flat fill — it must never grow "smart" inpainting logic), **telea/aot/lama-manga = quality tiers** where all algorithmic work happens inside the engine. `maskRawCanvas` remains on `OcrResult` (a free DBNet byproduct) for diagnostics and visual tests only.

```mermaid
graph TD
    ImageBuffer[Raw Image Buffer] --> InpaintManager
    Polygons[Text Polygons] --> InpaintManager
    
    InpaintManager --> EngineRouter{Engine Selector}
    
    EngineRouter -- Tier 1: Simple Fill --> SimpleEngine["SimpleInpaintEngine: Inside-Polygon Dominant Color Fill"]
    EngineRouter -- Tier 2: Precise Fill --> PreciseEngine["StrokeFillInpaintEngine: Binarizer Stroke Mask + Paper Flood"]
    EngineRouter -- Tier 3: Telea Math --> TeleaEngine["TeleaInpaintEngine: Binarizer Stroke Mask + FMM Diffusion"]
    EngineRouter -- Tier 4: AOT-GAN --> AotEngine["AotInpaintEngine: Polygon Mask + Contextual ONNX Model"]
    EngineRouter -- Tier 5: LaMa AI --> LamaEngine["LamaInpaintEngine: Polygon Mask + Fourier CNN ONNX Model"]
    EngineRouter -- Tier 6: None --> NoneEngine["NoneInpaintEngine: Bypass Erase"]
    
    ImageBuffer --> SimpleEngine
    Polygons -.-> SimpleEngine
    Polygons -.-> PreciseEngine
    Polygons -.-> TeleaEngine
    Polygons -.-> AotEngine
    Polygons -.-> LamaEngine
    
    ImageBuffer --> PreciseEngine
    ImageBuffer --> TeleaEngine
    ImageBuffer --> AotEngine
    ImageBuffer --> LamaEngine
    ImageBuffer --> NoneEngine
    
    SimpleEngine --> CleanBuffer[Clean Text-Free Image]
    PreciseEngine --> CleanBuffer
    TeleaEngine --> CleanBuffer
    AotEngine --> CleanBuffer
    LamaEngine --> CleanBuffer
    NoneEngine --> CleanBuffer
```

#### The Binarizer (Handling the Border-Erase Problem)
Instead of masking the entire blocky bounding box, we extract a **pixel-perfect mask of the exact text strokes**:
* **Grayscale + Otsu's Adaptive Thresholding:** Runs on each cropped text box canvas to separate high-contrast text strokes from the bubble background ($Y = 0.299R + 0.587G + 0.114B$).
* **Dynamic Cotrans Dilation:** Scaled to 12% of estimated font size (clamped between 2px and 5px) to swallow artist white boundary halos (*fuchidori*) and anti-aliasing without merging adjacent vertical text lines.
* **Production Integration:** Both **Precise Fill** (`StrokeFillInpaintEngine`) and **Telea Diffusion** (`TeleaInpaintEngine`) utilize the `Binarizer` stroke mask to replace/diffuse text strokes while completely preserving surrounding comic drawings, speech bubble paper, and screentones.
* **Contract note (locked):** Each engine receives only text polygons and synthesizes its own mask internally (or delegates to `Binarizer`). The DBNet raw probability map (`maskRawCanvas`) is deliberately NOT forwarded to inpaint engines—see the LOCKED DECISION note above.

#### The 6 Inpainting Tiers (`INPAINT_TIER_CATALOG`):
1. **Tier 1: Simple Inpaint (`simple` - Dominant Color Fill):** Samples bright pixels (luminance >= 180, first-pixel fallback) strictly inside the OCR polygon — the bubble paper between glyph strokes — and fills the polygon with the sampled median color. Runs in microseconds (`0MB`). Deliberately kept at v1 logic: quality work belongs to higher tiers.
2. **Tier 2: Precise Fill (`stroke-fill` - Smart Text Eraser):** Extracts text glyph strokes via `Binarizer` Otsu thresholding with dynamic dilation, filling strictly the character strokes with sampled background paper color. Leaves speech bubble borders, line art, and screentones intact (`0MB`).
3. **Tier 3: Telea Math Inpaint (`telea` - FMM Diffusion):** Applies Alexandru Telea's Fast Marching Method FMM algorithm on the `Binarizer` stroke mask, propagating surrounding background colors inward to erase characters. Includes Taylor series gradient stabilization to prevent numerical overflow (`0MB`).
4. **Tier 4: AOT-GAN Inpaint (`aotgan` - Quantized ONNX):** Runs a lightweight generative adversarial network inpainting model. Learns manga textures and screentones to reconstruct backgrounds behind erased text. Fast (`~60MB`), runs via WebGPU when available.
5. **Tier 5: LaMa Inpaint (`lama-manga` - Fourier CNN ONNX):** Runs the Large Mask Inpainting model using Fast Fourier Convolutions to hallucinate large or complex textures globally. Highly robust, larger download (`~50MB`).
6. **Tier 6: None (`none`):** Bypasses inpainting entirely. Returns the original image. The OCR and translation pipeline will still overlay translated text on top of the original text.

#### Custom Inpainting Model Registry & URL Management
Because adding a completely new inpainting model architecture requires specific custom pre-processing and post-processing code (e.g. AOT-GAN's input tensor shape differs from LaMa's), we do not need a remote dynamic registry for inpainting. Instead, we manage custom model options via an internal local TypeScript registry file (`inpaintRegistry.ts`). This local registry maps model configurations to their remote download links (hosted on Hugging Face).
* **CI/CD Link Validation:** To ensure download URLs do not become broken or stale, we include a GitHub Action pipeline. Whenever the local registry file is modified, the action runs a validation script that fires HEAD requests to all configured Hugging Face URLs to ensure they return a valid HTTP `200 OK` response.

### G. Two-Part Frontend UX (Tampermonkey Style)
*The Problem:* How do we provide quick access to settings while also giving the user a robust, full-screen canvas editor?
*The Solution (Local-First Design):* We structure the frontend into two distinct React interfaces, mirroring extensions like Tampermonkey:
1. **The Popup Window (Quick Actions):** A small window that opens when clicking the extension icon. It handles quick operational toggles (`Auto-Translate` vs `Manual Selection Method (Hover/Persistent)`), Translation Engine selection (Local/API/Custom), and Max Concurrent Translations.
2. **The Standalone Dashboard (Full UI):** A full-screen React app hosted on an extension tab (`chrome-extension://.../index.html`). This is the "Main Brain" UI where the user accesses the interactive Canvas Editor, Recent History, Favorites, and can manually upload screenshots taken with their OS snipping tool for protected sites. All images and history are saved into the extension's local `IndexedDB`.
3. **Swappable Engine Router & Waterfall Execution:** We implement a compute Strategy Pattern. When the user initiates a translation, the Background Worker routes the task to the Offscreen Document. The Offscreen Document's `TranslationManager` reads the active engine selection and fallback waterfall chain (`[activeEngineId, ...fallbackChain]`) directly from `chrome.storage.local`. It then executes the fallback loop entirely inside the Offscreen Document, trying each engine in order. If one fails, it unloads it and dynamically spins up the next engine. This eliminates message-passing roundtrips to the UI and guarantees translation persistence even if the user closes the popup.
*Result:* This provides the absolute best UX. The user gets a completely private, full-featured app via the extension, with quick access via the popup and deep editing via the dashboard tab.

## 5. Implementation Phases
- **Phase 1 (Extension Core):** Basic Extension Setup (Manifest V3, Content Script, Popup) & Dexie.js Local DB integration for storing images/projects locally. [Completed]
- **Phase 2 (Canvas Editor & Studio Dashboard):** Dexie-backed Studio Dashboard (`src/App.tsx`) with left history sidebar, full pan/zoom interactive viewport, original/cleaned/final view modes, live inline text editing, local disk import, and baked PNG export. [Completed]
- **Phase 3 (Local AI Engine):** Offscreen document running PaddleOCR ONNX (V6 detection & recognition), WebGPU/WASM acceleration, and local inpainting engines (Simple Fill, Telea Math, AOT-GAN, LaMa Manga). [Completed]
- **Phase 4 (Cloud & Translation Providers):** Custom OpenAI-compatible / Gemini / DeepSeek / Claude translation endpoints, plus a zero-cost Cloudflare Worker translation backend (`worker/`) featuring Google OAuth ID token verification (RS256 with cached JWKS), Durable Object SQLite single-write rate limiting (100 translations/24hr window), adaptive latency circuit breakers, and multi-provider waterfall routing. [Completed]
- **Phase 5 (Algorithmic Typesetting & Merge Improvements):** 
  - *V2 Algorithmic Pipeline*: Upgraded `OcrManager` with Cotrans-aligned majority direction voting (`majorityDirection`), orphan punctuation recovery, Furigana Kana filtering, duplicate vertical column deduping, and Kruskal MST region splitting.
  - *Hybrid Typesetting*: Implementation of 1:1 Cotrans DEFAULT affine-warp renderer (`cotransDefaultRenderer.ts`) and XianScan-style hybrid typeset layout engine (`typesetLayout.ts`) with morphological hyphenation, balanced diamond line envelope wrapping, 4-pass binary search fitting, and speech bubble decollision (`decollideBoxes`). [Completed]
  - *Inpainting Contract (Locked)*: Engines receive polygons only and synthesize their own masks; DBNet raw-mask forwarding is a rejected design (tried and stripped twice — see the LOCKED DECISION warning in section F). Simple tier pinned to v1 logic; quality tiers own all algorithmic erasure work. [Completed]
- **Phase 6 (Speech Bubble AI & Multi-Modal Detection):** Speech bubble detection with dual AI tiers (YOLO Box & YOLO Smart Mask) with morphological tail severing, subchamber partitioning, and conservative heuristics. [Completed]
- **Phase 7 (Distraction-Free Chapter Reader, Batch Queueing, and Studio V2):** Distraction-free full-screen chapter reader modal (`ChapterReaderModal.tsx`) with vertical continuous webtoon scroll, single/double page spreads, chapter ZIP export (`chapterZip.ts`), batch queueing scanner panel, and direct inline dialogue editing on Studio Canvas. [Completed]
- **Phase 8 (Showcase Landing & Codebase Quality Hardening):** hardware-accelerated CSS `clip-path` comparison slider with dual-image asynchronous preloading, authentic rose palette `#ff2a6d`, Chrome Web Store promotional slides, and comprehensive codebase hardening (studio hotkey stale closure elimination, localized inpaint mask polygon extraction, decoupled background job completion). [Completed]
- **Phase 9 (Real Telea Fast Marching Inpainting & Centralized Catalog):** Implementation of pure TypeScript Alexandru Telea Fast Marching Method (FMM) inpainting engine with Otsu Binarizer stroke-mask wiring, Taylor series gradient stabilization, Cotrans dynamic dilation, and consolidation of all inpaint engines into a canonical single-source-of-truth catalog (`src/shared/inpaintTiers.ts`). [Completed]
- **Phase 10 (Dual-Source Batch Selection & Studio Retranslate):** Dual-source batch selection panel in Stack, smart skip-translate, selective chapter reader launching, and Studio dialog retranslate with transactional undo history. [Completed]
- **Phase 11 (Font Weight Parity, Metadata Persistence & Studio Inspector):** Dynamic on-page font-weight parity across presets, typography and pipeline metadata persistence in Dexie text blocks, and full Info Inspector panel in Studio. [Completed]
- **Phase 12 (Advanced Lettering Rotation, Canvas Untaint & Peek Shortcuts):** OCR detected orientation angle persistence, interactive rotation slider with curved handle icon & snapping, transformed bounding box furniture, same-origin Blob/Data-URL canvas untaint guards for export, and `F` key peek shortcut. [Completed]
- **Phase 13 (Studio Partial Word Selection & Usability):** Partial word selection styling and inline styled runs, resize handle collision prevention, and toolbar grid scaling to 7 columns with square aspect ratio. [Completed]
- **Phase 14 (Reader & Studio Runtime Improvements, Gesture State Machine & Lifecycle Feedback):** Pointer gesture state machine with 3px drag deadzone, RAF-throttled typesetting reflow, decoupled double-click editing on pointerup, handle hit radius clamped to 28% of box minimum dimension, multi-stage cold-start AI initialization feedback with 150ms debounce, explicit WebGPU tensor cleanup (`.dispose()`), chapter scope URL helper (`getChapterScopeId`, wired for live chapter story-context keying in Phase 138), and 128 MiB session image budget. [Completed]
- **Phase 15 (Typesetting & Text Post-Processing Improvements, Kinsoku Shori & Dual Engine):** Comprehensive typography post-processing, Kinsoku Shori Japanese line-breaking rules and token attachment, Korean Hangul script regex classification fix, Katakana middle dot (`・`) preservation, multi-punctuation compaction (`compactSpecialSymbols`), strict 7-letter hyphenation invariant (`stem.length < 7`), in-memory `MeasureCache` layout memoization (60-75% fewer `ctx.measureText` calls), comic lettering crossbar "I" convention, canvas stroke-then-fill layering, and Studio dual typesetting mode toggle (`Auto Balloon` vs `Simple Wrap`) with global/local scope resolution. [Completed]
- **Phase 16 (Future Improvements):** 
  - *OCR Migration*: Migrate from PaddleOCR DBNet to `ComicTextDetector` (YOLOv5 ONNX ~90MB) on WebGPU to generate non-spiky, tight bounding boxes and allow direct 1:1 typesetting without heuristic expansion.
- **Phase 134 (Story Context v1 Core — Studio Project Context, Custom API Opt-In, Context Window):** Shared story-context model (`src/shared/storyContext.ts`, `src/shared/promptData.ts`), canonical translation-engine capability catalog (`src/shared/translationEngines.ts`), per-API `storyContextEnabled` / `contextWindow` / `storyContextTokenBudget` config, `STORY_CONTEXT_JSON` prompt block with budget/drop order in `BaseLlmTranslationEngine` and `CustomApiEngine`, `TranslationManager` engine gating, Studio project "Story so far" note (`ProjectFolder.storyContext`, `ProjectDetailsPane`) and previous-pages resolver (`src/background/storyContextResolver.ts`), `PROCESS_JOB`/`STUDIO_OCR` payload enrichment, and popup opt-in UI. Live chapter sessions, reader-mode editing, select-to-add and promote-to-project shipped in Phase 138. [Completed]
- **Phase 137 (Story Context Span Control & Per-Project Directive):** Per-project `storyContextDirective` (1000-char cap, untrusted `STORY_CONTEXT_JSON.directive`, `min(512, floor(budget/8))` token cap, drop order previous-pages → summary → directive → manual-note), per-project context span (`storyContextMaxPages` 1..30, `storyContextLinesPerPage` 1..8, hard caps 30/8/200 and newest-first rule unchanged), shared `src/shared/projectStoryContext.ts` resolver helpers reused by background and Studio, and `ProjectDetailsPane` directive/span controls with resolved token estimate. [Completed]
- **Phase 138 (Story Context v1 PR 2 — Live Chapter Sessions, Reader Editor, Select-to-Add, Promote-to-Project):** Background-owned `chrome.storage.session` chapter sessions keyed by `buildStoryContextKey` (`storyContextSession.ts`, `storyContextScope.ts`), queue-time `chapterScopeKey`/`chapterPageIndex` capture on `TranslationJob`, chapter previous-pages window (`storyContextChapterWindow.ts`), live resolver merging chapter note/window with an explicitly linked Studio project's note/directive/span (`storyContextLiveResolver.ts`), background handlers for `GET_STORY_CONTEXT` / `SET_STORY_CONTEXT` / `CLEAR_STORY_CONTEXT_SESSION` / `GET_STORY_CONTEXT_PROJECTS` / `SET_CHAPTER_PROJECT` / `CREATE_PROJECT_FROM_CHAPTER` / `STORY_CONTEXT_CHAPTER_ACTIVE`, context-menu select-to-add, promote-to-project (`storyContextPromote.ts`), chapter-like detection (`chapterDetection.ts`), reader Context editor (`ChapterReaderContextPanel.tsx`), and popup Home `StoryContextPanel`. [Completed]
- **Phase 143 (Story Context Redesign, Global Feature Toggle & Narrative-Only Payload):** Global `PopupState.storyContextFeatureEnabled` toggle (default off) gating popup panel/editor, reader Context editor, Studio section, background handlers, context-menu item, queue-time chapter capture, and both resolvers; Story context moved off the popup Home tab into Settings → Advanced → Integrations next to Name Dictionary and Custom Prompt with one-line scope labels ("Applies to all images" vs "This chapter / this Studio project only"); compact `StoryContextSection` (header/help tooltip/close, scope line, toggle) and `StoryContextPanel` (3-row note editor, combined meta row, compact project section); per-project tone/style directive removed from the panel, payload, prompt rules, budget/drop order (`previous-pages → summary → manual-note`), Studio store/UI, and resolvers (legacy `directive` fields ignored); per-API story-context controls and badges hidden while the toggle is off (saved fields preserved on save); en/vi/zh-CN catalog updates; docs and devlog 143. [Completed]
- **Phase 144 (Story Context Responsive Engine Status):** `StoryContextPanel` always shows an engine status line derived from live popup state (`resolveStoryContextEngineStatus`): "Story context is sent to `<provider>/<model>`" for an opted-in Custom API, an API-off warning with **Edit API** opening that API's form, and a Custom-API-only warning naming the active engine with **Switch to `<api>`** (first opted-in API) or **Manage Custom APIs**; `StoryContextSection`/`SettingsView` wire `onManageApis` to `ApiManagerPanel`; en/vi/zh-CN catalogs updated (engineHint interpolation, action labels, Cloud Shared Pool name); tests, renders, docs, and devlog 144. [Completed]
- **Phase 145 (UI Languages: Japanese, Korean, Spanish, Brazilian Portuguese, Indonesian):** `UI_LANGUAGES` extended with `ja`, `ko`, `es`, `pt-BR` and `id` (dropdown order keeps `en`, `vi`, `zh-CN` then appends the new endonyms); `normalizeUiLanguage` maps `ja*`→`ja`, `ko*`→`ko`, `es*`→`es`, `pt*`→`pt-BR` (translation code `pt` stays separate), `id*`/legacy `in*`→`id`; full 1323-key catalogs `src/locales/{ja,ko,es,pt-BR,id}.json` registered in `RESOURCES`; `_locales/{ja,ko,es,pt_BR,id}/messages.json` manifest parity; tests across catalog parity, normalization, popup state, Settings dropdown and rendered surfaces; docs, renders, and devlog 145. [Completed]
- **Phase 146 (Custom API Max Input and Max Output Tokens):** Optional `CustomApiConfig.maxInputTokens` (clamped 512..131072) and `maxOutputTokens` (clamped 64..65536); shared `resolveCustomApiTokenBudgets` derives the historical 8192/4000/4096 defaults, explicit-window budgets, and explicit overrides while clamping `input + output + CHATML_FRAMING_TOKENS <= window`; `CustomApiEngine` applies the resolved budgets and caps `max_tokens` at explicit `maxOutputTokens` while keeping the `maxAvailableOutput` guard; `AddApiForm` Advanced options always show both number inputs with effective-default placeholders, range validation, and draft persistence; all shipped catalogs, tests, docs, and devlog 146. [Completed]
- **Phase 147 (UI Copy Redundancy Cleanup — One Label per Meaning):** removed duplicate labels in popup Settings (Language row label, Manual Selection Method, Sound Effects, Shortcuts section title), shortened `Free · no quota` to `no quota`, `Auto-delete History` to `Auto-delete`, `Max Queue Capacity` to `Max Capacity` (slider named by its visible label; `maxCapacityAria` removed), `Enable Story context` to `Enable` (with `featureToggleAria` for the switch), Studio export `Combined (Both)` to `Combined`, and Page Info `Bold (Enabled)` / `Regular (Unbold)` / `Off (No Inpaint)` to `Bold` / `Regular` / `Off`; controls keep accessible names from their section headings (`aria-label`, `role="group"`, `aria-pressed`); all 8 catalogs (en/vi/zh-CN/ja/ko/es/pt-BR/id) updated (1324 leaf keys, five unused keys removed, `popup.storyContext.featureToggleAria` added); tests, renders, docs, and devlog 147. [Completed]
- **Phase 148 (PaddleOCR Model URL Hardening):** `ocrRegistry.ts` pins all 30 OCR asset URLs to commit `60c7c79a407c434c4dee94221703fd3278471f57` of `PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models` instead of the moving `main` branch and maps them to the pinned Hugging Face mirror snapshot `b703cc4d45acb2fd6efa0f1de1abc2c6d2938730`; `OnnxModelCache.downloadOnnxAsset` accepts fallback URLs tried after the primary's retries, caches bytes under the primary URL key, and keeps progress monotonic; `OcrCacheManager` bumps to `kites-ocr-models-v2` and passes the mirror fallback on download and no-cache fetch paths; `ocrTiers.ts` size estimates match actual download sizes (v6-small `~31 MB`, v6-medium `~139 MB`, v6-tiny `~6.3 MB`, v5-mobile `~21 MB`, v5-server `~172 MB`, v5-en-mobile `~13 MB`, v4-mobile `~16 MB`, v4-server `~204 MB`, v3-mobile `~15 MB`, v3-japanese-mobile `~15 MB`); `docs/architecture/models-and-runtimes.md` lists all 10 registry tiers with corrected v3 detection files and drops the nonexistent `v3-multilingual` row; `scripts/validate-model-urls.mjs` parses `OCR_MODEL_COMMIT`; tests, docs, fresh translation-gate receipt, and devlog 148. [Completed]
- **Phase 150 (Studio Text Layer Identity Across Save/Reload):** `TextBlock.textObjectId` persists the runtime `TextObject.id` (`textObjectToTextBlock`, shared by Studio save and retranslate); `restoreTextObject` and `textBlockObjectId` prefer it and fall back to the legacy row id, so layer tree text `refId`s survive `savePageRecords` row replacement and retranslate `ocr-...` ids; tests cover save→reload→reconcile for numeric, non-numeric and retranslate ids; docs and devlog 150. [Completed]
- **Phase 151 (Studio OCR Erase Mask Raw Polygon Artwork Filtering):** `StudioOcr.ts` uses `OcrManager`'s `rawPolygons` as-is when `useRawPolygons` is set (preserved artwork lines are already excluded by `OcrManager`) and applies merged-region `artworkIndices` only in the region-polygon fallback, so a preserved artwork region before dialogue no longer drops the dialogue polygon from the erase mask; `StudioOcr.test.ts` mocks match the real `OcrManager` contract and add a preserved-artwork-before-dialogue regression test; devlog 151. [Completed]
- **Phase 152 (Audit Small Fixes — KITE-114/KITE-115):** `BatchScanPanel` reports a failed `SCAN_CHAPTER_PAGES` scan with the localized `popup.batch.status.scanFailed` message (added to all 8 catalogs, 1331 leaf keys) instead of only the empty state; `AddApiForm` always exposes the `contextWindow` input, validates it, and saves it regardless of the Story context feature toggle while `storyContextEnabled`/`storyContextTokenBudget` stay gated and preserved when off; `fontLibrary.deleteFont` removes the registered `FontFace` from `document.fonts` via a per-document `Map<string, FontFace>`; `storyContextScope.registerChapterLikeTabCleanup` registers `chrome.tabs.onRemoved` in the background entry point to clear `chapterLikeByTab`; tests, docs, and devlog 152. [Completed]
- **Phase 153 (Offscreen Engine Cache & WASM OCR Tensor Fixes):** `TranslationManager` keys the resident engine by engine id plus a `JSON.stringify(customApi)` config fingerprint so editing the active Custom API reinitializes `CustomApiEngine` with the new base URL/model/key on the next translation; `PaddleOcrEngine.recognizeCropsFromCanvas` runs crops sequentially on both WebGPU and WASM paths so the scoped recognizer's single `activeOutputTensor` is never shared across concurrent crops; tests, docs, fresh translation-gate receipt, and devlog 153. [Completed]
- **Phase 154 (WebLLM Serial-Stage Guard):** `PipelineStages.resolvePipelineStages` resolves the translation engine kind through `resolveTranslationEngineKind` plus the bundled `models-registry.json` entry instead of comparing `config.translationEngineId` to the literal `'webllm'`, so real WebLLM model ids (`...-MLC`, `...-MLC-1k`) run translation before colorization and inpainting while network engines and Custom APIs (including ids ending in `-MLC`) keep overlapping translation with local vision work; `PipelineOrchestrator.test.ts` uses real registry ids and new `PipelineStages.test.ts` pins both scheduling branches; tests, docs, fresh translation-gate receipt, and devlog 154. [Completed]
- **Phase 155 (Headless Matrix and Diagnostic Browser Scripts):** `scripts/e2e/check.mjs` rule 6 now discovers every browser-launching script under `scripts/` (registered tests and `e2e:not-a-test` diagnostics) and `src/test/` by browser-library import and rejects hardcoded `headless: false`; `webllm-matrix.mjs`, `llm-language-stress.mjs`, `webllm-local-run.mjs`, `ocr-resolution-matrix.mjs`, `chromeBubbleProbe.mjs` and `src/test/pipelineVisualTestWebLlm.ts` use `HEADLESS` (`KITES_E2E_HEADED=1` opts into a visible window) while keeping Playwright's explicit full-Chrome `executablePath` and Puppeteer 26 new headless; docs, verification, and devlog 155. [Completed]
- **Phase 156 (Provider-Health Safety Refusal Classification & Non-Finite Pool Budget Guard):** `worker/src/http/provider-health.ts` checks `result.isTerminalRefusal` before the generic `!result.success` branch, so adapter safety refusals (`success: false, statusCode: 400, isTerminalRefusal: true`) report `invalid_output` with `detail: safety_refusal`, count under `unusable` instead of `configIssue`, and are not retried; `src/shared/translation/poolContract.ts` treats `undefined` and non-finite `answerTokens` as `MAX_POOL_ANSWER_TOKENS`; `docs/development/ci-cd.md` §4.1 documents the refusal outcome and gate semantics; tests, fresh translation-gate receipt, and devlog 156. [Completed]
- **Phase 157 (Project Order Invariants, #148 Test Guards & Doc Drift Cleanup):** `addJobsToProject` treats an empty `customOrder` as absent (base order from existing member ids with undefined ids filtered) and appends only job ids not already in that order, so a project with linked members and an empty `customOrder` keeps its members and the `removeJobsFromProject` cover fallback; `projectStore.test.ts` covers the empty-order and duplicate-add regressions; restored `manifest.test.ts` permission/side-panel/popup assertions, `constants.test.ts` `STORAGE_KEYS` value snapshot, and `displayTerminology.test.ts` "Off" labels and no "(default)" OCR names; dropped stale `extractRawMaskCanvas` from `docs/fullplan.md`, pruned 5 stale `docs/docstring-shape-baseline.json` symbols (4 removed symbols plus the now-documented `runTranslationPipeline`), removed `rectDistance` from `THIRD_PARTY_NOTICES.md`, corrected `comic-dialogue.ttf` → `comic-dialogue.woff` in `docs/architecture/font-library.md`, and synced the `docs/doc_guide.md` comment-shape backlog counts (117 symbols / 118 occurrences, baseline recorded 2026-12-29); tests, docs, and devlog 157. [Completed]
- **Phase 158 (Studio Panel Collapse Hysteresis):** `panelLayout.ts` adds `STUDIO_PANEL_COLLAPSE_OVERSHOOT_RATIO` (0.35 of `minWidth`) and `collapseOvershootDistance(side)` (84px left / 70px right); `StudioPanelResizeHandle` pins a dragged panel at `minWidth` while the pointer is below it and collapses (restoring the pre-drag width) only once `minWidth - rawWidth >= collapseOvershootDistance(side)`, for both left and right panels, while releasing the pointer while pinned keeps the minimum width and keyboard arrow keys still clamp at the bounds; tests, docs, and devlog 158. [Completed]
- **Phase 159 (Worker Free-Tier Quota Row-Write Safety & Internal Error Logging — KITE-131 F1/F2/F3/F5/F10/F11):** `initQuotaDatabase` creates `user_quotas` and `global_daily_counts` as `WITHOUT ROWID` tables and rebuilds legacy rowid tables via copy/drop/rename inside `transactionSync`, so the primary-key autoindex is no longer billed as an extra row written (all-success at the 99,000 admission cap is 99,387 rows, leaving 613 rows of headroom under the 100,000/day free allowance); `setCachedRecord` guards eviction with `!userQuotaCache.has(userHash)`; `commitSuccess` synthesizes an evicted first-time user record from the token and pending attempts, clamps an expired window's `resetsAt` to `now + USER_WINDOW_DURATION_MS` without charging the new window, and calls `persistUserQuota` directly instead of wrapping the single upsert in `transactionSync`; handler and router catches log `{ event: 'internal_error', requestId, code, error }` before the generic 500; tests, docs, and devlog 159. [Completed]
- **Phase 160 (Worker Adapter Timeout, Capacity Refund, Refusal Message, Probe Budget & Taxonomy Fixes — KITE-131 F4/F6/F7/F8/F9):** `responseBody.ts` throws typed `UpstreamBodyTooLargeError` and both HTTP adapters return 408 on body-read abort vs 502 on the size guard; `CircuitBreakerService.refundAttempt` returns fixed-window RPS/RPM/RPD slots on Workers AI capacity rejects and thrown dispatches; terminal safety refusals return fixed `Generation refused by safety policy` without provider text; `provider-health.ts` probes each route with `outputBudgetForRoute(undefined, route.thinking)` (1024 plain / 2048 thinking); `errorTaxonomy.ts` matches `per-day`/`per-min`/`per-second` and extracts a bounded `retry in Xs` hint; tests, docs, and devlog 160. [Completed]
- **Phase 161 (Worker SQLite Cursor Drain Hotfix — KITE-138):** `worker/src/durable/quotaStore.ts` materializes every `sql.exec(...)` cursor with `.toArray()` (`tableUsesWithoutRowid`, both `PRAGMA table_info` checks, `loadDailyAttempts`, `queryUserRecord`) so workerd releases the SQLite statement before the next statement runs, fixing the 1.6.0 `SQLITE_LOCKED` DO constructor 500 during the `WITHOUT ROWID` migration; `worker/test/helpers/workerdSqlStore.ts` models workerd cursor locking (next `exec` throws `SQLITE_LOCKED` while a cursor is unconsumed) and `worker/test/quota.test.ts` covers legacy rowid migration with and without `attempt_count` plus both read cursors; docs and devlog 161. [Completed]
- **Phase 162 (Production Deploy Smoke Token, Script & Workflow — KITE-141):** `worker/src/security/deploy-smoke.ts` adds a production-only bearer verifier (`DEPLOY_SMOKE_TOKEN`, active only when `ENVIRONMENT` is unset or `production`, SHA-256 constant-time compare, rolling 5/hour limiter) called before Google verification in `auth-guard.ts`; `QuotaPolicy` and `DEPLOY_SMOKE_QUOTA_POLICY` give the smoke identity its own 5-success/5-attempt hourly bucket with `attemptFlushEvery: 1` while Google users keep the 100/250/24h default; `provider-health.ts` shares `constantTimeTokenMatches`; `scripts/ops/worker-deploy-smoke.mjs` (`npm run worker:smoke:prod`) checks `/health`, `/v1/quota`, one keyed-JSON `/v1/chat/completions` matching `CloudflareTranslateEngine`'s request shape, and optional `/internal/provider-health`; `.github/workflows/worker-deploy-smoke.yml` runs on dispatch and every 6 hours; tests, docs, and devlog 162. [Completed]
- **Phase 163 (Staging-Only E2E Machine Credential, Staging Gate & Worker Smoke Workflow — KITE-140):** `wrangler.jsonc` sets `vars.ENVIRONMENT` (`production` top-level, `staging` under `env.staging`); `worker/src/auth/e2e.ts` adds `E2eBearerVerifier` (`provider: 'e2e'`, `sub: 'e2e-smoke'`, SHA-256 constant-time compare) registered through `AuthManager.registerWhen(isE2eAuthEnabled, ...)` only for staging with a non-empty `E2E_BEARER_TOKEN`; the router gates `/health`, `/internal/provider-health` and unknown paths in staging while production keeps `/health` public and rejects the e2e token with 401; `scripts/ops/worker-smoke.mjs` sends the extension's real HTTP request shape and asserts the public response contract; `.github/workflows/worker-e2e.yml` optionally deploys staging and runs the smoke; tests, docs, and devlog 163. [Completed]
- **Phase 164 (Worker Workerd-Level Durable Object SQLite Tests — KITE-139):** `worker/test/workerd/harness.ts` bundles `worker/src/index.ts` with esbuild and boots it in Miniflare 5.20261217.1 with a SQLite-backed `SharedPoolDO`, `cf: false`, log capture, and a fail-closed outbound fetch; `doSchema.test.ts`, `quotaHttp.test.ts`, and `httpAuth.test.ts` drive the public HTTP entrypoint for fresh WITHOUT ROWID schema, legacy rowid migration, quota/chat contract, restart persistence, expired-window reset, 429 exhaustion, and 401 paths; `worker/vitest.workerd.config.ts`, `worker/package.json` `test:workerd`, root `worker:test`, and CI's `worker-tests` job run both layers; tests, docs, and devlog 164. [Completed]
## 3. Important References & Tool Links

The following tools and libraries are critical references for the development of this project:

### AI Core & Models
*   **[Transformers.js](https://huggingface.co/docs/transformers.js)**: Library for running Hugging Face models natively in the browser via ONNX Runtime Web.
*   **[PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR)**: State-of-the-art multi-lingual OCR toolkit used for single-pass local detection and recognition.

### Spatial Rendering & Translation References
*   **[manga-image-translator](https://github.com/zyddnys/manga-image-translator)**: The reference Python repository for high-quality manga translation pipelines, containing text inpainting and text typesetting logic (Pillow `textbbox` implementation).
*   **Commercial Web Extension Donor Reference**: Standard web reader layout reference and established scanlation lettering workflows for on-page scraper overlays and image translation.
*   **[LaMa (Large Mask Inpainting)](https://github.com/advimman/lama)**: The reference repository for high-quality image inpainting used for text removal.
### Extension & Web APIs
*   **[Chrome Offscreen Documents API](https://developer.chrome.com/docs/extensions/reference/api/offscreen)**: Documentation on managing invisible documents for image/tensor processing in Manifest V3 background scripts.


===========================================================================
                      KITES IMAGE PROCESSING PIPELINE
===========================================================================

[1. RAW IMAGE UPLOAD] 
         │
         ▼
[2. OCR TEXT DETECTION (PaddleOCR / ONNX)]
    │  - Scans image for text.
    │  - Outputs raw individual text polygons & Japanese characters.
    │
    ▼
[3. GEOMETRIC COMBINER & CONVEX HULL (src/shared/utils/geometry.ts & OcrManager)]
    │  - Evaluates distance & overlap between all raw polygons.
    │  - Merges text boxes that are geometrically close.
    │  - [CONVEX HULL]: Calculates a single, unified bounding polygon (hull) wrapping around the merged group coordinates (GEOMETRY).
    │
    ├─────────────────────────────────────────────────┐
    │                                                 │
    ▼                                                 ▼
[4A. INPAINTING PIPELINE]                     [4B. TRANSLATION PIPELINE]
    │                                                 │
    ▼                                                 ▼
 [Binarizer (Otsu Pixel Thresholding)]        [Translation Engine]
    │  - Takes the geometrically COMBINED polygons.   │ - Takes combined Japanese text.
    │  - [BINARIZER]: Scans individual PIXEL colors   │ - Translates to English.
    │    inside those combined boundaries to separate │
    │    dark text ink from light background paper.   │
    │  - Outputs a "Stroke Mask".                     │
    │                                                 │
    ▼                                                 ▼
 [Inpaint Engine (Simple / LaMa)]             (Translated English Text)
    │  - Erases ONLY the text ink using the mask.     │
    │  - Fills empty space with background color.     │
    │                                                 │
    ▼                                                 │
(Cleaned, Text-Free Image)                            │
    │                                                 │
    └──────────────────────┬──────────────────────────┘
                           │
                           ▼
[5. TEXT RENDERER]
    │  - Takes the Cleaned Image.
    │  - Takes the Translated English Text.
    │  - Draws the English text perfectly inside the erased bubbles.
    │
    ▼
[6. FINAL TRANSLATED IMAGE DELIVERED TO USER]
