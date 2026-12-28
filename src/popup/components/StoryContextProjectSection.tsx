import type { StoryContextProjectsResponse } from '../../shared/types';
import { useI18n } from '../../shared/i18n';

export interface StoryContextProjectSectionProps {
  /** Studio projects available for explicit linking. */
  projects: StoryContextProjectsResponse['projects'];
  /** Linked project id, or null. */
  projectId: number | null;
  /** Linked project note preview, when present. */
  projectNote?: string;
  /** Whether linking and promotion are allowed. */
  canEdit: boolean;
  /** Whether a link request is in flight. */
  isLinking: boolean;
  /** Whether a promote request is in flight. */
  isCreating: boolean;
  /** Links a project or unlinks with null. */
  onLink: (projectId: number | null) => void;
  /** Promotes the live chapter into a new Studio project. */
  onCreate: () => void;
}

/**
 * Studio project linking and promotion controls for the popup story-context panel.
 *
 * @param props - Project list, current link, and callbacks.
 * @returns The rendered project section.
 */
export default function StoryContextProjectSection({
  projects,
  projectId,
  projectNote,
  canEdit,
  isLinking,
  isCreating,
  onLink,
  onCreate,
}: StoryContextProjectSectionProps) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label className="text-[11px] font-medium text-[var(--color-muted)]" htmlFor="story-context-project">
          {t('popup.storyContext.linkedProject')}
        </label>
        {projectId !== null && (
          <button
            type="button"
            onClick={() => onLink(null)}
            disabled={isLinking}
            className="text-[11px] font-medium text-[var(--color-editorial)] hover:underline disabled:opacity-50 cursor-pointer"
          >
            {t('popup.storyContext.unlink')}
          </button>
        )}
      </div>
      <select
        id="story-context-project"
        aria-label={t('popup.storyContext.linkedProject')}
        value={projectId ?? ''}
        disabled={!canEdit || isLinking}
        onChange={(event) => onLink(event.target.value ? Number(event.target.value) : null)}
        className="h-8 w-full rounded-md border border-[var(--color-dust)] bg-[var(--color-paper)] px-2 text-xs text-[var(--color-ink)] focus:border-[var(--color-editorial)] disabled:opacity-50"
      >
        <option value="">{t('popup.storyContext.none')}</option>
        {projects?.map((project) => (
          <option key={project.id} value={project.id}>
            {project.title}
          </option>
        ))}
      </select>
      {projectNote && (
        <div className="flex flex-col gap-0.5">
          <span className="text-[11px] text-[var(--color-muted)]">{t('popup.storyContext.projectNoteLabel')}</span>
          <div
            aria-label={t('popup.storyContext.projectNotePreview')}
            className="max-h-16 overflow-y-auto whitespace-pre-wrap rounded-md border border-[var(--color-dust)]/60 bg-[var(--color-paper)] px-2 py-1.5 text-[11px] leading-snug text-[var(--color-ink)]"
          >
            {projectNote}
          </div>
        </div>
      )}
      <button
        type="button"
        onClick={onCreate}
        disabled={isCreating || !canEdit}
        className="h-8 w-full rounded-md border border-[var(--color-dust)] bg-[var(--color-paper)] px-2.5 text-xs font-medium text-[var(--color-ink)] transition-colors hover:border-[var(--color-editorial)] hover:text-[var(--color-editorial)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
      >
        {isCreating ? t('popup.storyContext.creating') : t('popup.storyContext.createProject')}
      </button>
    </div>
  );
}
