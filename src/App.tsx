import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import {
  cleanupOldJobs,
  db,
  deleteJobs,
  type TranslationJob,
  type ImageRecord,
  type TextBlock,
} from './db';
import {
  Upload,
  FolderOpen,
  Trash2,
  FileImage,
  Layers,
  PanelLeftClose,
  Loader,
} from 'lucide-react';
import './index.css';
import { Studio } from './studio/Studio';
import { ProjectsDashboard } from './studio/projects/ProjectsDashboard';
import { AddFromLibraryModal } from './studio/modals/AddFromLibraryModal';
import type { TextObject } from './studio/types';
import type { ProjectFolder } from './db';
import {
  BatchUploadError,
  collectFolderUploadFiles,
  formatStudioUploadError,
  getUploadDisplayName,
  uploadStudioPagesBatch,
  type BatchUploadProgress,
} from './shared/studioUpload';
import { STUDIO_IMAGE_INPUT_ACCEPT } from './shared/constants';
import { useI18n } from './shared/i18n';
import { useStoredUiLanguage } from './shared/i18n/useStoredUiLanguage';
import { restoreTextObject } from './studio/state/persistedTextObjects';
import { useLayoutReadiness } from './studio/state/layoutReadiness';
import { loadOrMigratePageLayerTree } from './studio/layers/persistence';
import { saveStudioPageToDb } from './studio/layers/saveStudioPage';
import type { PageLayerTree } from './studio/layers/types';

export type DragHandle = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export interface ActiveDragState {
  blockId: number;
  handle: DragHandle;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  origW: number;
  origH: number;
  origFontSize: number;
  origLines: string[];
  translatedText: string;
  fontFamily: string;
}

/** Minimum allowable width and height for an interactive text block in pixels. */
export const MIN_BLOCK_SIZE = 24;

/**
 * Computes bounded rectangle coordinates and dimensions based on handle movement.
 * (Preserved for backward-compatibility with testing and geometry utilities)
 */
export function computeNewBounds(
  drag: ActiveDragState,
  deltaX: number,
  deltaY: number,
  maxImageW: number,
  maxImageH: number
): { x: number; y: number; w: number; h: number } {
  const { origX, origY, origW, origH, handle } = drag;

  if (handle === 'move') {
    let x = origX + deltaX;
    let y = origY + deltaY;
    if (maxImageW > 0) {
      x = Math.max(0, Math.min(maxImageW - origW, x));
    }
    if (maxImageH > 0) {
      y = Math.max(0, Math.min(maxImageH - origH, y));
    }
    return { x, y, w: origW, h: origH };
  }

  let x = origX;
  let y = origY;
  let w = origW;
  let h = origH;

  if (handle === 'e' || handle === 'ne' || handle === 'se') {
    w = Math.max(MIN_BLOCK_SIZE, origW + deltaX);
    if (maxImageW > 0 && x + w > maxImageW) {
      w = maxImageW - x;
    }
  } else if (handle === 'w' || handle === 'nw' || handle === 'sw') {
    const maxDeltaX = origW - MIN_BLOCK_SIZE;
    const minDeltaX = -origX;
    const clampedDeltaX = Math.max(minDeltaX, Math.min(maxDeltaX, deltaX));
    x = origX + clampedDeltaX;
    w = origW - clampedDeltaX;
  }

  if (handle === 's' || handle === 'se' || handle === 'sw') {
    h = Math.max(MIN_BLOCK_SIZE, origH + deltaY);
    if (maxImageH > 0 && y + h > maxImageH) {
      h = maxImageH - y;
    }
  } else if (handle === 'n' || handle === 'ne' || handle === 'nw') {
    const maxDeltaY = origH - MIN_BLOCK_SIZE;
    const minDeltaY = -origY;
    const clampedDeltaY = Math.max(minDeltaY, Math.min(maxDeltaY, deltaY));
    y = origY + clampedDeltaY;
    h = origH - clampedDeltaY;
  }

  return { x, y, w, h };
}

/**
 * Reads the one-time dashboard deep-link job id from the current URL.
 *
 * @returns Valid positive integer job id, or null when absent or malformed.
 */
function readDeepLinkJobId(): number | null {
  const raw = new URLSearchParams(window.location.search).get('jobId');
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export default function App() {
  const { t } = useI18n();
  const [jobs, setJobs] = useState<TranslationJob[]>([]);
  const [activeJobId, setActiveJobId] = useState<number | null>(null);
  const [imageRecord, setImageRecord] = useState<ImageRecord | null>(null);
  const [textBlocks, setTextBlocks] = useState<TextBlock[]>([]);
  const [layerTree, setLayerTree] = useState<PageLayerTree | null>(null);
  const [isLeftDrawerOpen, setIsLeftDrawerOpen] = useState(false);

  const [originalImageEl, setOriginalImageEl] = useState<HTMLImageElement | null>(null);
  const [cleanedImageEl, setCleanedImageEl] = useState<HTMLImageElement | null>(null);

  const [currentProjectId, setCurrentProjectId] = useState<number | null>(null);
  const [activeProject, setActiveProject] = useState<ProjectFolder | null>(null);
  const [isAddFromLibraryOpen, setIsAddFromLibraryOpen] = useState(false);
  const [addFromLibraryProjectId, setAddFromLibraryProjectId] = useState<number | null>(null);

  // Studio editor is the default workspace; Projects dashboard is an optional library manager
  const [appMode, setAppMode] = useState<'dashboard' | 'editor'>('editor');

  const handleOpenProject = async (projectId: number) => {
    setCurrentProjectId(projectId);
    const proj = await db.projectFolders.get(projectId);
    setActiveProject(proj || null);

    const memberJobs = await db.translationJobs
      .where('folderId')
      .equals(projectId)
      .sortBy('projectOrder');

    if (memberJobs.length > 0 && memberJobs[0].id) {
      setActiveJobId(memberJobs[0].id);
    } else {
      setActiveJobId(null);
    }
    setAppMode('editor');
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const activeBlobUrlsRef = useRef<string[]>([]);
  const jobLoadVersionRef = useRef(0);
  const deepLinkAppliedRef = useRef(false);
  const activeJobIdRef = useRef<number | null>(activeJobId);
  const uploadInFlightRef = useRef(false);
  useLayoutEffect(() => {
    activeJobIdRef.current = activeJobId;
  }, [activeJobId]);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<BatchUploadProgress | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Revoke active Blob URLs on component unmount
  useEffect(() => {
    return () => {
      jobLoadVersionRef.current += 1;
      activeBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      activeBlobUrlsRef.current = [];
    };
  }, []);

  useStoredUiLanguage();

  // Load jobs from Dexie
  const loadJobs = useCallback(async () => {
    try {
      const allJobs = await db.translationJobs.orderBy('timestamp').reverse().toArray();
      setJobs(allJobs);
      if (allJobs.length > 0) {
        // `?jobId=` is an entry deep link, not a permanent selection pin: apply it once on the
        // first load so later job events, uploads and deletes keep the user's chosen page.
        const deepLinkJobId = deepLinkAppliedRef.current ? null : readDeepLinkJobId();
        deepLinkAppliedRef.current = true;
        if (deepLinkJobId && allJobs.some((j) => j.id === deepLinkJobId)) {
          setActiveJobId(deepLinkJobId);
        } else {
          setActiveJobId((curr) => curr ?? allJobs[0].id ?? null);
        }
      }
      return allJobs;
    } catch (err) {
      console.error('[Studio] Failed to load jobs:', err);
      return [];
    }
  }, []);

  /**
   * Loads one page, ignoring database/image callbacks superseded by another selection.
   * @param jobIdToLoad Selected persisted job ID, or null to clear the viewport.
   * @returns Resolves once the current page records have been read.
   */
  const loadJobDetails = useCallback(async (jobIdToLoad: number | null) => {
    const loadVersion = ++jobLoadVersionRef.current;
    setImageRecord(null);
    setTextBlocks([]);
    setLayerTree(null);
    setOriginalImageEl(null);
    setCleanedImageEl(null);
    // Revoke prior page Blob URLs to prevent memory accumulation across page switches
    activeBlobUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    activeBlobUrlsRef.current = [];
    if (!jobIdToLoad) return;

    try {
      const img = await db.images.where({ jobId: jobIdToLoad }).first();
      if (loadVersion !== jobLoadVersionRef.current) return;
      const blocks = img?.id ? await db.textBlocks.where({ imageId: img.id }).toArray() : [];
      if (loadVersion !== jobLoadVersionRef.current) return;
      const tree = img ? await loadOrMigratePageLayerTree(img, blocks) : null;
      if (loadVersion !== jobLoadVersionRef.current) return;
      setImageRecord(img || null);
      setTextBlocks(blocks);
      setLayerTree(tree);

      // Load original image element
      if (img?.rawImageBlob) {
        const origUrl = URL.createObjectURL(img.rawImageBlob);
        activeBlobUrlsRef.current.push(origUrl);
        const origImg = new Image();
        origImg.onload = () => {
          if (loadVersion === jobLoadVersionRef.current) setOriginalImageEl(origImg);
        };
        origImg.src = origUrl;
      } else {
        setOriginalImageEl(null);
      }

      // Load cleaned image element
      if (img?.translatedImageBlob) {
        const cleanUrl = URL.createObjectURL(img.translatedImageBlob);
        activeBlobUrlsRef.current.push(cleanUrl);
        const cleanImg = new Image();
        cleanImg.onload = () => {
          if (loadVersion === jobLoadVersionRef.current) setCleanedImageEl(cleanImg);
        };
        cleanImg.src = cleanUrl;
      } else {
        setCleanedImageEl(null);
      }
    } catch (err) {
      console.error('[Studio] Failed loading job details:', err);
    }
  }, []);

  useEffect(() => {
    void cleanupOldJobs().then(() => loadJobs());
  }, [loadJobs]);

  useEffect(() => {
    void loadJobDetails(activeJobId);
  }, [activeJobId, loadJobDetails]);

  // Listen for pipeline completion and background-side terminal status changes
  useEffect(() => {
    const handleRuntimeMessage = (message: any) => {
      if (message?.type === 'JOB_COMPLETED' || message?.type === 'IMAGE_TRANSLATED') {
        void loadJobs();
        const completedJobId = message.payload?.jobId;
        if (!completedJobId || completedJobId === activeJobId) {
          void loadJobDetails(activeJobId);
        }
      } else if (message?.type === 'JOB_ERROR') {
        void loadJobs();
      } else if (message?.type === 'JOB_STATUS_CHANGED') {
        // Restart recovery, stale reclamation and failed dispatches write terminal rows in the
        // background and only emit JOB_STATUS_CHANGED; refresh the drawer without waiting for
        // the next job event.
        void loadJobs();
        const changedJobId = message.payload?.jobId;
        if (typeof changedJobId === 'number' && changedJobId === activeJobId) {
          void loadJobDetails(activeJobId);
        }
      }
    };
    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    return () => chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
  }, [activeJobId, loadJobs, loadJobDetails]);

  const activeJob = jobs.find((j) => j.id === activeJobId);
  const activeJobTargetLang = activeJob?.targetLang;

  // Map Dexie TextBlocks to Studio TextObjects; keep identity stable during upload/UI updates.
  // The job language seeds hyphenation for legacy blocks that need a first-time reflow.
  const studioTextObjects = useMemo(
    () => textBlocks.map((block) => restoreTextObject(block, activeJobTargetLang)),
    [textBlocks, activeJobTargetLang]
  );

  // Re-flow only layouts measured while hyphenation/fonts were still loading; persisted
  // lines, moves, selections, edits, and undo stacks are never touched or reset.
  // Page id is a dependency so a job switch cancels the previous wait instead of retrying it.
  useLayoutReadiness(activeJobTargetLang, activeJobId);

  /**
   * Uploads one or more pages through the same persisted pipeline entry point.
   * For batch uploads, updates progress state sequentially and sets the first uploaded page as active.
   *
   * @param files Single File or array of Files selected by the user.
   * @returns Resolves after queue acknowledgement and library refresh, or visible failure feedback.
   */
  const handlePageUpload = async (files: File | File[]): Promise<void> => {
    const fileList = Array.isArray(files) ? files : [files];
    if (fileList.length === 0) return;
    if (uploadInFlightRef.current) return;
    uploadInFlightRef.current = true;
    setIsUploading(true);
    setUploadError(null);
    setUploadProgress({
      current: 1,
      total: fileList.length,
      currentFileName: getUploadDisplayName(fileList[0]),
    });

    let firstQueuedId: number | null = null;
    try {
      const jobIds = await uploadStudioPagesBatch(
        fileList,
        (progress) => {
          setUploadProgress(progress);
        },
        currentProjectId !== null ? { folderId: currentProjectId } : undefined
      );
      if (jobIds.length > 0) {
        firstQueuedId = jobIds[0];
      }
      await loadJobs();
      if (firstQueuedId !== null) {
        setActiveJobId(firstQueuedId);
      }
    } catch (err) {
      console.error('[Studio] Manual upload failed:', err);
      if (err instanceof BatchUploadError && err.queuedJobIds.length > 0) {
        firstQueuedId = err.queuedJobIds[0];
      }
      setUploadError(formatStudioUploadError(err, t));
      await loadJobs();
      if (firstQueuedId !== null) {
        setActiveJobId(firstQueuedId);
      }
    } finally {
      uploadInFlightRef.current = false;
      setIsUploading(false);
      setUploadProgress(null);
    }
  };

  /**
   * Reads and resets the library file input so the same files can be selected again.
   * Passes all selected files to handlePageUpload for batch queueing.
   *
   * @param event Native file-input change event.
   * @returns Resolves after the selected page uploads complete.
   */
  const handleManualUpload = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const fileList = event.currentTarget.files;
    const files = fileList ? Array.from(fileList) : [];
    event.currentTarget.value = '';
    if (files.length > 0) await handlePageUpload(files);
  };

  /**
   * Filters and naturally sorts a selected folder, then queues its supported pages.
   * @param event Folder file-input change event.
   * @returns Resolves after the selected folder uploads complete or an error is shown.
   */
  const handleFolderUpload = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const fileList = event.currentTarget.files;
    const selection = collectFolderUploadFiles(fileList ?? []);
    event.currentTarget.value = '';
    if (uploadInFlightRef.current) return;
    if (selection.files.length === 0) {
      setUploadError(t('studio.common.noSupportedImages'));
      return;
    }
    await handlePageUpload(selection.files);
  };

  const handleDeleteJob = async (jobId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    await deleteJobs([jobId]);
    await loadJobs();
    if (activeJobId === jobId) {
      setActiveJobId(null);
    }
  };

  /**
   * Replaces the in-memory record and rendered clean-plate image after a raster is
   * persisted by Save, Retranslate or Colorize.
   *
   * @param targetJobId - Job that produced the raster; updates for another page are ignored.
   * @param blob - Newly persisted clean-plate raster.
   * @returns Nothing.
   */
  const handleTranslatedImageBlobUpdated = useCallback(
    (targetJobId: number | undefined, blob: Blob): void => {
      if (!targetJobId || targetJobId !== activeJobIdRef.current) return;
      setImageRecord((prev) => (prev ? { ...prev, translatedImageBlob: blob } : prev));
      const loadVersion = jobLoadVersionRef.current;
      const cleanUrl = URL.createObjectURL(blob);
      activeBlobUrlsRef.current.push(cleanUrl);
      const cleanImg = new Image();
      cleanImg.onload = () => {
        if (loadVersion === jobLoadVersionRef.current) setCleanedImageEl(cleanImg);
      };
      cleanImg.src = cleanUrl;
    },
    []
  );

  const handleSaveToDb = async (
    savedImageBlob: Blob,
    updatedObjects: TextObject[],
    savedLayerTree?: PageLayerTree
  ) => {
    const targetJobId = activeJobId ?? undefined;
    const targetImageId = activeJobId && imageRecord?.id ? imageRecord.id : undefined;
    await saveStudioPageToDb(targetImageId, savedImageBlob, updatedObjects, savedLayerTree);
    handleTranslatedImageBlobUpdated(targetJobId, savedImageBlob);
  };

  return (
    <div className="dark relative w-full h-dvh overflow-hidden bg-[#090a0f] text-slate-100 flex">
      <input
        type="file"
        ref={fileInputRef}
        accept={STUDIO_IMAGE_INPUT_ACCEPT}
        multiple
        onChange={handleManualUpload}
        disabled={isUploading}
        className="hidden"
      />
      <input
        type="file"
        ref={folderInputRef}
        webkitdirectory=""
        onChange={handleFolderUpload}
        disabled={isUploading}
        className="hidden"
      />

      {/* Global Add from Library Modal */}
      <AddFromLibraryModal
        isOpen={isAddFromLibraryOpen}
        projectId={addFromLibraryProjectId}
        onClose={() => setIsAddFromLibraryOpen(false)}
        // Editor-only refresh. The project views (dashboard, cards, rail) re-read through the
        // shared library revision that the projectStore/delete/upload write paths bump.
        onJobsAdded={() => {
          void loadJobs();
          if (activeJobId) void loadJobDetails(activeJobId);
        }}
      />

      {/* MODE 1: PROJECTS DASHBOARD */}
      {appMode === 'dashboard' ? (
        <ProjectsDashboard
          onOpenProject={handleOpenProject}
          onBackToEditor={() => setAppMode('editor')}
          onOpenAddFromLibrary={(projId) => {
            setAddFromLibraryProjectId(projId);
            setIsAddFromLibraryOpen(true);
          }}
        />
      ) : (
        /* MODE 2: CANVAS EDITOR VIEW */
        <>
          {/* Left Project Library Drawer */}
          {isLeftDrawerOpen && (
            <aside className="w-64 border-r border-[#282d3f] bg-[#12141c] flex flex-col z-40 shrink-0">
              <div className="flex items-center justify-between p-3 border-b border-[#282d3f]">
                <span className="font-semibold text-xs text-slate-200">{t('studio.app.libraryPages', { count: jobs.length })}</span>
                <button
                  onClick={() => setIsLeftDrawerOpen(false)}
                  className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
              </div>

              <div className="p-2 border-b border-[#282d3f] flex flex-col gap-1.5">
                <button
                  onClick={() => setAppMode('dashboard')}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-[#e85c82]/40 bg-[#d23360]/10 hover:bg-[#d23360]/20 text-xs text-[#e85c82] font-semibold transition"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>{t('studio.app.mangaProjectsHub')}</span>
                </button>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploading}
                  className="w-full flex flex-col items-center justify-center gap-1 py-1.5 px-2 rounded-lg border border-dashed border-[#282d3f] hover:border-slate-500 bg-[#090a0f] text-xs text-slate-300 font-medium transition"
                >
                  <div className="flex items-center gap-1.5">
                    {isUploading ? (
                      <Loader className="w-3.5 h-3.5 text-[#e85c82] animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {uploadProgress && uploadProgress.total > 1
                        ? t('studio.common.queueingProgress', {
                            current: uploadProgress.current,
                            total: uploadProgress.total,
                          })
                        : isUploading
                        ? t('studio.common.queueingPage')
                        : t('studio.app.uploadImages')}
                    </span>
                  </div>
                  {uploadProgress && uploadProgress.total > 1 && (
                    <div className="w-full bg-[#1c1f2e] h-1 rounded-full overflow-hidden">
                      <div
                        className="bg-[#e85c82] h-full rounded-full transition duration-300 ease-out"
                        style={{
                          width: `${Math.round((uploadProgress.current / uploadProgress.total) * 100)}%`,
                        }}
                      />
                    </div>
                  )}
                </button>
                <button
                  onClick={() => folderInputRef.current?.click()}
                  disabled={isUploading}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg border border-dashed border-[#282d3f] hover:border-slate-500 bg-[#090a0f] text-xs text-slate-300 font-medium transition"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>{t('studio.common.uploadFolder')}</span>
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-2 space-y-1">
                {jobs.map((job) => {
                  const isActive = job.id === activeJobId;
                  return (
                    <div
                      key={job.id}
                      onClick={() => setActiveJobId(job.id!)}
                      className={`flex items-center justify-between p-2 rounded-lg cursor-pointer text-xs transition ${
                        isActive
                          ? 'bg-[#e85c82]/15 border border-[#e85c82]/45 text-[#f0819e]'
                          : 'hover:bg-[#1c1f2e] text-slate-300 border border-transparent'
                      }`}
                    >
                      <div className="flex items-center gap-2 truncate">
                        <FileImage className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="truncate">{job.srcUrl || t('studio.app.pageHash', { id: job.id })}</span>
                      </div>
                      <button
                        onClick={(e) => handleDeleteJob(job.id!, e)}
                        className="p-1 rounded text-slate-500 hover:text-red-400 transition"
                        title={t('studio.app.deletePage')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </aside>
          )}

          {/* Main Studio Viewport */}
          <div className="flex-1 flex flex-col overflow-hidden relative">
            {uploadError && (
              <div role="alert" className="px-3 py-2 text-xs text-red-300 bg-red-950/40 border-b border-red-900/50">
                {uploadError}
              </div>
            )}
            {originalImageEl || cleanedImageEl ? (
              <Studio
                jobId={activeJobId ?? undefined}
                originalImage={originalImageEl}
                cleanedImage={cleanedImageEl}
                initialTextObjects={studioTextObjects}
                initialLayerTree={layerTree}
                jobTitle={activeJob?.srcUrl || t('studio.app.mangaPageHash', { id: activeJobId })}
                onUploadPage={handlePageUpload}
                onUploadError={setUploadError}
                isUploadingPage={isUploading}
                uploadProgress={uploadProgress}
                projectId={currentProjectId ?? undefined}
                projectName={activeProject?.title}
                onBackToProjects={() => setAppMode('dashboard')}
                onSelectPage={(jobId) => setActiveJobId(jobId)}
                onOpenAddFromLibrary={() => {
                  if (currentProjectId) {
                    setAddFromLibraryProjectId(currentProjectId);
                    setIsAddFromLibraryOpen(true);
                  }
                }}
                onBack={() => setIsLeftDrawerOpen(true)}
                onSave={async (blob, objs, tree) => handleSaveToDb(blob, objs, tree)}
                onTranslatedImageBlobUpdated={handleTranslatedImageBlobUpdated}
              />
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
                <div className="w-16 h-16 rounded-2xl border border-[#282d3f] bg-[#12141c] flex items-center justify-center mb-4 shadow-xl">
                  <Layers className="w-8 h-8 text-[#e85c82]" />
                </div>
                <h2 className="text-base font-semibold text-slate-100">{t('studio.app.studioTitle')}</h2>
                <p className="text-xs text-slate-400 max-w-sm mt-1">
                  {t('studio.app.studioSubtitle')}
                </p>
                <div className="flex items-center gap-3 mt-4">
                  <button
                    onClick={() => setAppMode('dashboard')}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#181a26] hover:bg-[#282d3f] border border-[#282d3f] text-slate-200 text-xs font-semibold transition"
                  >
                    <span>{t('studio.app.viewProjects')}</span>
                  </button>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isUploading}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#d23360] text-white text-xs font-medium hover:bg-[#e85c82] transition shadow-lg shadow-[#d23360]/25"
                  >
                    {isUploading ? (
                      <Loader className="w-4 h-4 text-white animate-spin" />
                    ) : (
                      <Upload className="w-4 h-4" />
                    )}
                    <span>
                      {uploadProgress && uploadProgress.total > 1
                        ? t('studio.common.queueingProgress', {
                            current: uploadProgress.current,
                            total: uploadProgress.total,
                          })
                        : isUploading
                        ? t('studio.common.queueingPage')
                        : t('studio.app.uploadMangaPages')}
                    </span>
                  </button>
                  <button
                    onClick={() => folderInputRef.current?.click()}
                    disabled={isUploading}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#181a26] hover:bg-[#282d3f] border border-[#282d3f] text-slate-200 text-xs font-semibold transition"
                  >
                    <FolderOpen className="w-4 h-4" />
                    <span>{t('studio.common.uploadFolder')}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
