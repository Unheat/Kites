import { STORAGE_KEYS } from '../../shared/constants';
import {
  isCustomApiProvider,
  isStructuredOutputModeId,
  supportsStructuredOutputSelection,
  type StructuredOutputModeId,
} from '../../shared/customApi';
import type { CustomApiConfig } from '../../shared/types';

/** Draft target id used while the form creates a new API. */
export const NEW_CUSTOM_API_DRAFT_TARGET = 'new';

/** Delay before an edited form writes its draft to `chrome.storage.local`. */
export const CUSTOM_API_DRAFT_SAVE_DELAY_MS = 250;

/** Runtime message asking an already-open side panel to show the Custom API form. */
export const OPEN_CUSTOM_API_SIDEPANEL_MESSAGE = 'OPEN_CUSTOM_API_SIDEPANEL';

/** Extension-relative document that hosts the browser side panel UI. */
export const SIDE_PANEL_DOCUMENT = 'sidepanel.html';

/** Maximum custom prompt length accepted by the form and saved configuration. */
const CUSTOM_PROMPT_MAX_LENGTH = 4000;

/** Query parameter that opens the popup UI directly on the Custom API form. */
const CUSTOM_API_PANEL_QUERY = 'panel';

/** Query value selecting the Custom API panel. */
const CUSTOM_API_PANEL_VALUE = 'custom-api';

/** Query parameter naming the draft target to open in the Custom API panel. */
const CUSTOM_API_DRAFT_QUERY = 'draft';

/** In-progress Custom API form values persisted while the popup is open. */
export interface CustomApiFormDraft {
  provider: CustomApiConfig['provider'];
  modelName: string;
  apiKey: string;
  baseUrl: string;
  customPrompt: string;
  showAdvanced: boolean;
  outputModeOverride: StructuredOutputModeId | null;
  storyContextEnabled: boolean;
  contextWindow: string;
  storyContextTokenBudget: string;
  maxInputTokens: string;
  maxOutputTokens: string;
  updatedAt: number;
}

/** Persisted draft map keyed by target (`new` or an existing API id). */
export type CustomApiDrafts = Record<string, CustomApiFormDraft>;

/** Form values before the storage timestamp is attached. */
export type CustomApiFormDraftInput = Omit<CustomApiFormDraft, 'updatedAt'>;

/** Serializes read-modify-write cycles so concurrent forms cannot drop each other's drafts. */
let draftWriteQueue: Promise<void> = Promise.resolve();

/**
 * Resolves the draft target for a form session.
 *
 * @param initialApi - Existing configuration being edited, if any.
 * @returns The API id for edits, or `new` when creating an API.
 */
export function customApiDraftTarget(initialApi?: Pick<CustomApiConfig, 'id'>): string {
  return initialApi?.id ?? NEW_CUSTOM_API_DRAFT_TARGET;
}

/**
 * Checks whether a new-API draft carries no user input worth restoring.
 *
 * @param draft - Draft values without the storage timestamp.
 * @returns True when every field is still at its blank default.
 */
export function isCustomApiDraftBlank(draft: CustomApiFormDraftInput): boolean {
  return (
    draft.provider === 'openai' &&
    !draft.modelName.trim() &&
    !draft.apiKey.trim() &&
    !draft.baseUrl.trim() &&
    !draft.customPrompt.trim() &&
    !draft.showAdvanced &&
    draft.outputModeOverride === null &&
    !draft.storyContextEnabled &&
    !draft.contextWindow.trim() &&
    !draft.storyContextTokenBudget.trim() &&
    !draft.maxInputTokens.trim() &&
    !draft.maxOutputTokens.trim()
  );
}

/**
 * Validates and normalizes one persisted draft at the storage boundary.
 *
 * @param value - Unknown value read from `chrome.storage.local`.
 * @returns A normalized draft, or undefined when the entry is malformed.
 */
export function normalizeCustomApiDraft(value: unknown): CustomApiFormDraft | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const draft = value as Partial<CustomApiFormDraft>;
  if (!isCustomApiProvider(draft.provider)) return undefined;
  const provider = draft.provider;
  const outputModeOverride =
    supportsStructuredOutputSelection(provider) && isStructuredOutputModeId(draft.outputModeOverride)
      ? draft.outputModeOverride
      : null;
  return {
    provider,
    modelName: typeof draft.modelName === 'string' ? draft.modelName : '',
    apiKey: typeof draft.apiKey === 'string' ? draft.apiKey : '',
    baseUrl: typeof draft.baseUrl === 'string' ? draft.baseUrl : '',
    customPrompt:
      typeof draft.customPrompt === 'string'
        ? draft.customPrompt.slice(0, CUSTOM_PROMPT_MAX_LENGTH)
        : '',
    showAdvanced: draft.showAdvanced === true,
    outputModeOverride,
    storyContextEnabled: draft.storyContextEnabled === true,
    contextWindow: typeof draft.contextWindow === 'string' ? draft.contextWindow : '',
    storyContextTokenBudget:
      typeof draft.storyContextTokenBudget === 'string' ? draft.storyContextTokenBudget : '',
    maxInputTokens: typeof draft.maxInputTokens === 'string' ? draft.maxInputTokens : '',
    maxOutputTokens: typeof draft.maxOutputTokens === 'string' ? draft.maxOutputTokens : '',
    updatedAt:
      typeof draft.updatedAt === 'number' && Number.isFinite(draft.updatedAt) && draft.updatedAt >= 0
        ? draft.updatedAt
        : 0,
  };
}

/**
 * Reads the storage area that owns drafts, when the extension context exposes it.
 *
 * @returns The local storage area, or undefined outside an extension page.
 */
function draftStorage(): chrome.storage.LocalStorageArea | undefined {
  return typeof chrome !== 'undefined' ? chrome.storage?.local : undefined;
}

/**
 * Reads and normalizes the draft map, letting storage errors propagate to the caller.
 *
 * @returns The normalized draft map.
 */
async function readDraftsStrict(): Promise<CustomApiDrafts> {
  const storage = draftStorage();
  if (!storage) return {};
  const data = await storage.get(STORAGE_KEYS.CUSTOM_API_DRAFT);
  const raw = data?.[STORAGE_KEYS.CUSTOM_API_DRAFT];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const drafts: CustomApiDrafts = {};
  for (const [target, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!target.trim()) continue;
    const draft = normalizeCustomApiDraft(value);
    if (draft) drafts[target] = draft;
  }
  return drafts;
}

/**
 * Queues one storage mutation behind earlier draft writes.
 *
 * @param task - Storage mutation to run in order.
 * @returns A promise that settles when the queued task finishes.
 */
function enqueueDraftWrite(task: () => Promise<void>): Promise<void> {
  const next = draftWriteQueue.catch(() => undefined).then(task);
  draftWriteQueue = next.catch(() => undefined);
  return next;
}

/**
 * Reads every persisted Custom API form draft.
 *
 * @returns The normalized draft map; empty when storage is unavailable or unreadable.
 */
export async function readCustomApiDrafts(): Promise<CustomApiDrafts> {
  try {
    return await readDraftsStrict();
  } catch (error) {
    console.warn('[CustomApiDraft] Failed to read drafts:', error);
    return {};
  }
}

/**
 * Reads the draft for one form target.
 *
 * @param target - `new` or an existing API id.
 * @returns The stored draft, or undefined when none exists.
 */
export async function readCustomApiDraft(target: string): Promise<CustomApiFormDraft | undefined> {
  const drafts = await readCustomApiDrafts();
  return drafts[target];
}

/**
 * Persists one form draft without touching drafts for other targets.
 *
 * A stored draft with a newer edit timestamp wins, so two mounted forms for the same target
 * cannot overwrite the later user edit regardless of which one flushes first.
 *
 * @param target - `new` or an existing API id.
 * @param draft - Current form values.
 * @param updatedAt - Edit timestamp; defaults to now.
 * @returns A promise that settles after the write attempt.
 */
export function saveCustomApiDraft(
  target: string,
  draft: CustomApiFormDraftInput,
  updatedAt: number = Date.now()
): Promise<void> {
  const normalized = normalizeCustomApiDraft({ ...draft, updatedAt });
  if (!normalized) return Promise.resolve();
  return enqueueDraftWrite(async () => {
    const storage = draftStorage();
    if (!storage) return;
    try {
      const drafts = await readDraftsStrict();
      const existing = drafts[target];
      if (existing && existing.updatedAt > normalized.updatedAt) return;
      await storage.set({
        [STORAGE_KEYS.CUSTOM_API_DRAFT]: { ...drafts, [target]: normalized },
      });
    } catch (error) {
      console.error('[CustomApiDraft] Failed to save draft:', error);
    }
  });
}

/**
 * Removes one form draft without touching drafts for other targets.
 *
 * @param target - `new` or an existing API id.
 * @returns A promise that settles after the removal attempt.
 */
export function clearCustomApiDraft(target: string): Promise<void> {
  return enqueueDraftWrite(async () => {
    const storage = draftStorage();
    if (!storage) return;
    try {
      const drafts = await readDraftsStrict();
      if (!(target in drafts)) return;
      delete drafts[target];
      if (Object.keys(drafts).length === 0) {
        await storage.remove(STORAGE_KEYS.CUSTOM_API_DRAFT);
      } else {
        await storage.set({ [STORAGE_KEYS.CUSTOM_API_DRAFT]: drafts });
      }
    } catch (error) {
      console.error('[CustomApiDraft] Failed to clear draft:', error);
    }
  });
}

/**
 * Picks the most recently updated draft that still maps to a valid form target.
 *
 * @param drafts - Persisted draft map.
 * @param customApis - Saved APIs, used to drop drafts for deleted configurations.
 * @returns The newest valid target and draft, or undefined when none applies.
 */
export function findLatestCustomApiDraft(
  drafts: CustomApiDrafts,
  customApis: ReadonlyArray<Pick<CustomApiConfig, 'id'>>
): { target: string; draft: CustomApiFormDraft } | undefined {
  const existingIds = new Set(customApis.map((api) => api.id));
  let latest: { target: string; draft: CustomApiFormDraft } | undefined;
  for (const [target, draft] of Object.entries(drafts)) {
    if (target !== NEW_CUSTOM_API_DRAFT_TARGET && !existingIds.has(target)) continue;
    if (!latest || draft.updatedAt > latest.draft.updatedAt) latest = { target, draft };
  }
  return latest;
}

/**
 * Checks whether an extension page pathname is the side panel document.
 *
 * @param pathname - `window.location.pathname` of the extension page.
 * @returns True when the page is `sidepanel.html`.
 */
export function isSidePanelPath(pathname: string): boolean {
  return pathname.endsWith(`/${SIDE_PANEL_DOCUMENT}`);
}

/**
 * Builds the extension-relative URL that opens the Custom API form in the side panel.
 *
 * @param target - `new` or an existing API id.
 * @returns The `sidepanel.html` path with panel and draft query parameters.
 */
export function buildCustomApiSidePanelPath(target: string): string {
  const params = new URLSearchParams({
    [CUSTOM_API_PANEL_QUERY]: CUSTOM_API_PANEL_VALUE,
    [CUSTOM_API_DRAFT_QUERY]: target,
  });
  return `${SIDE_PANEL_DOCUMENT}?${params.toString()}`;
}

/**
 * Parses the side panel URL query that requests the Custom API panel.
 *
 * @param search - `window.location.search` of the side panel page.
 * @returns The requested draft target, or null when the query does not target the panel.
 */
export function parseCustomApiPanelLink(search: string): { target: string | null } | null {
  const params = new URLSearchParams(search);
  if (params.get(CUSTOM_API_PANEL_QUERY) !== CUSTOM_API_PANEL_VALUE) return null;
  const target = params.get(CUSTOM_API_DRAFT_QUERY)?.trim();
  return { target: target ? target : null };
}
