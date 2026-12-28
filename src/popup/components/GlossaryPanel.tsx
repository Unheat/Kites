import { useState } from 'react';
import { X, BookOpen } from 'lucide-react';
import {
  normalizeGlossaryEntries,
  parseGlossaryFile,
  mergeGlossaryEntries,
  detectGlossaryFormat,
  MAX_GLOSSARY_ENTRIES,
  MAX_GLOSSARY_IMPORT_BYTES,
  type GlossaryEntry,
} from '../../shared/glossary';
import HelpTooltip from './HelpTooltip';
import GlossaryEntryList from './GlossaryEntryList';
import GlossaryEntryEditor from './GlossaryEntryEditor';
import GlossaryImportExport from './GlossaryImportExport';
import {
  EMPTY_GLOSSARY_DRAFT,
  buildGlossaryDraftEntry,
  draftFromGlossaryEntry,
  formatGlossaryImportSummary,
  hasOptionalFields,
  type GlossaryDraft,
  type GlossaryImportMode,
  type GlossaryImportStatus,
} from './glossaryPanelHelpers';
import { useI18n } from '../../shared/i18n';

/**
 * Minimal glossary state slice; the caller owns persistence and complete popup state.
 */
export interface GlossaryPanelProps {
  glossaryEnabled: boolean;
  glossaryEntries: GlossaryEntry[];
  updateState: (patch: {
    glossaryEnabled?: boolean;
    glossaryEntries?: GlossaryEntry[];
  }) => void;
  onClose: () => void;
}

/**
 * Collapsible panel for managing source-to-preferred-translation glossary mappings.
 * Stored in popupState; passed per-request to LLM engines via TranslationOptions.
 * Glossary mappings are treated as untrusted literal data in prompts, never instructions.
 *
 * @param props - Glossary state slice and mutation callback.
 * @returns The rendered glossary management panel.
 */
export default function GlossaryPanel({
  glossaryEnabled,
  glossaryEntries,
  updateState,
  onClose,
}: GlossaryPanelProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<GlossaryDraft>(EMPTY_GLOSSARY_DRAFT);
  const [showDetails, setShowDetails] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [status, setStatus] = useState<GlossaryImportStatus | null>(null);

  const entries = normalizeGlossaryEntries(glossaryEntries);
  const atCapacity = entries.length >= MAX_GLOSSARY_ENTRIES;
  const editing = editingIndex !== null;

  /**
   * Updates one or more draft editor fields.
   * @param patch - Partial draft values to merge.
   * @returns Nothing.
   */
  const updateDraft = (patch: Partial<GlossaryDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
  };

  /**
   * Clears the draft editor and exits edit mode.
   * @returns Nothing.
   */
  const resetDraft = () => {
    setDraft(EMPTY_GLOSSARY_DRAFT);
    setEditingIndex(null);
    setShowDetails(false);
  };

  /**
   * Adds a new mapping or saves the entry currently being edited.
   * Reports duplicate sources and ignores empty drafts.
   * @returns Nothing; persists valid changes through updateState.
   */
  const handleAddOrSave = () => {
    const entry = buildGlossaryDraftEntry(draft);
    if (!entry) return;
    if (editingIndex !== null) {
      if (entries.some((existing, index) => index !== editingIndex && existing.source === entry.source)) {
        setStatus({ kind: 'error', message: t('settings.glossary.duplicateError', { source: entry.source }) });
        return;
      }
      updateState({
        glossaryEntries: entries.map((existing, index) => (index === editingIndex ? entry : existing)),
      });
      resetDraft();
      setStatus(null);
      return;
    }
    if (entries.some((existing) => existing.source === entry.source)) {
      setStatus({ kind: 'error', message: t('settings.glossary.duplicateError', { source: entry.source }) });
      return;
    }
    if (atCapacity) return;
    updateState({ glossaryEntries: [...entries, entry] });
    setDraft(EMPTY_GLOSSARY_DRAFT);
    setStatus(null);
  };

  /**
   * Loads an entry into the draft editor.
   * @param index - Position of the entry to edit.
   * @returns Nothing.
   */
  const handleEdit = (index: number) => {
    const entry = entries[index];
    if (!entry) return;
    setDraft(draftFromGlossaryEntry(entry));
    setEditingIndex(index);
    setShowDetails(hasOptionalFields(entry));
    setStatus(null);
  };

  /**
   * Cancels edit mode and clears the draft.
   * @returns Nothing.
   */
  const handleCancelEdit = () => {
    resetDraft();
    setStatus(null);
  };

  /**
   * Removes a mapping by index and persists the reduced set.
   * @param index - Position of the entry to remove.
   * @returns Nothing; persists the remaining normalized mappings.
   */
  const handleRemove = (index: number) => {
    updateState({ glossaryEntries: entries.filter((_, i) => i !== index) });
    if (editingIndex === index) resetDraft();
    else if (editingIndex !== null && editingIndex > index) setEditingIndex(editingIndex - 1);
  };

  /**
   * Reads, validates, and merges or replaces entries from a selected glossary file.
   * @param file - Selected glossary file.
   * @param mode - Whether to merge with or replace saved entries.
   * @returns Nothing; persists valid imports and reports errors in the status line.
   */
  const handleImportFile = async (file: File, mode: GlossaryImportMode) => {
    if (file.size > MAX_GLOSSARY_IMPORT_BYTES) {
      setStatus({
        kind: 'error',
        message: t('settings.glossary.fileTooLarge', { file: file.name, max: MAX_GLOSSARY_IMPORT_BYTES }),
      });
      return;
    }
    const format = detectGlossaryFormat(file.name);
    if (!format) {
      setStatus({ kind: 'error', message: t('settings.glossary.unsupportedType', { file: file.name }) });
      return;
    }
    try {
      const text = await file.text();
      const parsed = parseGlossaryFile(text, format);
      if (parsed.entries.length === 0) {
        setStatus({ kind: 'info', message: t('settings.glossary.noEntries', { file: file.name }) });
        return;
      }
      if (mode === 'replace') {
        updateState({ glossaryEntries: parsed.entries });
        setStatus({
          kind: 'info',
          message: formatGlossaryImportSummary(
            'replace',
            parsed.entries.length,
            parsed.duplicateCount,
            parsed.droppedCount,
            parsed.truncatedValueCount,
            t
          ),
        });
        return;
      }
      const merged = mergeGlossaryEntries(entries, parsed.entries);
      updateState({ glossaryEntries: merged.entries });
      setStatus({
        kind: 'info',
        message: formatGlossaryImportSummary(
          'merge',
          merged.addedCount,
          parsed.duplicateCount + merged.duplicateCount,
          parsed.droppedCount + merged.droppedCount,
          parsed.truncatedValueCount,
          t
        ),
      });
    } catch (error) {
      setStatus({
        kind: 'error',
        message: t('settings.glossary.importFailed', {
          file: file.name,
          message: error instanceof Error ? error.message : t('settings.glossary.importFailedFallback'),
        }),
      });
    }
  };

  return (
    <div className="bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md p-3">
      {/* Header with toggle and close */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <BookOpen size={16} className="text-[var(--color-muted)]" />
          <span className="font-medium text-sm">{t('settings.glossary.title')}</span>
          <HelpTooltip
            size="sm"
            content={
              <>
                {t('settings.glossary.help')}
                <span className="block mt-1 text-[var(--color-muted)]">
                  {t('settings.glossary.helpCloud')}
                </span>
              </>
            }
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={glossaryEnabled}
            aria-label={t('settings.glossary.enable')}
            onClick={() => updateState({ glossaryEnabled: !glossaryEnabled })}
            className="kites-switch kites-switch-sm"
            data-state={glossaryEnabled ? 'checked' : 'unchecked'}
          >
            <span className="sr-only">{t('settings.glossary.enable')}</span>
            <span className="kites-switch-thumb" />
          </button>
          <button
            aria-label={t('settings.glossary.close')}
            onClick={onClose}
            className="p-1 hover:bg-[var(--color-dust)] hover:bg-opacity-30 rounded cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <GlossaryEntryList entries={entries} onEdit={handleEdit} onRemove={handleRemove} />

      <GlossaryEntryEditor
        draft={draft}
        editing={editing}
        atCapacity={atCapacity}
        showDetails={showDetails}
        onChange={updateDraft}
        onToggleDetails={() => setShowDetails((open) => !open)}
        onSubmit={handleAddOrSave}
        onCancelEdit={handleCancelEdit}
      />

      {/* Capacity indicator */}
      {entries.length > 0 && (
        <p className="text-[10px] text-[var(--color-muted)] mt-1.5 text-right">
          {t('settings.glossary.entriesCount', { count: entries.length, max: MAX_GLOSSARY_ENTRIES })}
        </p>
      )}

      <GlossaryImportExport
        entries={entries}
        status={status}
        onImport={(file, mode) => { void handleImportFile(file, mode); }}
      />
    </div>
  );
}
