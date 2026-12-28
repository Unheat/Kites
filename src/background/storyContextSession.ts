/**
 * storyContextSession.ts
 *
 * Background-owned live chapter story-context sessions stored in `chrome.storage.session`.
 * Content scripts, popup and offscreen never read session storage directly; they route through
 * the background handlers.
 */

import { SESSION_STORAGE_KEYS } from '../shared/constants';
import {
  MAX_STORY_CONTEXT_SESSION_ENTRIES,
  normalizeStoryContextNote,
} from '../shared/storyContext';
import { parseStoryContextKey } from './storyContextScope';

/** One live chapter session entry. */
export interface StoryContextSessionEntry {
  /** Normalized user-authored chapter note. */
  note: string;
  /** Epoch ms of the last edit. */
  updatedAt: number;
  /** Source of the note; v1 always manual. */
  source: 'manual' | 'auto';
  /** Studio project linked explicitly by the user (no URL auto-linking). */
  projectId?: number;
  /** v2 rolling summary; absent in v1. */
  summary?: string;
  /** v2 last job id included in the rolling summary. */
  summaryThroughJobId?: number;
  /** v2 epoch ms of the last summary update. */
  summaryUpdatedAt?: number;
}

/** Map of live chapter session keys to their entries. */
export type StoryContextSessionMap = Record<string, StoryContextSessionEntry>;

/** Whether the one-time unavailable warning has been logged. */
let sessionUnavailableWarned = false;

/** Serializes read-modify-write session mutations so concurrent edits cannot clobber each other. */
let sessionMutationChain: Promise<unknown> = Promise.resolve();

/**
 * Validates and normalizes one session entry.
 *
 * @param value - Unknown entry value.
 * @returns Normalized entry, or undefined when malformed or empty.
 */
export function normalizeStoryContextSessionEntry(value: unknown): StoryContextSessionEntry | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const note = normalizeStoryContextNote(raw.note);
  const summary = normalizeStoryContextNote(raw.summary);
  const projectId = typeof raw.projectId === 'number' && Number.isInteger(raw.projectId) && raw.projectId >= 1
    ? raw.projectId
    : undefined;
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
    ? raw.updatedAt
    : 0;
  const source = raw.source === 'auto' ? 'auto' : 'manual';
  const summaryThroughJobId = typeof raw.summaryThroughJobId === 'number'
    && Number.isInteger(raw.summaryThroughJobId)
    && raw.summaryThroughJobId >= 1
    ? raw.summaryThroughJobId
    : undefined;
  const summaryUpdatedAt = typeof raw.summaryUpdatedAt === 'number'
    && Number.isFinite(raw.summaryUpdatedAt)
    && raw.summaryUpdatedAt >= 0
    ? raw.summaryUpdatedAt
    : undefined;
  if (!note && !summary && projectId === undefined) return undefined;
  return {
    note,
    updatedAt,
    source,
    ...(projectId !== undefined ? { projectId } : {}),
    ...(summary ? { summary } : {}),
    ...(summaryThroughJobId !== undefined ? { summaryThroughJobId } : {}),
    ...(summaryUpdatedAt !== undefined ? { summaryUpdatedAt } : {}),
  };
}

/**
 * Validates and normalizes the stored session map, keeping the newest entries.
 *
 * @param value - Unknown stored value.
 * @returns Normalized map capped at {@link MAX_STORY_CONTEXT_SESSION_ENTRIES}.
 */
export function normalizeStoryContextSessionMap(value: unknown): StoryContextSessionMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const entries: Array<[string, StoryContextSessionEntry]> = [];
  for (const [key, rawEntry] of Object.entries(value as Record<string, unknown>)) {
    if (!parseStoryContextKey(key)) continue;
    const entry = normalizeStoryContextSessionEntry(rawEntry);
    if (entry) entries.push([key, entry]);
  }
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt || a[0].localeCompare(b[0]));
  const result: StoryContextSessionMap = {};
  for (const [key, entry] of entries.slice(0, MAX_STORY_CONTEXT_SESSION_ENTRIES)) {
    result[key] = entry;
  }
  return result;
}

/**
 * Checks whether `chrome.storage.session` is available in this browser context.
 *
 * Logs one warning the first time the API is missing.
 *
 * @returns True when session storage can be read and written.
 */
export function isStoryContextSessionAvailable(): boolean {
  const available = typeof chrome !== 'undefined'
    && typeof chrome.storage?.session?.get === 'function'
    && typeof chrome.storage?.session?.set === 'function';
  if (!available && !sessionUnavailableWarned) {
    sessionUnavailableWarned = true;
    console.warn('[Background] chrome.storage.session is unavailable; live story context is disabled.');
  }
  return available;
}

/**
 * Reads and normalizes the live session map.
 *
 * @returns Session map; empty when unavailable or malformed.
 */
export async function readStoryContextSessionMap(): Promise<StoryContextSessionMap> {
  if (!isStoryContextSessionAvailable()) return {};
  try {
    const data = await chrome.storage.session.get(SESSION_STORAGE_KEYS.STORY_CONTEXT_SESSION);
    return normalizeStoryContextSessionMap(data?.[SESSION_STORAGE_KEYS.STORY_CONTEXT_SESSION]);
  } catch (error) {
    console.warn('[Background] Failed to read story-context session:', error);
    return {};
  }
}

/**
 * Writes the normalized live session map.
 *
 * @param map - Session map to persist.
 * @returns True when the write succeeded.
 */
export async function writeStoryContextSessionMap(map: StoryContextSessionMap): Promise<boolean> {
  if (!isStoryContextSessionAvailable()) return false;
  try {
    await chrome.storage.session.set({
      [SESSION_STORAGE_KEYS.STORY_CONTEXT_SESSION]: normalizeStoryContextSessionMap(map),
    });
    return true;
  } catch (error) {
    console.warn('[Background] Failed to write story-context session:', error);
    return false;
  }
}

/**
 * Runs a serialized read-modify-write mutation over the live session map.
 *
 * @param mutator - Receives the current map and returns the next map plus a result.
 * @returns The mutator's result.
 */
export function mutateStoryContextSession<T>(
  mutator: (map: StoryContextSessionMap) => { map: StoryContextSessionMap; result: T },
): Promise<T> {
  const run = async (): Promise<T> => {
    const current = await readStoryContextSessionMap();
    const { map, result } = mutator(current);
    await writeStoryContextSessionMap(map);
    return result;
  };
  const next = sessionMutationChain.then(run, run);
  sessionMutationChain = next.catch(() => undefined);
  return next;
}
