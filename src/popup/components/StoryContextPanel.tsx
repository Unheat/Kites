import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import StoryContextNoteEditor from './StoryContextNoteEditor';
import StoryContextProjectSection from './StoryContextProjectSection';
import { useStoryContextPanel } from './useStoryContextPanel';
import {
  formatStoryContextScopeLabel,
  resolveStoryContextEngineStatus,
} from './storyContextPanelHelpers';
import type { PopupState } from '../../shared/types';
import { useI18n } from '../../shared/i18n';

export interface StoryContextPanelProps {
  /** Saved popup state (active engine and custom APIs). */
  state: PopupState;
  /** Persists popup state updates (used by the one-click engine switch action). */
  updateState?: (updates: Partial<PopupState>) => void | Promise<void>;
  /** Opens Manage Custom APIs, optionally editing one saved API. */
  onManageApis?: (apiId?: string) => void;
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
 * Lets the user see which engine receives story context, edit the chapter note, see
 * previous-pages counts, link an existing Studio project explicitly, or promote the chapter into a
 * new Studio project. Help and privacy copy live in the section's HelpTooltip.
 *
 * @param props - Popup state, state updater, API manager callback, and active tab identity.
 * @returns The rendered story-context panel.
 */
export default function StoryContextPanel({
  state,
  updateState,
  onManageApis,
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
  const scopeLabel = formatStoryContextScopeLabel(response?.scopeKey, response?.chapterLike, activeTabUrl, t);
  const canEdit = supported && hasScope;
  const projectId = response?.projectId ?? null;
  const engineStatus = resolveStoryContextEngineStatus(state.activeEngineId, state.customApis, t);
  const engineStatusMessage =
    engineStatus.kind === 'sent'
      ? t('popup.storyContext.engineStatusSent', { api: engineStatus.apiLabel })
      : engineStatus.kind === 'api-off'
        ? t('popup.storyContext.engineStatusApiOff', { api: engineStatus.apiLabel })
        : t('popup.storyContext.engineHint', { engine: engineStatus.engineLabel });

  let engineStatusAction: { label: string; onClick: () => void } | null = null;
  if (engineStatus.kind === 'api-off' && onManageApis) {
    engineStatusAction = {
      label: t('popup.storyContext.actionEditApi'),
      onClick: () => onManageApis(engineStatus.apiId),
    };
  } else if (engineStatus.kind === 'unsupported') {
    if (engineStatus.optedInApi && updateState) {
      const apiId = engineStatus.optedInApi.id;
      engineStatusAction = {
        label: t('popup.storyContext.actionSwitchApi', { api: engineStatus.optedInApi.label }),
        onClick: () => void updateState({ activeEngineId: apiId }),
      };
    } else if (onManageApis) {
      engineStatusAction = {
        label: t('popup.storyContext.actionManageApis'),
        onClick: () => onManageApis(),
      };
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border border-[var(--color-dust)] bg-[var(--color-vellum)] p-2.5">
      <span className="truncate text-[11px] text-[var(--color-muted)]" title={scopeLabel}>
        {scopeLabel}
      </span>

      <div
        data-story-context-engine-status={engineStatus.kind}
        className={`flex flex-col gap-1.5 rounded-md border px-2 py-1.5 text-[11px] leading-snug ${
          engineStatus.kind === 'sent'
            ? 'border-[var(--color-dust)] bg-[var(--color-paper)] text-[var(--color-ink)]'
            : 'border-[var(--color-warn)]/30 bg-[var(--color-warn)]/10 text-[var(--color-warn)]'
        }`}
      >
        <span className="flex items-start gap-1.5">
          {engineStatus.kind === 'sent' ? (
            <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-[var(--color-success)]" aria-hidden="true" />
          ) : (
            <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          )}
          <span>{engineStatusMessage}</span>
        </span>
        {engineStatusAction && (
          <button
            type="button"
            onClick={engineStatusAction.onClick}
            className="w-fit max-w-full rounded-md border border-[var(--color-dust)] bg-[var(--color-paper)] px-2 py-1 text-left text-[11px] font-medium leading-snug text-[var(--color-ink)] transition-colors hover:border-[var(--color-editorial)] hover:text-[var(--color-editorial)] cursor-pointer"
          >
            {engineStatusAction.label}
          </button>
        )}
      </div>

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
