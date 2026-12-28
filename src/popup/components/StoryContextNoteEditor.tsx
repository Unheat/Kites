import { MAX_STORY_CONTEXT_CHARS } from '../../shared/storyContext';
import { estimateTokenCount } from '../../shared/translation/tokenEstimation';
import { useI18n } from '../../shared/i18n';

export interface StoryContextNoteEditorProps {
  /** Current note draft. */
  draft: string;
  /** Whether editing is disabled. */
  disabled: boolean;
  /** Updates the note draft. */
  onChange: (value: string) => void;
  /** Number of previous pages in the resolved window. */
  previousPagesCount: number;
  /** Number of dialogue lines across the previous pages. */
  previousLinesCount: number;
  /** Whether a story-context response has loaded. */
  hasResponse: boolean;
}

/**
 * Chapter note textarea, token/character counters, and previous-pages indicator.
 *
 * @param props - Draft state and previous-pages counts.
 * @returns The rendered note editor.
 */
export default function StoryContextNoteEditor({
  draft,
  disabled,
  onChange,
  previousPagesCount,
  previousLinesCount,
  hasResponse,
}: StoryContextNoteEditorProps) {
  const { t } = useI18n();
  return (
    <>
      <textarea
        aria-label={t('popup.storyContext.noteLabel')}
        placeholder={t('popup.storyContext.notePlaceholder')}
        value={draft}
        disabled={disabled}
        maxLength={MAX_STORY_CONTEXT_CHARS}
        rows={4}
        onChange={(event) => onChange(event.target.value.slice(0, MAX_STORY_CONTEXT_CHARS))}
        className="w-full p-2 text-xs bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded text-[var(--color-ink)] placeholder-[var(--color-muted)] focus:border-[var(--color-editorial)] transition-colors resize-y leading-relaxed disabled:opacity-50"
      />
      <div className="flex items-center justify-between text-[10px] text-[var(--color-muted)]">
        <span>{t('popup.storyContext.tokens', { count: estimateTokenCount(draft) })}</span>
        <span className="tabular-nums">
          {draft.length}/{MAX_STORY_CONTEXT_CHARS}
        </span>
      </div>
      <span className="text-[11px] text-[var(--color-muted)]">
        {hasResponse && previousPagesCount > 0
          ? t('popup.storyContext.previousPages', { pages: previousPagesCount, lines: previousLinesCount })
          : t('popup.storyContext.noPreviousPages')}
      </span>
    </>
  );
}
