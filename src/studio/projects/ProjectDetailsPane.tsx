import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Layers,
  FolderOpen,
  PlusCircle,
  Download,
  Calendar,
  Clock,
  Sparkles,
  FileCode,
  FileText,
  ChevronDown,
} from 'lucide-react';
import { useI18n } from '../../shared/i18n';
import { db, type ProjectFolder } from '../../db';
import { getProjectStats, updateProjectStoryContext, type ProjectStats } from '../state/projectStore';
import { useProjectLibraryRevision } from '../state/useProjectLibraryRevision';
import { getTranslatedPageThumbnailUrl } from '../canvas/thumbnailRenderer';
import type { BatchExportFormat } from '../export/batchExport';
import type { PopupState } from '../../shared/types';
import { STORAGE_KEYS } from '../../shared/constants';
import {
  MAX_STORY_CONTEXT_CHARS,
  PREVIOUS_PAGES_LINES_PER_PAGE,
  PREVIOUS_PAGES_WINDOW_MAX,
  STORY_CONTEXT_DEFAULT_TOKEN_BUDGET,
  clampStoryContextLinesPerPage,
  clampStoryContextMaxPages,
  isStoryContextFeatureEnabled,
  normalizeStoryContextNote,
  type StoryContextPageDialogue,
} from '../../shared/storyContext';
import {
  buildProjectPreviousPages,
  fitProjectStoryContext,
  resolveStoryContextTokenBudget,
} from '../../shared/projectStoryContext';

const EMPTY_PREVIOUS_PAGES: readonly StoryContextPageDialogue[] = [];

export interface ProjectDetailsPaneProps {
  project: ProjectFolder | null;
  onOpenStudio: () => void;
  onAddFromLibrary: () => void;
  onBatchExport: (format: BatchExportFormat) => void;
}

export const ProjectDetailsPane: React.FC<ProjectDetailsPaneProps> = ({
  project,
  onOpenStudio,
  onAddFromLibrary,
  onBatchExport,
}) => {
  const { t } = useI18n();
  const [stats, setStats] = useState<ProjectStats | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const [storyContextDraft, setStoryContextDraft] = useState('');
  const [maxPagesDraft, setMaxPagesDraft] = useState(PREVIOUS_PAGES_WINDOW_MAX);
  const [linesPerPageDraft, setLinesPerPageDraft] = useState(PREVIOUS_PAGES_LINES_PER_PAGE);
  const [storyContextSaved, setStoryContextSaved] = useState(false);
  const savedStoryContextRef = useRef<{
    projectId: number | undefined;
    storyContext: string;
    maxPages: number;
    linesPerPage: number;
  } | null>(null);
  const [isSavingStoryContext, setIsSavingStoryContext] = useState(false);
  const [storyContextError, setStoryContextError] = useState<string | null>(null);
  const [storyContextFeatureEnabled, setStoryContextFeatureEnabled] = useState(false);
  const [storyContextEngines, setStoryContextEngines] = useState<string[]>([]);
  const [storyContextBudget, setStoryContextBudget] = useState(STORY_CONTEXT_DEFAULT_TOKEN_BUDGET);
  const [previousPagesState, setPreviousPagesState] = useState<{
    folderId: number;
    pages: StoryContextPageDialogue[];
  } | null>(null);

  // Re-read on library writes directly instead of relying on the dashboard handing down a new
  // project object; memoizing that list later must not bring the stale pane back.
  const libraryRevision = useProjectLibraryRevision();

  useEffect(() => {
    const incoming = {
      projectId: project?.id,
      storyContext: project?.storyContext ?? '',
      maxPages: clampStoryContextMaxPages(project?.storyContextMaxPages),
      linesPerPage: clampStoryContextLinesPerPage(project?.storyContextLinesPerPage),
    };
    const saved = savedStoryContextRef.current;
    if (
      saved &&
      saved.projectId === incoming.projectId &&
      saved.storyContext === incoming.storyContext &&
      saved.maxPages === incoming.maxPages &&
      saved.linesPerPage === incoming.linesPerPage
    ) {
      return;
    }
    savedStoryContextRef.current = null;
    setStoryContextDraft(incoming.storyContext);
    setMaxPagesDraft(incoming.maxPages);
    setLinesPerPageDraft(incoming.linesPerPage);
    setStoryContextSaved(false);
    setStoryContextError(null);
  }, [
    project?.id,
    project?.storyContext,
    project?.storyContextMaxPages,
    project?.storyContextLinesPerPage,
  ]);

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    let isCancelled = false;
    const applyPopupState = (state?: Partial<PopupState>) => {
      if (isCancelled || !state) return;
      setStoryContextFeatureEnabled(isStoryContextFeatureEnabled(state));
      setStoryContextEngines(
        (state.customApis ?? [])
          .filter((api) => api.storyContextEnabled === true)
          .map((api) => api.modelName),
      );
      setStoryContextBudget(resolveStoryContextTokenBudget(state));
    };
    chrome.runtime.sendMessage(
      { type: 'GET_POPUP_STATE', target: 'background', source: 'studio', request: true },
      (state?: Partial<PopupState>) => {
        if (chrome.runtime.lastError) return;
        applyPopupState(state);
      },
    );
    const handleStorageChange = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string,
    ) => {
      if (areaName !== 'local') return;
      const next = changes[STORAGE_KEYS.POPUP_STATE]?.newValue as Partial<PopupState> | undefined;
      if (next) applyPopupState(next);
    };
    chrome.storage?.onChanged?.addListener?.(handleStorageChange);
    return () => {
      isCancelled = true;
      chrome.storage?.onChanged?.removeListener?.(handleStorageChange);
    };
  }, [project?.id]);

  useEffect(() => {
    if (!project?.id || !storyContextFeatureEnabled) return;
    const folderId = project.id;
    let isCancelled = false;
    void buildProjectPreviousPages(folderId, undefined, {
      maxPages: maxPagesDraft,
      linesPerPage: linesPerPageDraft,
    })
      .then((pages) => {
        if (!isCancelled) setPreviousPagesState({ folderId, pages });
      })
      .catch((error) => {
        console.error('[ProjectDetailsPane] Failed to load previous story-context pages:', error);
        if (!isCancelled) setPreviousPagesState({ folderId, pages: [] });
      });
    return () => {
      isCancelled = true;
    };
  }, [project?.id, storyContextFeatureEnabled, maxPagesDraft, linesPerPageDraft, libraryRevision]);

  const previousPages = previousPagesState && previousPagesState.folderId === project?.id
    ? previousPagesState.pages
    : EMPTY_PREVIOUS_PAGES;

  const storyContextPreview = useMemo(() => {
    if (!project?.id || !storyContextFeatureEnabled) return null;
    return fitProjectStoryContext(
      {
        storyContext: storyContextDraft,
        storyContextMaxPages: maxPagesDraft,
        storyContextLinesPerPage: linesPerPageDraft,
      },
      previousPages,
      storyContextBudget,
    );
  }, [
    project?.id,
    storyContextFeatureEnabled,
    storyContextDraft,
    maxPagesDraft,
    linesPerPageDraft,
    previousPages,
    storyContextBudget,
  ]);

  const savedMaxPages = clampStoryContextMaxPages(project?.storyContextMaxPages);
  const savedLinesPerPage = clampStoryContextLinesPerPage(project?.storyContextLinesPerPage);
  const isStoryContextDirty =
    storyContextDraft !== (project?.storyContext ?? '') ||
    maxPagesDraft !== savedMaxPages ||
    linesPerPageDraft !== savedLinesPerPage;

  /**
   * Persists the project's "Story so far" note and context span through the project store.
   *
   * @returns Resolves after the write and library notification complete.
   */
  const handleSaveStoryContext = async (): Promise<void> => {
    if (!project?.id || isSavingStoryContext) return;
    setIsSavingStoryContext(true);
    setStoryContextError(null);
    try {
      const normalizedStoryContext = normalizeStoryContextNote(storyContextDraft);
      const normalizedMaxPages = clampStoryContextMaxPages(maxPagesDraft);
      const normalizedLinesPerPage = clampStoryContextLinesPerPage(linesPerPageDraft);
      await updateProjectStoryContext(project.id, storyContextDraft, {
        maxPages: maxPagesDraft,
        linesPerPage: linesPerPageDraft,
      });
      savedStoryContextRef.current = {
        projectId: project.id,
        storyContext: normalizedStoryContext,
        maxPages: normalizedMaxPages,
        linesPerPage: normalizedLinesPerPage,
      };
      setStoryContextDraft(normalizedStoryContext);
      setMaxPagesDraft(normalizedMaxPages);
      setLinesPerPageDraft(normalizedLinesPerPage);
      setStoryContextSaved(true);
    } catch (err) {
      console.error('[ProjectDetailsPane] Failed saving story context:', err);
      setStoryContextError(
        err instanceof Error ? err.message : t('studio.projects.details.storyContextSaveFailed')
      );
    } finally {
      setIsSavingStoryContext(false);
    }
  };

  useEffect(() => {
    let isCancelled = false;

    const loadDetails = async () => {
      if (!project || !project.id) {
        setStats(null);
        setCoverUrl(null);
        return;
      }

      // Never leave the previous project's cover displayed while this project loads.
      setCoverUrl(null);

      const pStats = await getProjectStats(project.id);
      if (isCancelled) return;
      setStats(pStats);

      // Load cover thumbnail; a pinned cover only applies while it is still a member page.
      const coverTargetId = project.coverJobId;
      let targetJob = coverTargetId ? await db.translationJobs.get(coverTargetId) : null;
      if (targetJob && targetJob.folderId !== project.id) targetJob = null;
      if (!targetJob) {
        targetJob = await db.translationJobs
          .where('folderId')
          .equals(project.id)
          .first();
      }

      if (targetJob && targetJob.id) {
        const thumbUrl = await getTranslatedPageThumbnailUrl(targetJob.id, 600);
        if (!isCancelled) {
          setCoverUrl(thumbUrl);
        }
      }
    };

    void loadDetails();

    return () => {
      isCancelled = true;
    };
  }, [project, libraryRevision]);

  if (!project) {
    return (
      <aside className="w-80 bg-[#12141c] border-l border-[#262a3b] flex flex-col items-center justify-center p-6 text-center select-none shrink-0">
        <div className="w-12 h-12 rounded-2xl bg-[#161924] border border-[#262a3b] flex items-center justify-center text-[var(--color-studio-muted)] mb-3 shadow-inner">
          <Layers className="w-6 h-6 text-[#e85c82]/40" />
        </div>
        <h4 className="text-sm font-semibold text-slate-300">{t('studio.projects.details.noProjectSelected')}</h4>
        <p className="text-xs text-[var(--color-studio-muted)] mt-1 max-w-[200px] leading-relaxed">
          {t('studio.projects.details.noProjectHint')}
        </p>
      </aside>
    );
  }

  const createdDate = new Date(project.timestamp).toLocaleDateString(undefined, { dateStyle: 'medium' });
  const updatedDate = new Date(project.updatedAt || project.timestamp).toLocaleDateString(undefined, { dateStyle: 'medium' });
  const totalPages = stats?.pageCount || 0;
  const translated = stats?.translatedCount || 0;
  const progressPercent = totalPages > 0 ? Math.round((translated / totalPages) * 100) : 0;
  const sizeMB = stats ? (stats.totalBytes / (1024 * 1024)).toFixed(1) : '0';

  return (
    <aside className="w-80 bg-[#12141c] border-l border-[#262a3b] flex flex-col justify-between p-4 overflow-y-auto select-none shrink-0">
      <div className="flex flex-col gap-5">
        {/* Section Header */}
        <div className="flex items-center justify-between">
          <span className="text-[0.65rem] uppercase font-bold tracking-wider text-slate-400">{t('studio.projects.details.details')}</span>
        </div>

        {/* Cover Banner */}
        <div className="relative w-full h-44 rounded-xl overflow-hidden bg-[#161924] border border-[#262a3b] flex items-center justify-center shadow-inner">
          {coverUrl ? (
            <img src={coverUrl} alt={t('studio.projects.details.coverAlt')} className="w-full h-full object-cover" />
          ) : (
            <div className="flex flex-col items-center text-[var(--color-studio-muted)] text-xs gap-1">
              <Layers className="w-8 h-8 opacity-40 text-slate-600" />
              <span>{t('studio.projects.details.noCover')}</span>
            </div>
          )}
        </div>

        {/* Title & Metadata */}
        <div>
          <h2 className="text-base font-bold text-slate-100 truncate" title={project.title}>
            {project.title}
          </h2>
          <div className="flex items-center gap-2 text-xs text-slate-400 mt-1">
            <span>{t('studio.projects.details.pageCount', { count: totalPages })}</span>
            <span>•</span>
            <span>{sizeMB} MB</span>
          </div>
        </div>

        {/* Translation Progress Section */}
        <div className="flex flex-col gap-2 p-3 rounded-xl bg-[#161924] border border-[#262a3b]">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-300">
            <span>{t('studio.projects.details.progress')}</span>
            <span className="text-[#e85c82] tabular-nums font-bold">{progressPercent}%</span>
          </div>

          <div className="w-full h-2 bg-[#262a3b] rounded-full overflow-hidden flex" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent} aria-label={t('studio.projects.details.progressAria')}>
            <div className="h-full bg-emerald-500 transition" style={{ width: `${progressPercent}%` }} />
            {stats && stats.errorCount > 0 && (
              <div
                className="h-full bg-red-500 transition"
                style={{ width: `${Math.round((stats.errorCount / totalPages) * 100)}%` }}
              />
            )}
          </div>

          <div className="flex items-center justify-between text-[0.7rem] text-slate-400 pt-1">
            <span className="flex items-center gap-1 text-emerald-400 font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              {t('studio.projects.details.translated', { count: translated })}
            </span>
            <span className="flex items-center gap-1 text-[var(--color-studio-muted)]">
              <span className="w-1.5 h-1.5 rounded-full bg-slate-500" />
              {t('studio.projects.details.pending', { count: stats?.pendingCount || 0 })}
            </span>
          </div>
        </div>

        {/* Translation Stats Chips */}
        <div className="flex flex-col gap-2.5 text-xs text-slate-400">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#e85c82]" />
              <span>{t('studio.projects.details.dialogueBubbles')}</span>
            </span>
            <span className="font-semibold text-slate-200 tabular-nums">{stats?.totalTextBlocks || 0}</span>
          </div>

          {stats && stats.languages.length > 0 && (
            <div className="flex items-center justify-between">
              <span>{t('studio.projects.details.targetLanguages')}</span>
              <div className="flex gap-1">
                {stats.languages.map((lang) => (
                  <span
                    key={lang}
                    className="px-1.5 py-0.5 rounded text-[0.65rem] font-bold uppercase bg-[#d23360]/15 text-[#e85c82] border border-[#e85c82]/30"
                  >
                    {lang}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between pt-1 text-[0.7rem]">
            <span className="flex items-center gap-1 text-[var(--color-studio-muted)]">
              <Calendar className="w-3 h-3" /> {t('studio.projects.details.created')}
            </span>
            <span className="text-slate-400">{createdDate}</span>
          </div>

          <div className="flex items-center justify-between text-[0.7rem]">
            <span className="flex items-center gap-1 text-[var(--color-studio-muted)]">
              <Clock className="w-3 h-3" /> {t('studio.projects.details.modified')}
            </span>
            <span className="text-slate-400">{updatedDate}</span>
          </div>
        </div>

        {/* Story Context Section */}
        {storyContextFeatureEnabled && (
        <div className="flex flex-col gap-2 p-3 rounded-xl bg-[#161924] border border-[#262a3b]">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-300">
            <span>{t('studio.projects.details.storyContext')}</span>
            <span
              className="text-[0.65rem] font-normal text-[var(--color-studio-muted)] tabular-nums"
              title={t('studio.projects.details.storyContextTokensTitle')}
            >
              {t('studio.projects.details.storyContextTokens', { count: storyContextPreview?.tokens ?? 0 })}
            </span>
          </div>
          <textarea
            aria-label={t('studio.projects.details.storySoFarAria')}
            placeholder={t('studio.projects.details.storySoFarPlaceholder')}
            value={storyContextDraft}
            onChange={(e) => {
              setStoryContextDraft(e.target.value.slice(0, MAX_STORY_CONTEXT_CHARS));
              setStoryContextSaved(false);
              setStoryContextError(null);
            }}
            rows={5}
            maxLength={MAX_STORY_CONTEXT_CHARS}
            className="w-full p-2 text-xs bg-[#12141c] border border-[#262a3b] rounded-lg text-slate-200 placeholder:text-slate-600 resize-y focus:border-[#e85c82] focus:outline-none select-text"
          />
          <div className="flex items-center justify-between text-[0.65rem] text-[var(--color-studio-muted)]">
            <span>{t('studio.projects.details.storyContextPrivacy')}</span>
            <span className="tabular-nums">{storyContextDraft.length}/{MAX_STORY_CONTEXT_CHARS}</span>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[0.65rem] font-semibold text-slate-300">{t('studio.projects.details.contextSpan')}</span>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[0.65rem] text-[var(--color-studio-muted)]">
                <span>{t('studio.projects.details.previousPages')}</span>
                <select
                  aria-label={t('studio.projects.details.previousPages')}
                  value={maxPagesDraft}
                  onChange={(e) => {
                    setMaxPagesDraft(Number(e.target.value));
                    setStoryContextSaved(false);
                    setStoryContextError(null);
                  }}
                  className="w-full p-1.5 text-xs bg-[#12141c] border border-[#262a3b] rounded-lg text-slate-200 focus:border-[#e85c82] focus:outline-none"
                >
                  {Array.from({ length: PREVIOUS_PAGES_WINDOW_MAX }, (_, index) => index + 1).map((value) => (
                    <option key={value} value={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[0.65rem] text-[var(--color-studio-muted)]">
                <span>{t('studio.projects.details.linesPerPage')}</span>
                <select
                  aria-label={t('studio.projects.details.linesPerPage')}
                  value={linesPerPageDraft}
                  onChange={(e) => {
                    setLinesPerPageDraft(Number(e.target.value));
                    setStoryContextSaved(false);
                    setStoryContextError(null);
                  }}
                  className="w-full p-1.5 text-xs bg-[#12141c] border border-[#262a3b] rounded-lg text-slate-200 focus:border-[#e85c82] focus:outline-none"
                >
                  {Array.from({ length: PREVIOUS_PAGES_LINES_PER_PAGE }, (_, index) => index + 1).map((value) => (
                    <option key={value} value={value}>{value}</option>
                  ))}
                </select>
              </label>
            </div>
            <p className="text-[0.65rem] leading-relaxed text-[var(--color-studio-muted)]">
              {storyContextPreview
                ? `${t('studio.projects.details.spanSummary', {
                  count: storyContextPreview.previousPageCount,
                  budget: storyContextPreview.budget,
                })}${storyContextPreview.dropped ? t('studio.projects.details.trimmedSuffix') : ''}`
                : t('studio.projects.details.spanFallback', {
                  pages: PREVIOUS_PAGES_WINDOW_MAX,
                  lines: PREVIOUS_PAGES_LINES_PER_PAGE,
                })}
            </p>
          </div>
          <p className="text-[0.65rem] leading-relaxed text-[var(--color-studio-muted)]">
            {storyContextEngines.length > 0
              ? t('studio.projects.details.enginesEnabled', { engines: storyContextEngines.join(', ') })
              : t('studio.projects.details.enginesNone')}
          </p>
          <button
            type="button"
            onClick={() => void handleSaveStoryContext()}
            disabled={isSavingStoryContext || !isStoryContextDirty}
            className="w-full py-1.5 px-3 rounded-lg bg-[#d23360] hover:bg-[#bb2952] disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold transition cursor-pointer"
          >
            {isSavingStoryContext ? t('studio.common.saving') : storyContextSaved ? t('studio.common.saved') : t('studio.projects.details.saveStoryContext')}
          </button>
          {storyContextError && (
            <p role="alert" className="text-[0.65rem] leading-relaxed text-red-300">
              {storyContextError}
            </p>
          )}
        </div>
        )}
      </div>

      {/* Bottom CTA Action Buttons */}
      <div className="flex flex-col gap-2 pt-4">
        <button
          type="button"
          onClick={onOpenStudio}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg bg-[#d23360] hover:bg-[#bb2952] text-white text-xs font-semibold shadow-md shadow-[rgba(210, 51, 96,0.25)] transition cursor-pointer"
        >
          <FolderOpen className="w-4 h-4" />
          <span>{t('studio.projects.details.openInStudio')}</span>
        </button>

        <button
          type="button"
          onClick={onAddFromLibrary}
          className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-[#161924] hover:bg-[#202436] border border-[#262a3b] text-slate-200 text-xs font-semibold transition cursor-pointer"
        >
          <PlusCircle className="w-3.5 h-3.5 text-[#e85c82]" />
          <span>{t('studio.projects.details.addPagesFromLibrary')}</span>
        </button>

        {/* Export Options Dropdown */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setIsExportMenuOpen((v) => !v)}
            className="w-full flex items-center justify-between py-2 px-3 rounded-lg bg-[#161924] hover:bg-[#202436] border border-[#262a3b] text-slate-300 text-xs font-medium transition cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Download className="w-3.5 h-3.5 text-slate-400" />
              <span>{t('studio.projects.details.exportPackage')}</span>
            </span>
            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
          </button>

          {isExportMenuOpen && (
            <div className="absolute bottom-full left-0 right-0 mb-1 bg-[#161924] border border-[#262a3b] rounded-lg shadow-xl z-50 py-1 text-xs text-slate-200">
              <button
                type="button"
                onClick={() => {
                  setIsExportMenuOpen(false);
                  onBatchExport('images');
                }}
                className="w-full flex items-center gap-2 px-3 py-2 hover:bg-[#262a3b] transition text-left cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#e85c82]" />
                <div>
                  <div className="font-semibold">{t('studio.common.standardZip')}</div>
                  <div className="text-[0.65rem] text-slate-400">{t('studio.projects.details.standardZipHint')}</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsExportMenuOpen(false);
                  onBatchExport('cbz');
                }}
                className="w-full flex items-center gap-2 px-3 py-2 hover:bg-[#262a3b] transition text-left cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-emerald-400" />
                <div>
                  <div className="font-semibold">{t('studio.projects.details.comicCbz')}</div>
                  <div className="text-[0.65rem] text-slate-400">{t('studio.projects.details.comicCbzHint')}</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsExportMenuOpen(false);
                  onBatchExport('psd');
                }}
                className="w-full flex items-center gap-2 px-3 py-2 hover:bg-[#262a3b] transition text-left cursor-pointer"
              >
                <FileCode className="w-3.5 h-3.5 text-[#e85c82]" />
                <div>
                  <div className="font-semibold">{t('studio.projects.details.layeredPsd')}</div>
                  <div className="text-[0.65rem] text-slate-400">{t('studio.projects.details.layeredPsdHint')}</div>
                </div>
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
