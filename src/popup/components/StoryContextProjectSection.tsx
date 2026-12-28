import type { StoryContextProjectsResponse } from '../../shared/types';
import { useI18n } from '../../shared/i18n';

export interface StoryContextProjectSectionProps {
  /** Studio projects available for explicit linking. */
  projects: StoryContextProjectsResponse['projects'];
  /** Linked project id, or null. */
  projectId: number | null;
  /** Linked project title, when known. */
  projectTitle?: string;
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
  projectTitle,
  projectNote,
  canEdit,
  isLinking,
  isCreating,
  onLink,
  onCreate,
}: StoryContextProjectSectionProps) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-1 pt-1 border-t border-[var(--color-dust)]/40">
      <label className="text-[11px] font-semibold text-[var(--color-ink)]" htmlFor="story-context-project">
        {t('popup.storyContext.linkedProject')}
      </label>
      <select
        id="story-context-project"
        aria-label={t('popup.storyContext.linkedProject')}
        value={projectId ?? ''}
        disabled={!canEdit || isLinking}
        onChange={(event) => onLink(event.target.value ? Number(event.target.value) : null)}
        className="w-full p-1.5 text-xs bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded text-[var(--color-ink)] disabled:opacity-50"
      >
        <option value="">{t('popup.storyContext.none')}</option>
        {projects?.map((project) => (
          <option key={project.id} value={project.id}>
            {project.title}
          </option>
        ))}
      </select>
      {projectId !== null && (
        <div className="flex items-center justify-between text-[11px] text-[var(--color-muted)]">
          <span className="truncate">
            {t('popup.storyContext.linked', {
              title: projectTitle ?? t('popup.storyContext.projectFallback', { id: projectId }),
            })}
          </span>
          <button
            type="button"
            onClick={() => onLink(null)}
            disabled={isLinking}
            className="text-[var(--color-editorial)] underline disabled:opacity-50 cursor-pointer"
          >
            {t('popup.storyContext.unlink')}
          </button>
        </div>
      )}
      {projectNote && (
        <div className="flex flex-col gap-0.5">
          <span className="text-[10px] text-[var(--color-muted)]">{t('popup.storyContext.projectNoteLabel')}</span>
          <div
            aria-label={t('popup.storyContext.projectNotePreview')}
            className="max-h-20 overflow-y-auto p-1.5 rounded bg-[var(--color-vellum)] border border-[var(--color-dust)]/50 text-[11px] text-[var(--color-ink)] whitespace-pre-wrap"
          >
            {projectNote}
          </div>
        </div>
      )}
      <button
        type="button"
        onClick={onCreate}
        disabled={isCreating || !canEdit}
        className="w-full py-1.5 px-2 rounded border border-[var(--color-dust)] text-[var(--color-ink)] text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
      >
        {isCreating ? t('popup.storyContext.creating') : t('popup.storyContext.createProject')}
      </button>
    </div>
  );
}
