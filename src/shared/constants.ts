/**
 * Centralized constants for Kites extension.
 */

export const CLOUDFLARE_WORKER_BASE_URL = 'https://api.12094852.xyz';
export const CLOUDFLARE_TRANSLATE_DEFAULT_ENDPOINT = `${CLOUDFLARE_WORKER_BASE_URL}/v1/chat/completions`;
export const CLOUDFLARE_QUOTA_DEFAULT_ENDPOINT = `${CLOUDFLARE_WORKER_BASE_URL}/v1/quota`;
export const CLOUDFLARE_TRANSLATE_MODEL = 'kites-translation';

/**
 * Single Source of Truth for chrome.storage.local keys across all extension contexts
 * (Background Service Worker, Popup, Offscreen Document, Content Scripts).
 */
export const STORAGE_KEYS = {
  POPUP_STATE: 'popupState',
  AUTH_TOKEN: 'kites_oauth_auth_token',
  AUTH_EXPIRES_AT: 'kites_oauth_token_expires_at',
  WEBGPU_SUPPORTED: 'hardware_webgpu_supported',
  ACTIVE_COLOR_ID: 'activeColorId',
  /** In-progress Custom API form drafts keyed by target (`new` or an existing API id). */
  CUSTOM_API_DRAFT: 'customApiDraft',
  /** Reader resume positions keyed by canonical chapter scope id. */
  READER_PROGRESS: 'kites_reader_progress',
  /** Set to true to log one line per OCR block in the pipeline stage audit (debugging aid). */
  DEBUG_PIPELINE_AUDIT: 'kites_debug_pipeline_audit',
} as const;

/**
 * localStorage key holding the Studio sidebar widths and collapsed state.
 *
 * Layout is a synchronous, UI-only preference local to the Studio page, so it is not part of
 * `STORAGE_KEYS` (`chrome.storage.local`, shared with background/popup).
 */
export const STUDIO_PANEL_LAYOUT_STORAGE_KEY = 'kites_studio_panel_layout';

/**
 * Single Source of Truth for `chrome.storage.session` keys.
 *
 * Session storage is in-memory and cleared on browser restart or extension reload. Content scripts
 * and the offscreen document cannot read it; the background owns every read and write.
 */
export const SESSION_STORAGE_KEYS = {
  /** Map of live chapter story-context sessions keyed by `buildStoryContextKey` (PR 2). */
  STORY_CONTEXT_SESSION: 'kites_story_context_session',
} as const;

/**
 * CacheStorage cache names WebLLM writes model artifacts into.
 *
 * The scope string is used verbatim as the cache name by WebLLM's `createScopedArtifactCache`.
 * Single source of truth for deletion; the names are part of the library's on-disk contract.
 */
export const WEBLLM_CACHE_SCOPES = ['webllm/model', 'webllm/config', 'webllm/wasm'] as const;

/**
 * Canonical Typesetting Modes supported across pipeline and Studio.
 * Derived from Single Source of Truth as per AGENTS.md rules.
 */
export const TYPESET_MODES = ['contour', 'balloon', 'simple'] as const;
export type TypesetMode = (typeof TYPESET_MODES)[number];
export const DEFAULT_TYPESET_MODE: TypesetMode = 'contour';

/**
 * Modes that cannot fit anything without a detected bubble chamber polygon. Region text that
 * never had a bubble contour (captions, narration, free text) must not be offered these.
 */
export const CONTOUR_REQUIRED_TYPESET_MODES = ['contour'] as const satisfies readonly TypesetMode[];

/**
 * Lists the typeset modes an object may use, derived from the canonical {@link TYPESET_MODES}
 * catalog so the UI, the editing fallback and any future consumer cannot drift apart.
 *
 * @param hasBubbleContour - Whether the object carries detected bubble contour evidence.
 * @returns Canonical modes this object can actually fit with.
 */
export function availableTypesetModes(hasBubbleContour: boolean): TypesetMode[] {
  if (hasBubbleContour) return [...TYPESET_MODES];
  return TYPESET_MODES.filter(
    (mode) => !(CONTOUR_REQUIRED_TYPESET_MODES as readonly TypesetMode[]).includes(mode)
  );
}

export const SUPPORTED_STUDIO_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/avif',
] as const;

export const SUPPORTED_STUDIO_FILE_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.avif',
] as const;

/**
 * HTML file-input `accept` attribute string forcing OS file picker to only allow supported images.
 */
export const STUDIO_IMAGE_INPUT_ACCEPT = 'image/png,image/jpeg,image/webp,image/avif,.png,.jpg,.jpeg,.webp,.avif';


