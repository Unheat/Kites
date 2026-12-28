import React from 'react';
import { ScanText, Circle, Square } from 'lucide-react';
import { useI18n } from '../../shared/i18n';
import { studioStore, useStudioStore } from '../state/studioStore';
import { StudioEngineSelector } from './StudioEngineSelector';

export const OcrSettings: React.FC = () => {
  const { t } = useI18n();
  const ocr = useStudioStore((s) => s.ocrSettings);

  /** Updates session-local OCR steps and brush settings without changing extension defaults.
   * @param partial - Fields changed by the user.
   * @returns Nothing.
   */
  const update = (partial: Partial<typeof ocr>) => {
    studioStore.setState({
      ocrSettings: { ...ocr, ...partial },
    });
  };

  return (
    <div className="space-y-4 text-xs text-slate-200">
      <div className="pb-2">
        <div className="flex items-center gap-2">
          <ScanText className="w-4 h-4 text-[#e85c82]" />
          <h3 className="font-semibold text-sm text-slate-100">{t('studio.tools.ocr.title')}</h3>
        </div>
        <p className="text-[11px] text-slate-400 mt-1">
          {t('studio.tools.ocr.description')}
        </p>
      </div>

      {/* Selectable OCR Recognition Tier */}
      <StudioEngineSelector category="ocr" />

      {/* 3-Way Scan Source Selector */}
      <div>
        <label className="block text-slate-400 font-medium mb-1.5">{t('studio.tools.ocr.scanSource')}</label>
        <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-[#090a0f] border border-[#282d3f]">
          <button
            type="button"
            onClick={() => update({ scanSource: 'original' })}
            className={`py-1 px-1 rounded text-center text-[10px] font-medium transition cursor-pointer ${
              ocr.scanSource === 'original'
                ? 'bg-[#d23360] text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            title={t('studio.tools.ocr.originalTitle')}
          >
            {t('studio.common.original')}
          </button>
          <button
            type="button"
            onClick={() => update({ scanSource: 'background' })}
            className={`py-1 px-1 rounded text-center text-[10px] font-medium transition cursor-pointer ${
              ocr.scanSource === 'background'
                ? 'bg-[#d23360] text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            title={t('studio.tools.ocr.backgroundTitle')}
          >
            {t('studio.common.inpaintedBg')}
          </button>
          <button
            type="button"
            onClick={() => update({ scanSource: 'composition' })}
            className={`py-1 px-1 rounded text-center text-[10px] font-medium transition cursor-pointer ${
              ocr.scanSource === 'composition'
                ? 'bg-[#d23360] text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
            title={t('studio.tools.ocr.compositionTitle')}
          >
            {t('studio.common.translated')}
          </button>
        </div>
        <p className="text-[10px] text-[var(--color-studio-muted)] mt-1">
          {t(ocr.scanSource === 'original'
            ? 'studio.tools.ocr.originalHint'
            : ocr.scanSource === 'background'
            ? 'studio.tools.ocr.backgroundHint'
            : 'studio.tools.ocr.compositionHint')}
        </p>
      </div>

      <fieldset className="space-y-2 rounded-lg border border-[#282d3f] p-3">
        <legend className="px-1 text-slate-400 font-medium">{t('studio.tools.ocr.afterRecognition')}</legend>
        <label className="flex items-center justify-between gap-3 cursor-pointer">
          <span>{t('studio.tools.ocr.translateRecognized')}</span>
          <input type="checkbox" checked={ocr.translate}
            onChange={(event) => update({ translate: event.target.checked })}
            className="accent-[#e85c82]" />
        </label>
        <label className="flex items-center justify-between gap-3 cursor-pointer">
          <span>{t('studio.tools.ocr.cleanBackground')}</span>
          <input type="checkbox" checked={ocr.inpaint}
            onChange={(event) => update({ inpaint: event.target.checked })}
            className="accent-[#e85c82]" />
        </label>
        <p className="text-[11px] text-slate-400 leading-relaxed">
          {!ocr.translate && !ocr.inpaint
            ? t('studio.tools.ocr.summaryOcrOnly')
            : t(ocr.translate
              ? (ocr.inpaint ? 'studio.tools.ocr.summaryTranslateInpaint' : 'studio.tools.ocr.summaryTranslateOnly')
              : (ocr.inpaint ? 'studio.tools.ocr.summarySourceInpaint' : 'studio.tools.ocr.summarySourceOnly'))}
        </p>
        <p className="text-[10px] text-[var(--color-studio-muted)]">{t('studio.tools.ocr.studioOnlyHint')}</p>
      </fieldset>

      <div>
        <label className="block text-slate-400 font-medium mb-1.5">{t('studio.common.brushShape')}</label>
        <div className="flex gap-2">
          <button
            onClick={() => update({ shape: 'circle' })}
            className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border transition ${
              ocr.shape === 'circle'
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
              ocr.shape === 'square'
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
          <span className="font-mono text-slate-200">{ocr.size}px</span>
        </div>
        <input
          type="range"
          min="10"
          max="300"
          value={ocr.size}
          onChange={(e) => update({ size: Number(e.target.value) })}
          className="w-full accent-[#e85c82]"
        />
      </div>

      <div className="p-3 rounded-lg bg-[#d23360]/10 border border-[#e85c82]/30 text-[11px] text-[#e85c82] leading-relaxed">
        {t('studio.tools.ocr.footerNote')}
      </div>
    </div>
  );
};
