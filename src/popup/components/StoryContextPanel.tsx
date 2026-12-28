import StoryContextNoteEditor from './StoryContextNoteEditor';
import StoryContextProjectSection from './StoryContextProjectSection';
import { useStoryContextPanel } from './useStoryContextPanel';
import { formatStoryContextScopeLabel } from './storyContextPanelHelpers';
import { engineSupportsStoryContext } from '../../shared/translationEngines';
import type { PopupState } from '../../shared/types';
import { useI18n } from '../../shared/i18n';

export interface StoryContextPanelProps {
  /** Saved popup state (active engine and custom APIs). */
  state: PopupState;
  /** Active tab id used to resolve the chapter session. */
  activeTabId?: number;
  /** Active tab title used as the promoted project title. */
  activeTabTitle?: string;
  /** Active tab URL used as a label fallback. */
  activeTabUrl?: string;
}

/**
 * Compact Settings → Advanced → Integrations panel for the live chapter story-context session.
 *
 * Lets the user edit the chapter note, see previous-pages counts, link an existing Studio project
 * explicitly, or promote the chapter into a new Studio project. Help and privacy copy live in the
 * section's HelpTooltip.
 *
 * @param props - Popup state and active tab identity.
 * @returns The rendered story-context panel.
 */
export default function StoryContextPanel({
  state,
  activeTabId,
  activeTabTitle,
  activeTabUrl,
}: StoryContextPanelProps) {
  const { t } = useI18n();
  const {
    response,
    projects,
    draft,
    setDraft,
    isSaving,
    isClearing,
    isLinking,
    isCreating,
    status,
    error,
    setStatus,
    setError,
    handleSave,
    handleClear,
    handleLinkProject,
    handleCreateProject,
  } = useStoryContextPanel(state, activeTabId, activeTabTitle);

  const supported = response?.supported !== false;
  const hasScope = Boolean(response?.scopeKey);
  const engineSupported = response?.activeEngineSupportsStoryContext
    ?? engineSupportsStoryContext(state.activeEngineId, state.customApis);
  const scopeLabel = formatStoryContextScopeLabel(response?.scopeKey, response?.chapterLike, activeTabUrl, t);
  const canEdit = supported && hasScope;
  const projectId = response?.projectId ?? null;

  return (
    <div className="flex flex-col gap-2 rounded-md border border-[var(--color-dust)] bg-[var(--color-vellum)] p-2.5">
      <span className="truncate text-[11px] text-[var(--color-muted)]" title={scopeLabel}>
        {scopeLabel}
      </span>

      {!supported ? (
        <p role="status" className="text-xs leading-relaxed text-[var(--color-muted)]">
          {t('popup.storyContext.unavailable')}
        </p>
      ) : (
        <>
          <StoryContextNoteEditor
            draft={draft}
            disabled={!canEdit}
            onChange={(value) => {
              setDraft(value);
              setStatus(null);
              setError(null);
            }}
            previousPagesCount={response?.previousPagesCount ?? 0}
            previousLinesCount={response?.previousLinesCount ?? 0}
            hasResponse={Boolean(response)}
          />

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={isSaving || !canEdit || draft === (response?.note ?? '')}
              className="h-8 flex-1 rounded-md bg-[var(--color-editorial)] px-2.5 text-xs font-semibold text-[var(--color-paper)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              {isSaving ? t('popup.storyContext.saving') : t('common.save')}
            </button>
            <button
              type="button"
              onClick={() => void handleClear()}
              disabled={isClearing || !canEdit || (!draft && projectId === null)}
              className="h-8 rounded-md border border-[var(--color-dust)] bg-[var(--color-paper)] px-2.5 text-xs font-medium text-[var(--color-ink)] transition-colors hover:border-[var(--color-editorial)] hover:text-[var(--color-editorial)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
            >
              {isClearing ? t('popup.storyContext.clearing') : t('common.clear')}
            </button>
          </div>

          <StoryContextProjectSection
            projects={projects}
            projectId={projectId}
            projectNote={response?.projectNote}
            canEdit={canEdit}
            isLinking={isLinking}
            isCreating={isCreating}
            onLink={(nextProjectId) => void handleLinkProject(nextProjectId)}
            onCreate={() => void handleCreateProject()}
          />

          {!engineSupported && (
            <p className="text-[11px] leading-snug text-[var(--color-warn)]">
              {t('popup.storyContext.engineHint')}
            </p>
          )}

          {status && (
            <p role="status" className="text-[11px] text-[var(--color-success)]">
              {status}
            </p>
          )}
          {error && (
            <p role="alert" className="text-[11px] text-[var(--color-danger)]">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
