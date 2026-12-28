import { Check, Plus, X } from 'lucide-react';
import {
  MAX_GLOSSARY_ENTRIES,
  MAX_GLOSSARY_TERM_LENGTH,
  MAX_GLOSSARY_CATEGORY_LENGTH,
  MAX_GLOSSARY_GENDER_LENGTH,
  MAX_GLOSSARY_DESCRIPTION_LENGTH,
  type GlossaryOrigin,
} from '../../shared/glossary';
import type { GlossaryDraft } from './glossaryPanelHelpers';
import { useI18n } from '../../shared/i18n';

/** Props for the glossary add/edit form. */
export interface GlossaryEntryEditorProps {
  draft: GlossaryDraft;
  editing: boolean;
  atCapacity: boolean;
  showDetails: boolean;
  onChange: (patch: Partial<GlossaryDraft>) => void;
  onToggleDetails: () => void;
  onSubmit: () => void;
  onCancelEdit: () => void;
}

/**
 * Renders the glossary add/edit row and optional metadata fields.
 * @param props - Draft state and editor callbacks.
 * @returns The rendered form.
 */
export default function GlossaryEntryEditor({
  draft,
  editing,
  atCapacity,
  showDetails,
  onChange,
  onToggleDetails,
  onSubmit,
  onCancelEdit,
}: GlossaryEntryEditorProps) {
  const { t } = useI18n();
  return (
    <>
      <div className="flex gap-1.5 items-end">
        <div className="flex-1">
          <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">{t('settings.glossary.editor.source')}</label>
          <input
            type="text"
            aria-label={t('settings.glossary.editor.source')}
            value={draft.source}
            onChange={(e) => onChange({ source: e.target.value })}
            placeholder={t('settings.glossary.editor.sourcePlaceholder')}
            maxLength={MAX_GLOSSARY_TERM_LENGTH}
            className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
          />
        </div>
        <div className="flex-1">
          <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">{t('settings.glossary.editor.preferred')}</label>
          <input
            type="text"
            aria-label={t('settings.glossary.editor.preferred')}
            value={draft.target}
            onChange={(e) => onChange({ target: e.target.value })}
            placeholder={t('settings.glossary.editor.preferredPlaceholder')}
            maxLength={MAX_GLOSSARY_TERM_LENGTH}
            className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
          />
        </div>
        <button
          onClick={onSubmit}
          disabled={!draft.source.trim() || !draft.target.trim() || (!editing && atCapacity)}
          className="p-1.5 bg-[var(--color-accent-fill)] text-white rounded hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-opacity"
          title={
            editing
              ? t('settings.glossary.editor.saveEntry')
              : atCapacity
                ? t('settings.glossary.editor.maxReached', { max: MAX_GLOSSARY_ENTRIES })
                : t('settings.glossary.editor.addEntry')
          }
        >
          {editing ? <Check size={14} /> : <Plus size={14} />}
        </button>
        {editing && (
          <button
            onClick={onCancelEdit}
            className="p-1.5 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded hover:bg-[var(--color-dust)] hover:bg-opacity-30 cursor-pointer text-[var(--color-muted)]"
            title={t('settings.glossary.editor.cancelEdit')}
            aria-label={t('settings.glossary.editor.cancelEdit')}
          >
            <X size={14} />
          </button>
        )}
      </div>

      <div className="mt-1.5">
        <button
          type="button"
          aria-label={t('settings.glossary.editor.toggleOptional')}
          aria-expanded={showDetails}
          onClick={onToggleDetails}
          className="text-[10px] text-[var(--color-muted)] hover:text-[var(--color-editorial)] cursor-pointer"
        >
          {showDetails ? t('settings.glossary.editor.hideOptional') : t('settings.glossary.editor.optionalFields')}
        </button>
      </div>

      {showDetails && (
        <div className="mt-1.5 flex flex-col gap-1.5">
          <div className="flex gap-1.5">
            <div className="flex-1">
              <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">{t('settings.glossary.editor.category')}</label>
              <input
                type="text"
                aria-label={t('settings.glossary.editor.category')}
                value={draft.category}
                onChange={(e) => onChange({ category: e.target.value })}
                placeholder={t('settings.glossary.editor.categoryPlaceholder')}
                maxLength={MAX_GLOSSARY_CATEGORY_LENGTH}
                className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
              />
            </div>
            <div className="flex-1">
              <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">{t('settings.glossary.editor.gender')}</label>
              <input
                type="text"
                aria-label={t('settings.glossary.editor.gender')}
                value={draft.gender}
                onChange={(e) => onChange({ gender: e.target.value })}
                placeholder={t('settings.glossary.editor.genderPlaceholder')}
                maxLength={MAX_GLOSSARY_GENDER_LENGTH}
                className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
              />
            </div>
            <div>
              <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">{t('settings.glossary.editor.origin')}</label>
              <select
                aria-label={t('settings.glossary.editor.origin')}
                value={draft.origin}
                onChange={(e) => onChange({ origin: e.target.value as '' | GlossaryOrigin })}
                className="px-1.5 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
              >
                <option value="">{t('settings.glossary.editor.notSet')}</option>
                <option value="user">{t('settings.glossary.editor.user')}</option>
                <option value="ai">{t('settings.glossary.editor.ai')}</option>
              </select>
            </div>
          </div>
          <div>
            <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">{t('settings.glossary.editor.aliases')}</label>
            <input
              type="text"
              aria-label={t('settings.glossary.editor.aliases')}
              value={draft.aliases}
              onChange={(e) => onChange({ aliases: e.target.value })}
              placeholder={t('settings.glossary.editor.aliasesPlaceholder')}
              className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
            />
          </div>
          <div>
            <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">{t('settings.glossary.editor.description')}</label>
            <textarea
              aria-label={t('settings.glossary.editor.description')}
              value={draft.description}
              onChange={(e) => onChange({ description: e.target.value })}
              placeholder={t('settings.glossary.editor.descriptionPlaceholder')}
              maxLength={MAX_GLOSSARY_DESCRIPTION_LENGTH}
              rows={2}
              className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)] resize-none"
            />
          </div>
        </div>
      )}
    </>
  );
}
