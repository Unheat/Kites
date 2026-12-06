# ADR-015: Default Bubble Detection to YOLO with Recoverable Model Downloads

## Status
Accepted

## Date
2026-11-27

## Context

ADR-012 made `off` the bubble-mode default to ensure default-path features never depended on a tier the user had not enabled. The current product decision is to make the YOLO-backed neural tier the standard bubble behavior. YOLO weights are downloaded at runtime, so network loss during installation must not leave a permanently broken cached model or make the translation pipeline fail. PaddleOCR is also required for the default OCR path and already retries installation on a later extension start, but Cache API presence alone cannot distinguish a complete model from a truncated response.

Users also need to reclaim storage for optional PaddleOCR and colorization weights. WebLLM deletion already demonstrates the confirmation and status-update interaction, but ONNX assets have separate family caches and lifecycle managers.

## Decision

1. Set `neural` as the default bubble mode and prefetch `bubble-yolo` on extension install/update and browser startup using the acknowledged offscreen download queue.
2. Keep `off` as an explicit user choice and as the per-run fallback when neural model initialization fails. Do not silently substitute heuristic detection. Startup checks/retries missing weights on the next extension/browser start.
3. Keep model cache entries only after successful HTTP validation and complete body consumption. Use bounded retries for ONNX asset fetches and compare the received byte count against `Content-Length` when provided. Incomplete cached entries are evicted before returning an error.
4. Offer deletion for PaddleOCR and colorization ONNX assets with explicit family/category routing and lifecycle cleanup before cache removal. Do not expose YOLO deletion, preserving the new default model's availability.
5. Keep model files in their existing versioned Cache API stores; do not move them into `chrome.storage`.

## Consequences

- Users who have never selected a bubble mode receive `neural`; an explicitly saved `off` remains `off` through normalization.
- A network outage can delay installation, but bounded retries, visible download errors, and later startup retries provide recovery without a persistent poisoned cache entry.
- The page pipeline remains usable if YOLO is unavailable, though bubble geometry is skipped for that run.
- OCR and color model deletion must unload their resident engine before clearing cached bytes; YOLO remains non-deletable through UI and message validation.
- `src/shared/bubbleTiers.ts` is the canonical mode catalog; UI choices and validation derive from it.

## Alternatives Considered

### Keep `off` as the default

Rejected because product intent is now to make model-backed bubble detection the standard behavior. The availability risk is handled explicitly through prefetch, retry and per-run `off` fallback.

### Switch to heuristic when YOLO is unavailable

Rejected because it would silently change the selected behavior and make the default route dependent on an unselected alternative tier.

### Store download progress or model bytes in extension settings

Rejected because Cache API is already the established persistent store for ONNX weights; settings remain small configuration state.

### Allow YOLO deletion with automatic reinstall

Rejected because it could repeatedly remove the model underlying the new default, creating a confusing install/delete loop.

## Supersedes

This ADR supersedes ADR-012 Decision 4 only with respect to the default bubble mode. ADR-012's invariant remains: no path may silently invoke another bubble tier when the selected/effective mode is `off`, and default-path behavior must not rely on bubble-tier output.