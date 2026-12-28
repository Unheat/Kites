import React, { useEffect, useState } from 'react';
import { MoreVertical, Folder, Layers, Trash2, Edit2, Play, Download } from 'lucide-react';
import { t as translate, useI18n, type TranslateFn } from '../../shared/i18n';
import { db, type ProjectFolder, type TranslationJob } from '../../db';
import { getTranslatedPageThumbnailUrl } from '../canvas/thumbnailRenderer';
import { useProjectLibraryRevision } from '../state/useProjectLibraryRevision';

/** Maximum number of thumbnail previews rendered inside the project card strip. */
const MAX_PREVIEW_THUMBNAILS = 4;

export interface ProjectCardProps {
  project: ProjectFolder;
  isSelected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
  onExport: () => void;
  tileSizeRem?: number;
}

/**
 * Formats elapsed epoch time into concise relative text (e.g. "2m ago", "3h ago", "yesterday").
 *
 * @param timestamp - Epoch timestamp in milliseconds.
 * @param t - Translation function used for the relative labels.
 * @returns Human-readable relative time string.
 */
export function formatTimeAgo(timestamp: number, t: TranslateFn = translate): string {
  const elapsed = Date.now() - timestamp;
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return t('studio.projects.card.timeAgo.justNow');
  if (minutes < 60) return t('studio.projects.card.timeAgo.minutesAgo', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('studio.projects.card.timeAgo.hoursAgo', { count: hours });
  const days = Math.floor(hours / 24);
  if (days === 1) return t('studio.projects.card.timeAgo.yesterday');
  if (days < 7) return t('studio.projects.card.timeAgo.daysAgo', { count: days });
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const ProjectCard: React.FC<ProjectCardProps> = ({
  project,
  isSelected,
  onSelect,
  onOpen,
  onRename,
  onDelete,
  onExport,
  tileSizeRem = 7.5,
}) => {
  const { t } = useI18n();
  const [memberJobs, setMemberJobs] = useState<TranslationJob[]>([]);
  const [thumbUrls, setThumbUrls] = useState<string[]>([]);
  const [thumbsLoading, setThumbsLoading] = useState(true);
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  // The card's own page list is a snapshot; a library write must re-read it even though the
  // project ID it is keyed on never changes.
  const libraryRevision = useProjectLibraryRevision();

  // Compute scaled preview image dimensions based on slider rem setting
  const thumbW = Math.round(tileSizeRem * 9.5); // 48px to 135px
  const thumbH = Math.round(thumbW * 1.42);      // proportional 3:4 portrait aspect

  // Load composited translated preview thumbnails for member jobs
  useEffect(() => {
    let isCancelled = false;

    const loadPreviews = async () => {
      if (!project.id) {
        setThumbsLoading(false);
        return;
      }
      try {
        const jobs = await db.translationJobs
          .where('folderId')
          .equals(project.id)
          .sortBy('projectOrder');

        if (isCancelled) return;
        setMemberJobs(jobs);

        const previewJobs = jobs.slice(0, MAX_PREVIEW_THUMBNAILS);
        const urls: string[] = [];

        for (const job of previewJobs) {
          if (isCancelled) break;
          if (!job.id) continue;
          const thumbUrl = await getTranslatedPageThumbnailUrl(job.id, 400);
          if (thumbUrl) urls.push(thumbUrl);
        }

        if (!isCancelled) setThumbUrls(urls);
      } catch (err) {
        console.error('[ProjectCard] Failed to load previews:', err);
      } finally {
        if (!isCancelled) setThumbsLoading(false);
      }
    };

    void loadPreviews();

    return () => {
      isCancelled = true;
    };
  }, [project.id, libraryRevision]);

  const pageCount = memberJobs.length;
  const lastActiveTime = project.updatedAt || project.timestamp;

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      aria-label={t('studio.projects.card.projectAria', { title: project.title })}
      onClick={onSelect}
      onDoubleClick={onOpen}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onSelect();
      }}
      className={`group relative flex flex-col justify-between p-4 rounded-xl border transition cursor-pointer select-none ${
        isSelected
          ? 'bg-[#18121a] border-[#e85c82] shadow-lg shadow-[rgba(210, 51, 96,0.18)] ring-1 ring-[#e85c82]/40'
          : 'bg-[#12141c] hover:bg-[#161924] border-[#262a3b] hover:border-slate-500'
      }`}
    >
      {/* Top Header Row */}
      <div className="flex items-start justify-between gap-3 min-w-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <div className="p-2 rounded-lg bg-[#d23360]/15 text-[#e85c82] shrink-0">
            <Folder className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="font-semibold text-sm text-slate-100 truncate" title={project.title}>
              {project.title}
            </h3>
            <div className="flex items-center gap-2 text-xs text-slate-400 mt-0.5">
              <span>{t('studio.projects.card.pageCount', { count: pageCount })}</span>
              <span>•</span>
              <span className="text-[var(--color-studio-muted)]">{formatTimeAgo(lastActiveTime, t)}</span>
            </div>
          </div>
        </div>

        {/* 3-Dot Menu */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsMenuOpen((v) => !v);
            }}
            className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#262a3b] transition cursor-pointer"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {isMenuOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-full mt-1 w-36 bg-[#161924] border border-[#262a3b] rounded-lg shadow-xl z-50 py-1 text-xs text-slate-200"
            >
              <button
                type="button"
                onClick={() => {
                  setIsMenuOpen(false);
                  onOpen();
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-[#d23360] hover:text-white transition cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{t('studio.projects.card.openStudio')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsMenuOpen(false);
                  onRename();
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-[#262a3b] transition cursor-pointer"
              >
                <Edit2 className="w-3.5 h-3.5" />
                <span>{t('studio.common.rename')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsMenuOpen(false);
                  onExport();
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-[#262a3b] transition cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t('studio.projects.card.exportZip')}</span>
              </button>
              <div className="my-1 border-t border-[#262a3b]" />
              <button
                type="button"
                onClick={() => {
                  setIsMenuOpen(false);
                  onDelete();
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-red-400 hover:bg-red-500/20 hover:text-red-300 transition cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('common.delete')}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Center Dynamic Scalable Preview Strip */}
      <div className="mt-3 min-w-0" style={{ minHeight: `${thumbH}px` }}>
        {thumbsLoading ? (
          <div
            style={{ height: `${thumbH}px` }}
            className="rounded-lg border border-[#262a3b] bg-[#161924] animate-pulse"
            aria-hidden="true"
          />
        ) : thumbUrls.length > 0 ? (
          <div className="flex items-center gap-2 overflow-hidden py-1" style={{ height: `${thumbH + 8}px` }}>
            {thumbUrls.map((url, i) => (
              <img
                key={i}
                src={url}
                alt=""
                style={{ width: `${thumbW}px`, height: `${thumbH}px` }}
                className="object-cover rounded-md border border-[#262a3b] shrink-0 shadow-sm transition duration-150"
              />
            ))}
            {pageCount > MAX_PREVIEW_THUMBNAILS && (
              <div
                style={{ width: `${thumbW}px`, height: `${thumbH}px` }}
                className="rounded-md bg-[#181a26] border border-[#262a3b] flex items-center justify-center text-xs font-semibold text-slate-400 shrink-0"
              >
                +{pageCount - MAX_PREVIEW_THUMBNAILS}
              </div>
            )}
          </div>
        ) : (
          <div
            style={{ height: `${thumbH}px` }}
            className="rounded-lg border border-dashed border-[#262a3b] flex flex-col items-center justify-center text-xs text-[var(--color-studio-muted)] px-3 text-center transition duration-150"
          >
            <Layers className="w-5 h-5 mb-1.5 text-slate-600 opacity-60" />
            <span className="leading-snug">{t('studio.projects.card.noImages')}</span>
          </div>
        )}
      </div>
    </div>
  );
};
