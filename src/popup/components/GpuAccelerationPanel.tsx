import { useState, useEffect } from 'react';
import { ChevronDown } from 'lucide-react';
import { DEFAULT_BUBBLE_MODE } from '../../shared/bubbleTiers';
import type { PopupState } from '../../shared/types';
import { ModelRegistry } from '../services/ModelRegistry';
import { translateEngineName } from '../../shared/i18n/engineLabels';
import type { Engine } from './EngineSelectionPanel';
import HelpTooltip from './HelpTooltip';
import { useI18n } from '../../shared/i18n';

interface GpuAccelerationPanelProps {
  state: PopupState;
  updateState: (updates: Partial<PopupState>) => void;
}

const INPAINT_VRAM_KEYS: Record<string, string> = {
  none: 'settings.gpu.inpaint.none',
  simple: 'settings.gpu.inpaint.simple',
  'stroke-fill': 'settings.gpu.inpaint.strokeFill',
  telea: 'settings.gpu.inpaint.telea',
  aotgan: 'settings.gpu.inpaint.aotgan',
  'lama-manga': 'settings.gpu.inpaint.lamaManga',
};

const BUBBLE_VRAM_KEYS: Record<string, string> = {
  off: 'settings.gpu.bubble.off',
  heuristic: 'settings.gpu.bubble.heuristic',
  neural: 'settings.gpu.bubble.neural',
};

export default function GpuAccelerationPanel({ state, updateState }: GpuAccelerationPanelProps) {
  const { t } = useI18n();
  const [showWebGpuConfig, setShowWebGpuConfig] = useState(false);
  const [engines, setEngines] = useState<Engine[]>([]);

  useEffect(() => {
    ModelRegistry.getAvailableEngines().then(setEngines);
  }, []);

  const activeEngine = engines.find(e => e.id === state.activeEngineId);
  const activeCustomApi = state.customApis?.find(api => api.id === state.activeEngineId);
  const translationVramText = activeEngine
    ? `${translateEngineName(activeEngine, t)} • ${activeEngine.vramEstimate || '0 MB'}`
    : activeCustomApi
      ? `${activeCustomApi.provider}/${activeCustomApi.modelName} • 0 MB`
      : t('settings.gpu.googleTranslateZero');
  const inpaintVramText = t(INPAINT_VRAM_KEYS[state.activeInpaintId] ?? 'settings.gpu.inpaintFallback');
  const bubbleVramText = t(BUBBLE_VRAM_KEYS[state.bubbleMode ?? DEFAULT_BUBBLE_MODE] ?? 'settings.gpu.offZero');
  const colorVramText = state.activeColorId === 'manga-colorization-v2'
    ? t('settings.gpu.mangaColorizer')
    : t('settings.gpu.offZero');

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5 mb-1">
        <span className="font-medium text-sm">{t('settings.gpu.title')}</span>
        <HelpTooltip
          size="md"
          content={t('settings.gpu.help')}
        />
      </div>

      <div className="relative">
        {/* Master Switch Box */}
        <div 
          onClick={() => {
            if (state.webgpuSupported === true && state.webgpuMaster) {
              setShowWebGpuConfig(!showWebGpuConfig);
            }
          }}
          className={`w-full flex items-center justify-between p-2.5 bg-[var(--color-paper)] border-2 transition-colors ${
            state.webgpuSupported === true && state.webgpuMaster 
              ? 'border-[var(--color-dust)] cursor-pointer hover:border-[var(--color-editorial)]' 
              : 'border-[var(--color-dust)] border-opacity-50'
          } rounded-lg shadow-sm`}
        >
          <div className="flex items-center gap-2">
            <span className={`text-[11px] px-2 py-0.5 rounded-md font-medium flex items-center justify-center whitespace-nowrap shrink-0 ${
              state.webgpuSupported === true ? 'bg-green-500/10 text-green-500 border border-green-500/30' : 
              state.webgpuSupported === false ? 'bg-red-500/10 text-red-500 border border-red-500/30' : 
              'bg-gray-500/10 text-gray-400 border border-gray-500/30'
            }`}>
              {state.webgpuSupported === true ? t('settings.gpu.supported') : 
               state.webgpuSupported === false ? t('settings.gpu.unsupported') :
               '...'}
            </span>
            
            {state.webgpuSupported !== null && (
              <button 
                onClick={async (e) => {
                  e.stopPropagation();
                  updateState({ webgpuSupported: null });
                  let timedOut = false;
                  const timer = setTimeout(() => {
                    timedOut = true;
                    console.warn('[GpuAccelerationPanel] WebGPU re-check timed out after 3000ms.');
                    updateState({ webgpuSupported: false });
                  }, 3000);
                  chrome.runtime.sendMessage(
                    { type: 'CHECK_WEBGPU_SUPPORT', target: 'background', source: 'popup', request: true, payload: { force: true } },
                    (response) => {
                      if (timedOut) return;
                      clearTimeout(timer);
                      if (chrome.runtime.lastError || response?.status !== 'success') {
                        console.error('[GpuAccelerationPanel] WebGPU re-check failed:', chrome.runtime.lastError?.message || response?.error);
                        updateState({ webgpuSupported: false });
                        return;
                      }
                      updateState({ webgpuSupported: response.supported === true });
                    }
                  );
                }}
                className="px-2 py-0.5 border border-[var(--color-dust)] hover:border-[var(--color-ink)] text-[10px] text-[var(--color-muted)] hover:text-[var(--color-ink)] font-medium rounded transition-colors cursor-pointer"
              >
                {t('settings.gpu.recheck')}
              </button>
            )}
          </div>

          <div className="flex items-center gap-4">
            {state.webgpuSupported === true && state.webgpuMaster && (
              <ChevronDown size={18} className={`text-[var(--color-ink)] transition-transform duration-200 ${showWebGpuConfig ? 'rotate-180' : ''}`} />
            )}
            
            <div onClick={(e) => e.stopPropagation()}>
              <button 
                onClick={() => {
                  if (state.webgpuSupported === true) {
                    const nextMaster = !state.webgpuMaster;
                    updateState({ webgpuMaster: nextMaster });
                    setShowWebGpuConfig(nextMaster);
                  }
                }}
                disabled={state.webgpuSupported !== true}
                className="kites-switch kites-switch-md"
                data-state={state.webgpuMaster && state.webgpuSupported === true ? 'checked' : 'unchecked'}
                data-disabled={state.webgpuSupported !== true ? 'true' : 'false'}
              >
                <span className="sr-only">{t('settings.gpu.toggleMaster')}</span>
                <span className="kites-switch-thumb" />
              </button>
            </div>
          </div>
        </div>

        {/* Granular Child Toggles */}
        {showWebGpuConfig && state.webgpuSupported === true && state.webgpuMaster && (
          <div className="mt-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] border-opacity-40 rounded-lg overflow-hidden flex flex-col p-1.5 gap-1 shadow-inner animate-in fade-in duration-200">
            
            <div className="flex items-center justify-between p-2.5 rounded-md hover:bg-[var(--color-paper)] transition-colors">
              <div className="flex flex-col text-left">
                <span className="font-medium text-sm text-[var(--color-ink)]">{t('settings.gpu.translation')}</span>
                <span className="text-[10px] text-[var(--color-muted)] font-medium truncate max-w-[180px]">
                  {translationVramText}
                </span>
              </div>
              <button 
                onClick={() => updateState({ webgpuOverrides: { ...state.webgpuOverrides, llm: !(state.webgpuOverrides?.llm !== false) }})}
                className="kites-switch kites-switch-sm"
                data-state={state.webgpuOverrides?.llm !== false ? 'checked' : 'unchecked'}
              >
                <span className="kites-switch-thumb" />
              </button>
            </div>

            <div className="flex items-center justify-between p-2.5 rounded-md hover:bg-[var(--color-paper)] transition-colors">
              <div className="flex flex-col text-left">
                <span className="font-medium text-sm text-[var(--color-ink)]">{t('settings.gpu.imageCleaning')}</span>
                <span className="text-[10px] text-[var(--color-muted)] font-medium truncate max-w-[180px]">
                  {inpaintVramText}
                </span>
              </div>
              <button 
                onClick={() => updateState({ webgpuOverrides: { ...state.webgpuOverrides, inpaint: !(state.webgpuOverrides?.inpaint !== false) }})}
                className="kites-switch kites-switch-sm"
                data-state={state.webgpuOverrides?.inpaint !== false ? 'checked' : 'unchecked'}
              >
                <span className="kites-switch-thumb" />
              </button>
            </div>

            <div className="flex items-center justify-between p-2.5 rounded-md hover:bg-[var(--color-paper)] transition-colors">
              <div className="flex flex-col text-left">
                <span className="font-medium text-sm text-[var(--color-ink)]">{t('settings.gpu.textDetection')}</span>
                <span className="text-[10px] text-[var(--color-muted)] font-medium truncate max-w-[180px]">
                  {t('settings.gpu.paddleOcr')}
                </span>
              </div>
              <button 
                onClick={() => updateState({ webgpuOverrides: { ...state.webgpuOverrides, ocr: !(state.webgpuOverrides?.ocr !== false) }})}
                className="kites-switch kites-switch-sm"
                data-state={state.webgpuOverrides?.ocr !== false ? 'checked' : 'unchecked'}
              >
                <span className="kites-switch-thumb" />
              </button>
            </div>

            <div className="flex items-center justify-between p-2.5 rounded-md hover:bg-[var(--color-paper)] transition-colors">
              <div className="flex flex-col text-left">
                <span className="font-medium text-sm text-[var(--color-ink)]">{t('settings.gpu.bubbleDetection')}</span>
                <span className="text-[10px] text-[var(--color-muted)] font-medium truncate max-w-[180px]">
                  {bubbleVramText}
                </span>
              </div>
              <button 
                onClick={() => updateState({ webgpuOverrides: { ...state.webgpuOverrides, bubble: !(state.webgpuOverrides?.bubble !== false) }})}
                className="kites-switch kites-switch-sm"
                data-state={state.webgpuOverrides?.bubble !== false ? 'checked' : 'unchecked'}
              >
                <span className="kites-switch-thumb" />
              </button>
            </div>

            <div className="flex items-center justify-between p-2.5 rounded-md hover:bg-[var(--color-paper)] transition-colors">
              <div className="flex flex-col text-left">
                <span className="font-medium text-sm text-[var(--color-ink)]">{t('settings.gpu.colorization')}</span>
                <span className="text-[10px] text-[var(--color-muted)] font-medium truncate max-w-[180px]">
                  {colorVramText}
                </span>
              </div>
              <button 
                onClick={() => updateState({ webgpuOverrides: { ...state.webgpuOverrides, color: !(state.webgpuOverrides?.color !== false) }})}
                className="kites-switch kites-switch-sm"
                data-state={state.webgpuOverrides?.color !== false ? 'checked' : 'unchecked'}
              >
                <span className="kites-switch-thumb" />
              </button>
            </div>

          </div>
        )}
      </div>
    </div>
  );
}
