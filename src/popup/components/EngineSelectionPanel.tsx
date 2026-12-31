import { useState, useEffect, useMemo, useRef } from 'react';
import { Trans } from 'react-i18next';
import { Download, ChevronDown, ChevronRight, Plus, Search, Check, Bold, Italic, AlignLeft, AlignCenter, AlignRight, Trash2 } from 'lucide-react';
import type { PopupState, BubbleDetectionMode } from '../../shared/types';
import { BUBBLE_MODE_CATALOG, DEFAULT_BUBBLE_MODE } from '../../shared/bubbleTiers';
import AddApiForm from './AddApiForm';
import MiniSearch from 'minisearch';
import { formatVramEstimate } from '../../shared/utils/formatVramEstimate';
import { ModelRegistry } from '../services/ModelRegistry';
import {
  formatDownloadStatus,
  translateBubbleModeName,
  translateColorTierName,
  translateEngineName,
  translateInpaintTierName,
  translateOcrTierName,
} from '../../shared/i18n/engineLabels';
import { isLlmGpuAvailable } from '../../shared/utils/hardwareUtils';
import { normalizeRenderFontPresetId, CUSTOM_FONT_PREFIX } from '../../shared/renderFontPresets';
import { FontPickerDropdown, type FontSelection } from '../../shared/ui/FontPickerDropdown';
import { INPAINT_TIER_CATALOG } from '../../shared/inpaintTiers';
import { COLOR_TIER_CATALOG } from '../../shared/colorTiers';
import { DEFAULT_OCR_TIER_ID, OCR_TIER_CATALOG, OCR_TIER_ORDER } from '../../shared/ocrTiers';
import {
  RECOMMENDED_TRANSLATION_MODELS,
  defaultGroupFor,
  orderEngines,
  orderEnginesByCatalog,
} from '../../shared/engineOrdering';
import HelpTooltip from './HelpTooltip';
import { CLOUD_SHARED_POOL_ENGINE_ID, formatCloudQuota } from '../services/cloudPass';
import { engineSupportsStoryContext, resolveTranslationEngineKind } from '../../shared/translationEngines';
import { isStoryContextFeatureEnabled } from '../../shared/storyContext';
import { useI18n, t as translate, type TranslateFn } from '../../shared/i18n';

export const BUBBLE_MODE_OPTIONS = BUBBLE_MODE_CATALOG;

/**
 * Resolves the user-facing label for a bubble-detection mode from the catalog.
 * @param mode - Persisted bubble-detection mode.
 * @param t - Active translator function.
 * @returns The translated catalog name, or the id when the catalog has no entry.
 */
function bubbleModeLabel(mode: BubbleDetectionMode, t: TranslateFn): string {
  const option = BUBBLE_MODE_OPTIONS.find((candidate) => candidate.id === mode);
  return option ? translateBubbleModeName(option.id, option.name, t) : mode;
}

interface DownloadAcknowledgement {
  status?: 'success' | 'error';
  error?: string;
}

interface DeleteAcknowledgement {
  status?: 'success' | 'error';
  error?: string;
  alsoRemoved?: string[];
}

interface EngineSelectionPanelProps {
  state: PopupState;
  updateState: (updates: Partial<PopupState>) => void | Promise<void>;
}

export interface Engine {
  id: string;
  name: string;
  type: 'local' | 'api' | 'custom';
  isDownloaded?: boolean;
  hardware?: 'CPU' | 'WebGPU';
  vramEstimate?: string;
}

/**
 * Orders a changed model catalog without mutating React state.
 *
 * Group contract (shared with every installable-engine dropdown):
 * 1. Defaults: Google Translate + Cloud Shared Pool for translation, otherwise
 *    the dropdown's default engine id.
 * 2. Installed: downloaded local models and custom APIs, alphabetical.
 * 3. Not installed: alphabetical, with the curated best-per-size translation
 *    models pinned first. The 70B model is super-big and is not pinned.
 *
 * When `catalogOrder` is given, the dropdown follows that explicit catalog order
 * instead (defaults first, then catalog rank, then unknown engines
 * alphabetically), so install state never scrambles the version order.
 *
 * @param engines - Models to order after a download or custom API addition.
 * @param defaultId - The dropdown's default engine id.
 * @param catalogOrder - Optional canonical id order for catalog-driven dropdowns.
 * @returns The ordered model list.
 */
export function orderChangedCatalog(
  engines: readonly Engine[],
  defaultId: string,
  catalogOrder?: readonly string[],
): Engine[] {
  if (catalogOrder) {
    return orderEnginesByCatalog(engines, defaultGroupFor(defaultId), catalogOrder);
  }
  return orderEngines(
    engines,
    defaultGroupFor(defaultId),
    defaultId === 'gg-translate' ? RECOMMENDED_TRANSLATION_MODELS : [],
  );
}

export default function EngineSelectionPanel({ state, updateState }: EngineSelectionPanelProps) {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const [isOpenInpaint, setIsOpenInpaint] = useState(false);
  const [isOpenColor, setIsOpenColor] = useState(false);
  const [isOpenOcr, setIsOpenOcr] = useState(false);
  const [isOpenFontOptions, setIsOpenFontOptions] = useState(false);
  const [isOpenBubbleMode, setIsOpenBubbleMode] = useState(false);
  const [isNeuralDownloaded, setIsNeuralDownloaded] = useState(false);
  const [showAddApi, setShowAddApi] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [downloads, setDownloads] = useState<Record<string, { progress: number; status: string }>>({});
  const [translationOrder, setTranslationOrder] = useState<string[] | null>(null);
  const [pendingDownloadIds, setPendingDownloadIds] = useState<Set<string>>(() => new Set());
  const customApiIds = useRef<string[] | null>(null);
  const customApisRef = useRef(state.customApis);
  const readyModelIds = useRef(new Set<string>());
  const stateRef = useRef(state);
  const updateStateRef = useRef(updateState);
  updateStateRef.current = updateState;
  const translationTriggerRef = useRef<HTMLButtonElement>(null);
  const inpaintTriggerRef = useRef<HTMLButtonElement>(null);
  const colorTriggerRef = useRef<HTMLButtonElement>(null);
  const ocrTriggerRef = useRef<HTMLButtonElement>(null);
  const bubbleTriggerRef = useRef<HTMLButtonElement>(null);
  const fontOptionsTriggerRef = useRef<HTMLButtonElement>(null);

  const closeAllMenus = () => {
    setIsOpen(false);
    setIsOpenInpaint(false);
    setIsOpenColor(false);
    setIsOpenOcr(false);
    setIsOpenBubbleMode(false);
    setIsOpenFontOptions(false);
  };

  const anyMenuOpen =
    isOpen || isOpenInpaint || isOpenColor || isOpenOcr || isOpenFontOptions || isOpenBubbleMode;

  // Escape closes whichever selector is open and returns focus to the button that opened it.
  useEffect(() => {
    if (!anyMenuOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const trigger = isOpen
        ? translationTriggerRef.current
        : isOpenInpaint
          ? inpaintTriggerRef.current
          : isOpenColor
            ? colorTriggerRef.current
            : isOpenOcr
              ? ocrTriggerRef.current
              : isOpenFontOptions
                ? fontOptionsTriggerRef.current
                : bubbleTriggerRef.current;
      setIsOpen(false);
      setIsOpenInpaint(false);
      setIsOpenColor(false);
      setIsOpenOcr(false);
      setIsOpenFontOptions(false);
      setIsOpenBubbleMode(false);
      trigger?.focus();
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [anyMenuOpen, isOpen, isOpenInpaint, isOpenColor, isOpenOcr, isOpenFontOptions, isOpenBubbleMode]);

  const [deletingEngineId, setDeletingEngineId] = useState<string | null>(null);
  const [deletionNotice, setDeletionNotice] = useState<string | null>(null);

  /**
   * Queues one model download through the background-owned RPC route.
   *
   * @param modelId - Registry model identifier.
   * @param category - Model subsystem that owns the download.
   * @returns A promise resolved after background/offscreen acknowledgement.
   */
  const requestDownload = async (modelId: string, category: 'translation' | 'inpaint' | 'ocr' | 'bubble' | 'color'): Promise<void> => {
    if (pendingDownloadIds.has(modelId) || downloads[modelId]?.status === 'Queued') return;
    setPendingDownloadIds(prev => new Set(prev).add(modelId));
    setDownloads(prev => ({ ...prev, [modelId]: { progress: 0, status: 'Queued' } }));

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'START_MODEL_DOWNLOAD',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { modelId, category },
      }) as DownloadAcknowledgement | undefined;
      if (!response || response.status !== 'success') {
        throw new Error(response?.error || t('settings.engines.downloadNotAcknowledged'));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[EngineSelectionPanel] Failed to queue ${modelId}:`, error);
      setDownloads(prev => ({ ...prev, [modelId]: { progress: 0, status: t('settings.engines.downloadFailed', { message }) } }));
    } finally {
      setPendingDownloadIds(prev => {
        const next = new Set(prev);
        next.delete(modelId);
        return next;
      });
    }
  };

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  /**
   * Marks a model and its file-sharing siblings as uninstalled after a deletion.
   *
   * @param modelId - Model that was deleted.
   * @param alsoRemoved - Registry ids that lost the same files and are therefore gone too.
   * @returns Nothing.
   */
  const markModelsDeleted = (modelId: string, alsoRemoved: readonly string[], category: 'translation' | 'ocr' | 'color' = 'translation'): void => {
    const deletedIds = new Set([modelId, ...alsoRemoved]);
    readyModelIds.current.forEach((id) => {
      if (deletedIds.has(id)) readyModelIds.current.delete(id);
    });
    const updateModels = (items: Engine[]) => items.map(engine => deletedIds.has(engine.id) ? { ...engine, isDownloaded: false } : engine);
    if (category === 'translation') setBaseEngines(updateModels);
    if (category === 'ocr') setOcrBaseEngines(updateModels);
    if (category === 'color') setColorBaseEngines(updateModels);
    setDownloads(prev => {
      const next = { ...prev };
      deletedIds.forEach((id) => delete next[id]);
      return next;
    });
    setPendingDownloadIds(prev => {
      const next = new Set(prev);
      deletedIds.forEach((id) => next.delete(id));
      return next;
    });
    // A deleted model must not stay selected: the background preloads the active engine on the
    // next browser start, which would silently download the gigabytes the user just freed.
    const current = stateRef.current;
    const repairs: Partial<PopupState> = {};
    if (category === 'translation') {
      if (current.activeEngineId && deletedIds.has(current.activeEngineId)) {
        repairs.activeEngineId = 'gg-translate';
      }
      if ((current.fallbackChain || []).some((id) => deletedIds.has(id))) {
        repairs.fallbackChain = (current.fallbackChain || []).filter((id) => !deletedIds.has(id));
      }
    }
    if (category === 'ocr' && deletedIds.has(current.activeOcrId)) repairs.activeOcrId = DEFAULT_OCR_TIER_ID;
    if (category === 'color' && current.activeColorId && deletedIds.has(current.activeColorId)) repairs.activeColorId = 'none';
    if (Object.keys(repairs).length > 0) updateStateRef.current(repairs);
  };

  /**
   * Deletes one downloaded WebLLM model through the background-owned RPC route.
   *
   * @param engine - Engine row the user confirmed.
   * @returns A promise resolved after the deletion settles.
   */
  const requestModelDelete = async (engine: Engine, category: 'translation' | 'ocr' | 'color' = 'translation'): Promise<void> => {
    setDeletingEngineId(null);
    setDeletionNotice(null);
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'DELETE_MODEL',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { modelId: engine.id, category },
      }) as DeleteAcknowledgement | undefined;
      if (!response || response.status !== 'success') {
        throw new Error(response?.error || t('settings.engines.deleteNotAcknowledged'));
      }
      const alsoRemoved = response.alsoRemoved ?? [];
      markModelsDeleted(engine.id, alsoRemoved, category);
      const displayName = translateEngineName(engine, t);
      setDeletionNotice(
        alsoRemoved.length > 0
          ? t('settings.engines.deletedShared', { name: displayName, alsoRemoved: alsoRemoved.join(', ') })
          : t('settings.engines.deleted', { name: displayName }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[EngineSelectionPanel] Failed to delete ${engine.id}:`, error);
      setDeletionNotice(t('settings.engines.deleteFailed', { message }));
    }
  };

  useEffect(() => {
    // Query active downloads on mount
    chrome.runtime.sendMessage({ type: 'GET_ACTIVE_DOWNLOADS', target: 'background', source: 'popup', request: true }, (response) => {
      if (chrome.runtime.lastError) {
        console.warn('[EngineSelectionPanel] Failed to query active downloads:', chrome.runtime.lastError.message);
        return;
      }
      if (response && response.status === 'success' && response.downloads) {
        setDownloads(response.downloads);
      }
    });

    const listener = (message: any) => {
      if (message.type === 'MODEL_DOWNLOAD_PROGRESS') {
        setDownloads(prev => ({
          ...prev,
          [message.payload.modelId]: {
            progress: message.payload.progress,
            status: message.payload.status
          }
        }));
        
        if (message.payload.progress >= 1 || message.payload.status === 'ready') {
          readyModelIds.current.add(message.payload.modelId);
          setBaseEngines(prev => {
            if (!prev.some(engine => engine.id === message.payload.modelId)) return prev;
            const ordered = orderChangedCatalog(
              prev.map(engine => engine.id === message.payload.modelId ? { ...engine, isDownloaded: true } : engine),
              'gg-translate'
            );
            setTranslationOrder(orderChangedCatalog([
              ...ordered,
              ...customApisRef.current.map(api => ({ id: api.id, name: `${api.modelName}`, type: 'custom' as const, isDownloaded: true })),
            ], 'gg-translate').map(engine => engine.id));
            return ordered;
          });
          setInpaintBaseEngines(prev => prev.some(engine => engine.id === message.payload.modelId)
            ? orderChangedCatalog(
              prev.map(engine => engine.id === message.payload.modelId ? { ...engine, isDownloaded: true } : engine),
              'simple'
            )
            : prev
          );
          setColorBaseEngines(prev => prev.some(engine => engine.id === message.payload.modelId)
            ? orderChangedCatalog(
              prev.map(engine => engine.id === message.payload.modelId ? { ...engine, isDownloaded: true } : engine),
              'none'
            )
            : prev
          );
          setOcrBaseEngines(prev => prev.some(engine => engine.id === message.payload.modelId)
            ? orderChangedCatalog(
              prev.map(engine => engine.id === message.payload.modelId ? { ...engine, isDownloaded: true } : engine),
              DEFAULT_OCR_TIER_ID,
              OCR_TIER_ORDER
            )
            : prev
          );
          if (message.payload.modelId === 'bubble-yolo') {
            setIsNeuralDownloaded(true);
          }
        }
      }

      if (message.type === 'MODEL_DOWNLOAD_ERROR') {
        // Surface the failure in the inline progress bar, and make sure the model
        // is never left looking downloaded/selectable just because a download was attempted.
        console.error(`[EngineSelectionPanel] Download failed for ${message.payload.modelId}:`, message.payload.error);
        setDownloads(prev => ({
          ...prev,
          [message.payload.modelId]: {
            progress: 0,
            status: translate('settings.engines.downloadFailed', { message: message.payload.error })
          }
        }));
      }
      if (message.type === 'MODEL_DELETED' && message.payload?.modelId) {
        // Another surface (a second popup, or the deletion that this one just requested) removed
        // the files; the row must stop claiming the model is installed.
        const alsoRemoved: string[] = message.payload.alsoRemoved ?? [];
        markModelsDeleted(message.payload.modelId, alsoRemoved, message.payload.category ?? 'translation');
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  const [inpaintBaseEngines, setInpaintBaseEngines] = useState<Engine[]>(() =>
    orderChangedCatalog(
      INPAINT_TIER_CATALOG.map((tier) => ({
        id: tier.id,
        name: tier.name,
        type: 'local' as const,
        isDownloaded: Boolean(tier.isBuiltin),
      })),
      'simple',
    ),
  );

  const [colorBaseEngines, setColorBaseEngines] = useState<Engine[]>(() =>
    orderChangedCatalog(
      COLOR_TIER_CATALOG.map((tier) => ({
        id: tier.id,
        name: tier.name,
        type: 'local' as const,
        isDownloaded: Boolean(tier.isBuiltin),
      })),
      'none',
    ),
  );

  const [ocrBaseEngines, setOcrBaseEngines] = useState<Engine[]>(() =>
    orderChangedCatalog(
      OCR_TIER_CATALOG.map((tier) => ({
        id: tier.id,
        name: tier.name,
        type: 'local' as const,
        isDownloaded: false,
      })),
      DEFAULT_OCR_TIER_ID,
      OCR_TIER_ORDER,
    ),
  );

  const [baseEngines, setBaseEngines] = useState<Engine[]>([]);
  const inpaintBaseEnginesRef = useRef(inpaintBaseEngines);
  inpaintBaseEnginesRef.current = inpaintBaseEngines;
  const colorBaseEnginesRef = useRef(colorBaseEngines);
  colorBaseEnginesRef.current = colorBaseEngines;
  const ocrBaseEnginesRef = useRef(ocrBaseEngines);
  ocrBaseEnginesRef.current = ocrBaseEngines;

  useEffect(() => {
    ModelRegistry.getAvailableEngines().then((engines) => {
      const initializedEngines = engines.map(engine => ({
        ...engine,
        isDownloaded: Boolean(engine.isDownloaded || readyModelIds.current.has(engine.id)),
      }));
      const completedDuringLoad = initializedEngines.some(engine => readyModelIds.current.has(engine.id));
      const nextEngines = completedDuringLoad
        ? orderChangedCatalog(initializedEngines, 'gg-translate')
        : initializedEngines;
      setBaseEngines(nextEngines);
      if (completedDuringLoad) {
        setTranslationOrder(orderChangedCatalog([
          ...nextEngines,
          ...customApisRef.current.map(api => ({ id: api.id, name: `${api.provider}/${api.modelName}`, type: 'custom' as const, isDownloaded: true })),
        ], 'gg-translate').map(engine => engine.id));
      }
      const modelIds = [
        ...engines.filter(engine => engine.hardware === 'WebGPU').map(engine => engine.id),
        ...inpaintBaseEnginesRef.current.map(engine => engine.id),
        ...colorBaseEnginesRef.current.map(engine => engine.id),
        ...ocrBaseEnginesRef.current.map(engine => engine.id),
        'bubble-yolo',
      ];
      chrome.runtime.sendMessage({ type: 'GET_MODEL_STATUSES', target: 'background', source: 'popup', request: true, payload: { modelIds } }, (response) => {
        if (chrome.runtime.lastError || response?.status !== 'success') {
          console.warn('[EngineSelectionPanel] Failed to hydrate model statuses:', chrome.runtime.lastError?.message || response?.error);
          return;
        }
        setDownloads(prev => ({ ...prev, ...response.downloads }));
        const isBubbleYoloReady = Boolean(readyModelIds.current.has('bubble-yolo') || response.statuses['bubble-yolo']);
        setIsNeuralDownloaded(isBubbleYoloReady);

        const hydrate = (items: Engine[]) => items.map(engine => ({
          ...engine,
          isDownloaded: Boolean(engine.isDownloaded || readyModelIds.current.has(engine.id) || response.statuses[engine.id]),
        }));
        const hydratedTranslation = orderChangedCatalog(hydrate(engines), 'gg-translate');
        const hydratedInpaint = orderChangedCatalog(hydrate(inpaintBaseEnginesRef.current), 'simple');
        const hydratedColor = orderChangedCatalog(hydrate(colorBaseEnginesRef.current), 'none');
        const hydratedOcr = orderChangedCatalog(hydrate(ocrBaseEnginesRef.current), DEFAULT_OCR_TIER_ID, OCR_TIER_ORDER);
        setBaseEngines(hydratedTranslation);
        setInpaintBaseEngines(hydratedInpaint);
        setColorBaseEngines(hydratedColor);
        setOcrBaseEngines(hydratedOcr);

        const currentState = stateRef.current;
        const selectedTranslation = hydratedTranslation.find((engine) => engine.id === currentState.activeEngineId);
        const translationUnavailable = selectedTranslation?.type === 'local' && !selectedTranslation.isDownloaded;
        const selectedInpaint = hydratedInpaint.find((engine) => engine.id === currentState.activeInpaintId);
        const inpaintUnavailable = Boolean(selectedInpaint && !selectedInpaint.isDownloaded);
        const selectedColor = hydratedColor.find((engine) => engine.id === (currentState.activeColorId || 'none'));
        const colorUnavailable = Boolean(selectedColor && !selectedColor.isDownloaded);
        const selectedOcr = hydratedOcr.find((engine) => engine.id === (currentState.activeOcrId || DEFAULT_OCR_TIER_ID));
        const ocrUnavailable = Boolean(selectedOcr && !selectedOcr.isDownloaded);
        const repairs: Partial<PopupState> = {};
        if (translationUnavailable && currentState.activeEngineId !== 'gg-translate') repairs.activeEngineId = 'gg-translate';
        if (inpaintUnavailable && currentState.activeInpaintId !== 'simple') repairs.activeInpaintId = 'simple';
        if (colorUnavailable && currentState.activeColorId !== 'none') repairs.activeColorId = 'none';
        if (ocrUnavailable && currentState.activeOcrId && currentState.activeOcrId !== DEFAULT_OCR_TIER_ID) repairs.activeOcrId = DEFAULT_OCR_TIER_ID;
        if (Object.keys(repairs).length > 0) {
          console.warn('[EngineSelectionPanel] Resetting unavailable local model selections.', repairs);
          updateStateRef.current(repairs);
        }
      });
    });
  }, []);

  useEffect(() => {
    const currentIds = state.customApis.map(api => api.id);
    customApisRef.current = state.customApis;
    if (customApiIds.current !== null && currentIds.length > customApiIds.current.length) {
      const ordered = orderChangedCatalog([
        ...baseEngines,
        ...state.customApis.map(api => ({ id: api.id, name: `${api.provider}/${api.modelName}`, type: 'custom' as const, isDownloaded: true })),
      ], 'gg-translate');
      setTranslationOrder(ordered.map(engine => engine.id));
    }
    customApiIds.current = currentIds;
  }, [baseEngines, state.customApis]);

  const allEngines = useMemo(() => {
    let custom: Engine[] = (state.customApis || []).map(api => ({
      id: api.id,
      name: `${api.provider}/${api.modelName}`,
      type: 'custom' as const,
      isDownloaded: true
    }));
    
    let combined = [...baseEngines, ...custom];
    
    if (state.webgpuSupported === false) {
      combined = combined.filter(e => e.hardware !== 'WebGPU');
    }
    
    return orderChangedCatalog(combined, 'gg-translate');
  }, [baseEngines, state.customApis, state.webgpuSupported, translationOrder]);

  const miniSearch = useMemo(() => {
    if (allEngines.length === 0) return null;
    const ms = new MiniSearch({
      fields: ['name', 'id', 'hardware', 'type'],
      storeFields: ['id', 'name', 'type', 'isDownloaded', 'hardware'],
      searchOptions: { fuzzy: 0.2, prefix: true }
    });
    ms.addAll(allEngines);
    return ms;
  }, [allEngines]);

  const totalMatches = useMemo(() => {
    if (!searchQuery.trim() || !miniSearch) return allEngines.length;
    return miniSearch.search(searchQuery).length;
  }, [searchQuery, miniSearch, allEngines]);

  const displayedEngines = useMemo(() => {
    if (!searchQuery.trim() || !miniSearch) {
      return allEngines.slice(0, 100);
    }
    const enginesById = new Map(allEngines.map((engine) => [engine.id, engine]));
    return miniSearch
      .search(searchQuery)
      .map((result) => enginesById.get(String(result.id)))
      .filter((engine): engine is Engine => Boolean(engine))
      .slice(0, 100);
  }, [searchQuery, miniSearch, allEngines]);

  const activeEngine = allEngines.find((engine) => engine.id === state.activeEngineId && !(engine.type === 'local' && !engine.isDownloaded))
    || allEngines.find((engine) => engine.id === 'gg-translate')
    || allEngines[0]
    || { name: t('common.loading'), id: '' };
  const activeRenderFontPresetId = normalizeRenderFontPresetId(state.renderFontPresetId);

  return (
    <div className="flex flex-col gap-3">
      {/* Translation Engine Selector */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5 mb-1">
          <h4 className="text-sm font-medium">{t('settings.engines.translationEngine')}</h4>
          <HelpTooltip
            size="md"
            content={
              <Trans
                i18nKey="settings.engines.translationHelp"
                components={{
                  cpu: <span className="font-semibold text-[var(--color-paper)]" />,
                  webgpu: <span className="font-semibold text-[var(--color-paper)]" />,
                }}
              />
            }
          />
        </div>

        <div className="relative flex flex-col">
          <button
            ref={translationTriggerRef}
            type="button"
            aria-label={t('settings.engines.translationEngineAria')}
            aria-expanded={isOpen}
            aria-controls={isOpen ? 'translation-engine-options' : undefined}
            onClick={() => {
              const next = !isOpen;
              closeAllMenus();
              setIsOpen(next);
            }}
            className="w-full flex items-center justify-between px-3 py-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md hover:border-[var(--color-ink)] transition-colors cursor-pointer"
          >
            <span className="flex min-w-0 flex-col text-left">
              <span className="font-medium truncate pr-2">{translateEngineName(activeEngine, t)}</span>
              {activeEngine.id === CLOUD_SHARED_POOL_ENGINE_ID && state.userAccount?.signedIn ? (
                <span className="text-[10px] font-medium text-[var(--color-muted)] truncate pr-2">
                  {formatCloudQuota(state.userAccount.quotaRemaining, t)}{t('settings.engines.cloudPassQuotaSuffix')}
                </span>
              ) : null}
            </span>
            <ChevronDown size={16} className={`text-[var(--color-muted)] transition-transform ${isOpen ? 'rotate-180' : ''}`} />
          </button>

          {/* Redesigned INLINE progress bar (Task 6) */}
          {(() => {
            const downloadingEngine = allEngines.find(e => downloads[e.id] && downloads[e.id].progress < 1);
            if (!downloadingEngine) return null;
            const dl = downloads[downloadingEngine.id];
            return (
              <div className="mt-2 p-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md animate-in fade-in duration-200">
                <div className="flex justify-between items-end mb-1.5">
                  <span className="text-[10px] font-medium text-[var(--color-muted)] uppercase tracking-wider truncate max-w-[80%]">
                    {translateEngineName(downloadingEngine, t)}: {formatDownloadStatus(dl.status, t)}
                  </span>
                  <span className="text-xs font-bold text-[var(--color-ink)]">
                    {Math.round(dl.progress * 100)}%
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[var(--color-paper)] rounded-full overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(dl.progress * 100)} aria-label={t('settings.engines.modelDownloadProgress')}>
                  <div 
                    className="h-full bg-[var(--color-accent-fill)] transition duration-300 ease-out" 
                    style={{ width: `${dl.progress * 100}%` }}
                  />
                </div>
              </div>
            );
          })()}

          {isOpen && (
            <div id="translation-engine-options" className="mt-1 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm overflow-hidden flex flex-col max-h-[350px] z-50">
              {!showAddApi ? (
                <>
                  <div className="p-2 border-b border-[var(--color-dust)]">
                    <div className="relative">
                      <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" />
                      <input 
                        type="text" 
                        placeholder={t('settings.engines.searchModels')} 
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full pl-8 pr-2 py-1.5 text-sm bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded focus:border-[var(--color-ink)] transition-colors"
                        autoFocus
                      />
                    </div>
                  </div>
                  <div className="overflow-y-auto overflow-x-clip flex-1 py-1 custom-scrollbar">
                    {totalMatches > displayedEngines.length && (
                      <p className="px-2 py-1 text-[11px] text-[var(--color-muted)]" role="status">
                        {t('settings.engines.showingMatches', { shown: displayedEngines.length, total: totalMatches })}
                      </p>
                    )}
                    {displayedEngines.length > 0 ? displayedEngines.map((engine) => {
                      const isGpuDisabledForModel = engine.hardware === 'WebGPU' && !isLlmGpuAvailable(state);
                      const isUninstalledLocal = engine.type === 'local' && !engine.isDownloaded;
                      const isAuthRequired = resolveTranslationEngineKind(engine.id, state.customApis) === 'cloudflare-translate'
                        && !state.userAccount?.signedIn;
                      const supportsStoryContext = isStoryContextFeatureEnabled(state)
                        && engineSupportsStoryContext(engine.id, state.customApis);
                      const isSelectable = !isGpuDisabledForModel && !isUninstalledLocal && !isAuthRequired;
                      // Deletion stays available when GPU acceleration is off: that is exactly when a
                      // user wants the gigabytes back, and deleting files needs no WebGPU session.
                      const isDeletableModel = engine.type === 'local'
                        && engine.hardware === 'WebGPU'
                        && Boolean(engine.isDownloaded);
                      const isActive = state.activeEngineId === engine.id && isSelectable;
                      const displayName = translateEngineName(engine, t);
                      return (
                        <div key={engine.id} className="relative">
                          <div className="flex items-center">
                          <button
                            disabled={!isSelectable && !isActive}
                            onClick={() => {
                              if (isActive || !isSelectable) return;
                              updateState({ activeEngineId: engine.id });
                              setIsOpen(false);
                              setSearchQuery('');
                              translationTriggerRef.current?.focus();
                            }}
                            className={`min-w-0 flex-1 flex items-center justify-between p-2 text-left rounded-sm transition-colors ${
                              isActive
                                ? 'bg-[var(--color-vellum)] text-[var(--color-editorial)] font-semibold cursor-pointer'
                                : isAuthRequired
                                  ? 'opacity-40 blur-[0.4px] cursor-not-allowed select-none'
                                  : isGpuDisabledForModel
                                    ? 'text-[var(--color-muted)] opacity-40 cursor-not-allowed'
                                    : isUninstalledLocal
                                      ? 'text-[var(--color-muted)] opacity-50 cursor-not-allowed'
                                      : 'hover:bg-[var(--color-vellum)] cursor-pointer'
                            }`}
                          >
                            <div className="flex min-w-0 flex-col overflow-hidden">
                              <span className="line-clamp-2 break-words pr-2 text-sm" title={displayName}>{displayName}</span>
                              {supportsStoryContext ? (
                                <span className="text-[10px] font-medium tracking-wide uppercase text-[var(--color-editorial)]">
                                  {t('settings.engines.storyContextBadge')}
                                </span>
                              ) : null}
                              {isAuthRequired ? (
                                <span className="text-[10px] font-medium tracking-wide uppercase text-[var(--color-editorial)]">
                                  {t('settings.engines.signInRequired')}
                                </span>
                              ) : engine.id === CLOUD_SHARED_POOL_ENGINE_ID ? (
                                <span className="text-[10px] font-medium text-[var(--color-editorial)]">
                                  {formatCloudQuota(state.userAccount?.quotaRemaining, t)}{t('settings.engines.cloudPassQuotaSuffix')}
                                </span>
                              ) : engine.hardware ? (
                                <span className={`text-[10px] font-bold uppercase tracking-wider ${isGpuDisabledForModel ? 'text-[var(--color-warn)]/80' : ''}`}>
                                  {/* The estimate replaces the redundant `Local` word: the section already
                                      says it, and how big the model is is the thing being compared here. */}
                                  [{engine.hardware}{isGpuDisabledForModel ? t('settings.engines.gpuOffSuffix') : ''}]{' '}
                                  {formatVramEstimate(engine.vramEstimate) || (engine.type === 'local' ? t('settings.engines.local') : '')}
                                  <span className="normal-case font-medium tracking-normal text-[var(--color-muted)]">{t('settings.engines.freeNoQuotaSuffix')}</span>
                                </span>
                              ) : engine.id === 'gg-translate' ? (
                                <span className="text-[10px] font-medium text-[var(--color-muted)]">{t('settings.engines.freeNoQuota')}</span>
                              ) : null}
                            </div>
                            <div className="flex-shrink-0 ml-2">
                              {isActive ? (
                                <Check size={14} className="text-[var(--color-editorial)]" />
                              ) : null}
                            </div>
                          </button>
                          {/* WORKAROUND: Keep download as a sibling of the disabled model-row
                              button. Browsers suppress all descendant clicks of a disabled native
                              button, which previously made this visible icon a silent no-op. */}
                          {isUninstalledLocal && !isGpuDisabledForModel ? (
                            <button
                              type="button"
                              disabled={pendingDownloadIds.has(engine.id) || downloads[engine.id]?.status === 'Queued'}
                              onClick={() => void requestDownload(engine.id, 'translation')}
                              className="p-2 rounded hover:bg-[var(--color-vellum)] transition-colors cursor-pointer text-[var(--color-ink)] disabled:cursor-not-allowed disabled:opacity-50"
                              title={t('settings.engines.downloadModel')}
                              aria-label={t('settings.engines.downloadModelAria', { name: displayName })}
                            >
                              <Download size={14} />
                            </button>
                          ) : null}
                          {/* Only locally cached WebGPU weights occupy disk; deleting them is the
                              only way a user can reclaim a multi-gigabyte download. */}
                          {isDeletableModel ? (
                            <button
                              type="button"
                              onClick={() => {
                                setDeletionNotice(null);
                                setDeletingEngineId(engine.id);
                              }}
                              className="p-2 rounded hover:bg-[var(--color-vellum)] transition-colors cursor-pointer text-[var(--color-ink)]"
                              title={t('settings.engines.deleteModel')}
                              aria-label={t('settings.engines.deleteModelAria', { name: displayName })}
                            >
                              <Trash2 size={14} />
                            </button>
                          ) : null}
                          </div>

                          {deletingEngineId === engine.id ? (
                            <div className="mt-1 p-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md text-xs flex flex-col gap-2">
                              <span className="text-[var(--color-ink)]">
                                <Trans
                                  i18nKey="settings.engines.deleteConfirm"
                                  values={{ name: displayName }}
                                  components={{ strong: <strong /> }}
                                />
                              </span>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => void requestModelDelete(engine)}
                                  className="px-2 py-1 rounded bg-[var(--color-editorial)] text-[var(--color-paper)] font-medium cursor-pointer"
                                >
                                  {t('common.delete')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeletingEngineId(null)}
                                  className="px-2 py-1 rounded border border-[var(--color-dust)] cursor-pointer"
                                >
                                  {t('common.cancel')}
                                </button>
                              </div>
                            </div>
                          ) : null}

                          {/* ? Help icon & tooltip for unauthenticated Cloudflare Shared Pool */}
                          {isAuthRequired && (
                            <div 
                              className="absolute right-2 top-1/2 -translate-y-1/2 z-20 flex items-center"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <HelpTooltip
                                size="sm"
                                width={210}
                                content={
                                  <Trans
                                    i18nKey="settings.engines.signInTooltip"
                                    components={{
                                      above: <span className="font-semibold text-[var(--color-editorial)]" />,
                                    }}
                                  />
                                }
                              />
                            </div>
                          )}
                        </div>
                      );
                    }) : (
                      <div className="p-4 text-center text-sm text-[var(--color-muted)]">
                        {t('settings.engines.noModels')}
                      </div>
                    )}
                  </div>
                  
                  <div className="border-t border-[var(--color-dust)] p-1 bg-[var(--color-vellum)]">
                    <button 
                      onClick={() => setShowAddApi(true)}
                      className="w-full flex items-center gap-2 p-2 text-sm text-left hover:bg-[var(--color-paper)] rounded-sm cursor-pointer transition-colors"
                    >
                      <Plus size={14} className="text-[var(--color-editorial)]" />
                      <span className="text-[var(--color-editorial)] font-medium">{t('settings.engines.addCustomApi')}</span>
                    </button>
                  </div>
                </>
              ) : (
                <div className="p-2 overflow-y-auto flex-1 custom-scrollbar">
                  <AddApiForm
                    storyContextFeatureEnabled={isStoryContextFeatureEnabled(state)}
                    onSave={(api) => {
                      const write = updateState({ customApis: [...state.customApis, api] });
                      setShowAddApi(false);
                      setIsOpen(false);
                      return write;
                    }}
                    onCancel={() => setShowAddApi(false)}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {deletionNotice ? (
        <div
          role="status"
          className="p-2 text-xs bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md text-[var(--color-ink)]"
        >
          {deletionNotice}
        </div>
      ) : null}

      {/* Image Cleaning Engine Selector */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5 mb-1">
          <h4 className="text-sm font-medium">{t('settings.engines.imageCleaningEngine')}</h4>
          <HelpTooltip
            size="md"
            content={t('settings.engines.imageCleaningHelp')}
          />
        </div>

        <div className="relative flex flex-col">
          <button
            ref={inpaintTriggerRef}
            type="button"
            aria-label={t('settings.engines.imageCleaningAria')}
            aria-expanded={isOpenInpaint}
            aria-controls={isOpenInpaint ? 'image-cleaning-engine-options' : undefined}
            onClick={() => {
              const next = !isOpenInpaint;
              closeAllMenus();
              setIsOpenInpaint(next);
            }}
            className="w-full flex items-center justify-between px-3 py-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md hover:border-[var(--color-ink)] transition-colors cursor-pointer"
          >
            <span className="font-medium truncate pr-2">
              {(() => {
                const activeInpaint = inpaintBaseEngines.find((engine) => engine.id === state.activeInpaintId && engine.isDownloaded)
                  || inpaintBaseEngines.find((engine) => engine.id === 'simple');
                return activeInpaint
                  ? translateInpaintTierName(activeInpaint.id, activeInpaint.name, t)
                  : t('common.loading');
              })()}
            </span>
            <ChevronDown size={16} className={`text-[var(--color-muted)] transition-transform ${isOpenInpaint ? 'rotate-180' : ''}`} />
          </button>

          {/* Redesigned INLINE progress bar for inpainting (Task 6) */}
          {(() => {
            const downloadingInpaint = inpaintBaseEngines.find(e => downloads[e.id] && downloads[e.id].progress < 1);
            if (!downloadingInpaint) return null;
            const dl = downloads[downloadingInpaint.id];
            return (
              <div className="mt-2 p-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md animate-in fade-in duration-200">
                <div className="flex justify-between items-end mb-1.5">
                  <span className="text-[10px] font-medium text-[var(--color-muted)] uppercase tracking-wider truncate max-w-[80%]">
                    {translateInpaintTierName(downloadingInpaint.id, downloadingInpaint.name, t)}: {formatDownloadStatus(dl.status, t)}
                  </span>
                  <span className="text-xs font-bold text-[var(--color-ink)]">
                    {Math.round(dl.progress * 100)}%
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[var(--color-paper)] rounded-full overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(dl.progress * 100)} aria-label={t('settings.engines.modelDownloadProgress')}>
                  <div 
                    className="h-full bg-[var(--color-accent-fill)] transition duration-300 ease-out" 
                    style={{ width: `${dl.progress * 100}%` }}
                  />
                </div>
              </div>
            );
          })()}

          {isOpenInpaint && (
            <div id="image-cleaning-engine-options" className="mt-1 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm overflow-hidden flex flex-col max-h-[350px] z-50">
              <div className="overflow-y-auto overflow-x-clip flex-1 py-1 custom-scrollbar">
                {inpaintBaseEngines.map((engine) => {
                  const isUninstalled = !engine.isDownloaded;
                  const isActive = state.activeInpaintId === engine.id && !isUninstalled;
                  const displayName = translateInpaintTierName(engine.id, engine.name, t);
                  return (
                    <button
                      key={engine.id}
                      onClick={() => {
                        // Task 5: User cannot select model until installed
                        if (isUninstalled) return;
                        updateState({ activeInpaintId: engine.id });
                        setIsOpenInpaint(false);
                        inpaintTriggerRef.current?.focus();
                      }}
                      className={`w-full flex items-center justify-between p-2 text-left rounded-sm transition-colors ${
                        isActive
                          ? 'bg-[var(--color-vellum)] text-[var(--color-editorial)] font-semibold cursor-pointer'
                          : isUninstalled
                            ? 'text-[var(--color-muted)] opacity-50 cursor-not-allowed'
                            : 'hover:bg-[var(--color-vellum)] cursor-pointer'
                      }`}
                    >
                      <div className="flex min-w-0 flex-col overflow-hidden">
                        <span className="line-clamp-2 break-words pr-2 text-sm" title={displayName}>{displayName}</span>
                      </div>
                      <div className="flex-shrink-0 ml-2">
                        {isActive ? (
                          <Check size={14} className="text-[var(--color-editorial)]" />
                        ) : isUninstalled ? (
                          <div 
                            onClick={(e) => {
                              e.stopPropagation();
                              void requestDownload(engine.id, 'inpaint');
                            }}
                            className="p-1 -mr-1 rounded hover:bg-[var(--color-vellum)] cursor-pointer text-[var(--color-ink)]"
                            title={t('settings.engines.downloadModel')}
                          >
                            <Download size={14} />
                          </div>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Manga Colorization Selector */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5 mb-1">
          <h4 className="text-sm font-medium">{t('settings.engines.mangaColorization')}</h4>
          <HelpTooltip
            size="md"
            content={t('settings.engines.mangaColorizationHelp')}
          />
        </div>

        <div className="relative flex flex-col">
          <button
            ref={colorTriggerRef}
            type="button"
            aria-label={t('settings.engines.mangaColorizationAria')}
            aria-expanded={isOpenColor}
            aria-controls={isOpenColor ? 'manga-colorization-options' : undefined}
            onClick={() => {
              const next = !isOpenColor;
              closeAllMenus();
              setIsOpenColor(next);
            }}
            className="w-full flex items-center justify-between px-3 py-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md hover:border-[var(--color-ink)] transition-colors cursor-pointer"
          >
            <span className="font-medium truncate pr-2">
              {(() => {
                const activeColor = colorBaseEngines.find((engine) => engine.id === (state.activeColorId || 'none') && engine.isDownloaded)
                  || colorBaseEngines.find((engine) => engine.id === 'none');
                return activeColor
                  ? translateColorTierName(activeColor.id, activeColor.name, t)
                  : t('common.off');
              })()}
            </span>
            <ChevronDown size={16} className={`text-[var(--color-muted)] transition-transform ${isOpenColor ? 'rotate-180' : ''}`} />
          </button>

          {/* Inline progress bar for color model download */}
          {(() => {
            const downloadingColor = colorBaseEngines.find(e => downloads[e.id] && downloads[e.id].progress < 1);
            if (!downloadingColor) return null;
            const dl = downloads[downloadingColor.id];
            return (
              <div className="mt-2 p-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md animate-in fade-in duration-200">
                <div className="flex justify-between items-end mb-1.5">
                  <span className="text-[10px] font-medium text-[var(--color-muted)] uppercase tracking-wider truncate max-w-[80%]">
                    {translateColorTierName(downloadingColor.id, downloadingColor.name, t)}: {formatDownloadStatus(dl.status, t)}
                  </span>
                  <span className="text-xs font-bold text-[var(--color-ink)]">
                    {Math.round(dl.progress * 100)}%
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[var(--color-paper)] rounded-full overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(dl.progress * 100)} aria-label={t('settings.engines.modelDownloadProgress')}>
                  <div 
                    className="h-full bg-[var(--color-accent-fill)] transition duration-300 ease-out" 
                    style={{ width: `${dl.progress * 100}%` }}
                  />
                </div>
              </div>
            );
          })()}

          {isOpenColor && (
            <div id="manga-colorization-options" className="mt-1 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm overflow-hidden flex flex-col max-h-[350px] z-50">
              <div className="overflow-y-auto overflow-x-clip flex-1 py-1 custom-scrollbar">
                {colorBaseEngines.map((engine) => {
                  const isUninstalled = !engine.isDownloaded;
                  const isActive = (state.activeColorId || 'none') === engine.id && !isUninstalled;
                  const displayName = translateColorTierName(engine.id, engine.name, t);
                  return (
                    <div key={engine.id} className="flex flex-col">
                      <div
                        role="button"
                        tabIndex={isUninstalled ? -1 : 0}
                        onClick={() => {
                          if (isUninstalled) return;
                          updateState({ activeColorId: engine.id });
                          setIsOpenColor(false);
                          colorTriggerRef.current?.focus();
                        }}
                        className={`w-full flex items-center justify-between p-2 text-left rounded-sm transition-colors ${
                          isActive
                            ? 'bg-[var(--color-vellum)] text-[var(--color-editorial)] font-semibold cursor-pointer'
                            : isUninstalled
                              ? 'text-[var(--color-muted)] opacity-50 cursor-not-allowed'
                              : 'hover:bg-[var(--color-vellum)] cursor-pointer'
                        }`}
                      >
                        <div className="flex min-w-0 flex-col overflow-hidden">
                          <span className="line-clamp-2 break-words pr-2 text-sm" title={displayName}>{displayName}</span>
                        </div>
                        <div className="flex-shrink-0 ml-2 flex items-center gap-1">
                          {isActive ? <Check size={14} className="text-[var(--color-editorial)]" /> : null}
                          {isUninstalled ? (
                            <div role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); void requestDownload(engine.id, 'color'); }} className="p-1 rounded hover:bg-[var(--color-vellum)] cursor-pointer" title={t('settings.engines.downloadModel')} aria-label={t('settings.engines.downloadModelAria', { name: displayName })}>
                              <Download size={14} />
                            </div>
                          ) : engine.id !== 'none' ? (
                            <div role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); setDeletionNotice(null); setDeletingEngineId(engine.id); }} className="p-1 rounded hover:bg-[var(--color-vellum)] cursor-pointer" title={t('settings.engines.deleteModel')} aria-label={t('settings.engines.deleteModelAria', { name: displayName })}>
                              <Trash2 size={14} />
                            </div>
                          ) : null}
                        </div>
                      </div>
                      {deletingEngineId === engine.id ? (
                        <div className="mt-1 p-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md text-xs flex flex-col gap-2">
                          <span>
                            <Trans
                              i18nKey="settings.engines.deleteConfirmShort"
                              values={{ name: displayName }}
                              components={{ strong: <strong /> }}
                            />
                          </span>
                          <div className="flex gap-2">
                            <button type="button" onClick={() => void requestModelDelete(engine, 'color')} className="px-2 py-1 rounded bg-[var(--color-editorial)] text-[var(--color-paper)]">{t('common.delete')}</button>
                            <button type="button" onClick={() => setDeletingEngineId(null)} className="px-2 py-1 rounded border border-[var(--color-dust)]">{t('common.cancel')}</button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* OCR Engine Selector */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5 mb-1">
          <h4 className="text-sm font-medium">{t('settings.engines.ocrEngine')}</h4>
              <HelpTooltip
                size="md"
                content={t('settings.engines.ocrHelp', { defaultTier: DEFAULT_OCR_TIER_ID })}
              />
        </div>

        <div className="relative flex flex-col">
          <button
            ref={ocrTriggerRef}
            type="button"
            aria-label={t('settings.engines.ocrEngineAria')}
            aria-expanded={isOpenOcr}
            aria-controls={isOpenOcr ? 'ocr-engine-options' : undefined}
            onClick={() => {
              const next = !isOpenOcr;
              closeAllMenus();
              setIsOpenOcr(next);
            }}
            className="w-full flex items-center justify-between px-3 py-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md hover:border-[var(--color-ink)] transition-colors cursor-pointer"
          >
            <span className="font-medium truncate pr-2">
              {(() => {
                const activeOcr = ocrBaseEngines.find((engine) => engine.id === (state.activeOcrId || DEFAULT_OCR_TIER_ID) && engine.isDownloaded)
                  || ocrBaseEngines.find((engine) => engine.id === DEFAULT_OCR_TIER_ID);
                return activeOcr
                  ? translateOcrTierName(activeOcr.id, activeOcr.name, t)
                  : t('common.loading');
              })()}
            </span>
            <ChevronDown size={16} className={`text-[var(--color-muted)] transition-transform ${isOpenOcr ? 'rotate-180' : ''}`} />
          </button>

          {/* Inline progress bar for OCR model download */}
          {(() => {
            const downloadingOcr = ocrBaseEngines.find(e => downloads[e.id] && downloads[e.id].progress < 1);
            if (!downloadingOcr) return null;
            const dl = downloads[downloadingOcr.id];
            return (
              <div className="mt-2 p-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md animate-in fade-in duration-200">
                <div className="flex justify-between items-end mb-1.5">
                  <span className="text-[10px] font-medium text-[var(--color-muted)] uppercase tracking-wider truncate max-w-[80%]">
                    {translateOcrTierName(downloadingOcr.id, downloadingOcr.name, t)}: {formatDownloadStatus(dl.status, t)}
                  </span>
                  <span className="text-xs font-bold text-[var(--color-ink)]">
                    {Math.round(dl.progress * 100)}%
                  </span>
                </div>
                <div className="h-1.5 w-full bg-[var(--color-paper)] rounded-full overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(dl.progress * 100)} aria-label={t('settings.engines.modelDownloadProgress')}>
                  <div 
                    className="h-full bg-[var(--color-accent-fill)] transition duration-300 ease-out" 
                    style={{ width: `${dl.progress * 100}%` }}
                  />
                </div>
              </div>
            );
          })()}

          {isOpenOcr && (
            <div id="ocr-engine-options" className="mt-1 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm overflow-hidden flex flex-col max-h-[350px] z-50">
              <div className="overflow-y-auto overflow-x-clip flex-1 py-1 custom-scrollbar">
                {ocrBaseEngines.map((engine) => {
                  const isUninstalled = !engine.isDownloaded;
                  const isActive = (state.activeOcrId || DEFAULT_OCR_TIER_ID) === engine.id && !isUninstalled;
                  const displayName = translateOcrTierName(engine.id, engine.name, t);
                  return (
                    <div key={engine.id} className="flex flex-col">
                      <div
                        role="button"
                        tabIndex={isUninstalled ? -1 : 0}
                        onClick={() => {
                          if (isUninstalled) return;
                          updateState({ activeOcrId: engine.id as any });
                          setIsOpenOcr(false);
                          ocrTriggerRef.current?.focus();
                        }}
                        className={`w-full flex items-center justify-between p-2 text-left rounded-sm transition-colors ${
                          isActive 
                            ? 'bg-[var(--color-vellum)] text-[var(--color-editorial)] font-semibold cursor-pointer' 
                            : isUninstalled
                              ? 'text-[var(--color-muted)] opacity-50 cursor-not-allowed'
                              : 'hover:bg-[var(--color-vellum)] cursor-pointer'
                        }`}
                      >
                        <div className="flex min-w-0 flex-col overflow-hidden">
                          <span className="line-clamp-2 break-words pr-2 text-sm" title={displayName}>{displayName}</span>
                          {engine.hardware && (
                            <span className="text-[10px] font-bold uppercase tracking-wider">
                              [{engine.hardware}]{' '}
                              {formatVramEstimate(engine.vramEstimate) || (engine.type === 'local' ? t('settings.engines.local') : '')}
                            </span>
                          )}
                        </div>
                        <div className="flex-shrink-0 ml-2 flex items-center gap-1">
                          {isActive ? <Check size={14} className="text-[var(--color-editorial)]" /> : null}
                          {isUninstalled ? (
                            <div role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); void requestDownload(engine.id, 'ocr'); }} className="p-1 rounded hover:bg-[var(--color-vellum)] cursor-pointer" title={t('settings.engines.downloadModel')} aria-label={t('settings.engines.downloadModelAria', { name: displayName })}>
                              <Download size={14} />
                            </div>
                          ) : engine.id !== DEFAULT_OCR_TIER_ID ? (
                            // The default tier is re-downloaded at every startup and is the fallback
                            // selection after any deletion, so removing its files is a trap, not a choice.
                            <div role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); setDeletionNotice(null); setDeletingEngineId(engine.id); }} className="p-1 rounded hover:bg-[var(--color-vellum)] cursor-pointer" title={t('settings.engines.deleteModel')} aria-label={t('settings.engines.deleteModelAria', { name: displayName })}>
                              <Trash2 size={14} />
                            </div>
                          ) : null}
                        </div>
                      </div>
                      {deletingEngineId === engine.id ? (
                        <div className="mt-1 p-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md text-xs flex flex-col gap-2">
                          <span>
                            <Trans
                              i18nKey="settings.engines.deleteConfirmShort"
                              values={{ name: displayName }}
                              components={{ strong: <strong /> }}
                            />
                          </span>
                          <div className="flex gap-2">
                            <button type="button" onClick={() => void requestModelDelete(engine, 'ocr')} className="px-2 py-1 rounded bg-[var(--color-editorial)] text-[var(--color-paper)]">{t('common.delete')}</button>
                            <button type="button" onClick={() => setDeletingEngineId(null)} className="px-2 py-1 rounded border border-[var(--color-dust)]">{t('common.cancel')}</button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Layout & Bubble Fit Selector */}
      {(() => {
        const activeBubbleMode = state.bubbleMode ?? DEFAULT_BUBBLE_MODE;

        return (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-1.5 mb-1">
              <h4 className="text-sm font-medium">{t('settings.engines.layoutBubbleFit')}</h4>
              <HelpTooltip
                size="md"
                content={t('settings.engines.layoutBubbleFitHelp')}
              />
            </div>

            <div className="relative flex flex-col">
              <button
                ref={bubbleTriggerRef}
                type="button"
                aria-label={t('settings.engines.layoutBubbleFitAria')}
                aria-expanded={isOpenBubbleMode}
                aria-controls={isOpenBubbleMode ? 'bubble-mode-options' : undefined}
                onClick={() => {
              const next = !isOpenBubbleMode;
              closeAllMenus();
              setIsOpenBubbleMode(next);
            }}
                className="w-full flex items-center justify-between px-3 py-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md hover:border-[var(--color-ink)] transition-colors cursor-pointer"
              >
                <span className="font-medium truncate pr-2">
                  {bubbleModeLabel(
                    activeBubbleMode === 'neural' && !isNeuralDownloaded ? 'off' : activeBubbleMode,
                    t
                  )}
                </span>
                <ChevronDown size={16} className={`text-[var(--color-muted)] transition-transform ${isOpenBubbleMode ? 'rotate-180' : ''}`} />
              </button>

              {/* Inline progress bar for YOLO bubble detector download */}
              {(() => {
                const dl = downloads['bubble-yolo'];
                if (!dl || dl.progress >= 1) return null;
                return (
                  <div className="mt-2 p-2 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md animate-in fade-in duration-200">
                    <div className="flex justify-between items-end mb-1.5">
                      <span className="text-[10px] font-medium text-[var(--color-muted)] uppercase tracking-wider truncate max-w-[80%]">
                        {t('settings.engines.yoloBubble')}: {formatDownloadStatus(dl.status, t)}
                      </span>
                      <span className="text-xs font-bold text-[var(--color-ink)]">
                        {Math.round(dl.progress * 100)}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-[var(--color-paper)] rounded-full overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(dl.progress * 100)} aria-label={t('settings.engines.modelDownloadProgress')}>
                      <div 
                        className="h-full bg-[var(--color-accent-fill)] transition duration-300 ease-out" 
                        style={{ width: `${dl.progress * 100}%` }}
                      />
                    </div>
                  </div>
                );
              })()}

              {isOpenBubbleMode && (
                <div id="bubble-mode-options" className="mt-1 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm flex flex-col z-50">
                  <div className="p-1">
                    {BUBBLE_MODE_OPTIONS.map((opt) => {
                      const isUninstalled = opt.isModel && !isNeuralDownloaded;
                      const isActive = activeBubbleMode === opt.id && !isUninstalled;
                      return (
                        <button
                          type="button"
                          key={opt.id}
                          aria-disabled={isUninstalled}
                          onClick={() => {
                            if (isUninstalled) return;
                            updateState({ bubbleMode: opt.id });
                            setIsOpenBubbleMode(false);
                            bubbleTriggerRef.current?.focus();
                          }}
                          className={`w-full flex items-center justify-between p-2 rounded-sm transition-colors text-left bg-transparent border-none ${
                            isActive
                              ? 'bg-[var(--color-vellum)] text-[var(--color-editorial)] font-semibold cursor-pointer'
                              : isUninstalled
                                ? 'text-[var(--color-muted)] opacity-50 cursor-not-allowed'
                                : 'hover:bg-[var(--color-vellum)] cursor-pointer'
                          }`}
                        >
                          <div className="min-w-0 flex-1 flex items-center gap-1.5">
                            <span className="truncate pr-1 text-sm">{translateBubbleModeName(opt.id, opt.name, t)}</span>
                            {opt.tooltip && (
                              <span
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center"
                              >
                                <HelpTooltip
                                  size="sm"
                                  width={220}
                                  content={t(`catalog.bubbleModes.${opt.id}.tooltip`, { defaultValue: opt.tooltip })}
                                />
                              </span>
                            )}
                          </div>
                          <div className="flex-shrink-0 ml-2">
                            {isActive ? (
                              <Check size={14} className="text-[var(--color-editorial)]" />
                            ) : isUninstalled ? (
                              <div
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void requestDownload('bubble-yolo', 'bubble');
                                }}
                                className="p-1 -mr-1 rounded hover:bg-[var(--color-vellum)] transition-colors cursor-pointer text-[var(--color-ink)] opacity-100"
                                title={t('settings.engines.downloadModel')}
                              >
                                <Download size={14} />
                              </div>
                            ) : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Render Font Selector */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5 mb-1">
          <h4 className="text-sm font-medium">{t('settings.engines.renderFont')}</h4>
          <HelpTooltip
            size="sm"
            content={t('settings.engines.renderFontHelp')}
          />
        </div>

        <FontPickerDropdown
          ariaLabel={t('settings.engines.renderFont')}
          variant="popup"
          selection={state.renderFontPresetId.startsWith(CUSTOM_FONT_PREFIX)
            ? { type: 'family', family: state.renderFontPresetId.slice(CUSTOM_FONT_PREFIX.length) }
            : { type: 'preset', presetId: activeRenderFontPresetId }}
          onSelect={(sel: FontSelection) => {
            if (sel.type === 'preset') {
              updateState({ renderFontPresetId: normalizeRenderFontPresetId(sel.presetId) });
            } else {
              updateState({ renderFontPresetId: `${CUSTOM_FONT_PREFIX}${sel.family}` });
            }
          }}
        />

        {/* Advanced Text Rendering Options */}
        <div className="flex flex-col mt-0.5">
          <button
            ref={fontOptionsTriggerRef}
            type="button"
            aria-label={t('settings.engines.textRenderingOptionsAria')}
            aria-expanded={isOpenFontOptions}
            aria-controls={isOpenFontOptions ? 'text-rendering-options' : undefined}
            onClick={() => {
              const next = !isOpenFontOptions;
              closeAllMenus();
              setIsOpenFontOptions(next);
            }}
            className="flex items-center gap-1.5 text-xs text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors cursor-pointer py-1 self-start"
          >
            <ChevronRight
              size={13}
              className={`transition-transform duration-200 text-[var(--color-muted)] ${isOpenFontOptions ? 'rotate-90' : ''}`}
            />
            <span>{t('settings.engines.textRenderingOptions')}</span>
            {(state.renderFontBold || state.renderFontItalic || state.renderFontStrokeDisabled || (state.renderFontAlignment && state.renderFontAlignment !== 'auto') || (state.renderFontMinSize && state.renderFontMinSize !== 6)) && (
              <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-[var(--color-vellum)] text-[var(--color-editorial)] border border-[var(--color-editorial)]/40 ml-1">
                {t('settings.engines.customBadge')}
              </span>
            )}
          </button>

          {isOpenFontOptions && (
            <div id="text-rendering-options" className="mt-1.5 p-3 rounded-md bg-[var(--color-vellum)]/60 border border-[var(--color-dust)]/50 space-y-3">
              {/* Row 1: Style Pills (Bold, Italic, Disable Stroke) */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  aria-label={t('settings.engines.boldAria')}
                  title={state.renderFontBold ? t('settings.engines.boldOnTitle') : t('settings.engines.boldOffTitle')}
                  onClick={() => updateState({ renderFontBold: !state.renderFontBold })}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold transition cursor-pointer border ${
                    state.renderFontBold
                      ? 'bg-[var(--color-paper)] border-[var(--color-editorial)] text-[var(--color-editorial)] shadow-xs'
                      : 'bg-transparent border-[var(--color-dust)] text-[var(--color-muted)] hover:border-[var(--color-ink)] hover:text-[var(--color-ink)]'
                  }`}
                >
                  <Bold size={13} className={state.renderFontBold ? 'stroke-[2.5]' : 'stroke-[2]'} />
                  <span>{t('settings.engines.bold')}</span>
                </button>

                <button
                  type="button"
                  aria-label={t('settings.engines.italicAria')}
                  title={state.renderFontItalic ? t('settings.engines.italicOnTitle') : t('settings.engines.italicOffTitle')}
                  onClick={() => updateState({ renderFontItalic: !state.renderFontItalic })}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold transition cursor-pointer border ${
                    state.renderFontItalic
                      ? 'bg-[var(--color-paper)] border-[var(--color-editorial)] text-[var(--color-editorial)] shadow-xs'
                      : 'bg-transparent border-[var(--color-dust)] text-[var(--color-muted)] hover:border-[var(--color-ink)] hover:text-[var(--color-ink)]'
                  }`}
                >
                  <Italic size={13} className={state.renderFontItalic ? 'stroke-[2.5]' : 'stroke-[2]'} />
                  <span>{t('settings.engines.italic')}</span>
                </button>

                <button
                  type="button"
                  aria-label={t('settings.engines.strokeAria')}
                  title={state.renderFontStrokeDisabled ? t('settings.engines.strokeOffTitle') : t('settings.engines.strokeOnTitle')}
                  onClick={() => updateState({ renderFontStrokeDisabled: !state.renderFontStrokeDisabled })}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold transition cursor-pointer border ${
                    state.renderFontStrokeDisabled
                      ? 'bg-[var(--color-paper)] border-[var(--color-editorial)] text-[var(--color-editorial)] shadow-xs'
                      : 'bg-transparent border-[var(--color-dust)] text-[var(--color-muted)] hover:border-[var(--color-ink)] hover:text-[var(--color-ink)]'
                  }`}
                >
                  <span>{t('settings.engines.disableStroke')}</span>
                </button>
              </div>

              {/* Row 2: Text Alignment (Auto | Left | Center | Right) */}
              <div className="flex items-center justify-between">
                <span className="text-xs text-[var(--color-muted)] font-medium">{t('settings.engines.textAlignment')}</span>
                <div className="flex items-center rounded-md border border-[var(--color-dust)] bg-[var(--color-paper)] p-0.5">
                  {(['auto', 'left', 'center', 'right'] as const).map((align) => {
                    const activeAlign = state.renderFontAlignment || 'auto';
                    const isSelected = activeAlign === align;
                    return (
                      <button
                        key={align}
                        type="button"
                        onClick={() => updateState({ renderFontAlignment: align })}
                        className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--color-accent-fill)] text-white shadow-xs'
                            : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                        }`}
                      >
                        {align === 'auto' ? t('common.auto') : align === 'left' ? <AlignLeft size={12} /> : align === 'center' ? <AlignCenter size={12} /> : <AlignRight size={12} />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Row 3: Minimum Font Size */}
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-[var(--color-muted)] font-medium shrink-0">{t('settings.engines.minFontSize')}</span>
                <div className="flex items-center gap-2 flex-1 max-w-[170px]">
                  <input
                    type="range"
                    min={4}
                    max={20}
                    step={1}
                    value={state.renderFontMinSize ?? 6}
                    onChange={(e) => updateState({ renderFontMinSize: Number(e.target.value) })}
                    className="w-full accent-[var(--color-editorial)] cursor-pointer"
                  />
                  <span className="text-xs font-mono font-semibold px-1.5 py-0.5 rounded bg-[var(--color-paper)] border border-[var(--color-dust)] min-w-[34px] text-center">
                    {t('settings.engines.pxValue', { size: state.renderFontMinSize ?? 6 })}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
