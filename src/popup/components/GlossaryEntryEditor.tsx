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
  return (
    <>
      <div className="flex gap-1.5 items-end">
        <div className="flex-1">
          <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">Source</label>
          <input
            type="text"
            aria-label="Source"
            value={draft.source}
            onChange={(e) => onChange({ source: e.target.value })}
            placeholder="e.g. 先輩"
            maxLength={MAX_GLOSSARY_TERM_LENGTH}
            className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
          />
        </div>
        <div className="flex-1">
          <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">Preferred</label>
          <input
            type="text"
            aria-label="Preferred"
            value={draft.target}
            onChange={(e) => onChange({ target: e.target.value })}
            placeholder="e.g. Senpai"
            maxLength={MAX_GLOSSARY_TERM_LENGTH}
            className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
          />
        </div>
        <button
          onClick={onSubmit}
          disabled={!draft.source.trim() || !draft.target.trim() || (!editing && atCapacity)}
          className="p-1.5 bg-[var(--color-accent-fill)] text-white rounded hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-opacity"
          title={editing ? 'Save entry' : atCapacity ? `Maximum ${MAX_GLOSSARY_ENTRIES} entries reached` : 'Add glossary entry'}
        >
          {editing ? <Check size={14} /> : <Plus size={14} />}
        </button>
        {editing && (
          <button
            onClick={onCancelEdit}
            className="p-1.5 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded hover:bg-[var(--color-dust)] hover:bg-opacity-30 cursor-pointer text-[var(--color-muted)]"
            title="Cancel edit"
            aria-label="Cancel edit"
          >
            <X size={14} />
          </button>
        )}
      </div>

      <div className="mt-1.5">
        <button
          type="button"
          aria-label="Toggle optional fields"
          aria-expanded={showDetails}
          onClick={onToggleDetails}
          className="text-[10px] text-[var(--color-muted)] hover:text-[var(--color-editorial)] cursor-pointer"
        >
          {showDetails ? 'Hide optional fields' : 'Optional fields'}
        </button>
      </div>

      {showDetails && (
        <div className="mt-1.5 flex flex-col gap-1.5">
          <div className="flex gap-1.5">
            <div className="flex-1">
              <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">Category</label>
              <input
                type="text"
                aria-label="Category"
                value={draft.category}
                onChange={(e) => onChange({ category: e.target.value })}
                placeholder="e.g. character"
                maxLength={MAX_GLOSSARY_CATEGORY_LENGTH}
                className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
              />
            </div>
            <div className="flex-1">
              <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">Gender</label>
              <input
                type="text"
                aria-label="Gender"
                value={draft.gender}
                onChange={(e) => onChange({ gender: e.target.value })}
                placeholder="e.g. male"
                maxLength={MAX_GLOSSARY_GENDER_LENGTH}
                className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
              />
            </div>
            <div>
              <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">Origin</label>
              <select
                aria-label="Origin"
                value={draft.origin}
                onChange={(e) => onChange({ origin: e.target.value as '' | GlossaryOrigin })}
                className="px-1.5 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
              >
                <option value="">Not set</option>
                <option value="user">User</option>
                <option value="ai">AI</option>
              </select>
            </div>
          </div>
          <div>
            <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">Aliases</label>
            <input
              type="text"
              aria-label="Aliases"
              value={draft.aliases}
              onChange={(e) => onChange({ aliases: e.target.value })}
              placeholder="e.g. Senpai, せんぱい"
              className="w-full px-2 py-1 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-editorial)] text-[var(--color-ink)]"
            />
          </div>
          <div>
            <label className="text-[10px] text-[var(--color-muted)] block mb-0.5">Description</label>
            <textarea
              aria-label="Description"
              value={draft.description}
              onChange={(e) => onChange({ description: e.target.value })}
              placeholder="Optional usage note"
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
