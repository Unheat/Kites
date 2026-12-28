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
 * Chapter note textarea with one compact meta row for token/character counters and previous pages.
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
        rows={3}
        onChange={(event) => onChange(event.target.value.slice(0, MAX_STORY_CONTEXT_CHARS))}
        className="w-full resize-y rounded-md border border-[var(--color-dust)] bg-[var(--color-paper)] p-2 text-xs leading-relaxed text-[var(--color-ink)] placeholder-[var(--color-muted)] transition-colors focus:border-[var(--color-editorial)] disabled:opacity-50"
      />
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-[var(--color-muted)]">
        <span className="flex items-center gap-1.5">
          <span>{t('popup.storyContext.tokens', { count: estimateTokenCount(draft) })}</span>
          <span className="tabular-nums">
            {draft.length}/{MAX_STORY_CONTEXT_CHARS}
          </span>
        </span>
        <span>
          {hasResponse && previousPagesCount > 0
            ? t('popup.storyContext.previousPages', { pages: previousPagesCount, lines: previousLinesCount })
            : t('popup.storyContext.noPreviousPages')}
        </span>
      </div>
    </>
  );
}
