import React from 'react';
import { Circle, Square } from 'lucide-react';
import { useI18n } from '../../shared/i18n';
import { studioStore, useStudioStore } from '../state/studioStore';

export const EraseSettings: React.FC = () => {
  const { t } = useI18n();
  const erase = useStudioStore((s) => s.eraseSettings);

  const update = (partial: Partial<typeof erase>) => {
    studioStore.setState({
      eraseSettings: { ...erase, ...partial },
    });
  };

  return (
    <div className="space-y-4 text-xs text-slate-200">
      <div className="pb-2">
        <h3 className="font-semibold text-sm text-slate-100">{t('studio.tools.erase.title')}</h3>
        <p className="text-[11px] text-slate-400 mt-0.5">
          {t('studio.tools.erase.description')}
        </p>
      </div>

      {/* Restore Source Toggle */}
      <div>
        <label className="block text-slate-400 font-medium mb-1.5">{t('studio.tools.erase.restoreSource')}</label>
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-[#090a0f] border border-[#282d3f]">
          <button
            onClick={() => update({ source: 'inpainted' })}
            className={`py-1.5 px-2 rounded-md font-medium transition ${
              erase.source === 'inpainted'
                ? 'bg-[#d23360] text-white shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {t('studio.tools.erase.inpaintedClean')}
          </button>
          <button
            onClick={() => update({ source: 'original' })}
            className={`py-1.5 px-2 rounded-md font-medium transition ${
              erase.source === 'original'
                ? 'bg-[#d23360] text-white shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {t('studio.common.originalArtwork')}
          </button>
        </div>
      </div>

      {/* Brush Shape */}
      <div>
        <label className="block text-slate-400 font-medium mb-1.5">{t('studio.common.brushShape')}</label>
        <div className="flex gap-2">
          <button
            onClick={() => update({ shape: 'circle' })}
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border transition ${
              erase.shape === 'circle'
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
              erase.shape === 'square'
                ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82] font-medium'
                : 'border-[#282d3f] bg-[#090a0f] text-slate-400 hover:text-slate-200'
            }`}
          >
            <Square className="w-3.5 h-3.5" />
            {t('studio.common.square')}
          </button>
        </div>
      </div>

      {/* Brush Size */}
      <div>
        <div className="flex justify-between text-slate-400 mb-1">
          <span>{t('studio.common.brushSize')}</span>
          <span className="font-mono text-slate-200">{erase.size}px</span>
        </div>
        <input
          type="range"
          min="5"
          max="300"
          value={erase.size}
          onChange={(e) => update({ size: Number(e.target.value) })}
          className="w-full accent-[#e85c82]"
        />
      </div>

      {/* Brush Feather */}
      <div>
        <div className="flex justify-between text-slate-400 mb-1">
          <span>{t('studio.common.featherEdge')}</span>
          <span className="font-mono text-slate-200">{erase.feather}px</span>
        </div>
        <input
          type="range"
          min="0"
          max="80"
          value={erase.feather}
          onChange={(e) => update({ feather: Number(e.target.value) })}
          className="w-full accent-[#e85c82]"
        />
      </div>
    </div>
  );
};
