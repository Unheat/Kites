import React, { useEffect, useState } from 'react';
import {
  HardDrive,
  FolderOpen,
  Download,
  Edit2,
  Trash2,
  ShieldCheck,
  AlertTriangle,
  FolderPlus,
  ArrowLeft,
} from 'lucide-react';
import { useI18n } from '../../shared/i18n';
import {
  getStorageQuota,
  requestPersistentStorage,
  type StorageQuotaInfo,
  HIGH_STORAGE_WARNING_THRESHOLD_PERCENT,
} from '../state/projectStore';
import type { ProjectFolder } from '../../db';

export interface LibrarySidebarProps {
  totalProjects: number;
  totalImages: number;
  selectedProject: ProjectFolder | null;
  onOpenSelected: () => void;
  onExportSelected: () => void;
  onRenameSelected: () => void;
  onDeleteSelected: () => void;
  onCreateNewProject: () => void;
  onBackToEditor?: () => void;
}

export const LibrarySidebar: React.FC<LibrarySidebarProps> = ({
  totalProjects,
  totalImages,
  selectedProject,
  onOpenSelected,
  onExportSelected,
  onRenameSelected,
  onDeleteSelected,
  onCreateNewProject,
  onBackToEditor,
}) => {
  const { t } = useI18n();
  const [quota, setQuota] = useState<StorageQuotaInfo | null>(null);
  const [isPersisted, setIsPersisted] = useState(false);

  useEffect(() => {
    void getStorageQuota().then((q) => {
      setQuota(q);
      setIsPersisted(q.persisted);
    });
  }, []);

  const handleRequestPersistence = async () => {
    const granted = await requestPersistentStorage();
    setIsPersisted(granted);
    if (granted) {
      const fresh = await getStorageQuota();
      setQuota(fresh);
    }
  };

  const isSelected = selectedProject !== null;

  return (
    <aside className="w-72 bg-[#12141c] border-r border-[#262a3b] flex flex-col justify-between p-4 shrink-0 select-none">
      {/* Top Section: Library Stats & Storage */}
      <div className="flex flex-col gap-5">
        {/* Back to Studio Editor Button */}
        {onBackToEditor && (
          <button
            type="button"
            onClick={onBackToEditor}
            className="flex items-center gap-2 py-2 px-3 rounded-lg bg-[#181a26] hover:bg-[#202436] border border-[#262a3b] text-slate-200 text-xs font-semibold transition cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5 text-[#e85c82]" />
            <span>{t('studio.projects.sidebar.backToEditor')}</span>
          </button>
        )}

        {/* Header */}
        <div>
          <div className="flex items-center justify-between">
            <span className="text-[0.65rem] uppercase font-bold tracking-wider text-slate-400">{t('studio.projects.sidebar.library')}</span>
            <button
              type="button"
              onClick={onCreateNewProject}
              className="flex items-center gap-1 text-xs font-semibold text-[#e85c82] hover:text-[#f0819e] transition cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>{t('studio.projects.sidebar.new')}</span>
            </button>
          </div>
          <div className="mt-2 flex items-baseline gap-3 text-slate-200">
            <span className="text-xl font-bold">{totalProjects}</span>
            <span className="text-xs text-slate-400">{t('studio.projects.sidebar.projectLabel', { count: totalProjects })}</span>
            <span className="text-slate-600">•</span>
            <span className="text-xl font-bold">{totalImages}</span>
            <span className="text-xs text-slate-400">{t('studio.projects.sidebar.pageLabel', { count: totalImages })}</span>
          </div>
        </div>

        {/* Storage Quota Card */}
        <div className="flex flex-col gap-2 p-3 rounded-xl bg-[#161924] border border-[#262a3b]">
          <div className="flex items-center justify-between text-xs font-medium text-slate-300">
            <div className="flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-slate-400" />
              <span>{t('studio.projects.sidebar.storage')}</span>
            </div>
            {isPersisted ? (
              <span className="flex items-center gap-1 text-[0.65rem] text-emerald-400 font-semibold" title={t('studio.projects.sidebar.protectedTitle')}>
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>{t('studio.projects.sidebar.protected')}</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={handleRequestPersistence}
                className="text-[0.65rem] text-[#e85c82] hover:text-[#f0819e] underline font-semibold cursor-pointer"
                title={t('studio.projects.sidebar.protectTitle')}
              >
                {t('studio.projects.sidebar.protect')}
              </button>
            )}
          </div>

          {/* Progress bar */}
          <div className="w-full h-1.5 bg-[#262a3b] rounded-full overflow-hidden mt-1">
            <div
              className={`h-full rounded-full transition ${
                quota && quota.usagePercent > HIGH_STORAGE_WARNING_THRESHOLD_PERCENT
                  ? 'bg-amber-500'
                  : 'bg-[#d23360]'
              }`}
              style={{ width: `${quota ? Math.max(2, quota.usagePercent) : 2}%` }}
            />
          </div>

          <div className="text-[0.7rem] text-slate-400 tabular-nums">
            {quota
              ? t('studio.projects.sidebar.quotaUsed', {
                used: quota.usedMB,
                quota: quota.quotaMB >= 1000 ? `${(quota.quotaMB / 1000).toFixed(0)} GB` : `${quota.quotaMB} MB`,
              })
              : t('studio.projects.sidebar.calculatingQuota')}
          </div>

          {/* Backup Advisory */}
          <div className="mt-1 p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-[0.7rem] text-amber-200/90 leading-tight flex items-start gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
            <span>{t('studio.projects.sidebar.backupAdvisory')}</span>
          </div>
        </div>
      </div>

      {/* Bottom Section: Actions on Selected Project */}
      <div className="flex flex-col gap-2 pt-4">
        <div className="flex items-center justify-between text-xs text-slate-400 font-medium">
          <span className="uppercase text-[0.65rem] tracking-wider font-bold">{t('studio.projects.sidebar.actions')}</span>
          <span className="text-[0.65rem] truncate text-[var(--color-studio-muted)]">
            {isSelected ? selectedProject.title : t('studio.projects.sidebar.selectProject')}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 mt-1">
          <button
            type="button"
            disabled={!isSelected}
            onClick={onOpenSelected}
            className="flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold rounded-lg bg-[#d23360] hover:bg-[#bb2952] disabled:bg-[#1c1f2e] disabled:text-[var(--color-studio-muted)] disabled:shadow-none disabled:pointer-events-none text-white transition shadow-md shadow-[rgba(210, 51, 96,0.25)] cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>{t('studio.common.open')}</span>
          </button>

          <button
            type="button"
            disabled={!isSelected}
            onClick={onExportSelected}
            className="flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold rounded-lg bg-[#181a26] hover:bg-[#202436] disabled:opacity-40 disabled:pointer-events-none text-slate-200 transition border border-[#262a3b] cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t('studio.common.export')}</span>
          </button>

          <button
            type="button"
            disabled={!isSelected}
            onClick={onRenameSelected}
            className="flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold rounded-lg bg-[#181a26] hover:bg-[#202436] disabled:opacity-40 disabled:pointer-events-none text-slate-200 transition border border-[#262a3b] cursor-pointer"
          >
            <Edit2 className="w-3.5 h-3.5" />
            <span>{t('studio.common.rename')}</span>
          </button>

          <button
            type="button"
            disabled={!isSelected}
            onClick={onDeleteSelected}
            className="flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-semibold rounded-lg bg-red-500/10 hover:bg-red-500/20 disabled:opacity-40 disabled:pointer-events-none text-red-400 transition border border-red-500/20 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t('common.delete')}</span>
          </button>
        </div>
      </div>
    </aside>
  );
};
