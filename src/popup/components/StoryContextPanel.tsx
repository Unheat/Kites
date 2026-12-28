import { BookOpen } from 'lucide-react';
import HelpTooltip from './HelpTooltip';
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
 * Popup Home tab panel for the live chapter story-context session.
 *
 * Lets the user edit the chapter note, see previous-pages counts, link an existing Studio project
 * explicitly, or promote the chapter into a new Studio project.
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
    <div className="p-3 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <BookOpen size={15} className="text-[var(--color-editorial)]" />
          <h3 className="text-sm font-bold text-[var(--color-editorial)]">{t('popup.storyContext.title')}</h3>
          <HelpTooltip
            id="story-context-help"
            size="sm"
            content={t('popup.storyContext.help')}
          />
        </div>
        <span className="text-[10px] text-[var(--color-muted)] truncate max-w-[150px]" title={scopeLabel}>
          {scopeLabel}
        </span>
      </div>

      {!supported ? (
        <p role="status" className="text-[11px] text-[var(--color-muted)] leading-relaxed">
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
              className="flex-1 py-1.5 px-2 rounded bg-[var(--color-editorial)] text-[var(--color-paper)] text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {isSaving ? t('popup.storyContext.saving') : t('common.save')}
            </button>
            <button
              type="button"
              onClick={() => void handleClear()}
              disabled={isClearing || !canEdit || (!draft && projectId === null)}
              className="py-1.5 px-2 rounded border border-[var(--color-dust)] text-[var(--color-ink)] text-xs disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {isClearing ? t('popup.storyContext.clearing') : t('common.clear')}
            </button>
          </div>

          <StoryContextProjectSection
            projects={projects}
            projectId={projectId}
            projectTitle={response?.projectTitle}
            projectNote={response?.projectNote}
            canEdit={canEdit}
            isLinking={isLinking}
            isCreating={isCreating}
            onLink={(nextProjectId) => void handleLinkProject(nextProjectId)}
            onCreate={() => void handleCreateProject()}
          />

          {!engineSupported && (
            <p className="text-[11px] text-[var(--color-warn)] leading-relaxed">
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

          <p className="text-[10px] text-[var(--color-muted)] leading-relaxed">{t('popup.storyContext.privacyNote')}</p>
        </>
      )}
    </div>
  );
}
