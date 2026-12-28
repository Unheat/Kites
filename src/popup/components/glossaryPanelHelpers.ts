import {
  normalizeGlossaryEntries,
  parseGlossaryAliases,
  MAX_GLOSSARY_ENTRIES,
  type GlossaryEntry,
  type GlossaryOrigin,
} from '../../shared/glossary';
import type { TranslateFn } from '../../shared/i18n';

/** Draft values for the add/edit glossary form. */
export interface GlossaryDraft {
  source: string;
  target: string;
  category: string;
  gender: string;
  aliases: string;
  description: string;
  origin: '' | GlossaryOrigin;
}

/** Empty draft used after adding or cancelling an edit. */
export const EMPTY_GLOSSARY_DRAFT: GlossaryDraft = {
  source: '',
  target: '',
  category: '',
  gender: '',
  aliases: '',
  description: '',
  origin: '',
};

/** Import behavior when a file is selected. */
export type GlossaryImportMode = 'merge' | 'replace';

/** Status line shown below the import/export toolbar. */
export interface GlossaryImportStatus {
  kind: 'info' | 'error';
  message: string;
}

/**
 * Loads an existing entry into the draft editor.
 * @param entry - Entry being edited.
 * @returns Draft state with aliases joined for the comma-separated input.
 */
export function draftFromGlossaryEntry(entry: GlossaryEntry): GlossaryDraft {
  return {
    source: entry.source,
    target: entry.target,
    category: entry.category ?? '',
    gender: entry.gender ?? '',
    aliases: (entry.aliases ?? []).join(', '),
    description: entry.description ?? '',
    origin: entry.origin ?? '',
  };
}

/**
 * Normalizes draft editor fields into a glossary entry.
 * @param draft - Current draft values.
 * @returns Normalized entry, or null when source/target are empty.
 */
export function buildGlossaryDraftEntry(draft: GlossaryDraft): GlossaryEntry | null {
  const raw: Record<string, unknown> = {
    source: draft.source,
    target: draft.target,
  };
  if (draft.category.trim()) raw.category = draft.category;
  if (draft.gender.trim()) raw.gender = draft.gender;
  const aliases = parseGlossaryAliases(draft.aliases);
  if (aliases.length > 0) raw.aliases = aliases;
  if (draft.description.trim()) raw.description = draft.description;
  if (draft.origin) raw.origin = draft.origin;
  return normalizeGlossaryEntries([raw])[0] ?? null;
}

/**
 * Checks whether an entry carries any optional metadata field.
 * @param entry - Glossary entry to inspect.
 * @returns True when at least one optional field is populated.
 */
export function hasOptionalFields(entry: GlossaryEntry): boolean {
  return Boolean(entry.category || entry.gender || entry.aliases?.length || entry.description || entry.origin);
}

/**
 * Builds a concise import result message for the panel status line.
 * @param mode - Whether the import merged into or replaced saved entries.
 * @param added - Number of entries added or replaced.
 * @param duplicates - Number of duplicate entries skipped.
 * @param dropped - Number of entries dropped by the entry cap.
 * @param truncated - Number of values shortened by field caps.
 * @param t - Active translator function.
 * @returns User-readable summary sentence.
 */
export function formatGlossaryImportSummary(
  mode: GlossaryImportMode,
  added: number,
  duplicates: number,
  dropped: number,
  truncated: number,
  t: TranslateFn
): string {
  const details: string[] = [];
  if (duplicates > 0) details.push(t('settings.glossary.importSummary.duplicates', { count: duplicates }));
  if (dropped > 0) {
    details.push(t('settings.glossary.importSummary.dropped', { count: dropped, limit: MAX_GLOSSARY_ENTRIES }));
  }
  if (truncated > 0) details.push(t('settings.glossary.importSummary.truncated', { count: truncated }));
  const suffix = details.length > 0 ? ` (${details.join('; ')})` : '';
  if (added === 0) return t('settings.glossary.importSummary.noNew', { suffix });
  const summaryKey = mode === 'merge' ? 'imported' : 'replaced';
  return t(`settings.glossary.importSummary.${summaryKey}`, { count: added, suffix });
}
