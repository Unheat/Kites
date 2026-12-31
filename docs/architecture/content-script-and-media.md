# Content Script & Media Subsystems
The Kites **Content Script** (`src/content/`) executes directly in the context of webpages. It is responsible for discovering comic images across diverse web architectures, anchoring non-intrusive UI controls, replacing images safely against reactive SPA frameworks, and providing manual screen-crop capture.

---

## Architectural Topology

```mermaid
flowchart TD
    subgraph HostDOM["Host Webpage DOM"]
        ImgElement["img / picture / svg Element"]
        DivBacking["div Element with background-image"]
        SPARenderer["Reactive Framework (React / Vue / Svelte)"]
    end

    subgraph Discovery["Universal Media Discovery (mediaTargets.ts)"]
        Scanner["MediaTarget Scanner (≥ 150×150 px)"]
        PointerResolver["Hidden Backing Surface Resolver<br/>(Twitter/X, Pixiv, Roliascan)"]
        PlaceholderGuard["SVG & Data-URL Placeholder Filter<br/>(Issue #2 Guard)"]
    end

    subgraph InPageUI["In-Page User Controls"]
        AnchorBtn["Measured-Rect Translation Button<br/>(Hover / Persistent Mode)"]
        HaloManager["Pointer Boundary & Halo Guard<br/>(Phase 20 Speed-Race Fix)"]
        ScreenCropper["Screen Crop Overlay (captureArea.ts)<br/>(8-Handle Xnip Viewport Snip)"]
    end

    subgraph Replacement["Image Replacement & Reversion Shield (index.tsx)"]
        BlobConverter["Blob URL Generator<br/>(URL.createObjectURL)"]
        SrcsetWiper["Responsive Attribute Wiper<br/>(target.removeAttribute('srcset'))"]
        ReversionShield["MutationObserver Reversion Shield<br/>(isSelfMutating Loop Guard)"]
    end

    ImgElement --> Scanner
    DivBacking --> Scanner
    Scanner --> PointerResolver
    PointerResolver --> PlaceholderGuard
    PlaceholderGuard --> AnchorBtn

    AnchorBtn --> HaloManager
    ScreenCropper -->|Manual Selection| Replacement
    AnchorBtn -->|Trigger Translation| Replacement

    Replacement --> BlobConverter
    BlobConverter --> SrcsetWiper
    SrcsetWiper --> ReversionShield
    SPARenderer -.->|Attempts DOM Overwrite| ReversionShield
    ReversionShield -->|Re-applies Translated Blob| ImgElement
```

---

## Universal Media Discovery (`mediaTargets.ts`)

Standard extensions rely on simple `document.querySelectorAll('img')`. On modern comic reader platforms and social media, this approach fails due to complex layout techniques:

### 1. The `MediaTarget` Abstraction
Kites abstracts media elements into a unified `MediaTarget` descriptor:
```ts
export interface MediaTarget {
  kind: 'img' | 'background' | 'svg-image';
  imgElement?: HTMLImageElement;
  sourceElement: Element;    // The DOM node carrying the real image data
  surfaceElement: HTMLElement; // The topmost visible pointer-facing container
  anchorElement: HTMLElement;  // Element to anchor the translation button to
  srcUrl: string;
  hiddenBacking: boolean;
}
```

### 2. Hidden Backing Surface Resolution (Twitter/X & Pixiv)
On platforms like Twitter/X and Pixiv, images are rendered beneath transparent pointer overlays or pseudo-elements (`::after` click interceptors):
- Kites inspects ancestor trees up to depth $D = 3$.
- Matches hidden backing `<img>` elements with their visible bounding box surfaces (size tolerance $\le 20\%$).
- Attaches the translation trigger button to the visible surface while reading pixel data from the backing image.

### 3. SVG Placeholder & Pseudo-Element Filtering (Issue #2 Mitigation)
Many manga readers (such as `roliascan.com`) lazy-load chapters inside empty `div` containers whose `::before` pseudo-element displays a spinner or placeholder as `background-image: url("data:image/svg+xml;base64,...")`.
- **The Problem:** Naive scanners picked the SVG placeholder before the real comic image loaded, translating a blank spinner and locking the concurrency queue.
- **The Mitigation:** Kites filters all SVG data URLs, blurhashes, and 1×1 loading spacers (`PLACEHOLDER_SOURCE` regex), waiting until the genuine high-resolution image URL hydrates into `src` or `data-src`.

### 4. Canvas Elements Are Not Hover Targets
`<canvas>` pixels cannot be swapped through DOM attributes (`href`/`src`/`background-image`), so canvas elements are deliberately excluded from media discovery and hover resolution — Kites never marks a canvas translated without a visible swap. Comics rendered into canvases use the **Screen Crop Tool** below.

---

## SPA Image Replacement & Reversion Shield

Modern Single-Page Applications (React Native for Web, Vue, Next.js) manage DOM nodes through a virtual DOM. When Kites modifies an image's `src`, the SPA re-renders and silently reverts the comic page back to its untranslated state.

To guarantee permanent image translation without refreshing the page, Kites applies the **XianScan Reference Pattern**:

```mermaid
sequenceDiagram
    participant Kites as Kites Translation Engine
    participant DOM as Image Element (<img>)
    participant Shield as Reversion Shield (MutationObserver)
    participant SPA as Host SPA React/Vue Engine

    Kites->>DOM: 1. Clear srcset attribute (target.removeAttribute('srcset'))
    Kites->>DOM: 2. Set src = blob:http://... (Same-Origin Blob URL)
    Kites->>Shield: 3. Record applied URL in data-kites-applied-src
    Note over DOM: Translated comic visible to user
    SPA->>DOM: 4. Virtual DOM reconciles -> overwrites src with original raw URL
    Shield->>Shield: 5. MutationObserver fires (detects src mismatch)
    Shield->>DOM: 6. Shield immediately re-applies blob URL and clears srcset
    Note over DOM: Translated image preserved without flicker
```

### Key Technical Invariants
1. **Wipe `srcset`:** If `srcset` remains on the element, the browser prioritizes `srcset` breakpoints over `src`, undoing the translated image on window resize.
2. **Same-Origin Blob URLs over Base64 Data URLs:** Long Base64 strings ($> 5\text{ MB}$) cause DOM memory leaks, break browser devtools, and violate strict site Content Security Policies. Kites converts image buffers into `blob:` URLs scoped to the host origin.
3. **`isSelfMutating` Guard:** Programmatic image swaps are wrapped in a guard flag to prevent the `MutationObserver` from reacting to Kites' own writes, eliminating recursive execution loops.

---

## Button Overlays & Hover Race Mitigation

### 1. Measured-Rect Placement (`overlayPlacement.ts`)
Each mounted control subscribes to its image's viewport rectangle through one shared `requestAnimationFrame` tracker, which only notifies when the rect actually changes:
```ts
// overlayPlacement.ts — one loop serves every control (hover and persistent mode)
trackerFrameId = window.requestAnimationFrame(runAnchorTracker);
```
The control is then moved with a composited transform, so repeated placement never invalidates layout:
```ts
control.style.transform = `translate3d(${x}px, ${y}px, 0)`;
```
Why not CSS Anchor Positioning (`position-anchor` + `anchor(top)`)? It was the original approach, but two Chromium behaviors break layered readers such as Pixiv's page viewer, which renders every page in a fixed overlay above the artwork page's own `<img>`:
1. `anchor()` offsets do not update when an intermediate scroll container scrolls, so a control pinned to page 3 stayed at page 1's offset after the reader scrolled internally.
2. When the anchor lives inside a fixed overlay, `anchor(left)` can resolve against the wrong coordinate space: the declaration computed to `0px` while `getBoundingClientRect()` reported `604.6px` (Chromium 148, verified on a live reader page).
Measured rects also survive host layout shifts, transform animations, and shadow DOM without any CSS anchor bookkeeping on host elements.

The tall-strip clamp lives in the same math (`computeControlPosition`): when an image's top edge scrolls above the viewport, the control rides the image's **visible** top edge, stays inside the image bounds, and never sits under browser chrome.

### 2. Topmost Target Wins (Paint Order, Not Area)
Hover resolution returns the first usable media target in `elementsFromPoint` paint order instead of ranking candidates by rendered area. A covered page image that rounding makes a fraction of a pixel wider than the visible one must never win: doing so anchored the control to the hidden page and queued it for translation instead of the page under the cursor. Area ranking is only used by the descendant fallback search, where paint order is unavailable.

### 3. Pointer Halo Guard (Phase 20 Race Fix)
When users move their cursor rapidly across panel boundaries, mouseleave events can fire prematurely before mouseenter registers on the button, causing annoying button flicker.
- Kites attaches a **3px pointer tolerance halo** around the surface bounds.
- If the cursor remains within the halo or on button descendants, dismissal timers are cancelled, producing smooth, reliable hover transitions.

### 4. Per-Image Control State (Hover, Pending, and Automatic)

A hovered image is not the only image that can own a control. `GlobalOverlay` keeps a
`pendingImages` map keyed by the stable original URL, and renders one `TranslateButton` per
surface from the union of:

- the active hover target,
- every pending translation target,
- every discovered target in Persistent mode.

The active target wins when an entry appears in both sets. A job therefore keeps its spinner
anchored to its own image after the pointer moves to the next page; five queued images produce
five independent spinners. Automatic translation uses the same pending map, so viewport-queued
pages are visibly busy instead of appearing ignored. When a job finishes or fails, the pending
entry is removed; the hovered target keeps its finished actions (eye, download, Studio), while
an un-hovered finished target returns to hover-only controls.

The image's registry identity is its `data-kites-orig-src`, not the live `img.src`; after a
translation the live source is a blob. The control also receives the target captured when it was
mounted, so the eye toggle never re-resolves a recycled backing image by URL.

### 5. Floating Control Visibility, Opacity, and Menu-Triggered Spinners

Both floating controls share one visibility model: **effective visibility = switch on and
opacity > 0**. `resolveOnPageVisibilitySettings` reads `showTranslateButton`,
`translateButtonOpacity`, `showReaderPill` and `readerPillOpacity` from `PopupState`, clamps both
opacities to 0–100, and folds 0% into the effective show booleans so the render gates and the
tracking gates agree. 0% therefore unmounts the control exactly like switching it off; the
background normalizer folds legacy `{ show: true, opacity: 0 }` into off.

- **Translate button**: opacity applies to the control wrapper. Off gates rendering, hover
  tracking, and persistent discovery: both effects early-return and clear `activeImg` /
  `consistentImages`. The shortcut pointer tracker also listens to `mouseover`, so re-enabling the
  switch while the pointer already rests over an image re-resolves the hover target at the last
  cursor position (`resolveHoverAtCursor`) without waiting for a new mouse event. Pending jobs
  still track `translatingUrls` for busy/duplicate semantics, but `rememberPendingImage` is
  skipped while hidden so off stays silent.
- **Menu-triggered spinner**: right-click → Translate Image queues in the background without
  passing through the content script's request path. After admitting a non-batch job,
  `queueTranslation` calls `notifyTranslationStarted` (`src/background/translationEvents.ts`),
  which sends `TRANSLATION_STARTED` with `{ originalUrl }` to the tab. The content handler
  (`src/content/translationEvents.ts`) adds the URL to `translatingUrls` (so the job counts toward
  busy) and pins a pending control when the translate button is visible; with the switch off the
  render gate hides everything. Batch and chapter queues do not send it and keep their own
  progress UI.
- **Reader pill**: independent of the translate-button switch; it still requires `pageCount >= 2`,
  not dismissed, and the reader closed. Opacity applies to the pill wrapper; while scrolling the
  wrapper dims to `fraction × SCROLL_DIM_FACTOR` (`0.35`). At 0% the render gate unmounts it, and
  the pill itself renders non-interactive (`pointer-events: none`, `aria-hidden`, both buttons
  disabled with `tabIndex -1`) if ever mounted at 0%.

---

## Distraction-Free Chapter Reader & Streaming Mode (`ChapterReaderModal.tsx`)

To provide an immersive comic reading experience without intrusive webpage clutter or ads, Kites incorporates the **Distraction-Free Chapter Reader**:

```mermaid
flowchart TD
    PageImages["Translated Webpage / Gallery Images"] --> StackHub["Stack & Batch Scan Hub"]
    StackHub --> ReaderTrigger{"User Action"}
    ReaderTrigger -->|Open Reader| ModalView["Fullscreen Reader Modal<br/>(CSS Isolated Container)"]
    ReaderTrigger -->|Export ZIP| ZipExporter["Ordered Chapter ZIP Archiver<br/>(128 MiB Session Budget Guard)"]

    ModalView --> ViewMode{"Reading Mode"}
    ViewMode -->|Webtoon| ContinuousScroll["Vertical Continuous Scroll"]
    ViewMode -->|Single| SingleSpread["Single Page Spread"]
    ViewMode -->|Double| DoubleSpread["Double Page Manga Spread"]

    ModalView <-->|Save / Restore page| ProgressStore["chrome.storage.local<br/>(READER_PROGRESS)"]
    ScopeResolver -.->|scopeId key| ProgressStore
    StreamingQueue["Background Translation Pipeline"] -.->|Live Hot-Swap| ModalView
```

### 1. CSS Style Isolation & Recycled Image Guards
- **Container Isolation:** Renders inside a dedicated root element (`#kites-reader-modal-root`) with CSS resets, ensuring host website styles, floating ads, and navigation bars cannot contaminate reader layouts.
- **Recycled Image Reset:** Modern infinite-scroll manga websites recycle DOM `<img>` tags as users scroll down. Kites tracks image source hashes and resets translated overlays whenever an element is recycled for a new image.

### 2. Canonical Chapter Scope Resolver (`getChapterScopeId`)
- Defined in `src/shared/siteRules.ts` as the single source of truth across the Reader modal, ZIP exporter, and Stack selection hub.
- **Paginated Gallery Normalization:** Automatically strips trailing numeric page segments (e.g. `https://nhentai.net/g/677759/6/` $\to$ `https://nhentai.net/g/677759/`), allowing translated pages across sequential URL navigations to accumulate under one unified chapter gallery.
- **Reader Resume Key:** `ChapterReaderModal` keys saved reading positions by `getChapterScopeId(window.location.href)` (or an explicit `scopeId` prop), so paginated page URLs resolve to one chapter entry.
- **Story context:** Gated by the global `PopupState.storyContextFeatureEnabled` toggle (default off); while off the content script skips chapter-like reporting, story-context fetches, and reader Context props. When on, live chapter sessions are keyed by `getChapterScopeId(window.location.href)` plus the language pair (`buildStoryContextKey`), captured at queue time onto `TranslationJob.chapterScopeKey` / `chapterPageIndex` (1-based; batch `pages` payload or single `TRANSLATE_IMAGE.pageIndex`). The reader header **Context** button opens `ChapterReaderContextPanel` to edit the chapter note, see previous-pages counts, and promote the chapter to a Studio project. Chapter-like detection (`chapterDetection.ts`) reports the top-frame flag to background. See [story-context.md](story-context.md).

### 3. Streaming Chapter Reader & Live Hot-Swap
- Users can launch the reader immediately with untranslated or partially translated chapters.
- As the background translation worker finishes pages, the reader dynamically hot-swaps low-res originals with freshly translated clean plates without disrupting the user's reading position.
- **History pages and ZIP export:** history pages from the Batch Scan hub carry popup-owned `blob:chrome-extension:` URLs that content cannot fetch (and that are revoked when the popup closes). Opening the reader and exporting a ZIP both resolve those records by `jobId` through background `GET_JOB_IMAGE` into content-owned Blob URLs (`resolveHistoryPageUrl`); the exporter caches one resolution per job id. `GET_JOB_IMAGE` serves the baked translated page (`bakedImageBlob`, falling back to `translatedImageBlob` then `rawImageBlob`) so reader and archive show the delivered translation, not the erased plate. The reader "Translate all" spinner clears once every page is translated or errored, including per-URL rejections from `BATCH_QUEUE_TRANSLATIONS`. The reader ZIP button branches on the resolved `ChapterZipStatus`: `success` shows the download-started toast, `partial` shows the exporter's partial message (missing pages), and `error`/`empty` shows the exporter's failure message (or `toastZipFailed`) instead of claiming a download started.

### 4. 128 MiB Session Memory Budget Guard
- To prevent browser tab crashes during 100+ page webtoon translation sessions:
  - Enforces `SESSION_IMAGE_BYTE_LIMIT = 128 * 1024 * 1024` (128 MiB) via `estimateDataUrlBytes` in `chapterZip.ts`.
  - Safely prunes memory-resident blobs while keeping host DOM elements and persistent Dexie records intact.
  - `completeWithOutcome` reports `rejection: 'limit'` when a result would exceed the budget; the content script marks the page `error` and clears the reader spinner when every page is terminal.

### 5. Reader Story Context Editor
- `ChapterReaderModal` renders a **Context** header button (with the previous-pages count when non-zero) that toggles `ChapterReaderContextPanel` (`src/content/ChapterReaderContextPanel.tsx`).
- The panel renders only while the global Story context feature toggle is on. It edits the live chapter note (4000-character cap, token estimate), shows the linked Studio project title/note preview and previous-pages/line counts, warns when the active engine cannot receive story context, and offers **Save** and **Save as Studio project** (when unlinked). The textarea overrides the reader root's `userSelect: none`.
- The content script refreshes state on reader open, chapter-page changes, and background `STORY_CONTEXT_UPDATED` notifications; messages go through `src/content/storyContextClient.ts` and never read session storage directly.

### 6. Reader Resume (Last Page Remembered)
- `src/shared/readerProgress.ts` persists one entry per canonical chapter scope id under its own key `${STORAGE_KEYS.READER_PROGRESS}:${scopeId}` (`kites_reader_progress:<scopeId>` in `chrome.storage.local`), so concurrent tabs saving different chapters never share a read-modify-write. Loads also merge the legacy `kites_reader_progress` map key (per-scope keys win), and saves prune the legacy map in place without appending to it.
- **Restore on open:** once pages are available, the modal loads the saved zero-based `pageIndex`, clamps it to `pages.length - 1` (so a chapter whose page count changed still opens on a valid page), sets `currentIndex`/`activeScrollPage`, and scrolls the webtoon viewport to the matching `[data-reader-page]` element.
- **Save on change and close:** page changes (single/double navigation or webtoon scroll) persist after a 400 ms debounce; closing flushes immediately. Saves are skipped until restore settles, when the chapter has no pages, or when the scope id is empty. Switching view modes syncs `currentIndex` and `activeScrollPage` so the remembered page stays coherent.
- **Bounded storage:** every save drops entries older than 30 days and keeps the newest 50 chapters. Storage read/write failures are logged and degrade gracefully so reading is never interrupted.
- **Known scope limits:** `getChapterScopeId` preserves URL hashes (hash-paginated readers share one chapter scope) and does not normalize `/chapter/1/2`-style paths; per-site URL rules are a separate later item. Custom reader pages opened from the Batch Scan hub are keyed by the active tab URL.

---

## In-Page Reading Shortcuts & Custom Site Rules

### 1. Cross-Platform Reading Hotkeys
`src/content/readingShortcuts.ts` is the single source of truth; popup/reader help text derives from the same handlers. Registration uses `event.code` with an `event.key` fallback and ignores events from editable targets (including shadow-DOM hosts), `metaKey`/Command combinations and auto-repeat:
- `F` (unmodified): toggles original vs translated for the hovered translated image; the handler also tracks hold-to-peek (`isHoldPeeking`) for press-and-hold comparison.
- `Ctrl + Shift + Z` or `Alt + Shift + Z`: translates the currently hovered comic panel or visible viewport image.
- `Ctrl + Shift + X` or `Alt + Shift + X`: launches the screen crop overlay tool.

- `Ctrl + Shift + M` or `Alt + Shift + M`: opens the distraction-free chapter reader.

### 2. Domain Disable Toggle & Blacklist
- Users can disable Kites on specific domains with a single click from the popup.
- Blacklisted domains and custom CSS selectors are persisted in `chrome.storage.local` under centralized keys registered in `STORAGE_KEYS`.

---

## Screen Crop Translation Subsystem (`captureArea.ts`)

For comics rendered inside protected HTML5 `<canvas>` elements, WebGL games, or complex iframe readers where direct DOM image extraction is impossible, Kites provides the **Screen Crop Tool**:

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Selecting: User triggers Crop (Alt+X / Popup)
    Selecting --> Dragging: Pointer down + drag selection
    Dragging --> BoundingBoxReady: Pointer up
    BoundingBoxReady --> Resizing: Drag 8-point handles (n, s, e, w, nw...)
    BoundingBoxReady --> Capturing: Click "Translate Crop"
    Capturing --> OffscreenPipeline: Viewport Screenshot + Crop Bounds
    OffscreenPipeline --> Idle: In-Page Overlay Rendered
```

### 1. Xnip-Style Screen Pinning
- The crop selection box is anchored using `position: fixed` in viewport coordinates, matching desktop snipping tools (Xnip, macOS Grab).
- All Kites UI elements temporarily hide (`data-kites-crop-hiding = true`) before `chrome.tabs.captureVisibleTab` takes the screenshot to prevent capturing Kites' own buttons.

### 2. Coordinate & Retina Display Normalization
Modern displays feature High-DPI / Retina scaling ($\text{devicePixelRatio} = 2$ or $3$). Viewport CSS coordinates must be scaled to backing bitmap pixels:
$$\text{PixelX} = \text{ViewportX} \times \text{window.devicePixelRatio}$$
$$\text{PixelY} = \text{ViewportY} \times \text{window.devicePixelRatio}$$
The cropped sub-bitmap is extracted on an OffscreenCanvas and piped directly into the standard 5-stage translation pipeline.
