import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { MAX_STORY_CONTEXT_CHARS } from '../shared/storyContext';
import { estimateTokenCount } from '../shared/translation/tokenEstimation';
import { useI18n } from '../shared/i18n';
import { READER_CONTEXT_PANEL_STYLE } from './chapterReaderContextStyles';

/** Story-context state passed from the content script to the reader modal. */
export interface ChapterReaderStoryContext {
  /** Chapter note text. */
  note: string;
  /** Linked Studio project title, when linked. */
  projectTitle?: string;
  /** Linked Studio project note preview, when linked. */
  projectNote?: string;
  /** Number of previous pages in the resolved window. */
  previousPagesCount: number;
  /** Number of dialogue lines across the previous pages. */
  previousLinesCount?: number;
  /** Whether live session storage is available. */
  supported: boolean;
  /** Whether the active engine can receive story context. */
  activeEngineSupportsStoryContext?: boolean;
}

export interface ChapterReaderContextPanelProps {
  /** Current story-context state; undefined while loading. */
  storyContext?: ChapterReaderStoryContext;
  /** Persists the chapter note. */
  onSave?: (note: string) => Promise<void>;
  /** Promotes the live chapter session into a Studio project. */
  onCreateProject?: () => Promise<void>;
  /** Closes the panel. */
  onClose: () => void;
}

/**
 * Compact story-context editor rendered inside the distraction-free chapter reader header.
 *
 * The reader root sets `userSelect: none`; the textarea overrides it so users can select and
 * edit their note.
 *
 * @param props - Story-context state and callbacks.
 * @returns The rendered context panel.
 */
export default function ChapterReaderContextPanel({
  storyContext,
  onSave,
  onCreateProject,
  onClose,
}: ChapterReaderContextPanelProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(storyContext?.note ?? '');
  const [isSaving, setIsSaving] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(storyContext?.note ?? '');
  }, [storyContext?.note]);

  const handleSave = async () => {
    if (!onSave || isSaving) return;
    setIsSaving(true);
    setError(null);
    setStatus(null);
    try {
      await onSave(draft);
      setStatus(t('content.contextPanel.saved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('content.contextPanel.saveFailed'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleCreateProject = async () => {
    if (!onCreateProject || isCreating) return;
    setIsCreating(true);
    setError(null);
    setStatus(null);
    try {
      await onCreateProject();
      setStatus(t('content.contextPanel.savedAsProject'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('content.contextPanel.createProjectFailed'));
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div role="region" aria-label={t('content.contextPanel.editorAria')} style={READER_CONTEXT_PANEL_STYLE}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <strong style={{ fontSize: '12px' }}>{t('content.contextPanel.title')}</strong>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('content.contextPanel.closeAria')}
          style={{ background: 'transparent', border: 'none', color: 'rgba(255,255,255,0.7)', cursor: 'pointer', padding: '2px' }}
        >
          <X size={14} />
        </button>
      </div>

      {!storyContext ? (
        <p style={{ margin: 0, color: 'rgba(255,255,255,0.6)' }}>{t('content.contextPanel.loading')}</p>
      ) : !storyContext.supported ? (
        <p role="status" style={{ margin: 0, color: 'rgba(255,255,255,0.75)' }}>
          {t('content.contextPanel.unavailable')}
        </p>
      ) : (
        <>
          {storyContext.projectTitle && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ color: 'rgba(255,255,255,0.75)' }}>
                {t('content.contextPanel.linkedProject', { title: storyContext.projectTitle })}
              </span>
              {storyContext.projectNote && (
                <div
                  aria-label={t('content.contextPanel.projectNotePreview')}
                  style={{
                    maxHeight: '72px',
                    overflowY: 'auto',
                    padding: '6px',
                    borderRadius: '6px',
                    background: 'rgba(255,255,255,0.06)',
                    color: 'rgba(255,255,255,0.75)',
                    whiteSpace: 'pre-wrap',
                    userSelect: 'text',
                  }}
                >
                  {storyContext.projectNote}
                </div>
              )}
            </div>
          )}

          <textarea
            aria-label={t('content.contextPanel.noteAria')}
            placeholder={t('content.contextPanel.notePlaceholder')}
            value={draft}
            maxLength={MAX_STORY_CONTEXT_CHARS}
            rows={4}
            onChange={(event) => {
              setDraft(event.target.value.slice(0, MAX_STORY_CONTEXT_CHARS));
              setStatus(null);
              setError(null);
            }}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '8px',
              borderRadius: '6px',
              border: '1px solid rgba(255, 255, 255, 0.18)',
              background: 'rgba(255, 255, 255, 0.08)',
              color: '#ffffff',
              fontSize: '12px',
              resize: 'vertical',
              userSelect: 'text',
              WebkitUserSelect: 'text',
            }}
          />

          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'rgba(255,255,255,0.55)', fontSize: '11px' }}>
            <span>{t('content.contextPanel.tokens', { count: estimateTokenCount(draft) })}</span>
            <span>
              {draft.length}/{MAX_STORY_CONTEXT_CHARS}
            </span>
          </div>

          <span style={{ color: 'rgba(255,255,255,0.7)', fontSize: '11px' }}>
            {storyContext.previousPagesCount > 0
              ? t('content.contextPanel.previousPages', {
                pages: storyContext.previousPagesCount,
                lines: storyContext.previousLinesCount ?? 0,
              })
              : t('content.contextPanel.noPreviousPages')}
          </span>

          {storyContext.activeEngineSupportsStoryContext === false && (
            <span style={{ color: '#fbbf24', fontSize: '11px' }}>
              {t('content.contextPanel.engineHint')}
            </span>
          )}

          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={isSaving || !onSave || draft === (storyContext.note ?? '')}
              style={{
                padding: '5px 10px',
                borderRadius: '6px',
                border: 'none',
                background: '#f4446d',
                color: '#ffffff',
                fontSize: '11px',
                fontWeight: 600,
                cursor: isSaving || !onSave ? 'default' : 'pointer',
                opacity: isSaving || !onSave || draft === (storyContext.note ?? '') ? 0.5 : 1,
              }}
            >
              {isSaving ? t('content.contextPanel.saving') : t('common.save')}
            </button>
            {!storyContext.projectTitle && onCreateProject && (
              <button
                type="button"
                onClick={() => void handleCreateProject()}
                disabled={isCreating}
                style={{
                  padding: '5px 10px',
                  borderRadius: '6px',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  background: 'rgba(255, 255, 255, 0.08)',
                  color: '#ffffff',
                  fontSize: '11px',
                  cursor: isCreating ? 'default' : 'pointer',
                  opacity: isCreating ? 0.5 : 1,
                }}
              >
                {isCreating ? t('content.contextPanel.saving') : t('content.contextPanel.saveAsProject')}
              </button>
            )}
          </div>

          {status && (
            <span role="status" style={{ color: '#34d399', fontSize: '11px' }}>
              {status}
            </span>
          )}
          {error && (
            <span role="alert" style={{ color: '#f87171', fontSize: '11px' }}>
              {error}
            </span>
          )}

          <p style={{ margin: 0, color: 'rgba(255,255,255,0.5)', fontSize: '10px', lineHeight: 1.4 }}>
            {t('content.contextPanel.privacyNote')}
          </p>
        </>
      )}
    </div>
  );
}
