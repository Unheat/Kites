import React, { useEffect, useMemo, useState } from 'react';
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
import { db, type ProjectFolder } from '../../db';
import { getProjectStats, updateProjectStoryContext, type ProjectStats } from '../state/projectStore';
import { useProjectLibraryRevision } from '../state/useProjectLibraryRevision';
import { getTranslatedPageThumbnailUrl } from '../canvas/thumbnailRenderer';
import type { BatchExportFormat } from '../export/batchExport';
import type { PopupState } from '../../shared/types';
import {
  MAX_STORY_CONTEXT_CHARS,
  MAX_STORY_CONTEXT_DIRECTIVE_CHARS,
  PREVIOUS_PAGES_LINES_PER_PAGE,
  PREVIOUS_PAGES_WINDOW_MAX,
  STORY_CONTEXT_DEFAULT_TOKEN_BUDGET,
  clampStoryContextLinesPerPage,
  clampStoryContextMaxPages,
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
  const [stats, setStats] = useState<ProjectStats | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const [storyContextDraft, setStoryContextDraft] = useState('');
  const [directiveDraft, setDirectiveDraft] = useState('');
  const [maxPagesDraft, setMaxPagesDraft] = useState(PREVIOUS_PAGES_WINDOW_MAX);
  const [linesPerPageDraft, setLinesPerPageDraft] = useState(PREVIOUS_PAGES_LINES_PER_PAGE);
  const [storyContextSaved, setStoryContextSaved] = useState(false);
  const [isSavingStoryContext, setIsSavingStoryContext] = useState(false);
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
    setStoryContextDraft(project?.storyContext ?? '');
    setDirectiveDraft(project?.storyContextDirective ?? '');
    setMaxPagesDraft(clampStoryContextMaxPages(project?.storyContextMaxPages));
    setLinesPerPageDraft(clampStoryContextLinesPerPage(project?.storyContextLinesPerPage));
    setStoryContextSaved(false);
  }, [
    project?.id,
    project?.storyContext,
    project?.storyContextDirective,
    project?.storyContextMaxPages,
    project?.storyContextLinesPerPage,
  ]);

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    let isCancelled = false;
    chrome.runtime.sendMessage(
      { type: 'GET_POPUP_STATE', target: 'background', source: 'studio', request: true },
      (state?: Partial<PopupState>) => {
        if (isCancelled || chrome.runtime.lastError || !state) return;
        setStoryContextEngines(
          (state.customApis ?? [])
            .filter((api) => api.storyContextEnabled === true)
            .map((api) => api.modelName),
        );
        setStoryContextBudget(resolveStoryContextTokenBudget(state));
      },
    );
    return () => {
      isCancelled = true;
    };
  }, [project?.id]);

  useEffect(() => {
    if (!project?.id) return;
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
  }, [project?.id, maxPagesDraft, linesPerPageDraft, libraryRevision]);

  const previousPages = previousPagesState && previousPagesState.folderId === project?.id
    ? previousPagesState.pages
    : EMPTY_PREVIOUS_PAGES;

  const storyContextPreview = useMemo(() => {
    if (!project?.id) return null;
    return fitProjectStoryContext(
      {
        storyContext: storyContextDraft,
        storyContextDirective: directiveDraft,
        storyContextMaxPages: maxPagesDraft,
        storyContextLinesPerPage: linesPerPageDraft,
      },
      previousPages,
      storyContextBudget,
    );
  }, [
    project?.id,
    storyContextDraft,
    directiveDraft,
    maxPagesDraft,
    linesPerPageDraft,
    previousPages,
    storyContextBudget,
  ]);

  const savedMaxPages = clampStoryContextMaxPages(project?.storyContextMaxPages);
  const savedLinesPerPage = clampStoryContextLinesPerPage(project?.storyContextLinesPerPage);
  const isStoryContextDirty =
    storyContextDraft !== (project?.storyContext ?? '') ||
    directiveDraft !== (project?.storyContextDirective ?? '') ||
    maxPagesDraft !== savedMaxPages ||
    linesPerPageDraft !== savedLinesPerPage;

  /**
   * Persists the project's "Story so far" note, directive, and context span through the project
   * store.
   *
   * @returns Resolves after the write and library notification complete.
   */
  const handleSaveStoryContext = async (): Promise<void> => {
    if (!project?.id || isSavingStoryContext) return;
    setIsSavingStoryContext(true);
    try {
      await updateProjectStoryContext(project.id, storyContextDraft, {
        directive: directiveDraft,
        maxPages: maxPagesDraft,
        linesPerPage: linesPerPageDraft,
      });
      setStoryContextSaved(true);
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

      const pStats = await getProjectStats(project.id);
      if (isCancelled) return;
      setStats(pStats);

      // Load cover thumbnail
      const coverTargetId = project.coverJobId;
      let targetJob = coverTargetId ? await db.translationJobs.get(coverTargetId) : null;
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
        <h4 className="text-sm font-semibold text-slate-300">No project selected</h4>
        <p className="text-xs text-[var(--color-studio-muted)] mt-1 max-w-[200px] leading-relaxed">
          Select a project to inspect its translation progress, chapters, and export packages.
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
          <span className="text-[0.65rem] uppercase font-bold tracking-wider text-slate-400">Details</span>
        </div>

        {/* Cover Banner */}
        <div className="relative w-full h-44 rounded-xl overflow-hidden bg-[#161924] border border-[#262a3b] flex items-center justify-center shadow-inner">
          {coverUrl ? (
            <img src={coverUrl} alt="Cover" className="w-full h-full object-cover" />
          ) : (
            <div className="flex flex-col items-center text-[var(--color-studio-muted)] text-xs gap-1">
              <Layers className="w-8 h-8 opacity-40 text-slate-600" />
              <span>No cover page</span>
            </div>
          )}
        </div>

        {/* Title & Metadata */}
        <div>
          <h2 className="text-base font-bold text-slate-100 truncate" title={project.title}>
            {project.title}
          </h2>
          <div className="flex items-center gap-2 text-xs text-slate-400 mt-1">
            <span>{totalPages} {totalPages === 1 ? 'page' : 'pages'}</span>
            <span>•</span>
            <span>{sizeMB} MB</span>
          </div>
        </div>

        {/* Translation Progress Section */}
        <div className="flex flex-col gap-2 p-3 rounded-xl bg-[#161924] border border-[#262a3b]">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-300">
            <span>Progress</span>
            <span className="text-[#e85c82] tabular-nums font-bold">{progressPercent}%</span>
          </div>

          <div className="w-full h-2 bg-[#262a3b] rounded-full overflow-hidden flex" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent} aria-label="Project progress">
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
              {translated} Translated
            </span>
            <span className="flex items-center gap-1 text-[var(--color-studio-muted)]">
              <span className="w-1.5 h-1.5 rounded-full bg-slate-500" />
              {stats?.pendingCount || 0} Pending
            </span>
          </div>
        </div>

        {/* Translation Stats Chips */}
        <div className="flex flex-col gap-2.5 text-xs text-slate-400">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#e85c82]" />
              <span>Dialogue Bubbles</span>
            </span>
            <span className="font-semibold text-slate-200 tabular-nums">{stats?.totalTextBlocks || 0}</span>
          </div>

          {stats && stats.languages.length > 0 && (
            <div className="flex items-center justify-between">
              <span>Target Languages</span>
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
              <Calendar className="w-3 h-3" /> Created
            </span>
            <span className="text-slate-400">{createdDate}</span>
          </div>

          <div className="flex items-center justify-between text-[0.7rem]">
            <span className="flex items-center gap-1 text-[var(--color-studio-muted)]">
              <Clock className="w-3 h-3" /> Modified
            </span>
            <span className="text-slate-400">{updatedDate}</span>
          </div>
        </div>

        {/* Story Context Section */}
        <div className="flex flex-col gap-2 p-3 rounded-xl bg-[#161924] border border-[#262a3b]">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-300">
            <span>Story context</span>
            <span
              className="text-[0.65rem] font-normal text-[var(--color-studio-muted)] tabular-nums"
              title="Estimated prompt tokens for the resolved story context payload"
            >
              ~{storyContextPreview?.tokens ?? 0} tokens
            </span>
          </div>
          <textarea
            aria-label="Story so far"
            placeholder="Story so far: names, relationships, tone, and events from earlier pages..."
            value={storyContextDraft}
            onChange={(e) => {
              setStoryContextDraft(e.target.value.slice(0, MAX_STORY_CONTEXT_CHARS));
              setStoryContextSaved(false);
            }}
            rows={5}
            maxLength={MAX_STORY_CONTEXT_CHARS}
            className="w-full p-2 text-xs bg-[#12141c] border border-[#262a3b] rounded-lg text-slate-200 placeholder:text-slate-600 resize-y focus:border-[#e85c82] focus:outline-none select-text"
          />
          <div className="flex items-center justify-between text-[0.65rem] text-[var(--color-studio-muted)]">
            <span>Sent only to Custom APIs with story context enabled.</span>
            <span className="tabular-nums">{storyContextDraft.length}/{MAX_STORY_CONTEXT_CHARS}</span>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[0.65rem] font-semibold text-slate-300">Tone / style directive</span>
            <textarea
              aria-label="Tone / style directive"
              placeholder="Tone and style for this project: formal address, keep honorifics, preserve SFX..."
              value={directiveDraft}
              onChange={(e) => {
                setDirectiveDraft(e.target.value.slice(0, MAX_STORY_CONTEXT_DIRECTIVE_CHARS));
                setStoryContextSaved(false);
              }}
              rows={2}
              maxLength={MAX_STORY_CONTEXT_DIRECTIVE_CHARS}
              className="w-full p-2 text-xs bg-[#12141c] border border-[#262a3b] rounded-lg text-slate-200 placeholder:text-slate-600 resize-y focus:border-[#e85c82] focus:outline-none select-text"
            />
            <span className="self-end text-[0.65rem] text-[var(--color-studio-muted)] tabular-nums">
              {directiveDraft.length}/{MAX_STORY_CONTEXT_DIRECTIVE_CHARS}
            </span>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[0.65rem] font-semibold text-slate-300">Context span</span>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[0.65rem] text-[var(--color-studio-muted)]">
                <span>Previous pages</span>
                <select
                  aria-label="Previous pages"
                  value={maxPagesDraft}
                  onChange={(e) => {
                    setMaxPagesDraft(Number(e.target.value));
                    setStoryContextSaved(false);
                  }}
                  className="w-full p-1.5 text-xs bg-[#12141c] border border-[#262a3b] rounded-lg text-slate-200 focus:border-[#e85c82] focus:outline-none"
                >
                  {Array.from({ length: PREVIOUS_PAGES_WINDOW_MAX }, (_, index) => index + 1).map((value) => (
                    <option key={value} value={value}>{value}</option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-[0.65rem] text-[var(--color-studio-muted)]">
                <span>Lines per page</span>
                <select
                  aria-label="Lines per page"
                  value={linesPerPageDraft}
                  onChange={(e) => {
                    setLinesPerPageDraft(Number(e.target.value));
                    setStoryContextSaved(false);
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
                ? `${storyContextPreview.previousPageCount} previous page${storyContextPreview.previousPageCount === 1 ? '' : 's'} included · budget ${storyContextPreview.budget} tokens${storyContextPreview.dropped ? ' · trimmed to fit budget' : ''}`
                : `Newest pages first, up to ${PREVIOUS_PAGES_WINDOW_MAX} pages and ${PREVIOUS_PAGES_LINES_PER_PAGE} lines per page.`}
            </p>
          </div>
          <p className="text-[0.65rem] leading-relaxed text-[var(--color-studio-muted)]">
            {storyContextEngines.length > 0
              ? `Story context will be sent to: ${storyContextEngines.join(', ')}.`
              : 'No Custom API has story context enabled yet — enable it in the API settings.'}
          </p>
          <button
            type="button"
            onClick={() => void handleSaveStoryContext()}
            disabled={isSavingStoryContext || !isStoryContextDirty}
            className="w-full py-1.5 px-3 rounded-lg bg-[#d23360] hover:bg-[#bb2952] disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold transition cursor-pointer"
          >
            {isSavingStoryContext ? 'Saving…' : storyContextSaved ? 'Saved' : 'Save story context'}
          </button>
        </div>
      </div>

      {/* Bottom CTA Action Buttons */}
      <div className="flex flex-col gap-2 pt-4">
        <button
          type="button"
          onClick={onOpenStudio}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg bg-[#d23360] hover:bg-[#bb2952] text-white text-xs font-semibold shadow-md shadow-[rgba(210, 51, 96,0.25)] transition cursor-pointer"
        >
          <FolderOpen className="w-4 h-4" />
          <span>Open in Studio</span>
        </button>

        <button
          type="button"
          onClick={onAddFromLibrary}
          className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-[#161924] hover:bg-[#202436] border border-[#262a3b] text-slate-200 text-xs font-semibold transition cursor-pointer"
        >
          <PlusCircle className="w-3.5 h-3.5 text-[#e85c82]" />
          <span>Add Pages from Library</span>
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
              <span>Export Package</span>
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
                  <div className="font-semibold">Standard ZIP</div>
                  <div className="text-[0.65rem] text-slate-400">Numbered image scans</div>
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
                  <div className="font-semibold">Comic Book CBZ</div>
                  <div className="text-[0.65rem] text-slate-400">For comic reader apps</div>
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
                  <div className="font-semibold">Layered Photoshop PSD</div>
                  <div className="text-[0.65rem] text-slate-400">Clean art + editable text</div>
                </div>
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
};
