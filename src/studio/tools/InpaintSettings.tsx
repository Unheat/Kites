import React from 'react';
import { Sparkles, Circle, Square } from 'lucide-react';
import { Trans } from 'react-i18next';
import { useI18n } from '../../shared/i18n';
import { studioStore, useStudioStore } from '../state/studioStore';
import { StudioEngineSelector } from './StudioEngineSelector';

export const InpaintSettings: React.FC = () => {
  const { t } = useI18n();
  const inpaint = useStudioStore((s) => s.inpaintSettings);

  const update = (partial: Partial<typeof inpaint>) => {
    studioStore.setState({
      inpaintSettings: { ...inpaint, ...partial },
    });
  };

  return (
    <div className="space-y-4 text-xs text-slate-200">
      <div className="pb-2">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#e85c82]" />
          <h3 className="font-semibold text-sm text-slate-100">{t('studio.tools.inpaint.title')}</h3>
        </div>
        <p className="text-[11px] text-slate-400 mt-1">
          {t('studio.tools.inpaint.description')}
        </p>
      </div>

      {/* Selectable Inpaint Model Tier */}
      <StudioEngineSelector category="inpaint" />

      {/* 2-Way Inpaint Source Selector */}
      <div>
        <label className="block text-slate-400 font-medium mb-1.5">{t('studio.tools.inpaint.inpaintSource')}</label>
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#090a0f] border border-[#282d3f]">
          <button
            type="button"
            onClick={() => update({ source: 'background' })}
            className={`py-1.5 px-2 rounded-md font-medium text-center text-xs transition cursor-pointer ${
              inpaint.source === 'background'
                ? 'bg-[#d23360] text-white shadow-xs'
                : 'text-slate-400 hover:text-slate-200 hover:bg-[#1c1f2e]/50'
            }`}
            title={t('studio.tools.inpaint.backgroundTitle')}
          >
            {t('studio.common.inpaintedBg')}
          </button>
          <button
            type="button"
            onClick={() => update({ source: 'original' })}
            className={`py-1.5 px-2 rounded-md font-medium text-center text-xs transition cursor-pointer ${
              inpaint.source === 'original'
                ? 'bg-[#d23360] text-white shadow-xs'
                : 'text-slate-400 hover:text-slate-200 hover:bg-[#1c1f2e]/50'
            }`}
            title={t('studio.tools.inpaint.originalTitle')}
          >
            {t('studio.common.originalArtwork')}
          </button>
        </div>
        <p className="text-[10px] text-[var(--color-studio-muted)] mt-1">
          {t(inpaint.source === 'background' ? 'studio.tools.inpaint.backgroundHint' : 'studio.tools.inpaint.originalHint')}
        </p>
      </div>

      <div>
        <label className="block text-slate-400 font-medium mb-1.5">{t('studio.common.brushShape')}</label>
        <div className="flex gap-2">
          <button
            onClick={() => update({ shape: 'circle' })}
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border transition ${
              inpaint.shape === 'circle'
                ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82] font-medium'
                : 'border-[#282d3f] bg-[#090a0f] text-slate-400 hover:text-slate-200'
            }`}
          >
            <Circle className="w-3.5 h-3.5" />
            {t('studio.common.circle')}
          </button>
          <button
            onClick={() => update({ shape: 'square' })}
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border transition ${
              inpaint.shape === 'square'
                ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82] font-medium'
                : 'border-[#282d3f] bg-[#090a0f] text-slate-400 hover:text-slate-200'
            }`}
          >
            <Square className="w-3.5 h-3.5" />
            {t('studio.common.square')}
          </button>
        </div>
      </div>

      <div>
        <div className="flex justify-between text-slate-400 mb-1">
          <span>{t('studio.common.brushSize')}</span>
          <span className="font-mono text-slate-200">{inpaint.size}px</span>
        </div>
        <input
          type="range"
          min="10"
          max="300"
          value={inpaint.size}
          onChange={(e) => update({ size: Number(e.target.value) })}
          className="w-full accent-[#e85c82]"
        />
      </div>

      <div className="p-3 rounded-lg bg-[#d23360]/10 border border-[#e85c82]/30 text-[11px] text-[#e85c82] leading-relaxed">
        <Trans i18nKey="studio.tools.inpaint.privacy" components={{ strong: <strong /> }} />
      </div>
    </div>
  );
};
