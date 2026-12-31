import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { Trans } from 'react-i18next';
import { useI18n } from '../../shared/i18n';
import { db, type ProjectFolder } from '../../db';
import { createProject, deleteProject, renameProject } from '../state/projectStore';
import { useProjectLibraryRevision } from '../state/useProjectLibraryRevision';
import type { BatchExportFormat } from '../export/batchExport';
import { LibrarySidebar } from './LibrarySidebar';
import { ProjectsGrid } from './ProjectsGrid';
import { ProjectDetailsPane } from './ProjectDetailsPane';

export interface ProjectsDashboardProps {
  onOpenProject: (projectId: number) => void;
  onOpenAddFromLibrary: (projectId: number) => void;
  onBackToEditor?: () => void;
}

export const ProjectsDashboard: React.FC<ProjectsDashboardProps> = ({
  onOpenProject,
  onOpenAddFromLibrary,
  onBackToEditor,
}) => {
  const { t } = useI18n();
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [renameTarget, setRenameTarget] = useState<ProjectFolder | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ProjectFolder | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgressText, setExportProgressText] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [projects, setProjects] = useState<ProjectFolder[]>([]);
  const [totalImages, setTotalImages] = useState(0);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Re-read whenever pages move in or out of a project, including additions made from the
  // library modal that this dashboard does not own.
  const libraryRevision = useProjectLibraryRevision();

  const refreshProjects = useCallback(async () => {
    try {
      const allProjects = await db.projectFolders.toArray();
      const count = await db.translationJobs.count();
      setProjects(allProjects);
      setTotalImages(count);
      setLoadError(null);
    } catch (err) {
      console.error('[ProjectsDashboard] Failed loading projects:', err);
      setLoadError(err instanceof Error ? err.message : t('studio.projects.dashboard.loadErrorFallback'));
    } finally {
      setHasLoaded(true);
    }
  }, [t]);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects, libraryRevision]);

  const selectedProject = projects.find((p) => p.id === selectedProjectId) || null;

  const handleCreateProject = async () => {
    setErrorMessage(null);
    try {
      const newId = await createProject(undefined, undefined, t('studio.projects.untitledManga'));
      // Select only once the list contains the new project, or the details pane renders a frame
      // with no selection before its row exists.
      await refreshProjects();
      setSelectedProjectId(newId);
    } catch (err) {
      console.error('[ProjectsDashboard] Failed creating project:', err);
      setErrorMessage(err instanceof Error ? err.message : t('studio.projects.dashboard.createFailed'));
    }
  };

  const handleStartRename = (projectId: number) => {
    const proj = projects.find((p) => p.id === projectId);
    if (!proj) return;
    setRenameTarget(proj);
    setRenameValue(proj.title);
  };

  const handleConfirmRename = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameTarget.id || !renameValue.trim()) return;
    setErrorMessage(null);
    try {
      await renameProject(renameTarget.id, renameValue);
      setRenameTarget(null);
    } catch (err) {
      console.error('[ProjectsDashboard] Failed renaming project:', err);
      setErrorMessage(err instanceof Error ? err.message : t('studio.projects.dashboard.renameFailed'));
    }
  };

  const handleStartDelete = (projectId: number) => {
    const proj = projects.find((p) => p.id === projectId);
    if (proj) setDeleteTarget(proj);
  };

  const handleConfirmDelete = async (cascade: boolean) => {
    if (!deleteTarget || !deleteTarget.id) return;
    setErrorMessage(null);
    try {
      await deleteProject(deleteTarget.id, cascade);
      if (selectedProjectId === deleteTarget.id) {
        setSelectedProjectId(null);
      }
      setDeleteTarget(null);
    } catch (err) {
      console.error('[ProjectsDashboard] Failed deleting project:', err);
      setErrorMessage(err instanceof Error ? err.message : t('studio.projects.dashboard.deleteFailed'));
    }
  };

  const handleBatchExport = async (
    format: BatchExportFormat,
    projectId: number | null = selectedProjectId
  ) => {
    if (!projectId) return;
    setIsExporting(true);
    setExportProgressText(t('studio.projects.dashboard.preparingExport'));
    setErrorMessage(null);
    try {
      const { exportProjectBundle } = await import('../export/batchExport');
      await exportProjectBundle(projectId, format, (_cur: number, _tot: number, status: string) => {
        setExportProgressText(status);
      });
    } catch (err) {
      console.error('[Dashboard] Export failed:', err);
      setErrorMessage(err instanceof Error ? err.message : t('studio.projects.dashboard.exportFailed'));
    } finally {
      setIsExporting(false);
      setExportProgressText('');
    }
  };

  return (
    <div className="dark relative w-full h-dvh overflow-hidden bg-[#090a0f] text-slate-100 flex">
      {/* Non-blocking action failure: the dashboard stays usable and the message can be dismissed. */}
      {errorMessage && (
        <div
          role="alert"
          className="absolute top-3 left-1/2 -translate-x-1/2 z-[60] flex items-center gap-3 rounded-lg border border-red-500/40 bg-[#2a1218] px-3 py-2 shadow-xl"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
          <span className="text-xs text-red-200 max-w-md">{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="text-xs font-semibold text-red-300 hover:text-white cursor-pointer"
            aria-label={t('studio.shell.dismissMessage')}
          >
            {t('studio.projects.dashboard.dismiss')}
          </button>
        </div>
      )}

      {/* Left Library Sidebar */}
      <LibrarySidebar
        totalProjects={projects.length}
        totalImages={totalImages}
        selectedProject={selectedProject}
        onOpenSelected={() => selectedProjectId && onOpenProject(selectedProjectId)}
        onExportSelected={() => handleBatchExport('images')}
        onRenameSelected={() => selectedProjectId && handleStartRename(selectedProjectId)}
        onDeleteSelected={() => selectedProjectId && handleStartDelete(selectedProjectId)}
        onCreateNewProject={handleCreateProject}
        onBackToEditor={onBackToEditor}
      />

      {/* Center Projects Grid. Skeleton until IndexedDB answers, so an empty
          library is never shown before the first read completes. */}
      {!hasLoaded ? (
        <main className="flex-1 flex flex-col min-w-0 bg-[#090a0f]">
          <div className="h-14 border-b border-[#262a3b] bg-[#12141c]/70" />
          <div className="flex-1 p-6 grid gap-4 grid-cols-[repeat(auto-fill,minmax(240px,1fr))]">
            {Array.from({ length: 6 }).map((_, index) => (
              <div
                key={index}
                className="h-56 rounded-xl border border-[#262a3b] bg-[#12141c] animate-pulse"
                aria-hidden="true"
              />
            ))}
          </div>
          <span className="sr-only" role="status">{t('studio.projects.dashboard.loadingProjects')}</span>
        </main>
      ) : loadError && projects.length === 0 ? (
        <main className="flex-1 flex flex-col items-center justify-center gap-3 bg-[#090a0f] p-8 text-center">
          <AlertCircle className="w-6 h-6 text-[#fca5a5]" />
          <p className="text-sm font-semibold text-slate-100">{t('studio.projects.dashboard.libraryReadError')}</p>
          <p className="text-xs text-[var(--color-studio-muted)] max-w-sm">{loadError}</p>
          <button
            type="button"
            onClick={() => { setHasLoaded(false); void refreshProjects(); }}
            className="px-3 py-1.5 rounded-lg bg-[#d23360] hover:bg-[#bb2952] text-xs font-semibold text-white"
          >
            {t('studio.projects.dashboard.tryAgain')}
          </button>
        </main>
      ) : (
      <ProjectsGrid
        projects={projects}
        selectedProjectId={selectedProjectId}
        onSelectProject={(id) => setSelectedProjectId(id)}
        onOpenProject={onOpenProject}
        onRenameProject={handleStartRename}
        onDeleteProject={handleStartDelete}
        onExportProject={(id) => {
          setSelectedProjectId(id);
          void handleBatchExport('images', id);
        }}
        onCreateProject={handleCreateProject}
      />
      )}

      {/* Right Details Sidebar */}
      <ProjectDetailsPane
        project={selectedProject}
        onOpenStudio={() => selectedProjectId && onOpenProject(selectedProjectId)}
        onAddFromLibrary={() => selectedProjectId && onOpenAddFromLibrary(selectedProjectId)}
        onBatchExport={handleBatchExport}
      />

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <form
            onSubmit={handleConfirmRename}
            className="w-full max-w-sm rounded-xl bg-[#161924] border border-[#262a3b] p-5 shadow-2xl flex flex-col gap-4"
          >
            <h3 className="text-sm font-semibold text-slate-100">{t('studio.projects.dashboard.renameTitle')}</h3>
            <input
              type="text"
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              className="w-full h-9 px-3 rounded-lg bg-[#090a0f] border border-[#262a3b] text-xs text-slate-100 focus:border-[#e85c82]"
            />
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="px-3 py-1.5 text-xs text-slate-400 hover:text-white rounded-lg transition cursor-pointer"
              >
                {t('common.cancel')}
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 text-xs font-semibold bg-[#d23360] hover:bg-[#bb2952] text-white rounded-lg shadow-md shadow-[rgba(210, 51, 96,0.25)] transition cursor-pointer"
              >
                {t('common.save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="w-full max-w-sm rounded-xl bg-[#161924] border border-[#262a3b] p-5 shadow-2xl flex flex-col gap-4">
            <h3 className="text-sm font-semibold text-red-400">{t('studio.projects.dashboard.deleteTitle')}</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              <Trans
                i18nKey="studio.projects.dashboard.deleteConfirm"
                values={{ title: deleteTarget.title }}
                components={{ strong: <strong className="text-slate-200" /> }}
              />
            </p>
            <div className="flex flex-col gap-2 pt-2">
              <button
                type="button"
                onClick={() => handleConfirmDelete(false)}
                className="w-full py-2 px-3 text-xs font-semibold rounded-lg bg-[#262a3b] hover:bg-[#343b52] text-slate-200 transition cursor-pointer"
              >
                {t('studio.projects.dashboard.unlinkPages')}
              </button>
              <button
                type="button"
                onClick={() => handleConfirmDelete(true)}
                className="w-full py-2 px-3 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-500 text-white transition cursor-pointer"
              >
                {t('studio.projects.dashboard.deleteAllImages')}
              </button>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="w-full py-1.5 px-3 text-xs text-slate-400 hover:text-white transition cursor-pointer"
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Export In-Flight Overlay */}
      {isExporting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
          <div className="w-full max-w-xs rounded-xl bg-[#161924] border border-[#262a3b] p-6 shadow-2xl flex flex-col items-center gap-3 text-center">
            <div className="w-8 h-8 rounded-full border-2 border-[#e85c82] border-t-transparent animate-spin" />
            <h4 className="text-sm font-semibold text-slate-100">{t('studio.projects.dashboard.exportingArchive')}</h4>
            <p className="text-xs text-slate-400">{exportProgressText || t('studio.projects.dashboard.packagingFiles')}</p>
          </div>
        </div>
      )}
    </div>
  );
};
