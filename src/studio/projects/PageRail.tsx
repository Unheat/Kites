import React, { useEffect, useRef, useState } from 'react';
import {
  Layers,
  ChevronLeft,
  ChevronRight,
  Plus,
  Download,
  FileText,
  FileCode,
  Image as ImageIcon,
  CheckCircle2,
  Clock,
  AlertCircle,
} from 'lucide-react';
import { useI18n } from '../../shared/i18n';
import { db, type TranslationJob } from '../../db';
import type { BatchExportFormat } from '../export/batchExport';
import { getTranslatedPageThumbnailUrl } from '../canvas/thumbnailRenderer';
import { useProjectLibraryRevision } from '../state/useProjectLibraryRevision';

export interface PageRailProps {
  projectId: number;
  activeJobId?: number;
  onSelectPage: (jobId: number) => void;
  onOpenAddFromLibrary: () => void;
  /**
   * Bumped after a write that changes a page's preview (edited, retranslated) or its
   * terminal status. Those writes are not project-library writes, so the shared library
   * revision never moves for them and the rail would keep its cached thumbnail.
   */
  refreshToken?: number;
}

interface PageItem {
  job: TranslationJob;
  thumbUrl: string | null;
}

export const PageRail: React.FC<PageRailProps> = ({
  projectId,
  activeJobId,
  onSelectPage,
  onOpenAddFromLibrary,
  refreshToken = 0,
}) => {
  const { t } = useI18n();
  const [pages, setPages] = useState<PageItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const loadedProjectRef = useRef<number | null>(null);
  const [isCollapsed, setIsCollapsed] = useState(false);

  // The rail is mounted for the whole editing session, so it must re-read after pages are added
  // from the library rather than keep the list it loaded for this project.
  const libraryRevision = useProjectLibraryRevision();
  const [isExporting, setIsExporting] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    let isCancelled = false;

    const loadPages = async () => {
      // A save or retranslate bumps refreshToken; that must not flash the list
      // back to skeletons, so only the first read (or a project switch) loads.
      // A project switch is a new surface: clear the old pages and show the
      // skeleton. A save/retranslate on the same project keeps the list.
      if (loadedProjectRef.current !== projectId) {
        setPages([]);
        setIsLoading(true);
      }
      try {
        const jobs = await db.translationJobs
          .where('folderId')
          .equals(projectId)
          .sortBy('projectOrder');

        if (isCancelled) return;

        const items: PageItem[] = [];
        for (const job of jobs) {
          if (isCancelled) break;
          let thumbUrl: string | null = null;
          if (job.id) {
            thumbUrl = await getTranslatedPageThumbnailUrl(job.id, 350);
          }
          items.push({ job, thumbUrl });
        }

        if (!isCancelled) setPages(items);
      } catch (err) {
        // A failed read must not leave the rail on a skeleton forever.
        console.error('[PageRail] Failed to load pages:', err);
      } finally {
        if (!isCancelled) {
          loadedProjectRef.current = projectId;
          setIsLoading(false);
        }
      }
    };

    void loadPages();

    return () => {
      isCancelled = true;
    };
  }, [projectId, libraryRevision, refreshToken]);

  const handleExport = async (format: BatchExportFormat) => {
    setExportMenuOpen(false);
    setExportError(null);
    setIsExporting(true);
    try {
      const { exportProjectBundle } = await import('../export/batchExport');
      await exportProjectBundle(projectId, format);
    } catch (err) {
      console.error('[PageRail] Export failed:', err);
      setExportError(err instanceof Error ? err.message : t('studio.projects.dashboard.exportFailed'));
    } finally {
      setIsExporting(false);
    }
  };

  if (isCollapsed) {
    return (
      <div className="h-full flex flex-col items-center justify-between py-2 px-1 bg-[#12141c] border border-[#262a3b] rounded-xl shadow-2xl shrink-0 z-30 select-none">
        <button
          type="button"
          onClick={() => setIsCollapsed(false)}
          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition cursor-pointer"
          title={t('studio.projects.rail.expand')}
        >
          <ChevronRight className="w-4 h-4" />
        </button>
        <div className="[writing-mode:vertical-rl] rotate-180 text-xs font-semibold text-slate-400 tracking-wider">
          {t('studio.projects.rail.collapsedPages', { count: pages.length })}
        </div>
        <div />
      </div>
    );
  }

  return (
    <aside className="w-48 h-full bg-[#12141c] border border-[#262a3b] rounded-xl shadow-2xl flex flex-col justify-between overflow-hidden shrink-0 z-30 select-none">
      {/* Top Header */}
      <div className="h-9 px-3 border-b border-[#262a3b] bg-[#141724] flex items-center justify-between shrink-0">
        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-300">
          <Layers className="w-3.5 h-3.5 text-[#e85c82]" />
          <span>{t('studio.projects.rail.pagesHeading', { count: pages.length })}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenAddFromLibrary}
            className="p-1 rounded-md text-[#e85c82] hover:text-white hover:bg-[#d23360] transition cursor-pointer"
            title={t('studio.projects.rail.addFromLibraryTitle')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setIsCollapsed(true)}
            className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition cursor-pointer"
            title={t('studio.projects.rail.collapseTitle')}
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {exportError && (
        <div
          role="alert"
          className="mx-2 mt-2 flex items-start gap-1.5 rounded-lg border border-red-500/40 bg-[#2a1218] px-2 py-1.5 text-[0.65rem] leading-snug text-red-200"
        >
          <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0 mt-px" />
          <span className="flex-1 min-w-0 break-words">{exportError}</span>
          <button
            type="button"
            onClick={() => setExportError(null)}
            aria-label={t('studio.projects.dashboard.dismissExportError')}
            className="shrink-0 font-semibold text-red-300 hover:text-white cursor-pointer"
          >
            {t('studio.projects.dashboard.dismiss')}
          </button>
        </div>
      )}

      {/* Pages List */}
      <div className="flex-1 overflow-y-auto p-2.5 flex flex-col gap-2">
        {isLoading && (
          <div className="flex flex-col gap-2" aria-hidden="true">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="h-16 rounded-lg border border-[#262a3b] bg-[#161924] animate-pulse" />
            ))}
          </div>
        )}
        {isLoading && <span className="sr-only" role="status">{t('studio.projects.rail.loading')}</span>}
        {!isLoading && pages.map(({ job, thumbUrl }, index) => {
          const isActive = job.id === activeJobId;
          const isDone = job.status === 'completed';
          const isError = job.status === 'error';

          return (
            <div
              key={job.id}
              role="button"
              tabIndex={0}
              aria-current={isActive ? 'page' : undefined}
              aria-label={t('studio.projects.rail.pageAria', { name: job.pageName || index + 1 })}
              onClick={() => job.id && onSelectPage(job.id)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                if (job.id) onSelectPage(job.id);
              }}
              className={`group relative flex items-center gap-2 p-1.5 rounded-lg border cursor-pointer transition ${
                isActive
                  ? 'bg-[#d23360]/15 border-[#e85c82] ring-1 ring-[#e85c82]/30 shadow-sm'
                  : 'bg-[#161924] border-[#262a3b] hover:border-slate-500'
              }`}
            >
              {/* Thumbnail */}
              <div className="w-10 h-14 rounded bg-[#090a0f] border border-[#262a3b] overflow-hidden shrink-0 flex items-center justify-center">
                {thumbUrl ? (
                  <img src={thumbUrl} alt="" className="w-full h-full object-cover" />
                ) : (
                  <ImageIcon className="w-4 h-4 text-slate-600" />
                )}
              </div>

              {/* Page Number & Status */}
              <div className="flex flex-col min-w-0 flex-1">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-200">
                  <span className="truncate">{job.pageName || t('studio.projects.rail.pageFallback', { index: index + 1 })}</span>
                  {isDone ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : isError ? (
                    <AlertCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                  ) : (
                    <Clock className="w-3.5 h-3.5 text-[var(--color-studio-muted)] shrink-0" />
                  )}
                </div>
                <span className="text-[0.65rem] text-[var(--color-studio-muted)] truncate mt-0.5">#{job.id}</span>
              </div>
            </div>
          );
        })}

        {!isLoading && pages.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center text-center p-4 text-xs text-[var(--color-studio-muted)]">
            <Layers className="w-6 h-6 mb-1 opacity-40 text-slate-600" />
            <span>{t('studio.projects.rail.empty')}</span>
            <button
              type="button"
              onClick={onOpenAddFromLibrary}
              className="mt-2 text-xs text-[#e85c82] hover:underline font-semibold cursor-pointer"
            >
              {t('studio.projects.rail.addPages')}
            </button>
          </div>
        )}
      </div>

      {/* Bottom Export Bar */}
      <div className="p-2 border-t border-[#262a3b] bg-[#141724] relative shrink-0">
        <button
          type="button"
          disabled={pages.length === 0 || isExporting}
          onClick={() => setExportMenuOpen((v) => !v)}
          className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-semibold rounded-lg bg-[#181a26] hover:bg-[#202436] disabled:opacity-40 text-slate-200 transition border border-[#262a3b] cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-slate-400" />
          <span>{t(isExporting ? 'studio.common.exporting' : 'studio.common.exportAll')}</span>
        </button>

        {exportMenuOpen && (
          <div className="absolute bottom-full left-2 right-2 mb-1 bg-[#161924] border border-[#262a3b] rounded-lg shadow-xl z-50 py-1 text-xs text-slate-200">
            <button
              type="button"
              onClick={() => handleExport('images')}
              className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-[#262a3b] transition text-left cursor-pointer"
            >
              <Download className="w-3 h-3 text-[#e85c82]" />
              <span>{t('studio.common.standardZip')}</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('cbz')}
              className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-[#262a3b] transition text-left cursor-pointer"
            >
              <FileText className="w-3 h-3 text-emerald-400" />
              <span>{t('studio.common.comicCbz')}</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('psd')}
              className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-[#262a3b] transition text-left cursor-pointer"
            >
              <FileCode className="w-3 h-3 text-[#e85c82]" />
              <span>{t('studio.common.layeredPsd')}</span>
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};
