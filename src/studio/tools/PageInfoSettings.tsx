import React, { useState, useEffect } from 'react';
import {
  Info,
  Cpu,
  Layers,
  Type,
  Copy,
  Check,
  CheckCircle2,
} from 'lucide-react';
import { liveQuery } from 'dexie';
import { db, type TranslationJob, type ImageRecord, type TextBlock } from '../../db';
import { t as translate, useI18n, type TranslateFn } from '../../shared/i18n';
import { translateColorTierName, translateOcrTierName } from '../../shared/i18n/engineLabels';
import { useStudioStore } from '../state/studioStore';
import { RENDER_FONT_PRESETS } from '../../shared/renderFontPresets';
import { COLOR_TIER_CATALOG } from '../../shared/colorTiers';
import { OCR_TIER_CATALOG } from '../../shared/ocrTiers';

export interface PageInfoSettingsProps {
  jobId?: number;
  onBack?: () => void;
}

interface PageData {
  job: TranslationJob | null;
  image: ImageRecord | null;
  blocks: TextBlock[];
}

/**
 * Resolves a human-readable display label for the OCR engine ID.
 * @param id - Engine identifier from database.
 * @param t - Active translator function.
 * @returns Formatted label.
 */
export function resolveOcrLabel(id: string | undefined, t: TranslateFn): string {
  const tier = OCR_TIER_CATALOG.find((entry) => entry.id === id);
  if (tier) return translateOcrTierName(tier.id, tier.name, t).replace(/ \(Default\)$/i, '');
  return id || t('studio.tools.pageInfo.labels.ocrFallback');
}

/**
 * Resolves a human-readable display label for the Color tier ID.
 * @param id - Color tier identifier from database.
 * @param t - Active translator function.
 * @returns Formatted label.
 */
export function resolveColorLabel(id: string | undefined, t: TranslateFn): string {
  if (!id || id === 'none') {
    return t('studio.tools.pageInfo.labels.colorOff');
  }
  const found = COLOR_TIER_CATALOG.find((tier) => tier.id === id);
  return found ? translateColorTierName(found.id, found.name, t) : id;
}

/**
 * Resolves a human-readable display label for the Inpainting tier.
 * @param id - Inpaint tier identifier from database.
 * @param t - Active translator function.
 * @returns Formatted label.
 */
export function resolveInpaintLabel(id: string | undefined, t: TranslateFn): string {
  switch (id) {
    case 'lama-manga':
      return t('studio.tools.pageInfo.labels.inpaintLamaManga');
    case 'lama-manga-fast':
      return t('studio.tools.pageInfo.labels.inpaintLamaMangaFast');
    case 'lama-base':
      return t('studio.tools.pageInfo.labels.inpaintLamaBase');
    case 'aotgan':
    case 'aot':
      return t('studio.tools.pageInfo.labels.inpaintAotgan');
    case 'simple':
      return t('studio.tools.pageInfo.labels.inpaintSimple');
    case 'none':
      return t('studio.tools.pageInfo.labels.inpaintOff');
    default:
      return id || t('studio.tools.pageInfo.labels.inpaintFallback');
  }
}

/**
 * Resolves a human-readable display label for the Translation engine.
 * @param id - Translation engine identifier from database.
 * @param t - Active translator function.
 * @returns Formatted label.
 */
export function resolveTranslationLabel(id: string | undefined, t: TranslateFn): string {
  switch (id) {
    case 'gg-translate':
      return t('studio.tools.pageInfo.labels.translationGoogle');
    case 'cloudflare-translate':
      return t('studio.tools.pageInfo.labels.translationCloudflare');
    default:
      return id || t('studio.tools.pageInfo.labels.translationGoogle');
  }
}

/**
 * Resolves a human-readable display label for the Bubble mode.
 * @param mode - Bubble detection mode identifier.
 * @param t - Active translator function.
 * @returns Formatted label.
 */
export function resolveBubbleLabel(mode?: string, t: TranslateFn = translate): string {
  switch (mode) {
    case 'neural':
      return t('studio.tools.pageInfo.labels.bubbleNeural');
    case 'heuristic':
      return t('studio.tools.pageInfo.labels.bubbleHeuristic');
    case 'off':
    default:
      return t('studio.tools.pageInfo.labels.bubbleOff');
  }
}

/**
 * Resolves a human-readable display label for font presets.
 * @param presetId - Preset identifier from database.
 * @param t - Active translator function.
 * @returns Formatted font preset name.
 */
export function resolveFontLabel(presetId: string | undefined, t: TranslateFn): string {
  const found = RENDER_FONT_PRESETS.find((p) => p.id === presetId);
  return found?.label || t('studio.tools.pageInfo.labels.fontFallback');
}

/**
 * Resolves the translated status badge label for a job status.
 * @param status - Raw job status from the database.
 * @param t - Active translator function.
 * @returns Uppercase status label.
 */
function resolveStatusLabel(status: string | undefined, t: TranslateFn): string {
  if (!status) return t('studio.tools.pageInfo.status.completed');
  return t(`studio.tools.pageInfo.status.${status}`, { defaultValue: status.toUpperCase() });
}

/**
 * React hook observing the active translation job and related page records via Dexie liveQuery.
 * @param jobId - Numeric ID of the translation job.
 * @returns Live reactive page data.
 */
function useLivePageData(jobId?: number): PageData {
  const [data, setData] = useState<PageData>({ job: null, image: null, blocks: [] });

  useEffect(() => {
    if (!jobId) {
      setData({ job: null, image: null, blocks: [] });
      return;
    }

    const observable = liveQuery(async () => {
      const job = await db.translationJobs.get(jobId);
      const image = await db.images.where({ jobId }).first();
      const blocks = image?.id ? await db.textBlocks.where({ imageId: image.id }).toArray() : [];
      return { job: job ?? null, image: image ?? null, blocks };
    });

    const subscription = observable.subscribe({
      next: (val) => setData(val),
      error: (err) => console.error('[PageInfoSettings] Dexie query error:', err),
    });

    return () => subscription.unsubscribe();
  }, [jobId]);

  return data;
}

export const PageInfoSettings: React.FC<PageInfoSettingsProps> = ({ jobId, onBack }) => {
  const { t } = useI18n();
  const { job, blocks } = useLivePageData(jobId);
  const textObjects = useStudioStore((s) => s.textObjects);
  const originalImage = useStudioStore((s) => s.originalImage);

  const [copiedUrl, setCopiedUrl] = useState(false);

  const imageWidth = originalImage?.naturalWidth || 0;
  const imageHeight = originalImage?.naturalHeight || 0;
  const activeBlockCount = textObjects.length > 0 ? textObjects.length : blocks.length;

  const handleCopyUrl = () => {
    if (!job?.srcUrl) return;
    navigator.clipboard.writeText(job.srcUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  const formattedDate = job?.completedAt
    ? new Date(job.completedAt).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : job?.timestamp
    ? new Date(job.timestamp).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : t('studio.tools.pageInfo.unknownDate');

  return (
    <div className="space-y-3.5 text-xs text-slate-200">
      {/* Header */}
      <div className="pb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded-lg bg-[#d23360]/15 text-[#e85c82]">
            <Info className="w-4 h-4" />
          </div>
          <div>
            <h3 className="font-semibold text-sm text-slate-100">{t('studio.tools.pageInfo.title')}</h3>
            <p className="text-[10px] text-slate-400">{t('studio.tools.pageInfo.subtitle')}</p>
          </div>
        </div>
        {onBack && (
          <button
            onClick={onBack}
            className="text-[11px] text-slate-400 hover:text-white px-2 py-1 rounded bg-[#090a0f] border border-[#262a3b] hover:bg-[#1c1f2e] transition"
          >
            {t('common.close')}
          </button>
        )}
      </div>

      {/* Status & Timing Banner */}
      <div className="p-3 rounded-xl bg-[#090a0f] border border-[#262a3b] space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-slate-300">
            {jobId ? t('studio.tools.pageInfo.jobHash', { id: jobId }) : t('studio.tools.pageInfo.currentPage')}
          </span>
          <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
            <CheckCircle2 className="w-3 h-3" />
            <span>{resolveStatusLabel(job?.status, t)}</span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
          <div>
            <span className="text-slate-400 block text-[10px]">{t('studio.tools.pageInfo.totalRuntime')}</span>
            <span className="font-mono text-slate-100 font-medium">
              {job?.durationMs ? `${job.durationMs.toLocaleString()} ms` : '—'}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block text-[10px]">{t('studio.tools.pageInfo.processedAt')}</span>
            <span className="text-slate-200 truncate block" title={formattedDate}>
              {formattedDate}
            </span>
          </div>
        </div>
      </div>

      {/* AI Pipeline Architecture */}
      <div className="p-3 rounded-xl bg-[#090a0f] border border-[#262a3b] space-y-2.5">
        <div className="flex items-center gap-1.5 text-slate-300 font-semibold text-xs">
          <Cpu className="w-3.5 h-3.5 text-[#e85c82]" />
          <span>{t('studio.tools.pageInfo.aiPipelineEngines')}</span>
        </div>

        <div className="space-y-2 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">{t('studio.tools.pageInfo.languagePair')}</span>
            <span className="font-mono text-slate-100 font-semibold uppercase">
              {job?.sourceLang || 'auto'} → {job?.targetLang || 'en'}
            </span>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400">{t('studio.tools.pageInfo.ocrRecognition')}</span>
            <span className="text-slate-200 font-medium">{resolveOcrLabel(job?.ocrEngineId, t)}</span>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400">{t('studio.tools.pageInfo.colorizationEngine')}</span>
            <span className="text-slate-200 font-medium">{resolveColorLabel(job?.colorTier, t)}</span>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400">{t('studio.tools.pageInfo.translationModel')}</span>
            <span className="text-slate-200 font-medium">{resolveTranslationLabel(job?.translationEngineId, t)}</span>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400">{t('studio.tools.pageInfo.inpaintingEngine')}</span>
            <span className="text-slate-200 font-medium">{resolveInpaintLabel(job?.inpaintTier, t)}</span>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400">{t('studio.tools.pageInfo.bubbleDetection')}</span>
            <span className="text-slate-200 font-medium">{resolveBubbleLabel(job?.bubbleMode, t)}</span>
          </div>
        </div>
      </div>

      {/* Typography Configuration */}
      <div className="p-3 rounded-xl bg-[#090a0f] border border-[#262a3b] space-y-2">
        <div className="flex items-center gap-1.5 text-slate-300 font-semibold text-xs">
          <Type className="w-3.5 h-3.5 text-[#e85c82]" />
          <span>{t('studio.tools.pageInfo.renderTypography')}</span>
        </div>

        <div className="space-y-1.5 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">{t('studio.tools.pageInfo.fontPreset')}</span>
            <span className="text-slate-200 font-medium">{resolveFontLabel(job?.renderFontPresetId, t)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-slate-400">{t('studio.tools.pageInfo.defaultWeight')}</span>
            <span className="font-semibold text-slate-200">
              {job?.renderFontBold ? (
                <span className="text-[#e85c82]">{t('studio.tools.pageInfo.boldEnabled')}</span>
              ) : (
                <span className="text-slate-400">{t('studio.tools.pageInfo.regularUnbold')}</span>
              )}
            </span>
          </div>
        </div>
      </div>

      {/* Page & Content Statistics */}
      <div className="p-3 rounded-xl bg-[#090a0f] border border-[#262a3b] space-y-2">
        <div className="flex items-center gap-1.5 text-slate-300 font-semibold text-xs">
          <Layers className="w-3.5 h-3.5 text-[#e85c82]" />
          <span>{t('studio.tools.pageInfo.pageContent')}</span>
        </div>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div>
            <span className="text-slate-400 block text-[10px]">{t('studio.tools.pageInfo.dimensions')}</span>
            <span className="font-mono text-slate-200">
              {imageWidth > 0 && imageHeight > 0 ? `${imageWidth} × ${imageHeight} px` : '—'}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block text-[10px]">{t('studio.tools.pageInfo.dialogueBubbles')}</span>
            <span className="font-mono text-slate-200">{t('studio.tools.pageInfo.detected', { count: activeBlockCount })}</span>
          </div>
        </div>
      </div>

      {/* Source & Storage */}
      {job?.srcUrl && (
        <div className="p-3 rounded-xl bg-[#090a0f] border border-[#262a3b] space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] text-slate-400 font-medium">{t('studio.tools.pageInfo.sourceImage')}</span>
            <button
              onClick={handleCopyUrl}
              className="flex items-center gap-1 text-[10px] text-[#e85c82] hover:underline"
            >
              {copiedUrl ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              {t(copiedUrl ? 'studio.common.copied' : 'studio.tools.pageInfo.copySource')}
            </button>
          </div>
          <p className="text-[11px] text-slate-300 break-all font-mono line-clamp-2">
            {job.srcUrl}
          </p>
          <div className="pt-1 text-[10px] text-[var(--color-studio-muted)]">
            {t('studio.tools.pageInfo.storedLocally')}
          </div>
        </div>
      )}
    </div>
  );
};
