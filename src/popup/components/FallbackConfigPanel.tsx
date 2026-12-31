import { useState, useEffect } from 'react';
import { X, ChevronDown, Plus } from 'lucide-react';
import type { PopupState } from '../../shared/types';
import type { Engine } from './EngineDropdown';
import { ModelRegistry } from '../services/ModelRegistry';
import { translateEngineName } from '../../shared/i18n/engineLabels';
import { isLlmGpuAvailable } from '../../shared/utils/hardwareUtils';
import { useI18n } from '../../shared/i18n';

interface FallbackConfigPanelProps {
  state: PopupState;
  updateState: (updates: Partial<PopupState>) => void;
  onClose: () => void;
}

/**
 * Reports whether an active download entry has finished caching its model files.
 *
 * @param download - Active download snapshot for one model id.
 * @returns True when the download completed.
 */
function isReadyDownload(download?: { progress?: number; status?: string }): boolean {
  return download?.status === 'ready' || (download?.progress ?? 0) >= 1;
}

export default function FallbackConfigPanel({ state, updateState, onClose }: FallbackConfigPanelProps) {
  const { t } = useI18n();
  const [baseEngines, setBaseEngines] = useState<Engine[]>([]);

  useEffect(() => {
    let cancelled = false;

    /**
     * Marks registry engines whose files are cached or whose download already finished as downloaded.
     *
     * @param statuses - Cached model statuses keyed by model id.
     * @param downloads - Active download snapshots keyed by model id.
     * @returns Nothing.
     */
    const hydrateDownloaded = (
      statuses: Record<string, boolean> = {},
      downloads: Record<string, { progress?: number; status?: string }> = {},
    ): void => {
      if (cancelled) return;
      setBaseEngines((prev) => prev.map((engine) => {
        if (engine.isDownloaded) return engine;
        return statuses[engine.id] || isReadyDownload(downloads[engine.id])
          ? { ...engine, isDownloaded: true }
          : engine;
      }));
    };

    ModelRegistry.getAvailableEngines().then((engines) => {
      if (cancelled) return;
      setBaseEngines(engines);
      const modelIds = engines.filter((engine) => engine.hardware === 'WebGPU').map((engine) => engine.id);
      chrome.runtime.sendMessage(
        { type: 'GET_MODEL_STATUSES', target: 'background', source: 'popup', request: true, payload: { modelIds } },
        (response) => {
          if (cancelled) return;
          if (chrome.runtime.lastError || response?.status !== 'success') {
            console.warn('[FallbackConfigPanel] Failed to hydrate model statuses:', chrome.runtime.lastError?.message || response?.error);
            return;
          }
          hydrateDownloaded(response.statuses, response.downloads);
        },
      );
      chrome.runtime.sendMessage(
        { type: 'GET_ACTIVE_DOWNLOADS', target: 'background', source: 'popup', request: true },
        (response) => {
          if (cancelled) return;
          if (chrome.runtime.lastError) {
            console.warn('[FallbackConfigPanel] Failed to query active downloads:', chrome.runtime.lastError.message);
            return;
          }
          if (response?.status === 'success' && response.downloads) {
            hydrateDownloaded({}, response.downloads);
          }
        },
      );
    });

    return () => {
      cancelled = true;
    };
  }, []);
  
  const allEngines: Engine[] = [
    ...baseEngines,
    ...(state.customApis || []).map(api => ({
      id: api.id,
      name: `${api.provider}/${api.modelName}`,
      type: 'custom' as const,
      isDownloaded: true
    }))
  ];
  const availableEngines = allEngines.filter((engine) =>
    (engine.type !== 'local' || engine.isDownloaded) &&
    (engine.hardware !== 'WebGPU' || isLlmGpuAvailable(state)) &&
    (engine.id !== 'cloudflare-translate' || state.userAccount?.signedIn)
  );

  /**
   * Lists engines available to one fallback row while excluding the primary and other fallback stages.
   * A stored engine that is currently unavailable stays visible so its row never renders blank.
   *
   * @param index - Index of current fallback row.
   * @returns Selectable engines for the row.
   */
  const getRowEngines = (index: number): Engine[] => {
    const currentId = state.fallbackChain[index];
    const usedIds = new Set([state.activeEngineId, ...state.fallbackChain.filter((_, chainIndex) => chainIndex !== index)]);
    const rowEngines = availableEngines.filter((engine) => engine.id === currentId || !usedIds.has(engine.id));
    if (currentId && !rowEngines.some((engine) => engine.id === currentId)) {
      const storedEngine = allEngines.find((engine) => engine.id === currentId);
      rowEngines.unshift(storedEngine ?? { id: currentId, name: currentId, type: 'local', isDownloaded: false });
    }
    return rowEngines;
  };

  const handleUpdateChain = (index: number, newId: string) => {
    const newChain = [...state.fallbackChain];
    newChain[index] = newId;
    updateState({ fallbackChain: newChain });
  };

  const handleRemoveFallback = (index: number) => {
    const newChain = [...state.fallbackChain];
    newChain.splice(index, 1);
    updateState({ fallbackChain: newChain });
  };

  const usedEngineIds = new Set([state.activeEngineId, ...state.fallbackChain]);
  const hasAddableFallback = availableEngines.some((engine) => !usedEngineIds.has(engine.id));

  const handleAddFallback = () => {
    const nextEngine = availableEngines.find((engine) => engine.id === 'gg-translate' && !usedEngineIds.has(engine.id))
      || availableEngines.find((engine) => !usedEngineIds.has(engine.id));
    if (nextEngine) updateState({ fallbackChain: [...state.fallbackChain, nextEngine.id] });
  };

  const primaryEngine = allEngines.find(e => e.id === state.activeEngineId);

  return (
    <div className="p-3 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm">
      <div className="flex justify-between items-center mb-3">
        <h3 className="text-sm font-bold text-[var(--color-editorial)]">{t('settings.fallback.title')}</h3>
        <button 
          onClick={onClose}
          className="p-1 text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors cursor-pointer"
          title={t('settings.api.closePanel')}
        >
          <X size={16} />
        </button>
      </div>

      <p className="text-xs text-[var(--color-muted)] mb-4">
        {t('settings.fallback.description')}
      </p>

      <div className="flex flex-col relative">
        {/* Visual Root Node: The Primary Engine from Home */}
        <div className="relative flex flex-col items-center">
          <div className="w-full flex items-center gap-2 p-3 bg-[var(--color-vellum)] border border-dashed border-[var(--color-dust)] rounded-md opacity-60">
            <span className="text-xs font-bold text-[var(--color-editorial)] flex-1 truncate">
              {t('settings.fallback.primary', {
                name: primaryEngine ? translateEngineName(primaryEngine, t) : t('settings.fallback.unknown'),
              })}
            </span>
            <span className="text-[10px] text-[var(--color-muted)] uppercase tracking-wider">{t('settings.fallback.setInHome')}</span>
          </div>
        </div>

        {state.fallbackChain.map((engineId, index) => {
          const rowEngines = getRowEngines(index);
          return (
            <div key={`${index}-${engineId}`} className="relative flex flex-col items-center">
              
              {/* Arrow pointing down from the item above */}
              <div className="w-px h-4 bg-[var(--color-dust)] relative">
                <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 border-l-4 border-r-4 border-t-4 border-l-transparent border-r-transparent border-t-[var(--color-dust)]" />
              </div>

              <div className="w-full flex items-center gap-2">
                <div className="relative flex-1">
                  <select
                    value={engineId}
                    onChange={(e) => handleUpdateChain(index, e.target.value)}
                    className="w-full appearance-none p-3 pr-8 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md hover:border-[var(--color-ink)] transition-colors cursor-pointer text-sm font-medium text-[var(--color-ink)]"
                  >
                    <optgroup label={t('settings.fallback.availableEngines')}>
                      {rowEngines.filter(e => e.type !== 'custom').map(e => (
                        <option key={e.id} value={e.id}>{translateEngineName(e, t)}</option>
                      ))}
                    </optgroup>
                    {rowEngines.some(e => e.type === 'custom') && (
                      <optgroup label={t('settings.fallback.customApis')}>
                        {rowEngines.filter(e => e.type === 'custom').map(e => (
                          <option key={e.id} value={e.id}>{translateEngineName(e, t)}</option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                  <ChevronDown size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)] pointer-events-none" />
                </div>
                
                <button 
                  onClick={() => handleRemoveFallback(index)}
                  className="p-3 text-[var(--color-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-vellum)] rounded-md border border-transparent transition-colors cursor-pointer"
                  title={t('settings.fallback.remove')}
                >
                  <X size={16} />
                </button>
              </div>
            </div>
          );
        })}

        {/* Add Fallback Button */}
        <button
          onClick={handleAddFallback}
          disabled={!hasAddableFallback}
          className="mt-2 w-full py-2 border border-dashed border-[var(--color-dust)] text-[var(--color-muted)] text-xs font-bold rounded-md hover:border-[var(--color-ink)] hover:text-[var(--color-ink)] transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 flex justify-center items-center gap-1"
        >
          <Plus size={14} /> {t('settings.fallback.add')}
        </button>

      </div>
    </div>
  );
}
