import React from 'react';
import { Palette, CheckCircle2, CircleDashed, Loader2 } from 'lucide-react';
import { Trans } from 'react-i18next';
import { useI18n } from '../../shared/i18n';
import { useStudioStore } from '../state/studioStore';
import { StudioEngineSelector } from './StudioEngineSelector';
import { resolveStudioColorTier } from '../../offscreen/services/studioColorizeTier';

export interface ColorSettingsProps {
  onColorize?: () => void;
  isColorizing?: boolean;
  isPageColorized?: boolean;
}

export const ColorSettings: React.FC<ColorSettingsProps> = ({
  onColorize,
  isColorizing = false,
  isPageColorized = false,
}) => {
  const { t } = useI18n();
  const selectedColorId = useStudioStore((s) => s.selectedColorEngineId);
  const downloadedIds = useStudioStore((s) => s.downloadedModelIds);
  const resolvedColorTier = resolveStudioColorTier(selectedColorId, selectedColorId, selectedColorId);
  const isModelReady = resolvedColorTier !== 'none' && downloadedIds.includes(resolvedColorTier);

  return (
    <div className="space-y-4 text-xs text-slate-200">
      {/* Header */}
      <div className="pb-2">
        <div className="flex items-center gap-2">
          <Palette className="w-4 h-4 text-[#e85c82]" />
          <h3 className="font-semibold text-sm text-slate-100">{t('studio.tools.color.title')}</h3>
        </div>
        <p className="text-[11px] text-slate-400 mt-1">
          {t('studio.tools.color.description')}
        </p>
      </div>

      {/* Extensible Color Tier Selector */}
      <StudioEngineSelector category="color" />

      {/* Colorization Status Banner */}
      <div>
        <label className="block text-slate-400 font-medium mb-1.5">{t('studio.tools.color.statusLabel')}</label>
        {isPageColorized ? (
          <div className="flex items-center justify-between p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-400">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span className="font-medium text-xs">{t('studio.tools.color.colorized')}</span>
            </div>
            <span className="text-[10px] text-emerald-500/80">{t('studio.tools.color.undoHint')}</span>
          </div>
        ) : (
          <div className="flex items-center justify-between p-2.5 rounded-lg bg-[#090a0f] border border-[#262a3b] text-slate-300">
            <div className="flex items-center gap-2">
              <CircleDashed className="w-4 h-4 text-[var(--color-studio-muted)] shrink-0" />
              <span className="font-medium text-xs">{t('studio.tools.color.bwScan')}</span>
            </div>
            <span className="text-[10px] text-[var(--color-studio-muted)]">{t('studio.tools.color.uncolored')}</span>
          </div>
        )}
      </div>

      {/* Action Button */}
      <div className="pt-1">
        <button
          type="button"
          disabled={isColorizing || !isModelReady}
          onClick={onColorize}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl font-semibold text-xs tracking-wide transition cursor-pointer bg-[#d23360] hover:bg-[#bb2952] text-white shadow-lg shadow-[#e85c82]/25 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isColorizing ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{t('studio.tools.color.colorizing')}</span>
            </>
          ) : isPageColorized ? (
            <>
              <Palette className="w-4 h-4" />
              <span>{t('studio.tools.color.recolorize')}</span>
            </>
          ) : (
            <>
              <Palette className="w-4 h-4" />
              <span>{t('studio.tools.color.colorize')}</span>
            </>
          )}
        </button>
      </div>

      {/* Architecture & Linework Guarantee */}
      <div className="p-3 rounded-lg bg-[#d23360]/10 border border-[#e85c82]/30 text-[11px] text-[#e85c82] leading-relaxed">
        <Trans i18nKey="studio.tools.color.linework" components={{ strong: <strong /> }} />
      </div>

      {/* History Help */}
      <div className="p-2.5 rounded-lg bg-[#090a0f] border border-[#262a3b] text-[10px] text-slate-400 space-y-1">
        <p><Trans i18nKey="studio.tools.color.historyUndo" components={{ strong: <strong /> }} /></p>
        <p><Trans i18nKey="studio.tools.color.historyRedo" components={{ strong: <strong /> }} /></p>
      </div>
    </div>
  );
};
