import { useState } from 'react';
import { Trans } from 'react-i18next';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import type { PopupState } from '../../shared/types';
import { isStoryContextFeatureEnabled } from '../../shared/storyContext';
import AddApiForm from './AddApiForm';
import { NEW_CUSTOM_API_DRAFT_TARGET, clearCustomApiDraft } from '../services/customApiDraft';
import { useI18n } from '../../shared/i18n';

interface ApiManagerPanelProps {
  state: PopupState;
  updateState: (updates: Partial<PopupState>) => void | Promise<void>;
  onClose: () => void;
  /** Draft target (`new` or an API id) whose form should open on mount. */
  initialDraftTarget?: string | null;
}

export default function ApiManagerPanel({ state, updateState, onClose, initialDraftTarget }: ApiManagerPanelProps) {
  const { t } = useI18n();
  const initialEditingId = initialDraftTarget &&
    initialDraftTarget !== NEW_CUSTOM_API_DRAFT_TARGET &&
    state.customApis.some(api => api.id === initialDraftTarget)
    ? initialDraftTarget
    : null;
  const storyContextFeatureEnabled = isStoryContextFeatureEnabled(state);
  const [isAdding, setIsAdding] = useState(initialDraftTarget === NEW_CUSTOM_API_DRAFT_TARGET);
  const [editingId, setEditingId] = useState<string | null>(initialEditingId);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleDeleteApi = (id: string) => {
    updateState({
      customApis: state.customApis.filter(api => api.id !== id),
      activeEngineId: state.activeEngineId === id ? 'gg-translate' : state.activeEngineId,
      fallbackChain: state.fallbackChain.filter(chainId => chainId !== id)
    });
    void clearCustomApiDraft(id);
    if (editingId === id) setEditingId(null);
    if (deletingId === id) setDeletingId(null);
  };

  return (
    <div className="p-3 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm">
      <div className="flex justify-between items-center mb-3">
        <h3 className="text-sm font-bold text-[var(--color-editorial)]">{t('settings.api.manageTitle')}</h3>
        <div className="flex gap-2">
          {!isAdding && !editingId && (
            <button 
              onClick={() => setIsAdding(true)}
              className="p-1 text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors cursor-pointer"
              title={t('settings.api.addNew')}
            >
              <Plus size={16} />
            </button>
          )}
          <button 
            onClick={onClose}
            className="p-1 text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors cursor-pointer"
            title={t('settings.api.closePanel')}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        {state.customApis.map((api) => (
          editingId === api.id ? (
            <AddApiForm
              key={api.id}
              initialApi={api}
              storyContextFeatureEnabled={storyContextFeatureEnabled}
              onSave={(updatedApi) => {
                const write = updateState({
                  customApis: state.customApis.map(candidate => candidate.id === api.id ? updatedApi : candidate)
                });
                setEditingId(null);
                return write;
              }}
              onCancel={() => setEditingId(null)}
            />
          ) : (
            <div key={api.id} className="flex flex-col gap-2">
            <div className="flex items-center justify-between p-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded text-sm">
              <div className="flex flex-col">
                <span className="font-semibold text-xs uppercase text-[var(--color-muted)]">{api.provider}</span>
                <span className="font-mono text-[var(--color-ink)] truncate max-w-[200px]" title={api.modelName}>
                  {api.modelName}
                </span>
                {storyContextFeatureEnabled && api.storyContextEnabled === true && (
                  <span
                    className="mt-0.5 inline-flex w-fit items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide bg-[var(--color-dust)] text-[var(--color-ink)]"
                    title={t('settings.api.storyContextBadgeTitle')}
                  >
                    {t('settings.api.storyContextBadge')}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                <button 
                  onClick={() => {
                    setIsAdding(false);
                    setEditingId(api.id);
                    setDeletingId(null);
                  }}
                  className="text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors cursor-pointer p-1"
                  title={t('settings.api.edit')}
                >
                  <Pencil size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => setDeletingId(api.id)}
                  className="text-[var(--color-muted)] hover:text-[var(--color-danger)] transition-colors cursor-pointer p-1"
                  title={t('settings.api.delete')}
                  aria-expanded={deletingId === api.id}
                  aria-controls={deletingId === api.id ? `delete-api-${api.id}` : undefined}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
            {deletingId === api.id ? (
              <div
                id={`delete-api-${api.id}`}
                role="alert"
                className="flex flex-col gap-2 p-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded text-xs"
              >
                <span>
                  <Trans
                    i18nKey="settings.api.deleteConfirm"
                    values={{ provider: api.provider }}
                    components={{ strong: <strong /> }}
                  />
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleDeleteApi(api.id)}
                    className="px-2 py-1 rounded bg-[var(--color-editorial)] text-[var(--color-paper)] font-medium cursor-pointer"
                  >
                    {t('common.delete')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletingId(null)}
                    autoFocus
                    className="px-2 py-1 rounded border border-[var(--color-dust)] cursor-pointer"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            ) : null}
            </div>
          )
        ))}
        
        {state.customApis.length === 0 && !isAdding && !editingId && (
          <div className="text-xs text-[var(--color-muted)] italic p-3 text-center border border-dashed border-[var(--color-dust)] rounded">
            {t('settings.api.empty')}
          </div>
        )}

        {isAdding && (
          <AddApiForm
            storyContextFeatureEnabled={storyContextFeatureEnabled}
            onSave={(api) => {
              const write = updateState({ customApis: [...state.customApis, api] });
              setIsAdding(false);
              return write;
            }} 
            onCancel={() => setIsAdding(false)} 
          />
        )}
      </div>
    </div>
  );
}
