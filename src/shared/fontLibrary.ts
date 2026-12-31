/**
 * fontLibrary.ts
 * On-demand font library: catalog downloads with pinned-hash verification, user file
 * imports, IndexedDB persistence, and FontFace registration in the current document.
 * The offscreen bake document registers persisted faces at boot so typeset measurement
 * always sees the exact bytes the selection refers to.
 */

import { db } from '../db';
import type { FontRecord } from '../db';
import { FONT_CATALOG, type FontCatalogEntry } from './fontCatalog';

/** A font face available in the current document. */
export interface InstalledFont {
  id: string;
  family: string;
  label: string;
  source: 'catalog' | 'import';
}

/** Stable failure kinds exposed by the font library for localized UI messages. */
export type FontLibraryErrorCode =
  | 'http-error'
  | 'integrity-failed'
  | 'network-error'
  | 'invalid-font'
  | 'read-failed'
  | 'persist-failed';

/**
 * Font library failure carrying a stable machine-readable code.
 *
 * The `message` stays an internal English diagnostic; UI callers map `code`
 * (and `status` for HTTP failures) to localized catalog strings.
 */
export class FontLibraryError extends Error {
  /** Stable failure kind used to select a localized message. */
  readonly code: FontLibraryErrorCode;
  /** HTTP status code for `http-error` failures. */
  readonly status?: number;
  /** Font family involved in the failure, when known. */
  readonly family?: string;

  /**
   * Creates a coded font library error.
   *
   * @param code - Stable failure kind.
   * @param message - Internal diagnostic message.
   * @param options - Optional HTTP status, font family, and underlying cause.
   */
  constructor(
    code: FontLibraryErrorCode,
    message: string,
    options: { status?: number; family?: string; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'FontLibraryError';
    this.code = code;
    this.status = options.status;
    this.family = options.family;
  }
}

const registeredFamilies = new Set<string>();
const registeredFaces = new Map<string, FontFace>();
let registrationPromise: Promise<void> | null = null;

/**
 * Registers raw bytes as a document font face under the given family name.
 * Idempotent per family within the document.
 *
 * @param family - CSS family name to register under.
 * @param data - Raw font bytes (woff2/ttf/otf).
 * @returns Resolves when the face is loaded and added to document.fonts.
 */
export async function registerFontFace(family: string, data: ArrayBuffer): Promise<void> {
  if (registeredFamilies.has(family)) return;
  let face: FontFace;
  try {
    face = new FontFace(family, data);
    await face.load();
  } catch (error) {
    throw new FontLibraryError('invalid-font', `Invalid font data for "${family}".`, { family, cause: error });
  }
  document.fonts.add(face);
  registeredFamilies.add(family);
  registeredFaces.set(family, face);
}

/**
 * Registers every persisted library font in the current document. Safe to call
 * repeatedly; the work is shared across callers via a single in-flight promise.
 *
 * @returns Resolves when all persisted faces are registered (failures logged per face).
 */
export function ensureFontsRegistered(): Promise<void> {
  registrationPromise ??= (async () => {
    const records = await db.fonts.toArray();
    for (const record of records) {
      try {
        await registerFontFace(record.family, record.data);
      } catch (err) {
        console.warn(`[FontLibrary] Failed to register persisted font "${record.family}":`, err);
      }
    }
  })();
  return registrationPromise;
}

/** Generic CSS families with no downloadable face; nothing to request for them. */
const GENERIC_FAMILIES = new Set([
  'sans-serif', 'serif', 'monospace', 'cursive', 'fantasy',
  'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded',
  'emoji', 'math', 'fangsong',
]);

/**
 * Requests every font family referenced by the given CSS stacks so canvas text can
 * paint with them. Canvas `fillText` never triggers webfont loading: CSS `@font-face`
 * presets (Kites Comic, CC Wild Words, Patrick Hand SC) stay unloaded until some DOM
 * text asks for them, and library faces only exist after ensureFontsRegistered().
 * `document.fonts.ready` alone is insufficient — it only waits for loads already
 * triggered, so each family is requested explicitly first.
 *
 * @param stacks - CSS font-family stacks (comma-separated family lists allowed).
 * @returns Resolves when every requested face has loaded or failed. Failures are
 *          non-fatal: a missing family simply falls back down its CSS stack.
 */
export async function preloadFontFamilies(stacks: Iterable<string>): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts) return;
  const families = new Set<string>();
  for (const stack of stacks) {
    for (const part of stack.split(',')) {
      const family = part.trim().replace(/^["']|["']$/g, '');
      if (family && !GENERIC_FAMILIES.has(family.toLowerCase())) families.add(family);
    }
  }
  await Promise.all(
    Array.from(families, (family) =>
      // Dialogue weights vary per box; request both so bold boxes don't fall back.
      Promise.all([
        document.fonts.load(`16px "${family}"`).catch(() => {}),
        document.fonts.load(`bold 16px "${family}"`).catch(() => {}),
      ]),
    ),
  );
  await document.fonts.ready;
}

/**
 * Computes the hex SHA-256 of raw bytes (catalog downloads are pinned to hashes).
 *
 * @param data - Downloaded font bytes.
 * @returns Lowercase hex digest.
 */
export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Downloads a catalog font, verifies its pinned SHA-256, persists it, and registers
 * it in the current document.
 *
 * @param entry - Catalog entry to download.
 * @returns Resolves with the installed descriptor.
 * @throws When the download fails or the bytes do not match the pinned hash.
 */
export async function downloadCatalogFont(entry: FontCatalogEntry): Promise<InstalledFont> {
  let response: Response;
  try {
    response = await fetch(entry.url);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new FontLibraryError('network-error', `Font download failed for "${entry.family}": ${detail}`, {
      family: entry.family,
      cause: error,
    });
  }
  if (!response.ok) {
    throw new FontLibraryError(
      'http-error',
      `Font download failed (HTTP ${response.status}) for "${entry.family}".`,
      { status: response.status, family: entry.family },
    );
  }
  let data: ArrayBuffer;
  try {
    data = await response.arrayBuffer();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new FontLibraryError('network-error', `Font download failed for "${entry.family}": ${detail}`, {
      family: entry.family,
      cause: error,
    });
  }
  const hash = await sha256Hex(data);
  if (hash !== entry.sha256) {
    throw new FontLibraryError(
      'integrity-failed',
      `Font integrity check failed for "${entry.family}" — refusing to install unverified bytes.`,
      { family: entry.family },
    );
  }
  const record: FontRecord = {
    id: entry.id,
    family: entry.family,
    label: entry.label,
    source: 'catalog',
    data,
    addedAt: Date.now(),
  };
  try {
    await db.fonts.put(record);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new FontLibraryError('persist-failed', `Failed to save font "${entry.family}": ${detail}`, {
      family: entry.family,
      cause: error,
    });
  }
  await registerFontFace(record.family, record.data);
  return { id: record.id, family: record.family, label: record.label, source: 'catalog' };
}

/**
 * Validates and imports a user-provided font file. The bytes must parse as a real
 * font face (FontFace.load rejects otherwise); import fonts render only on machines
 * that carry them, which pickers must surface as a caveat.
 *
 * @param file - Font file (.woff2/.woff/.ttf/.otf) chosen by the user.
 * @returns Resolves with the installed descriptor.
 * @throws When the file is not a loadable font or cannot be persisted.
 */
export async function importFontFile(file: File): Promise<InstalledFont> {
  let data: ArrayBuffer;
  try {
    data = await file.arrayBuffer();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new FontLibraryError('read-failed', `Failed to read font file "${file.name}": ${detail}`, {
      cause: error,
    });
  }
  const family = file.name.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9 _-]/g, '_').trim() || 'Imported Font';
  // Validation gate: a file that cannot shape as a font never enters the library.
  try {
    const probe = new FontFace(family, data);
    await probe.load();
  } catch (error) {
    throw new FontLibraryError('invalid-font', `Invalid font data for "${family}".`, { family, cause: error });
  }
  const record: FontRecord = {
    id: `import-${family.replace(/\s+/g, '_')}-${Date.now()}`,
    family,
    label: family,
    source: 'import',
    data,
    addedAt: Date.now(),
  };
  try {
    await db.fonts.put(record);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new FontLibraryError('persist-failed', `Failed to save font "${family}": ${detail}`, {
      family,
      cause: error,
    });
  }
  await registerFontFace(record.family, record.data);
  return { id: record.id, family: record.family, label: record.label, source: 'import' };
}

/**
 * Deletes a persisted font and unregisters its face from the current document.
 * Any text still selecting the family silently falls back.
 *
 * @param id - Library record id.
 */
export async function deleteFont(id: string): Promise<void> {
  const record = await db.fonts.get(id);
  await db.fonts.delete(id);
  if (record) {
    const face = registeredFaces.get(record.family);
    if (face) document.fonts.delete(face);
    registeredFaces.delete(record.family);
    registeredFamilies.delete(record.family);
  }
}

/**
 * Lists installed library fonts and the catalog entries not yet downloaded.
 *
 * @returns Installed descriptors plus pending catalog entries for pickers.
 */
export async function listLibrary(): Promise<{ installed: InstalledFont[]; pending: FontCatalogEntry[] }> {
  await ensureFontsRegistered();
  const records = await db.fonts.toArray();
  const installed = records
    .map((record) => ({ id: record.id, family: record.family, label: record.label, source: record.source }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const installedFamilies = new Set(installed.map((f) => f.family));
  const pending = FONT_CATALOG.filter((entry) => !installedFamilies.has(entry.family));
  return { installed, pending };
}
