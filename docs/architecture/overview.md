# System Architecture Overview
Kites is built as a **Chrome Manifest V3 (MV3)** extension designed to process and translate comic images with spatial awareness while keeping computation local, private, and fast.

This document outlines the multi-tier extension architecture, runtime boundaries, communication contracts, storage schema, and supporting backend services.

**Current-code audit (2026-10-28):** cumulative `origin/main..main` through `656d720`; current typesetting/storage notes supersede the former dual-mode summary. Shared algorithms and visual test runners are not evidence of end-to-end pixel parity.

**Re-verified 2026-11-15 against the working tree:** job queueing is serialized (one pipeline at a time) with the popup value acting as queue capacity; quota constants read from `worker/src/durable/quotaService.ts`; per-family model cache names; ZIP 256 MiB vs session-pool 128 MiB budgets; reading-shortcut modifiers.

---

## Architectural Topology

Chrome Manifest V3 enforces strict security boundaries: service workers are ephemeral, background contexts cannot access DOM or WebGPU adapters reliably, and page scripts cannot execute untrusted code.

Kites overcomes these constraints using a coordinated six-part architecture:

```mermaid
graph TB
    subgraph BrowserTab["1. Webpage Tab (Content Script)"]
        Scanner["MediaTarget Scanner<br/>(DOM & CSS Anchor)"]
        Shield["SPA Reversion Shield<br/>(MutationObserver)"]
        ScreenCrop["Screen Crop Tool<br/>(Viewport Selection)"]
        UIButtons["In-Page Overlay<br/>(Hover / Persistent)"]
    end

    subgraph ExtensionServiceWorker["2. Background Service Worker"]
        Hub["Message Dispatcher<br/>& Explicit RPC Router"]
        Queue["Serialized Job Queue<br/>(one pipeline at a time)"]
        OAuth["Google OAuth Manager<br/>(chrome.identity)"]
    end

    subgraph OffscreenDoc["3. Offscreen Document Sandbox"]
        WebGPU["ONNX WebGPU / WASM<br/>Hardware Context"]
        OcrSvc["OcrManager<br/>(PaddleOCR & 1D Tiler)"]
        InpaintSvc["InpaintManager & Binarizer<br/>(LaMa / AOT-GAN / Telea / Precise / Simple)"]
        TransSvc["TranslationManager<br/>(Keyed JSON Protocol)"]
        RenderSvc["Canvas Renderer<br/>(Contour DP / Auto Balloon / Simple Rect)"]
    end

    subgraph LocalStorage["4. Browser Local Storage"]
        DexieDB[("IndexedDB (Dexie.js)<br/>Jobs · Blobs · TextBlocks · Fonts")]
        LocalStore[("chrome.storage.local<br/>User Settings, Keys & Blacklist")]
    end

    subgraph CloudflareBackend["5. Cloudflare Worker Backend (Optional)"]
        WorkerRouter["API Gateway Router<br/>(api.12094852.xyz)"]
        WorkerDO["Durable Object (SQLite)<br/>Quota & Rate Limiting"]
        ProviderPool["AI Provider Pool<br/>(Groq / Typhoon / Google / CF)"]
    end

    subgraph DesktopUI["6. Extension UI & Dashboard"]
        PopupView["Quick Menu & Batch Scanner<br/>Language, Domain Rules & Queue Hub"]
        StudioApp["Kites Studio V2<br/>Canvas Tools, Inpaint & Three Typeset Modes"]
        ReaderModal["Chapter Reader Modal<br/>Fullscreen, Webtoon Scroll & ZIP Export"]
    end

    UIButtons -->|TRANSLATE_IMAGE| Hub
    Scanner --> UIButtons
    Shield -.->|Guard Blob URL| Scanner
    ScreenCrop -->|CAPTURE_AREA| Hub

    Hub -->|Enqueue Job| Queue
    Queue -->|PROCESS_JOB| WebGPU
    Hub <-->|Get/Set State| LocalStore
    OAuth <--> Hub

    WebGPU --> OcrSvc
    WebGPU --> InpaintSvc
    WebGPU --> TransSvc
    WebGPU --> RenderSvc

    TransSvc -.->|Optional Cloud Pool| WorkerRouter
    WorkerRouter <--> WorkerDO
    WorkerRouter --> ProviderPool

    RenderSvc -->|Save Clean Plate + Blocks| DexieDB
    RenderSvc -->|Return Translated PNG| Hub
    Hub -->|Apply Translated PNG| Shield

    PopupView <-->|Read / Write Settings| Hub
    StudioApp <-->|Fetch Project Data| DexieDB
```

---

## Core Subsystems & Runtime Contracts

### 1. Webpage Content Script (`src/content/`)
- **Universal Media Discovery (`MediaTarget`):** Scans the DOM for comic panels (minimum dimension `150 × 150 px`). Resolves complex layout wrappers:
  - Invisible backing `<img>` layers beneath pointer overlays (Twitter/X, Pixiv).
  - SVG placeholder handling: Detects and skips inline data-URL SVG placeholders without wedging queues.
  - CSS `background-image` extraction on div-based readers.
- **Measured-Rect Button Placement & Hover Halo:** Floats translation action buttons directly over comic panels using a shared `requestAnimationFrame` rect tracker (composited `translate3d` placement, no CSS Anchor Positioning) with a 3px boundary halo to prevent pointer flicker.
- **Single-Page Application (SPA) Reversion Shield:** Modern reactive SPAs (React Native for Web, Vue) re-render and wipe mutated `src` attributes. Kites mounts a targeted `MutationObserver` (`attachReversionShield`):
  - Clears `srcset` attributes to prevent responsive image resets.
  - Converts large Base64 strings to same-origin Blob URLs (`URL.createObjectURL(blob)`) to avoid DOM bloat and CSP rejections.
  - Intercepts SPA re-renders and re-applies the translated image.
- **Screen Crop Translation (`ScreenCropManager`):** For protected canvas elements, WebGL viewers, or complex panels, users can draw a screen-pinned crop box (Xnip-style `position: fixed` viewport overlay) to translate arbitrary screen areas.
- **Distraction-Free Chapter Reader Modal (`ChapterReaderModal.tsx`):** Provides fullscreen reading with webtoon vertical scroll and double-page spreads, live streaming page updates, canonical chapter scope resolution (`getChapterScopeId`), per-chapter reading-progress resume (`src/shared/readerProgress.ts`, `chrome.storage.local` under per-scope `STORAGE_KEYS.READER_PROGRESS:<scopeId>` keys), and ordered ZIP export bounded by a 256 MiB ZIP budget, with a separate 128 MiB cap on the content-side session asset pool.
- **Reading Shortcuts:** `Ctrl+Shift+Z` / `Alt+Shift+Z` (translate), `Ctrl+Shift+X` / `Alt+Shift+X` (screen crop), `Ctrl+Shift+M` / `Alt+Shift+M` (chapter reader), and unmodified `F` (toggle original) with editable-target and modifier guards in `readingShortcuts.ts`.

👉 *Detailed guide: [`docs/architecture/content-script-and-media.md`](content-script-and-media.md)*

---

### 2. Background Service Worker (`src/background/`)
- **Ephemeral Event Hub:** Mediates all messaging between content scripts, the popup UI, and the offscreen document.
- **Job Deduplication & Serialized Queue:** Manages translation tasks and deduplicates redundant requests on the same image. Exactly one image pipeline runs in the offscreen document at a time — WebGPU and ONNX Runtime Web JSEP reject recursive kernel invocation — so the `concurrency` setting (1–5 in the popup, labelled _Max Capacity_) is a **queue-capacity** limit, not a parallelism limit. Batch scanning uses a fixed capacity of 100.
- **Explicit RPC Routing Contract:** Chromium broadcasts extension messages to all active contexts. To prevent cross-talk and ghost execution, every message carries explicit routing markers:
  - `target: 'background' | 'offscreen'`
  - `source: 'popup' | 'content' | 'background' | 'offscreen'`
  - `request: true`
- **Google OAuth Manager (`src/background/auth/`):** Manages the `chrome.identity.launchWebAuthFlow` flow (with `prompt=select_account`) for users connecting to the Cloudflare Shared Pool, falling back to `chrome.identity.getAuthToken`.

---

### 3. Offscreen Document Sandbox (`src/offscreen/`)
- **Why Offscreen?** Manifest V3 terminates service workers after 30 seconds of inactivity or long compute runs. Neural models (ONNX WebGPU shaders, LaMa inpainting, WebLLM generation) require an un-throttled environment with DOM and GPU access. The Offscreen Document provides a persistent DOM context.
- **Hardware Acceleration (`hardware.ts`):** Probes WebGPU capability with high-performance adapter preference. Seamlessly falls back to WebAssembly (WASM SIMD) if WebGPU is unavailable or encounters driver errors.
- **Pipeline Orchestrator (`PipelineOrchestrator.ts`):** Controls the end-to-end pipeline. The phases live under `src/offscreen/services/pipeline/`: `PipelineContext` parses popup state once and resolves defaults (an unset `activeEngineId` uses `DEFAULT_TRANSLATION_ENGINE_ID`, `gg-translate`), `PipelinePage` prepares the image, original-pixel raster, ownership and fonts, `PipelineStages` runs translation, colorization and inpainting, `PipelineLayout` builds blocks and bubble layouts, and `PipelinePersistence` owns the base64 helper, database row mapping, clean-plate and text-row persistence, and job completion:
  1. OCR via `OcrManager` (with 1D tiling for $h \ge 2500\text{ px}$ images).
  2. 14-stage geometric and noise filtering + Kruskal MST bubble clustering.
  3. Network translation overlaps vision work. Local WebLLM translation, colorization, and inpainting run sequentially to avoid competing WebGPU workloads.
  4. Bubble geometry acquisition/resolution (`off`, `heuristic`, `neural`), followed by strategy dispatch (Contour DP, Simple Rect, Auto Balloon); non-Western targets retain a legacy orientation-aware drawing route.
  5. Affine matrix canvas baking.

👉 *Detailed guide: [`docs/architecture/pipeline.md`](pipeline.md)*

---

### 4. Local Database & Clean Plate Storage (`src/db.ts`)
- **Dexie.js on IndexedDB:** Persists full translation records locally on the user's device.
- **Clean Plate Storage Invariant:** Rather than destructively baking translated text into the stored database image, Kites saves the **raw inpainted background plate** alongside structured `TextBlock[]` arrays (coordinates, original text, translated text, font size, color, stroke).
- **Retention Cleanup:** Startup recovery/cleanup applies retention to eligible unprojected terminal jobs. Jobs with `folderId` are protected from age-based retention cleanup; project deletion remains explicit.
- **Schema v6 Fonts:** `fonts` stores catalog/import bytes and family metadata; contour/positioned-line fields are persisted on text blocks. Original detection baselines are not persisted. See [Studio lifecycle](studio-and-typesetting.md#bubble-geometry-database--studio-lifecycle).

---

### 5. Cloudflare Zero-Cost Worker Backend (`worker/`)
- **API Gateway (`api.12094852.xyz`):** An edge-hosted translation proxy enabling shared community AI access without requiring users to purchase API keys.
- **Durable Objects with SQLite:** Enforces per-Google-account allowances (`MAX_USER_QUOTA = 100`, `MAX_USER_DAILY_ATTEMPTS = 250`), a conservative global daily cap of 99,000 attempts, and sliding-window rate limits. Read the live values from `worker/src/durable/quotaService.ts` and `worker/src/security/rate-limiter.ts`; deployment state must be verified separately.
- **Resilient Multi-Provider Waterfall:**
  $$\text{Groq} \longrightarrow \text{Typhoon} \longrightarrow \text{Google AI Studio} \longrightarrow \text{OpenRouter Free} \longrightarrow \text{Cloudflare Workers AI}$$
  If one provider experiences downtime or rate limits (HTTP 429), the Worker automatically cascades to the next provider within milliseconds.

👉 *Detailed guide: [`docs/architecture/backend-worker.md`](backend-worker.md)*

---

### 6. Kites Studio & Typesetting Editor (`src/studio/Studio.tsx`, hosted by `src/App.tsx`)
- A full-screen desktop dashboard built with React 19 and Tailwind CSS 4.
- **Interactive 8-Point Bounding Boxes & Gesture State Machine:** 3px drag deadzone, RAF-throttled reflow, decoupled double-click editing, and clamped handle hit radii.
- **Three Typesetting Choices:** Bubble Contour, Balanced Fit and Caption Box. Backend contour-priority routing differs from Studio explicit edit branches; Bubble Contour re-breaks words on resize, while Caption Box keeps the word-to-line split and re-fits its size. Canvas `TextRenderer` paints text, not SVG.
- **Font Library:** Bundled comic faces plus an on-demand catalog/import library, searchable pickers, per-document FontFace registration and explicit selected-family loading for the live bake.
- **Current Caveats:** Stored raw contours may outlive rejected bubble layouts; furniture visibility does not prove solver use. Reset restores transient frame dimensions/contour, not position/rotation. Current 18/20/24 contour caps are customization, not donor parity.
- **Advanced Lettering Tools:** Rotation angle slider with curved handle & snapping, partial word selection styling, and stroke-then-fill canvas layering.
- **3-Way View Switcher & Universal Brushes:** Quick toggles between Original, Inpainted, and Typeset canvases with direct AI brush inpainting.
- **Lossless PNG/JPEG & Clipboard Export:** Exports high-resolution 1:1 comic pages with canvas untaint guards.

👉 *Detailed guide: [`docs/architecture/studio-and-typesetting.md`](studio-and-typesetting.md)*

---

## Security & Privacy Architecture

- **100% Local Inference Option:** When using WebLLM and local inpainting, no image or text data leaves the user's browser.
- **Zero Image Uploads to Cloud:** Even when using cloud translation, only plain extracted text strings are sent to the translation API — image blobs are never transmitted externally.
- **Encrypted Local Storage:** User API keys (OpenAI, Anthropic, Gemini) are stored in `chrome.storage.local` and never synced across devices.
- **Strict Content Security Policy (CSP):** `manifest.json` specifies `"script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"`. No external CDN scripts or remote code execution are permitted.
