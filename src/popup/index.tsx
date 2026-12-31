import { StrictMode, useState, useEffect, useRef, useCallback, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css'; 

import EngineDropdown from './components/EngineDropdown';
import SettingsView from './components/SettingsView';
import BatchScanPanel from './components/BatchScanPanel';
import { PopupStateContext } from './services/PopupStateContext';
import { PopupStateWriteTracker } from './services/popupStateWriteTracker';

import { Settings, Home, Power, Crop, Globe, Layers, Sun, Moon, PanelRight } from 'lucide-react';

import type { PopupState } from '../shared/types';
import { DEFAULT_POPUP_STATE } from '../shared/types';
import { STORAGE_KEYS } from '../shared/constants';
import { applyUiLanguageSetting, useI18n } from '../shared/i18n';
import { isDomainDisabled } from '../shared/siteRules';
import {
  NEW_CUSTOM_API_DRAFT_TARGET,
  OPEN_CUSTOM_API_SIDEPANEL_MESSAGE,
  SIDE_PANEL_DOCUMENT,
  findLatestCustomApiDraft,
  isSidePanelPath,
  parseCustomApiPanelLink,
  readCustomApiDrafts,
} from './services/customApiDraft';

/** Navigation state that opens the Custom API form on popup load. */
interface InitialCustomApiNav {
  pane: 'advanced';
  panel: 'api';
  draftTarget: string | null;
}

/** Top-level views reachable from the header tab strip. */
type PopupTab = 'home' | 'batch' | 'settings';

/** Header tab strip entries in keyboard order. */
const POPUP_TABS: { id: PopupTab; titleKey: string; icon: typeof Home }[] = [
  { id: 'home', titleKey: 'popup.tabs.home', icon: Home },
  { id: 'batch', titleKey: 'popup.tabs.batch', icon: Layers },
  { id: 'settings', titleKey: 'popup.tabs.settings', icon: Settings },
];

/**
 * Completes persisted popup settings and preserves nested WebGPU defaults.
 *
 * @param state - Partial state loaded from storage or a state update.
 * @returns A complete popup state.
 */
export function completePopupState(state?: Partial<PopupState>): PopupState {
  return {
    ...DEFAULT_POPUP_STATE,
    ...(state ?? {}),
    webgpuOverrides: {
      ...DEFAULT_POPUP_STATE.webgpuOverrides,
      ...(state?.webgpuOverrides ?? {}),
    },
  };
}

/**
 * Applies one popup state patch over a base state, deep-merging WebGPU overrides.
 *
 * @param base - State snapshot to patch.
 * @param updates - Popup fields changed by the caller.
 * @returns The patched complete popup state.
 */
function applyPopupUpdates(base: PopupState, updates: Partial<PopupState>): PopupState {
  return completePopupState({
    ...base,
    ...updates,
    webgpuOverrides: {
      ...base.webgpuOverrides,
      ...(updates.webgpuOverrides ?? {}),
    },
  });
}

/**
 * Normalizes a popup state snapshot before it is written to storage.
 *
 * @param state - Complete popup state to persist.
 * @returns Storage snapshot that never persists `webgpuSupported: false`.
 */
function toPersistedPopupState(state: PopupState): PopupState {
  return {
    ...state,
    webgpuSupported: state.webgpuSupported === true ? true : null,
  };
}

export function PopupApp() {
  const { t } = useI18n();
  const [isSidePanelView] = useState(() => isSidePanelPath(window.location.pathname));
  const [customApiLink] = useState(() =>
    isSidePanelView ? parseCustomApiPanelLink(window.location.search) : null
  );
  const explicitTarget = customApiLink?.target ?? null;
  const [activeTab, setActiveTab] = useState<PopupTab>(() =>
    explicitTarget ? 'settings' : 'home'
  );
  const [isLoaded, setIsLoaded] = useState(false);
  const [state, setState] = useState<PopupState>(DEFAULT_POPUP_STATE);
  const [currentDomain, setCurrentDomain] = useState<string | null>(null);
  const [activeTabId, setActiveTabId] = useState<number | undefined>(undefined);
  const [activeTabTitle, setActiveTabTitle] = useState<string | undefined>(undefined);
  const [activeTabUrl, setActiveTabUrl] = useState<string | undefined>(undefined);
  const [initialNav, setInitialNav] = useState<InitialCustomApiNav | null>(() =>
    explicitTarget ? { pane: 'advanced', panel: 'api', draftTarget: explicitTarget } : null
  );
  const [navKey, setNavKey] = useState(0);
  const explicitNavRef = useRef(false);
  const storageWriteQueue = useRef<Promise<void>>(Promise.resolve());
  const stateRef = useRef<PopupState>(DEFAULT_POPUP_STATE);
  const windowIdRef = useRef<number | undefined>(undefined);
  const [selfWrites] = useState(() => new PopupStateWriteTracker());
  const pendingWriteCountRef = useRef(0);
  const pendingDeltasRef = useRef<Array<Partial<PopupState>>>([]);
  const batchStartRevisionRef = useRef(0);
  const externalStateRef = useRef<PopupState | null>(null);
  const externalRevisionRef = useRef(0);
  const lastPersistedStateRef = useRef<PopupState | null>(null);
  const lastPersistedRevisionRef = useRef(0);

  /**
   * Applies a popup state update and keeps the synchronous ref mirror in sync.
   *
   * @param updater - Next state or a function deriving it from the latest state.
   * @returns Nothing.
   */
  const applyState = useCallback((updater: PopupState | ((prev: PopupState) => PopupState)) => {
    const next = typeof updater === 'function' ? updater(stateRef.current) : updater;
    stateRef.current = next;
    setState(next);
  }, []);

  // popup.html pins the document to 320px for the toolbar popup; the side panel gets a centered column.
  useEffect(() => {
    if (!isSidePanelView) return;
    for (const element of [document.documentElement, document.body]) {
      element.style.width = '100%';
      element.style.minWidth = '0';
      element.style.maxWidth = 'none';
    }
    const rootElement = document.getElementById('root');
    if (rootElement) {
      rootElement.style.maxWidth = '480px';
      rootElement.style.margin = '0 auto';
    }
  }, [isSidePanelView]);

  // An already-open side panel receives this message when the popup requests a target.
  useEffect(() => {
    if (!isSidePanelView) return;
    const onMessage = typeof chrome !== 'undefined' ? chrome.runtime?.onMessage : undefined;
    if (!onMessage?.addListener) return;
    const handleMessage = (message: unknown) => {
      if (!message || typeof message !== 'object') return;
      const candidate = message as { type?: unknown; target?: unknown };
      if (candidate.type !== OPEN_CUSTOM_API_SIDEPANEL_MESSAGE) return;
      if (typeof candidate.target !== 'string' || !candidate.target.trim()) return;
      explicitNavRef.current = true;
      setInitialNav({ pane: 'advanced', panel: 'api', draftTarget: candidate.target });
      setNavKey((key) => key + 1);
      setActiveTab('settings');
    };
    onMessage.addListener(handleMessage);
    return () => onMessage.removeListener(handleMessage);
  }, [isSidePanelView]);

  useEffect(() => {
    if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
        if (tab?.windowId !== undefined) windowIdRef.current = tab.windowId;
        if (tab?.id !== undefined) setActiveTabId(tab.id);
        if (tab?.title) setActiveTabTitle(tab.title);
        if (tab?.url) {
          setActiveTabUrl(tab.url);
          try {
            const url = new URL(tab.url);
            if (url.protocol === 'http:' || url.protocol === 'https:') {
              setCurrentDomain(url.hostname.toLowerCase());
            }
          } catch {}
        }
      });
    }
  }, []);

  const isCurrentDomainDisabled = currentDomain
    ? isDomainDisabled(currentDomain, state.disabledDomains)
    : false;
  const canOpenSidePanel = typeof chrome !== 'undefined' && typeof chrome.sidePanel?.open === 'function';

  /**
   * Switches the active popup view and drops any deep-linked Settings navigation.
   *
   * @param tab - Top-level view to show.
   * @returns Nothing.
   */
  const selectTab = (tab: PopupTab) => {
    setInitialNav(null);
    setActiveTab(tab);
  };

  /**
   * Moves between header tabs with ArrowLeft/ArrowRight/Home/End.
   *
   * @param event - Keyboard event from the header tablist.
   * @returns Nothing.
   */
  const handleTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = POPUP_TABS.findIndex((tab) => tab.id === activeTab);
    const next =
      event.key === 'Home'
        ? POPUP_TABS[0]
        : event.key === 'End'
          ? POPUP_TABS[POPUP_TABS.length - 1]
          : POPUP_TABS[
              (index + (event.key === 'ArrowRight' ? 1 : -1) + POPUP_TABS.length) %
                POPUP_TABS.length
            ];
    selectTab(next.id);
    document.getElementById(`popup-tab-${next.id}`)?.focus();
  };

  const handleToggleCurrentDomain = () => {
    if (!currentDomain) return;
    const currentDisabled = state.disabledDomains || [];
    let next: string[];
    if (isCurrentDomainDisabled) {
      next = currentDisabled.filter((d) => !isDomainDisabled(currentDomain, [d]));
    } else {
      next = [...currentDisabled, currentDomain];
    }
    updateState({ disabledDomains: next });
  };

  useEffect(() => {
    let isMounted = true;

    chrome.runtime.sendMessage({ type: 'GET_POPUP_STATE' }, (popupState) => {
      if (!isMounted) return;
      let nextState: PopupState = DEFAULT_POPUP_STATE;
      if (chrome.runtime.lastError) {
        console.warn('[Popup] Failed to load normalized popup state:', chrome.runtime.lastError.message);
      } else if (popupState && typeof popupState === 'object') {
        nextState = completePopupState(popupState as Partial<PopupState>);
      }
      applyUiLanguageSetting(nextState.uiLanguage);
      applyState(nextState);

      if (explicitNavRef.current) {
        setIsLoaded(true);
      } else {
        const targetIsValid = explicitTarget !== null && (
          explicitTarget === NEW_CUSTOM_API_DRAFT_TARGET ||
          nextState.customApis.some(api => api.id === explicitTarget)
        );
        if (targetIsValid) {
          setInitialNav({ pane: 'advanced', panel: 'api', draftTarget: explicitTarget });
          setActiveTab('settings');
          setIsLoaded(true);
        } else {
          // Reopen the form the user was editing before the popup lost focus.
          void readCustomApiDrafts().then((drafts) => {
            if (!isMounted) return;
            const latest = findLatestCustomApiDraft(drafts, nextState.customApis);
            if (latest) {
              setInitialNav({ pane: 'advanced', panel: 'api', draftTarget: latest.target });
              setActiveTab('settings');
            } else if (explicitTarget !== null) {
              setInitialNav(null);
              setActiveTab('home');
            }
            setIsLoaded(true);
          });
        }
      }

      // WORKAROUND: Probe through offscreen only when hardware WebGPU capability is not
      // yet verified in cache. Popup reads cached success from chrome.storage.local (0ms)
      // to eliminate loading flash, avoiding zombie offscreen RPC stalls. Transient
      // offscreen failures or timeouts only set RAM state (never persist false). See devlog 015.
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        chrome.storage.local.get(STORAGE_KEYS.WEBGPU_SUPPORTED, (data) => {
          if (!isMounted) return;
          if (data?.[STORAGE_KEYS.WEBGPU_SUPPORTED] === true) {
            applyState(prev => ({ ...prev, webgpuSupported: true }));
            return;
          }

          let timedOut = false;
          const timer = setTimeout(() => {
            timedOut = true;
            if (isMounted) {
              console.warn('[Popup] WebGPU capability probe timed out after 3000ms. Defaulting to false in RAM.');
              applyState(prev => ({ ...prev, webgpuSupported: false }));
            }
          }, 3000);

          chrome.runtime.sendMessage(
            { type: 'CHECK_WEBGPU_SUPPORT', target: 'background', source: 'popup', request: true },
            (response) => {
              if (timedOut || !isMounted) return;
              clearTimeout(timer);
              if (chrome.runtime.lastError || response?.status !== 'success') {
                console.warn('[Popup] WebGPU support check failed:', chrome.runtime.lastError?.message || response?.error);
                applyState(prev => ({ ...prev, webgpuSupported: false }));
                return;
              }
              applyState(prev => ({ ...prev, webgpuSupported: response.supported === true }));
            }
          );
        });
      }
    });

    // Listen to changes in chrome.storage.local to reactively reflect quota/state updates
    const handleStorageChange = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string
    ) => {
      if (areaName !== 'local') return;
      const newValue = changes[STORAGE_KEYS.POPUP_STATE]?.newValue;
      if (!newValue) return;
      // Ignore echoes of this popup's own writes: an older echo arriving after a
      // newer local update would otherwise rewind sliders and previews mid-drag.
      if (selfWrites.consumeSelfWrite(newValue)) return;
      const nextState = completePopupState(newValue as Partial<PopupState>);
      externalStateRef.current = nextState;
      externalRevisionRef.current += 1;
      applyUiLanguageSetting(nextState.uiLanguage);
      applyState(nextState);
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(handleStorageChange);
    }

    return () => {
      isMounted = false;
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.removeListener(handleStorageChange);
      }
    };
  }, [customApiLink, explicitTarget, applyState, selfWrites]);

  // Follow the stored UI language setting; `auto` resolves from Chrome's UI language.
  useEffect(() => {
    const resolved = applyUiLanguageSetting(state.uiLanguage);
    document.documentElement.lang = resolved;
  }, [state.uiLanguage]);

  // Apply dark mode to HTML and body tags
  useEffect(() => {
    if (state.isDark) {
      document.documentElement.classList.add('dark');
      document.body.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
      document.body.classList.remove('dark');
    }
  }, [state.isDark]);

  /**
   * Applies an optimistic popup update and serializes complete storage writes.
   *
   * @param updates - Popup fields to update, including partial nested WebGPU overrides.
   * @returns Nothing.
   */
  const updateState = (updates: Partial<PopupState>): Promise<void> => {
    const prev = stateRef.current;
    const newState = applyPopupUpdates(prev, updates);
    applyState(newState);
    if (pendingWriteCountRef.current === 0) {
      batchStartRevisionRef.current = externalRevisionRef.current;
      lastPersistedStateRef.current = null;
    }
    pendingWriteCountRef.current += 1;
    pendingDeltasRef.current.push(updates);
    let resolveWrite!: () => void;
    const writeDone = new Promise<void>((resolve) => {
      resolveWrite = resolve;
    });
    // WORKAROUND: Serial writes prevent two rapid toggle updates from persisting
    // independent snapshots and restoring stale GPU flags behind the live React UI.
    // Each queued write re-reads storage and reapplies every queued local delta so an
    // external POPUP_STATE write made while a write is queued is preserved instead of
    // being overwritten by a stale full snapshot. Never persist webgpuSupported as false
    // to chrome.storage.local to avoid permanent WASM fallback.
    storageWriteQueue.current = storageWriteQueue.current
      .catch(() => undefined)
      .then(async () => {
        const deltas = pendingDeltasRef.current.slice();
        let base: PopupState;
        try {
          const data = await chrome.storage.local.get(STORAGE_KEYS.POPUP_STATE);
          const stored = data?.[STORAGE_KEYS.POPUP_STATE];
          base = stored && typeof stored === 'object'
            ? completePopupState(stored as Partial<PopupState>)
            : newState;
        } catch {
          base = newState;
        }
        let revision = externalRevisionRef.current;
        if (revision !== batchStartRevisionRef.current && externalStateRef.current) {
          base = externalStateRef.current;
        }
        const buildPersisted = (baseState: PopupState): PopupState =>
          toPersistedPopupState(
            deltas.reduce<PopupState>((state, delta) => applyPopupUpdates(state, delta), baseState),
          );
        let stateToPersist = buildPersisted(base);
        selfWrites.record(stateToPersist);
        try {
          await chrome.storage.local.set({ [STORAGE_KEYS.POPUP_STATE]: stateToPersist });
        } catch (error) {
          selfWrites.forget(stateToPersist);
          throw error;
        }
        let correctiveWrites = 0;
        while (externalRevisionRef.current !== revision && externalStateRef.current && correctiveWrites < 5) {
          correctiveWrites += 1;
          revision = externalRevisionRef.current;
          stateToPersist = buildPersisted(externalStateRef.current);
          selfWrites.record(stateToPersist);
          try {
            await chrome.storage.local.set({ [STORAGE_KEYS.POPUP_STATE]: stateToPersist });
          } catch (error) {
            selfWrites.forget(stateToPersist);
            throw error;
          }
        }
        lastPersistedStateRef.current = stateToPersist;
        lastPersistedRevisionRef.current = revision;
      })
      .catch((error) => {
        lastPersistedStateRef.current = null;
        console.error('[Popup] Failed to persist popup state:', error);
      })
      .finally(() => {
        pendingWriteCountRef.current -= 1;
        if (pendingWriteCountRef.current === 0) {
          pendingDeltasRef.current = [];
          const persisted = lastPersistedStateRef.current;
          if (
            persisted
            && externalRevisionRef.current !== batchStartRevisionRef.current
            && externalRevisionRef.current === lastPersistedRevisionRef.current
          ) {
            applyUiLanguageSetting(persisted.uiLanguage);
            applyState((current) => ({
              ...persisted,
              webgpuSupported: persisted.webgpuSupported === true ? true : current.webgpuSupported,
            }));
          }
          lastPersistedStateRef.current = null;
        }
        resolveWrite();
      });
    return writeDone;
  };

  /**
   * Opens the popup UI in the browser side panel so it stays open while the user browses.
   *
   * @returns Nothing; configures the side panel path, opens the panel, and closes the popup.
   */
  const handleOpenInSidebar = () => {
    const sidePanel = typeof chrome !== 'undefined' ? chrome.sidePanel : undefined;
    if (!sidePanel || typeof sidePanel.open !== 'function') return;
    if (typeof sidePanel.setOptions === 'function') {
      try {
        const result = sidePanel.setOptions({ path: SIDE_PANEL_DOCUMENT, enabled: true });
        if (result && typeof result.catch === 'function') {
          void result.catch((error) => {
            console.error('[Popup] Failed to configure side panel:', error);
          });
        }
      } catch (error) {
        console.error('[Popup] Failed to configure side panel:', error);
      }
    }
    const openPanel = (windowId: number) => {
      try {
        const result = sidePanel.open({ windowId });
        if (result && typeof result.then === 'function') {
          void result.then(
            () => window.close(),
            (error) => {
              console.error('[Popup] Failed to open side panel:', error);
            }
          );
          return;
        }
      } catch (error) {
        console.error('[Popup] Failed to open side panel:', error);
        return;
      }
      window.close();
    };
    const windowId = windowIdRef.current;
    if (windowId !== undefined) {
      openPanel(windowId);
    } else if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
        if (tab?.windowId !== undefined) openPanel(tab.windowId);
      });
    }
  };

  if (!isLoaded) return null;

  return (
    <div className="w-full min-h-full flex flex-col bg-[var(--color-paper)] text-[var(--color-ink)] font-body relative">
      
      {/* Header */}
      <div className="flex flex-wrap justify-between items-center gap-y-1 mb-2.5 p-3.5 pb-0">
        <h1 className="text-xl font-bold font-display tracking-tight text-[var(--color-editorial)] flex items-center gap-2">
          Kites
          {!state.isExtensionEnabled ? (
            <span className="text-xs font-normal text-[var(--color-muted)] px-2 py-0.5 border border-[var(--color-dust)] rounded-full">{t('popup.header.offBadge')}</span>
          ) : isCurrentDomainDisabled ? (
            <span className="text-xs font-normal text-[var(--color-warn)] px-2 py-0.5 border border-[var(--color-warn)]/40 rounded-full">{t('popup.header.pausedBadge')}</span>
          ) : null}
        </h1>
        <div className="flex gap-1.5 items-center ml-auto">
          <button 
            onClick={() => updateState({ isExtensionEnabled: !state.isExtensionEnabled })}
            className={`p-1.5 rounded transition-colors hover:bg-[var(--color-vellum)] cursor-pointer`}
            title={state.isExtensionEnabled ? t('popup.header.disableKites') : t('popup.header.enableKites')}
          >
            <Power size={18} className={state.isExtensionEnabled ? "text-[var(--color-editorial)]" : "text-[var(--color-muted)]"} />
          </button>
          <button 
            onClick={() => updateState({ isDark: !state.isDark })}
            className="p-1.5 rounded transition-colors hover:bg-[var(--color-vellum)] cursor-pointer text-[var(--color-ink)]"
            title={state.isDark ? t('popup.header.switchToLight') : t('popup.header.switchToDark')}
          >
            {state.isDark ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <div className="w-px h-5 bg-[var(--color-dust)] opacity-30 mx-0.5" />
          <div
            role="tablist"
            aria-label={t('popup.header.sectionsLabel')}
            className="kites-tab-strip"
            onKeyDown={handleTabListKeyDown}
          >
            {POPUP_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`popup-tab-${tab.id}`}
                  aria-selected={isActive}
                  aria-controls="popup-panel"
                  tabIndex={isActive ? 0 : -1}
                  onClick={() => selectTab(tab.id)}
                  className="kites-tab kites-tab--icon"
                  title={t(tab.titleKey)}
                >
                  <Icon size={18} />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 1-Click Domain Status Pill */}
      {currentDomain && state.isExtensionEnabled && (
        <div className="mx-3.5 mb-2.5 px-2.5 py-1.5 rounded bg-[var(--color-vellum)] border border-[var(--color-dust)] border-opacity-30 flex items-center justify-between text-xs">
          <div className="flex items-center gap-1.5 min-w-0">
            <Globe size={13} className={isCurrentDomainDisabled ? 'text-[var(--color-warn)] shrink-0' : 'text-[var(--color-muted)] shrink-0'} />
            <span className="font-mono text-[11px] truncate text-[var(--color-ink)]" title={currentDomain}>
              {currentDomain}
            </span>
          </div>
          <button
            onClick={handleToggleCurrentDomain}
            className={`px-2 py-0.5 rounded text-[10px] font-semibold border transition-colors cursor-pointer shrink-0 ${
              isCurrentDomainDisabled
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-500 hover:bg-amber-500/20'
                : 'bg-[var(--color-paper)] border-[var(--color-dust)] border-opacity-40 text-[var(--color-muted)] hover:text-red-500 hover:border-red-400'
            }`}
            title={isCurrentDomainDisabled ? t('popup.domain.reEnable', { domain: currentDomain }) : t('popup.domain.disable', { domain: currentDomain })}
          >
            {isCurrentDomainDisabled ? t('popup.domain.disabledEnable') : t('popup.domain.disableOnSite')}
          </button>
        </div>
      )}

      {/* Main Content Area (Dims when disabled). The Studio footer stays outside
          this wrapper: the editor is independent of the per-site content script,
          so disabling Kites must not lock the user out of it. */}
      <div className={`flex-1 flex flex-col transition-opacity duration-300 ${(!state.isExtensionEnabled || isCurrentDomainDisabled) ? 'opacity-40 pointer-events-none grayscale' : ''}`}>
        <div
          id="popup-panel"
          role="tabpanel"
          aria-labelledby={`popup-tab-${activeTab}`}
          className="flex-1 flex flex-col px-3.5 pb-3.5"
        >
          {activeTab === 'home' ? (
            <div className="flex flex-col gap-3">
              <EngineDropdown state={state} updateState={updateState} />

              <div className="flex flex-col gap-2 pt-2">
                <button
                  onClick={async () => {
                    try {
                      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
                      if (tab?.id) {
                        await chrome.tabs.sendMessage(tab.id, { type: 'START_AREA_SELECTION' });
                        window.close();
                      }
                    } catch (err) {
                      console.warn('[Popup] Failed to start area selection on active tab:', err);
                    }
                  }}
                  className="w-full py-2 bg-[var(--color-vellum)] text-[var(--color-ink)] border border-[var(--color-dust)] border-opacity-30 font-semibold rounded hover:border-[var(--color-editorial)] hover:text-[var(--color-editorial)] transition-colors flex items-center justify-center gap-2 cursor-pointer text-sm"
                  title={t('popup.home.cropTitle')}
                >
                  <Crop size={16} />
                  {t('popup.home.cropLabel')}
                </button>
              </div>
            </div>
          ) : activeTab === 'batch' ? (
            <BatchScanPanel />
          ) : (
            <PopupStateContext.Provider value={state}>
              <SettingsView
                key={navKey}
                state={state}
                updateState={updateState}
                initialPane={initialNav?.pane}
                initialPanel={initialNav?.panel}
                initialDraftTarget={initialNav?.draftTarget}
                activeTabId={activeTabId}
                activeTabTitle={activeTabTitle}
                activeTabUrl={activeTabUrl}
              />
            </PopupStateContext.Provider>
          )}
        </div>
      </div>

      {/* Footer actions: Open Edit Studio and Open in sidebar stay available across all panels */}
      <div className="px-3.5 pb-3.5 flex items-stretch gap-2">
        <button
          onClick={() => {
            chrome.tabs.create({ url: chrome.runtime.getURL('index.html') });
          }}
          className="flex-1 py-2.5 bg-[var(--color-ink)] text-[var(--color-paper)] font-bold rounded hover:bg-[var(--color-accent-fill)] transition-colors flex items-center justify-center gap-2 cursor-pointer"
          title={t('popup.home.openStudioTitle')}
        >
          {t('popup.home.openStudio')} <span className="opacity-70">↗</span>
        </button>
        {!isSidePanelView && canOpenSidePanel && (
          <button
            type="button"
            onClick={handleOpenInSidebar}
            className="px-3 bg-[var(--color-vellum)] text-[var(--color-ink)] border border-[var(--color-dust)] border-opacity-30 rounded hover:border-[var(--color-editorial)] hover:text-[var(--color-editorial)] transition-colors flex items-center justify-center cursor-pointer shrink-0"
            title={t('popup.home.openInSidebarTitle')}
            aria-label={t('popup.home.openInSidebar')}
          >
            <PanelRight size={18} />
          </button>
        )}
      </div>
    </div>
  );
}

const container = document.getElementById('root');
if (container) {
  let root = (container as any)._reactRoot;
  if (!root) {
    root = createRoot(container);
    (container as any)._reactRoot = root;
  }

  root.render(
    <StrictMode>
      <PopupApp />
    </StrictMode>
  );
}
