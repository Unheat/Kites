import { BookOpen } from 'lucide-react';
import HelpTooltip from './HelpTooltip';
import StoryContextNoteEditor from './StoryContextNoteEditor';
import StoryContextProjectSection from './StoryContextProjectSection';
import { useStoryContextPanel } from './useStoryContextPanel';
import {
  formatStoryContextScopeLabel,
  STORY_CONTEXT_PRIVACY_NOTE,
} from './storyContextPanelHelpers';
import { engineSupportsStoryContext } from '../../shared/translationEngines';
import type { PopupState } from '../../shared/types';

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
  const scopeLabel = formatStoryContextScopeLabel(response?.scopeKey, response?.chapterLike, activeTabUrl);
  const canEdit = supported && hasScope;
  const projectId = response?.projectId ?? null;

  return (
    <div className="p-3 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <BookOpen size={15} className="text-[var(--color-editorial)]" />
          <h3 className="text-sm font-bold text-[var(--color-editorial)]">Story context</h3>
          <HelpTooltip
            id="story-context-help"
            size="sm"
            content="Live chapter context: your note plus previous translated pages, sent only to Custom APIs that opted in. Glossary wins on conflicts."
          />
        </div>
        <span className="text-[10px] text-[var(--color-muted)] truncate max-w-[150px]" title={scopeLabel}>
          {scopeLabel}
        </span>
      </div>

      {!supported ? (
        <p role="status" className="text-[11px] text-[var(--color-muted)] leading-relaxed">
          Live chapter context is unavailable in this browser.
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
              {isSaving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => void handleClear()}
              disabled={isClearing || !canEdit || (!draft && projectId === null)}
              className="py-1.5 px-2 rounded border border-[var(--color-dust)] text-[var(--color-ink)] text-xs disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {isClearing ? 'Clearing…' : 'Clear'}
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
              Story context is only sent to Custom APIs with &quot;Send story context&quot; enabled. Enable it in
              Settings → Advanced → API settings.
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

          <p className="text-[10px] text-[var(--color-muted)] leading-relaxed">{STORY_CONTEXT_PRIVACY_NOTE}</p>
        </>
      )}
    </div>
  );
}
