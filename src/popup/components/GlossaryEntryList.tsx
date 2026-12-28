import { Pencil, Trash2 } from 'lucide-react';
import type { GlossaryEntry } from '../../shared/glossary';
import { useI18n } from '../../shared/i18n';

/** Props for the saved glossary entry list. */
export interface GlossaryEntryListProps {
  entries: readonly GlossaryEntry[];
  onEdit: (index: number) => void;
  onRemove: (index: number) => void;
}

/**
 * Renders saved glossary entries with metadata badges and edit/remove actions.
 * @param props - Entries and row callbacks.
 * @returns The rendered list, or null when empty.
 */
export default function GlossaryEntryList({ entries, onEdit, onRemove }: GlossaryEntryListProps) {
  const { t } = useI18n();
  if (entries.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5 mb-3 max-h-48 overflow-y-auto">
      {entries.map((entry, index) => (
        <div
          key={`${entry.source}-${index}`}
          className="text-xs bg-[var(--color-paper)] rounded px-2 py-1.5 border border-[var(--color-dust)] border-opacity-30"
        >
          <div className="flex items-center gap-2">
            <span className="flex-1 truncate font-medium" title={entry.source}>
              {entry.source}
            </span>
            <span className="text-[var(--color-muted)]">&rarr;</span>
            <span className="flex-1 truncate" title={entry.target}>
              {entry.target}
            </span>
            {entry.origin && (
              <span
                className="px-1 rounded bg-[var(--color-dust)] bg-opacity-40 text-[10px] uppercase"
                title={t('settings.glossary.list.originTitle', { origin: entry.origin })}
              >
                {entry.origin === 'ai' ? t('settings.glossary.editor.ai') : t('settings.glossary.editor.user')}
              </span>
            )}
            <button
              onClick={() => onEdit(index)}
              className="p-0.5 hover:bg-[var(--color-dust)] hover:bg-opacity-30 rounded cursor-pointer text-[var(--color-muted)] hover:text-[var(--color-editorial)] transition-colors"
              title={t('settings.glossary.list.editEntry')}
              aria-label={t('settings.glossary.list.editAria', { source: entry.source })}
            >
              <Pencil size={12} />
            </button>
            <button
              onClick={() => onRemove(index)}
              className="p-0.5 hover:bg-red-100 dark:hover:bg-red-900 rounded cursor-pointer text-[var(--color-muted)] hover:text-[var(--color-danger)] transition-colors"
              title={t('settings.glossary.list.removeEntry')}
              aria-label={t('settings.glossary.list.removeAria', { source: entry.source })}
            >
              <Trash2 size={12} />
            </button>
          </div>
          {(entry.category || entry.gender || entry.aliases?.length || entry.description) && (
            <div className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-[var(--color-muted)]">
              {entry.category && <span>{t('settings.glossary.list.category', { category: entry.category })}</span>}
              {entry.gender && <span>{t('settings.glossary.list.gender', { gender: entry.gender })}</span>}
              {entry.aliases && entry.aliases.length > 0 && (
                <span className="truncate" title={entry.aliases.join(', ')}>
                  {t('settings.glossary.list.aliases', { aliases: entry.aliases.join(', ') })}
                </span>
              )}
              {entry.description && (
                <span className="truncate" title={entry.description}>
                  {entry.description}
                </span>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
