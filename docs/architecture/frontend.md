# Frontend subsystems (brief)

Deliberately short. Per [the documentation guide](../doc_guide.md), frontend layers get a high-level
view only: responsibilities, data flow, entry points. Their behaviour is verified by running the
extension, not by per-symbol docs.

## Popup (`src/popup/`)

- **Responsibility**: configuration surface. Writes `PopupState` to `chrome.storage.local` and reports
  model/download status.
- **Data flow**: reads `STORAGE_KEYS.POPUP_STATE` on open → renders settings → serialized writes back
  through the background worker (concurrent popup writes are normalized there).
- **Entry point**: `App.tsx` → `SettingsView` panels; engine/model catalogs come from `src/shared/`
  registries, never from hardcoded lists in components.
- **UI language**: the popup, Studio, content script/reader and shared UI ship in English,
  Vietnamese, Simplified Chinese, Japanese, Korean, Spanish, Brazilian Portuguese and Indonesian
  through the shared i18next runtime in `src/shared/i18n/` and
  `src/locales/*.json`. Settings → Engines opens
  with an Interface language section (`#ui-language`, Auto plus endonyms, `#ui-language-detected` while auto);
  `PopupState.uiLanguage` defaults to `auto` and follows Chrome's UI language. Manifest strings use
  `_locales/*/messages.json`. See [UI internationalization](i18n.md).
- **Tabs**: the header views (Home / Batch / Settings) and the Settings panes (Engines / Reading /
  Advanced) share one Chrome-style tab strip (`.kites-tab-strip` / `.kites-tab` in `src/index.css`):
  rounded-top tabs on a vellum track with a dust baseline; the active tab is paper, covers the
  baseline, and flares into the content below through concave bottom shoulders. The Settings tablist
  keeps `role="tablist"`/`tab`/`tabpanel`, `aria-selected`, `aria-controls`,
  `settings-tab-*`/`settings-panel-*` ids and Arrow/Home/End navigation; the header tablist uses
  `popup-tab-*`/`popup-panel` with the same key model. The Hover / Persistent selection control
  is a segmented toggle (`role="group"`, `aria-pressed`), not a tab, and keeps its pill styling.
- **Custom APIs**: `ApiManagerPanel` lists saved entries and supports add, edit and delete. Editing
  reuses `AddApiForm` with the saved configuration, keeps its `id`, and shows only a blank key
  replacement field (blank means keep the stored key). Advanced options always expose **Context
  window (tokens)** (optional, clamped `2048..131072`), **Max input tokens** and **Max output
  tokens** (optional, clamped `512..131072` and `64..65536`); blank fields keep the
  context-window-derived defaults, placeholders show the effective values, and out-of-range entries
  fail validation before the provider is contacted. The context window stays visible when the Story
  context feature toggle is off; only the story-context checkbox and story budget are gated.
- **Batch panel**: `BatchScanPanel` scans the active tab with `SCAN_CHAPTER_PAGES`; when the content
  script is unreachable the catch sets `popup.batch.status.scanFailed` instead of silently showing
  only the empty state.
- **Cloud Pass quota**: the Cloud Shared Pool account card and its daily quota are scoped to the
  `cloudflare-translate` (Cloud Shared Pool) engine. The Engines tab shows the full account card
  only while Cloud Shared Pool is selected and collapses it to a one-line summary otherwise; the
  engine dropdown repeats the quota inline on the Cloud Shared Pool row and labels the no-quota
  engines. Quota scope is stated once by the `?` tooltip inline with the quota number, not by a
  separate visible hint line. The card is named once by its title (`Cloud Shared Pool`): no
  duplicate badge or active-state chip.
- **Floating controls**: Settings → Reading → **Floating Controls** renders two uniform cards
  (Translate Button, Open Reader Pill) from the shared `ON_PAGE_FLOATING_CONTROLS` catalog. Each
  card has a name, help hint, live preview tile (the single identity icon, showing the control at
  its configured opacity), switch, and an opacity row with the label, 0–100 step-5 slider,
  percentage and state label inline. Effective visibility is `show && opacity > 0`: dragging
  the slider to 0% turns the switch off and unmounts the control on the page; turning the switch on
  while opacity is 0% restores 100%; turning the switch off keeps the stored opacity. The
  background normalizer clamps both opacities and folds legacy `{ show: true, opacity: 0 }` into
  off. The separate Reader section is gone.
- **Custom API drafts**: Chrome closes the popup on focus loss, so `AddApiForm` autosaves an
  in-progress draft (debounced 250 ms, flushed on `pagehide`/unmount) to `chrome.storage.local`
  under `STORAGE_KEYS.CUSTOM_API_DRAFT`, keyed by target (`new` or the edited API id) so new and
  edit drafts never clobber each other. The draft includes the advanced token limits alongside the
  prompt, story-context fields, and output-mode override. Save and Cancel clear only their own
  target, and deleting a Custom API clears its stored draft; editing never writes the saved API key
  into a draft, only a typed replacement key. On popup reopen,
  `src/popup/index.tsx` opens Settings → Advanced → Manage Custom APIs → the form for the newest
  valid draft. **Open in sidebar** preconfigures
  `sidepanel.html?panel=custom-api&draft=<target>` through `chrome.sidePanel.setOptions`, flushes
  the draft, and calls `chrome.sidePanel.open({ windowId })` from the click gesture; an
  already-open panel is told the target through a runtime message. The popup stays the toolbar
  entry (`action.default_popup: popup.html`); `sidepanel.html` loads the same popup app, widens the
  320px popup column to a centered 480px column, and hides the button. The shared footer also carries
  an icon-only **Open in sidebar** button beside **Open Edit Studio** on Home, Batch and Settings:
  it points the panel back at plain `sidepanel.html` through `chrome.sidePanel.setOptions`, calls
  `chrome.sidePanel.open({ windowId })`, closes the popup, and is hidden inside the side panel or
  when `chrome.sidePanel.open` is unavailable. Saving or cancelling in the
  side panel clears the draft and closes the panel (`chrome.sidePanel.close({ windowId })`, falling
  back to `window.close()` or the API list); validation failures keep the panel open with the error
  and draft intact, and a manual close leaves the autosaved draft for the next open. Storage helpers
  live in `src/popup/services/customApiDraft.ts`; the `useCustomApiDraft` hook owns restore,
  debounce, flush, and clear.
- **Story context**: Settings → Advanced → Integrations lists a **Story context** row next to
  **Name Dictionary** and **Custom Prompt** with the scope line "This chapter / this Studio project
  only" (the other two show "Applies to all images"). Opening it renders `StoryContextSection`
  (`activeTabId`/`title`/`url` from `chrome.tabs.query`): header with help/privacy `HelpTooltip` and
  close button, scope line, the global feature toggle (`PopupState.storyContextFeatureEnabled`,
  default off), and the compact `StoryContextPanel` only while the toggle is on. `useStoryContextPanel`
  loads `GET_STORY_CONTEXT` and `GET_STORY_CONTEXT_PROJECTS`, saves/clears the live chapter note,
  links or unlinks a Studio project, and promotes the chapter via `CREATE_PROJECT_FROM_CHAPTER`.
  The compact panel shows the scope label, an always-visible engine status line with a direct
  action (Edit API / Switch to API / Manage Custom APIs), a 3-row note editor with token/character
  counters and previous-pages counts, linked project note preview, and status/error lines; editing
  is disabled when session storage is unavailable or the tab has no chapter scope. The Home tab no
  longer renders story context. See [story-context.md](story-context.md).
- **Glossary**: `GlossaryPanel` manages the global `PopupState.glossaryEntries` list (max 100
  entries; 200-char source/target/alias, 8 aliases, 40-char category/gender, 160-char description).
  Legacy `{source,target}` rows keep their exact shape; optional `category`, `gender`, `aliases`,
  `description`, and `origin` (`user`/`ai`) are trimmed, capped, and omitted when empty. The panel
  shows badges and metadata, edits an entry in place, and exposes an optional-fields editor.
  `buildGlossaryPrompt` serializes only non-empty optional fields and bounds the escaped
  `GLOSSARY_JSON` block to `MAX_GLOSSARY_PROMPT_CHARS` (512), keeping it inside Cloudflare's
  2048-char cumulative prompt cap and WebLLM's 1024-token window; a full 512-char glossary plus the
  system prompt can still exceed WebLLM's 550-token soft input target and shrink bubble headroom.
  `filterRelevantGlossary` activates an entry when its source or any alias matches.
- **Glossary import/export**: the panel imports JSON (canonical `{source,target,...}` or
  BallonsTranslator `{src,dst,info}`), TSV (`source<TAB>target[<TAB>note]`), and TXT
  (`source->target [# note]` or tab-separated lines). Import strips a UTF-8 BOM, skips `#`, `//`,
  and `\\` comment lines unless they contain a tab or `->` (so comment-prefixed sources round-trip),
  rejects malformed rows with entry/line locations, keeps the first row per exact source, enforces
  the 100-entry and field caps, and reports duplicate/dropped/truncated counts; merge keeps existing
  entries first, replace swaps the list. Export writes JSON (lossless), TSV, or TXT through
  `triggerBrowserDownload`.

## Content script (`src/content/`)

- **Responsibility**: discover translatable media on the host page, show the per-image translate
  control, request translation, and swap the result in without breaking the page.
- **Data flow**: `MediaTarget` discovery → per-image control state (idle, pending, translated) →
  `TRANSLATE_IMAGE` message with the stable original image URL → background queues the job →
  offscreen returns a baked data URL → same-origin blob swap with a reversion shield. Pending
  controls stay pinned to their own image while the pointer moves; hover and automatic queues
  share the same state. Visibility preferences (`showTranslateButton`, `translateButtonOpacity`,
  `showReaderPill`, `readerPillOpacity`) come from `PopupState`; 0% folds into off, and off gates
  hover/persistent tracking as well as rendering.
- **Entry point**: `index.tsx`; media discovery in `mediaTargets.ts`, overlay placement in
  `overlayPlacement.ts`.
- **Story context**: gated by `PopupState.storyContextFeatureEnabled` (default off); while off the content script skips chapter-like reporting, story-context fetches, and reader Context props. `chapterDetection.ts` decides whether the top frame looks like a chapter reader and reports changes to background; `storyContextClient.ts` sends `GET_STORY_CONTEXT` / `SET_STORY_CONTEXT` / `CREATE_PROJECT_FROM_CHAPTER` / `STORY_CONTEXT_CHAPTER_ACTIVE` and subscribes to `STORY_CONTEXT_UPDATED`. The reader header **Context** button opens `ChapterReaderContextPanel`. `TRANSLATE_IMAGE` carries `pageIndex` when the URL is in the detected chapter list; `BATCH_QUEUE_TRANSLATIONS` carries `pages: [{ url, pageIndex }]`.
- **Known constraints**: clear `srcset` on swap; treat its own mutations as self-mutating; never run
  DOM-dependent libraries off the page.

## Background worker (`src/background/`)

- **Responsibility**: job queue, deduplication, queue-capacity limits, auth, and routing between content
  script and offscreen document. One pipeline runs at a time; the popup's `concurrency` value sets how
  many jobs may wait in the queue.
- **Data flow**: receives runtime messages → validates the route (`target`, `source`, `request`) →
  forwards to offscreen → relays completion back to the tab.
- **Entry point**: `index.ts`; message contracts in `src/shared/types.ts`.
- **Startup recovery**: browser startup and extension reload/update fail orphaned `queued`,
  `processing` and `downloading` rows with the interrupted copy; a plain worker wake resets only
  in-flight rows so a queued Studio upload inserted before the wake message survives. `GET_JOB_IMAGE`
  serves the baked translated page (`bakedImageBlob || translatedImageBlob || rawImageBlob`) to the
  reader and history ZIP export.
- **Queue admission liveness**: duplicate staleness reads `max(row timestamp, in-memory progress
  heartbeat)` so a healthy long-running job is never duplicated. Context-menu "Crop & Translate Area"
  sends `START_AREA_SELECTION` to `{ frameId: 0 }`, matching the keyboard crop route (the content
  script is injected into all frames, but crop UI must open once in the top frame).
- **Story context**: gated by `PopupState.storyContextFeatureEnabled` (default off); while off handlers reject story-context messages, selection append returns false, the context menu omits `add-to-story-context`, and `queueTranslation` omits `chapterScopeKey`/`chapterPageIndex`. `storyContextHandlers.ts` routes `GET_STORY_CONTEXT`, `SET_STORY_CONTEXT`, `CLEAR_STORY_CONTEXT_SESSION`, `GET_STORY_CONTEXT_PROJECTS`, `SET_CHAPTER_PROJECT`, `CREATE_PROJECT_FROM_CHAPTER`, and `STORY_CONTEXT_CHAPTER_ACTIVE`; `storyContextSession.ts` owns the `chrome.storage.session` map; `storyContextScope.ts` resolves chapter keys and page indexes and clears the per-tab chapter-like flag on `chrome.tabs.onRemoved`; `storyContextLiveResolver.ts` merges the chapter note/window with an explicitly linked Studio project; `storyContextPromote.ts` creates a project and adopts chapter jobs; the `add-to-story-context` context-menu item appends selected text to the chapter note. Queue-time capture writes `chapterScopeKey`/`chapterPageIndex` onto `TranslationJob`.

## Studio (`src/studio/`)

- **Responsibility**: non-destructive page editor. Clean plate + editable text objects, typesetting
  engine switching, export.
- **Data flow**: IndexedDB (`images`, `textBlocks`) → canvas render of the clean plate plus text
  objects → edits persist back to `textBlocks`; re-OCR of a crop goes through `StudioOcr`.
- **Entry point**: `Studio.tsx` → `canvas/StudioCanvas.tsx`; text painting in `canvas/TextRenderer.ts`.
- **Canvas editing invariants**: a brush gesture belongs to the pointerdown that began it
  (`strokeOwnerRef`), so releasing a space-pan or cancelling a pointer never re-finalizes the
  previous stroke's AI call or undo entry; cancelled erase/paint strokes restore the pre-stroke
  snapshot and cancelled inpaint/OCR strokes clear their preview mask. Paint pattern mode decodes
  `paintSettings.patternUrl` and passes the image plus `patternScale` to `BrushEngine`, which
  scales and anchors tiles to image coordinates; `PaintSettings` revokes the replaced pattern
  object URL. Inline text edits commit one undo entry whenever `editingTextId` leaves the edited
  box (blur, sidebar/toolbar controls, selection, delete, add), and the next edit captures a fresh
  baseline.
- **Side panels**: the left tools panel and right Layers panel are resizable and collapsible
  (`src/studio/layout/`). Each panel has a vertical `role="separator"` handle on its canvas-facing
  edge (left: 240–560px, default 352px; right: 200–480px, default 256px): drag resizes; dragging
  below the minimum pins the panel at its minimum width, and dragging further past it by
  `collapseOvershootDistance(side)` (35% of the minimum: 84px left, 70px right) collapses it.
  Releasing the pointer while pinned keeps the minimum width; double-click or Home/End resets, and
  ArrowLeft/ArrowRight step 16px (clamped at the bounds, never collapsing).
  Header close buttons collapse a panel to a slim reopen strip that restores its previous width.
  Widths and collapsed state live in `studioStore.panelLayout` and persist to localStorage
  (`STUDIO_PANEL_LAYOUT_STORAGE_KEY`); the canvas (`<main class="flex-1 min-w-0">`) fills the
  remaining space while the other panel keeps its width.
- **Page upload**: Studio accepts single/multi-file selection (`ImageLayerSettings` and the App
  library drawer/empty state) and whole-folder selection through `<input type="file"
  webkitdirectory>`. Folder selection filters to supported raster images (PNG, JPEG, WebP, AVIF;
  SVG/GIF/empty files are skipped), sorts by `webkitRelativePath` in natural order (`page2` before
  `page10`), and passes the ordered list to `uploadStudioPagesBatch` (`src/shared/studioUpload.ts`),
  which persists and queues pages sequentially with per-page progress and partial-failure errors.
  Validation and queue failures carry machine-readable codes (`StudioUploadError` /
  `BatchUploadError`) formatted through `formatStudioUploadError` at the App boundary.
  The relative path is stored in `TranslationJob.srcUrl` so page labels and order match the folder;
  `projectOrder` follows the sorted order. Multi-file selection keeps its original selection order.
- **Project membership and covers**: `addJobsToProject` keeps existing members untouched, appends
  new jobs after the highest current `projectOrder`, and removes moved jobs from their source
  project's `customOrder` and cover; `removeJobsFromProject` and moves resolve the cover from
  actual remaining member rows. `ProjectDetailsPane` clears the cover on project switch and
  ignores a `coverJobId` that is not a member of the selected project.
- **Project story context**: `ProjectDetailsPane`'s Story context section renders only while the
  global feature toggle is on (it reacts to `GET_POPUP_STATE` and `chrome.storage.onChanged`). It
  edits the project's "Story so far" note and context span (previous pages 1..30, lines per page
  1..8), and shows the resolved token estimate for the fitted payload (note + previous pages) with
  the active story-context budget. Saving goes through
  `updateProjectStoryContext(projectId, text, options)`; the resolver and preview share
  `src/shared/projectStoryContext.ts`.
- **Shared behaviour**: Studio uses the same page-text prefix (`analyzePageText`) and the same preserved
  artwork rule as the reader. Anything that changes either must be changed in `src/offscreen/`, not
  copied into Studio.

### Studio layers (Phase 1)

- **Model**: `src/studio/layers/` owns the per-page layer tree (`PageLayerTree`, bottom-first
  `LayerNode[]`). Kinds come from the `LAYER_KINDS` catalog (`background`, `raster`, `image`,
  `text`); blend modes come from `LAYER_BLEND_MODES` (Canvas 2D composite + ag-psd blend mapping).
  The tree is authoritative for layer order, visibility, lock, opacity, blend mode and name;
  `TextObject`/`ImageLayer` stay authoritative for content and geometry, and `textBlocks` remains
  the canonical text record (text layers reference text objects by id).
- **Persistence**: Dexie v7 adds `pageLayers` (`imageId` key, `{ tree, updatedAt }`).
  `App.loadJobDetails` loads the tree or migrates one from the page's text blocks
  (`migratePageToLayerTree`: locked `Original Scan` → `Cleaned Background` → sticker image layers →
  text layers). `savePageRecords` writes the clean plate, text blocks and reconciled tree in one
  transaction; `deleteJobs`/`cleanupOldJobs` cascade `pageLayers`. Text blocks persist the runtime
  `TextObject.id` in `TextBlock.textObjectId` (`textObjectToTextBlock`, shared by Studio save and
  retranslate); `restoreTextObject` and `textBlockObjectId` prefer it and fall back to the legacy
  row id, so text layer `refId`s survive reload even though `savePageRecords` replaces rows.
  Text blocks also persist the editable typography, background, casing and warp fields (gradient,
  shadow, stroke width/secondary color, letter spacing, background box, `charStyles`, vertical
  orientation, warp preset/bend/quad) so reload, batch export and thumbnails restore the same
  lettering; Studio Save, Retranslate and Colorize refresh `bakedImageBlob` with the delivered
  composite for history/ZIP delivery.
  Sticker bytes live on image nodes; Studio builds runtime `ImageLayer`s synchronously from the tree
  on page load (`imageLayersFromTree`) and decodes bitmaps asynchronously (`decodeImageLayerBitmaps`),
  so stickers survive reload and stay scoped to their page.
- **Shared renderer**: `resolveLayerRenderPlan` + `renderLayers`
  (`src/studio/layers/renderLayers.ts`) resolve the tree against the live scene and paint visible
  layers in tree order with per-layer opacity/blend. `StudioCanvas` (overlay layers),
  `compositeExport`, `thumbnailRenderer` (now includes stickers; the base-blob fast path is used
  only for a single full-opacity normal raster with no visible overlays and no visible background,
  because a transparent clean plate reveals the background below it)
  and `psdExport` (same plan; hidden layers preserved with `hidden: true`, locked layers
  `protected.all`, opacity/blend written) all consume it.
- **Layers panel**: `LayersPanel` renders the topmost-first list with select, show/hide, lock,
  opacity, drag reorder, rename and delete; selection stays in sync with canvas text/image
  selection. Base layers are not deletable; locked layers block delete, rename, reorder and
  opacity edits (locked text layers also ignore the canvas Delete shortcut, context-menu delete
  and Rasterize, with the floating toolbar disabling both actions), and locked sticker layers
  disable edits in `ImageLayerSettings`. Undo/redo syncs restored runtime properties back into
  the tree (`syncLayerTreeFromScene`) before reconciling; layer deletion undo also carries the
  pre-delete tree so the restored node keeps its custom name and stack position. Deleting a
  sticker revokes its runtime object URL, and Studio revokes uploaded sticker URLs on page switch
  and unmount.
- **Phase 1 limits**: see `docs/development/known-limitations.md`.

## What this doc intentionally omits

Component props, hook signatures, CSS tokens, and state-machine internals. Those are cheaper to read
from the components themselves and change too often to keep prose true.
