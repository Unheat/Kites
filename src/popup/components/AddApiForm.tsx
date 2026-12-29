import { useEffect, useMemo, useRef, useState } from 'react';
import type { CustomApiConfig } from '../../shared/types';
import {
  CUSTOM_API_MAX_CONTEXT_WINDOW,
  CUSTOM_API_MAX_INPUT_TOKENS,
  CUSTOM_API_MAX_OUTPUT_TOKENS,
  CUSTOM_API_MIN_CONTEXT_WINDOW,
  CUSTOM_API_MIN_INPUT_TOKENS,
  CUSTOM_API_MIN_OUTPUT_TOKENS,
  STRUCTURED_OUTPUT_MODES,
  clampCustomApiContextWindow,
  detectStructuredOutputMode,
  resolveCustomApiTokenBudgets,
  supportsStructuredOutputSelection,
  validateCompatibleBaseUrl,
  type StructuredOutputModeId,
} from '../../shared/customApi';
import {
  OPEN_CUSTOM_API_SIDEPANEL_MESSAGE,
  buildCustomApiSidePanelPath,
  customApiDraftTarget,
  isSidePanelPath,
} from '../services/customApiDraft';
import { useCustomApiDraft } from '../services/useCustomApiDraft';
import {
  STORY_CONTEXT_MAX_TOKEN_BUDGET,
  STORY_CONTEXT_MIN_TOKEN_BUDGET,
} from '../../shared/storyContext';
import { useI18n } from '../../shared/i18n';

/**
 * Matches upstream rejections caused by the structured-output request fields themselves, so the
 * inline error can name the exact control the user has to change.
 */
const STRUCTURED_OUTPUT_REJECTION_PATTERN = /response_format|json_schema|json_object|structured output/i;

/**
 * Points the browser side panel at the Custom API form for one draft target.
 *
 * @param target - `new` or an existing API id.
 * @returns Nothing; logs configuration failures.
 */
function configureSidePanelPath(target: string): void {
  const sidePanel = typeof chrome !== 'undefined' ? chrome.sidePanel : undefined;
  if (!sidePanel?.setOptions) return;
  try {
    const result = sidePanel.setOptions({
      path: buildCustomApiSidePanelPath(target),
      enabled: true,
    });
    if (result && typeof result.catch === 'function') {
      void result.catch((error) => {
        console.error('[AddApiForm] Failed to configure side panel:', error);
      });
    }
  } catch (error) {
    console.error('[AddApiForm] Failed to configure side panel:', error);
  }
}

interface AddApiFormProps {
  /** Existing configuration to edit; omitted when creating a new API. */
  initialApi?: CustomApiConfig;
  /** Whether the global Story context feature toggle is on; hides per-API story controls when off. */
  storyContextFeatureEnabled?: boolean;
  onSave: (api: CustomApiConfig) => void | Promise<void>;
  onCancel: () => void | Promise<void>;
}

export default function AddApiForm({
  initialApi,
  storyContextFeatureEnabled = false,
  onSave,
  onCancel,
}: AddApiFormProps) {
  const { t } = useI18n();
  const draftTarget = customApiDraftTarget(initialApi);
  const [isSidePanelView] = useState(() => isSidePanelPath(window.location.pathname));
  const canOpenSidePanel = typeof chrome !== 'undefined' && typeof chrome.sidePanel?.open === 'function';
  const windowIdRef = useRef<number | undefined>(undefined);
  const [provider, setProvider] = useState<CustomApiConfig['provider']>(initialApi?.provider ?? 'openai');
  const [newModelName, setNewModelName] = useState(initialApi?.modelName ?? '');
  // The stored key is never placed in a DOM value; blank means "keep the saved key".
  const [newApiKey, setNewApiKey] = useState('');
  const [newBaseUrl, setNewBaseUrl] = useState(initialApi?.baseUrl ?? '');
  const [customPrompt, setCustomPrompt] = useState(initialApi?.customPrompt ?? '');
  const [storyContextEnabled, setStoryContextEnabled] = useState(initialApi?.storyContextEnabled === true);
  const [contextWindow, setContextWindow] = useState(
    initialApi?.contextWindow !== undefined ? String(initialApi.contextWindow) : '',
  );
  const [storyContextTokenBudget, setStoryContextTokenBudget] = useState(
    initialApi?.storyContextTokenBudget !== undefined ? String(initialApi.storyContextTokenBudget) : '',
  );
  const [maxInputTokens, setMaxInputTokens] = useState(
    initialApi?.maxInputTokens !== undefined ? String(initialApi.maxInputTokens) : '',
  );
  const [maxOutputTokens, setMaxOutputTokens] = useState(
    initialApi?.maxOutputTokens !== undefined ? String(initialApi.maxOutputTokens) : '',
  );
  const [showAdvanced, setShowAdvanced] = useState(Boolean(
    initialApi?.customPrompt
      || (storyContextFeatureEnabled && initialApi?.storyContextEnabled)
      || initialApi?.contextWindow !== undefined
      || (storyContextFeatureEnabled && initialApi?.storyContextTokenBudget !== undefined)
      || initialApi?.maxInputTokens !== undefined
      || initialApi?.maxOutputTokens !== undefined,
  ));
  const [validationError, setValidationError] = useState('');
  const [isValidating, setIsValidating] = useState(false);
  // null means "follow detection"; any id means the user pinned that tier for this form session.
  const [outputModeOverride, setOutputModeOverride] = useState<StructuredOutputModeId | null>(initialApi?.outputMode ?? null);

  const draftState = useCustomApiDraft(
    draftTarget,
    {
      provider,
      modelName: newModelName,
      apiKey: newApiKey,
      baseUrl: newBaseUrl,
      customPrompt,
      showAdvanced,
      outputModeOverride,
      storyContextEnabled,
      contextWindow,
      storyContextTokenBudget,
      maxInputTokens,
      maxOutputTokens,
    },
    (restored) => {
      setProvider(restored.provider);
      setNewModelName(restored.modelName);
      setNewApiKey(restored.apiKey);
      setNewBaseUrl(restored.baseUrl);
      setCustomPrompt(restored.customPrompt);
      setShowAdvanced(restored.showAdvanced);
      setOutputModeOverride(restored.outputModeOverride);
      setStoryContextEnabled(restored.storyContextEnabled);
      setContextWindow(restored.contextWindow);
      setStoryContextTokenBudget(restored.storyContextTokenBudget);
      setMaxInputTokens(restored.maxInputTokens);
      setMaxOutputTokens(restored.maxOutputTokens);
    }
  );
  const markDirty = draftState.markDirty;

  // Preconfigure the side panel path before the click so `sidePanel.open()` can run
  // synchronously inside the user gesture and the panel lands on this exact target.
  useEffect(() => {
    if (isSidePanelView) return;
    configureSidePanelPath(draftTarget);
  }, [draftTarget, isSidePanelView]);

  // Capture the browser window id while the form is idle so both opening and closing the
  // side panel can use it without awaiting an API call inside the click handler.
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.tabs?.query) return;
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      if (tab?.windowId !== undefined) windowIdRef.current = tab.windowId;
    });
  }, []);

  const showOutputModeControl = supportsStructuredOutputSelection(provider);
  const detectedOutputMode = useMemo(
    () => detectStructuredOutputMode(provider, newBaseUrl),
    [provider, newBaseUrl]
  );
  const effectiveOutputMode = outputModeOverride ?? detectedOutputMode;
  const effectiveOutputModeEntry = STRUCTURED_OUTPUT_MODES.find((mode) => mode.id === effectiveOutputMode)
    ?? STRUCTURED_OUTPUT_MODES[0];
  const effectiveContextWindow = storyContextFeatureEnabled
    ? clampCustomApiContextWindow(contextWindow.trim() ? Number(contextWindow.trim()) : undefined)
    : clampCustomApiContextWindow(initialApi?.contextWindow);
  const parsedMaxInputPreview = maxInputTokens.trim() ? Number(maxInputTokens.trim()) : undefined;
  const parsedMaxOutputPreview = maxOutputTokens.trim() ? Number(maxOutputTokens.trim()) : undefined;
  const maxInputPlaceholder = resolveCustomApiTokenBudgets({
    contextWindow: effectiveContextWindow,
    maxOutputTokens: parsedMaxOutputPreview,
  }).maxInputTokens;
  const maxOutputPlaceholder = resolveCustomApiTokenBudgets({
    contextWindow: effectiveContextWindow,
    maxInputTokens: parsedMaxInputPreview,
  }).maxOutputTokens;

  /**
   * Validates the provider fields, tests the connection via offscreen, and saves on success.
   *
   * @returns Nothing; displays an inline error when verification fails.
   */
  const handleSave = async () => {
    const effectiveApiKey = newApiKey.trim() || initialApi?.apiKey;
    if (!newModelName.trim() || !effectiveApiKey) {
      setValidationError(
        initialApi ? t('settings.api.form.modelRequired') : t('settings.api.form.modelAndKeyRequired')
      );
      return;
    }

    const compatibleBaseUrl = provider === 'openai-compatible'
      ? validateCompatibleBaseUrl(newBaseUrl)
      : undefined;
    if (compatibleBaseUrl?.error) {
      setValidationError(
        compatibleBaseUrl.errorCode === 'invalid-url'
          ? t('settings.api.form.baseUrlInvalid')
          : compatibleBaseUrl.errorCode === 'insecure-url'
            ? t('settings.api.form.baseUrlInsecure')
            : compatibleBaseUrl.error
      );
      return;
    }

    const trimmedCustomPrompt = customPrompt.trim().slice(0, 4000);
    const parsedContextWindow = storyContextFeatureEnabled && contextWindow.trim()
      ? Number(contextWindow.trim())
      : undefined;
    if (
      parsedContextWindow !== undefined
      && (!Number.isFinite(parsedContextWindow)
        || parsedContextWindow < CUSTOM_API_MIN_CONTEXT_WINDOW
        || parsedContextWindow > CUSTOM_API_MAX_CONTEXT_WINDOW)
    ) {
      setValidationError(
        t('settings.api.form.contextWindowRange', {
          min: CUSTOM_API_MIN_CONTEXT_WINDOW,
          max: CUSTOM_API_MAX_CONTEXT_WINDOW,
        }),
      );
      return;
    }
    const parsedStoryBudget = storyContextFeatureEnabled && storyContextTokenBudget.trim()
      ? Number(storyContextTokenBudget.trim())
      : undefined;
    if (
      parsedStoryBudget !== undefined
      && (!Number.isFinite(parsedStoryBudget)
        || parsedStoryBudget < STORY_CONTEXT_MIN_TOKEN_BUDGET
        || parsedStoryBudget > STORY_CONTEXT_MAX_TOKEN_BUDGET)
    ) {
      setValidationError(
        t('settings.api.form.storyBudgetRange', {
          min: STORY_CONTEXT_MIN_TOKEN_BUDGET,
          max: STORY_CONTEXT_MAX_TOKEN_BUDGET,
        }),
      );
      return;
    }
    const parsedMaxInputTokens = maxInputTokens.trim() ? Number(maxInputTokens.trim()) : undefined;
    if (
      parsedMaxInputTokens !== undefined
      && (!Number.isFinite(parsedMaxInputTokens)
        || parsedMaxInputTokens < CUSTOM_API_MIN_INPUT_TOKENS
        || parsedMaxInputTokens > CUSTOM_API_MAX_INPUT_TOKENS)
    ) {
      setValidationError(
        t('settings.api.form.maxInputTokensRange', {
          min: CUSTOM_API_MIN_INPUT_TOKENS,
          max: CUSTOM_API_MAX_INPUT_TOKENS,
        }),
      );
      return;
    }
    const parsedMaxOutputTokens = maxOutputTokens.trim() ? Number(maxOutputTokens.trim()) : undefined;
    if (
      parsedMaxOutputTokens !== undefined
      && (!Number.isFinite(parsedMaxOutputTokens)
        || parsedMaxOutputTokens < CUSTOM_API_MIN_OUTPUT_TOKENS
        || parsedMaxOutputTokens > CUSTOM_API_MAX_OUTPUT_TOKENS)
    ) {
      setValidationError(
        t('settings.api.form.maxOutputTokensRange', {
          min: CUSTOM_API_MIN_OUTPUT_TOKENS,
          max: CUSTOM_API_MAX_OUTPUT_TOKENS,
        }),
      );
      return;
    }
    const storyContextFields: Partial<CustomApiConfig> = storyContextFeatureEnabled
      ? {
          ...(storyContextEnabled ? { storyContextEnabled: true } : {}),
          ...(parsedContextWindow !== undefined ? { contextWindow: Math.round(parsedContextWindow) } : {}),
          ...(parsedStoryBudget !== undefined ? { storyContextTokenBudget: Math.round(parsedStoryBudget) } : {}),
        }
      : {
          ...(initialApi?.storyContextEnabled === true ? { storyContextEnabled: true } : {}),
          ...(initialApi?.contextWindow !== undefined ? { contextWindow: initialApi.contextWindow } : {}),
          ...(initialApi?.storyContextTokenBudget !== undefined
            ? { storyContextTokenBudget: initialApi.storyContextTokenBudget }
            : {}),
        };
    const newApi: CustomApiConfig = {
      id: initialApi?.id ?? `api_${crypto.randomUUID()}`,
      provider,
      modelName: newModelName.trim(),
      apiKey: effectiveApiKey,
      ...(compatibleBaseUrl?.normalized ? { baseUrl: compatibleBaseUrl.normalized } : {}),
      ...(trimmedCustomPrompt ? { customPrompt: trimmedCustomPrompt } : {}),
      ...(showOutputModeControl ? { outputMode: effectiveOutputMode } : {}),
      ...storyContextFields,
      ...(parsedMaxInputTokens !== undefined ? { maxInputTokens: Math.round(parsedMaxInputTokens) } : {}),
      ...(parsedMaxOutputTokens !== undefined ? { maxOutputTokens: Math.round(parsedMaxOutputTokens) } : {}),
    };

    setIsValidating(true);
    setValidationError('');

    try {
      const response = await new Promise<{ status: string; error?: string }>((resolve) => {
        chrome.runtime.sendMessage({
          type: 'VALIDATE_CUSTOM_API',
          target: 'background',
          source: 'popup',
          request: true,
          payload: { config: newApi }
        }, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ status: 'error', error: chrome.runtime.lastError.message });
          } else {
            resolve(res || { status: 'error', error: t('settings.api.form.noValidatorResponse') });
          }
        });
      });

      if (response.status === 'success') {
        await draftState.clear();
        await onSave(newApi);
        closeSidePanel();
      } else {
        const message = response.error || t('settings.api.form.connectFailed');
        setValidationError(
          STRUCTURED_OUTPUT_REJECTION_PATTERN.test(message)
            ? `${message} ${t('settings.api.form.structuredOutputHint')}`
            : message
        );
      }
    } catch (err: any) {
      setValidationError(err?.message || t('settings.api.form.validateError'));
    } finally {
      setIsValidating(false);
    }
  };

  /**
   * Closes the browser side panel after the form finishes saving or cancelling.
   *
   * @returns Nothing; uses `chrome.sidePanel.close` when available and falls back to
   * `window.close()`, leaving the API list visible when neither closes the panel.
   */
  const closeSidePanel = () => {
    if (!isSidePanelView) return;
    const sidePanel = typeof chrome !== 'undefined' ? chrome.sidePanel : undefined;
    const windowId = windowIdRef.current;
    if (sidePanel && typeof sidePanel.close === 'function' && windowId !== undefined) {
      try {
        const result = sidePanel.close({ windowId });
        if (result && typeof result.catch === 'function') {
          void result.catch((error) => {
            console.warn('[AddApiForm] Failed to close side panel:', error);
            window.close();
          });
        }
        return;
      } catch (error) {
        console.warn('[AddApiForm] Failed to close side panel:', error);
      }
    }
    window.close();
  };

  /**
   * Discards the in-progress draft and closes the form.
   *
   * @returns Nothing; clears the stored draft before invoking the cancel callback.
   */
  const handleCancel = async () => {
    await draftState.clear();
    await onCancel();
    closeSidePanel();
  };

  /**
   * Flushes the draft and opens the same form in the browser side panel, where focus loss
   * does not close the page while the user copies values from other windows.
   *
   * @returns Nothing; opens the side panel and notifies an already-open panel of the target.
   */
  const handleOpenInSidebar = () => {
    const sidePanel = typeof chrome !== 'undefined' ? chrome.sidePanel : undefined;
    if (!sidePanel || typeof sidePanel.open !== 'function') return;
    // Another mounted form may have pointed the panel at a different target since mount.
    configureSidePanelPath(draftTarget);
    const openPanel = (windowId: number) => {
      try {
        const result = sidePanel.open({ windowId });
        if (result && typeof result.catch === 'function') {
          void result.catch((error) => {
            console.error('[AddApiForm] Failed to open side panel:', error);
          });
        }
      } catch (error) {
        console.error('[AddApiForm] Failed to open side panel:', error);
      }
    };
    const windowId = windowIdRef.current;
    if (windowId !== undefined) {
      openPanel(windowId);
    } else if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
      chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
        if (tab?.windowId !== undefined) openPanel(tab.windowId);
      });
    }
    void (async () => {
      await draftState.flush();
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime.sendMessage(
          { type: OPEN_CUSTOM_API_SIDEPANEL_MESSAGE, target: draftTarget },
          () => void chrome.runtime.lastError
        );
      }
    })();
  };

  return (
    <div className="p-3 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded flex flex-col gap-3 mt-2 text-left">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-[var(--color-muted)]">
          {draftState.restored ? t('settings.api.form.restored') : t('settings.api.form.autosave')}
        </span>
        {!isSidePanelView && canOpenSidePanel && (
          <button
            type="button"
            onClick={handleOpenInSidebar}
            disabled={isValidating}
            title={t('settings.api.form.openInSidebarTitle')}
            className="text-[11px] text-[var(--color-editorial)] hover:underline shrink-0 cursor-pointer disabled:opacity-50"
          >
            {t('settings.api.form.openInSidebar')}
          </button>
        )}
      </div>
      <div>
        <label className="text-xs font-semibold text-[var(--color-muted)] uppercase mb-1 block">{t('settings.api.form.provider')}</label>
        <select 
          value={provider}
          onChange={(e) => {
            markDirty();
            setProvider(e.target.value as CustomApiConfig['provider']);
            setValidationError('');
          }}
          disabled={isValidating}
          className="w-full p-2 text-sm bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-ink)] transition-colors cursor-pointer"
        >
          <option value="openai">{t('settings.api.form.providerOpenai')}</option>
          <option value="openai-compatible">{t('settings.api.form.providerOpenaiCompatible')}</option>
          <option value="gemini">{t('settings.api.form.providerGemini')}</option>
          <option value="claude">{t('settings.api.form.providerClaude')}</option>
        </select>
      </div>

      <div>
        <label className="text-xs font-semibold text-[var(--color-muted)] uppercase mb-1 block">{t('settings.api.form.modelName')}</label>
        <input 
          autoFocus
          type="text" 
          placeholder={t('settings.api.form.modelPlaceholder')} 
          value={newModelName}
          onChange={(e) => {
            markDirty();
            setNewModelName(e.target.value);
          }}
          disabled={isValidating}
          className="w-full p-2 text-sm bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-ink)] transition-colors placeholder:text-[var(--color-muted)]"
        />
      </div>

      {provider === 'openai-compatible' && (
        <div>
          <label className="text-xs font-semibold text-[var(--color-muted)] uppercase mb-1 block">{t('settings.api.form.baseUrl')}</label>
          <input 
            type="text" 
            placeholder={t('settings.api.form.baseUrlPlaceholder')} 
            value={newBaseUrl}
            onChange={(e) => {
              markDirty();
              setNewBaseUrl(e.target.value);
            }}
            disabled={isValidating}
            className="w-full p-2 text-sm bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-ink)] transition-colors placeholder:text-[var(--color-muted)]"
          />
        </div>
      )}

      {showOutputModeControl && (
        <div>
          <div className="flex items-baseline justify-between mb-1 gap-2">
            <label className="text-xs font-semibold text-[var(--color-muted)] uppercase">{t('settings.api.form.outputConstraints')}</label>
            {outputModeOverride === null ? (
              <span className="text-[11px] text-[var(--color-muted)] truncate">
                {t('settings.api.form.autoDetected', {
                  mode: t(`catalog.outputModes.${effectiveOutputModeEntry.id}.label`, {
                    defaultValue: effectiveOutputModeEntry.label,
                  }),
                })}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  markDirty();
                  setOutputModeOverride(null);
                }}
                disabled={isValidating}
                className="text-[11px] text-[var(--color-editorial)] hover:underline shrink-0 cursor-pointer disabled:opacity-50"
              >
                {t('settings.api.form.resetToAuto')}
              </button>
            )}
          </div>
          <div role="group" aria-label={t('settings.api.form.outputConstraintsAria')} className="grid grid-cols-3 gap-1">
            {STRUCTURED_OUTPUT_MODES.map((mode) => {
              const selected = mode.id === effectiveOutputMode;
              return (
                <button
                  key={mode.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={isValidating}
                  onClick={() => {
                    markDirty();
                    setOutputModeOverride(mode.id);
                    setValidationError('');
                  }}
                  className={`py-1.5 text-xs font-semibold rounded border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    selected
                      ? 'bg-[var(--color-ink)] text-[var(--color-paper)] border-[var(--color-ink)]'
                      : 'bg-[var(--color-paper)] text-[var(--color-ink)] border-[var(--color-dust)] hover:bg-[var(--color-dust)]'
                  }`}
                >
                  {t(`catalog.outputModes.${mode.id}.label`, { defaultValue: mode.label })}
                </button>
              );
            })}
          </div>
          <p className="mt-1 text-[11px] text-[var(--color-muted)] leading-tight">
            {t(`catalog.outputModes.${effectiveOutputModeEntry.id}.description`, {
              defaultValue: effectiveOutputModeEntry.description,
            })}
          </p>
        </div>
      )}

      <div>
        <label className="text-xs font-semibold text-[var(--color-muted)] uppercase mb-1 block">{t('settings.api.form.apiKey')}</label>
        <input 
          type="password" 
          autoComplete="new-password"
          placeholder={initialApi ? t('settings.api.form.apiKeyKeepPlaceholder') : t('settings.api.form.apiKeyPlaceholder')} 
          value={newApiKey}
          onChange={(e) => {
            markDirty();
            setNewApiKey(e.target.value);
          }}
          disabled={isValidating}
          className="w-full p-2 text-sm bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-ink)] transition-colors placeholder:text-[var(--color-muted)]"
        />
      </div>

      <div className="pt-1">
        <button
          type="button"
          onClick={() => {
            markDirty();
            setShowAdvanced(!showAdvanced);
          }}
          className="text-xs text-[var(--color-editorial)] font-medium hover:underline flex items-center gap-1 cursor-pointer"
        >
          <span>{showAdvanced ? '▾' : '▸'} {t('settings.api.form.advancedOptions')}</span>
        </button>

        {showAdvanced && (
          <div className="mt-2 flex flex-col gap-1">
            <textarea
              placeholder={t('settings.api.form.customPromptPlaceholder')}
              value={customPrompt}
              onChange={(e) => {
                markDirty();
                setCustomPrompt(e.target.value.slice(0, 4000));
              }}
              disabled={isValidating}
              rows={3}
              className="w-full p-2 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-ink)] transition-colors placeholder:text-[var(--color-muted)] resize-none"
            />
            <div className="flex justify-between items-center text-[11px] text-[var(--color-muted)]">
              <span>{t('settings.api.form.overridesGlobalPrompt')}</span>
              <span className="font-mono">{customPrompt.length}/4000</span>
            </div>

            <div className="mt-2 grid grid-cols-2 gap-2">
              <div>
                <label
                  htmlFor="custom-api-max-input-tokens"
                  className="text-[11px] font-semibold text-[var(--color-muted)] uppercase mb-1 block"
                >
                  {t('settings.api.form.maxInputTokens')}
                </label>
                <input
                  id="custom-api-max-input-tokens"
                  type="number"
                  min={CUSTOM_API_MIN_INPUT_TOKENS}
                  max={CUSTOM_API_MAX_INPUT_TOKENS}
                  step={256}
                  placeholder={String(maxInputPlaceholder)}
                  value={maxInputTokens}
                  onChange={(e) => {
                    markDirty();
                    setMaxInputTokens(e.target.value);
                    setValidationError('');
                  }}
                  disabled={isValidating}
                  className="w-full p-2 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-ink)] transition-colors placeholder:text-[var(--color-muted)]"
                />
              </div>
              <div>
                <label
                  htmlFor="custom-api-max-output-tokens"
                  className="text-[11px] font-semibold text-[var(--color-muted)] uppercase mb-1 block"
                >
                  {t('settings.api.form.maxOutputTokens')}
                </label>
                <input
                  id="custom-api-max-output-tokens"
                  type="number"
                  min={CUSTOM_API_MIN_OUTPUT_TOKENS}
                  max={CUSTOM_API_MAX_OUTPUT_TOKENS}
                  step={64}
                  placeholder={String(maxOutputPlaceholder)}
                  value={maxOutputTokens}
                  onChange={(e) => {
                    markDirty();
                    setMaxOutputTokens(e.target.value);
                    setValidationError('');
                  }}
                  disabled={isValidating}
                  className="w-full p-2 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-ink)] transition-colors placeholder:text-[var(--color-muted)]"
                />
              </div>
            </div>
            <p className="text-[11px] text-[var(--color-muted)] leading-tight">
              {t('settings.api.form.tokenDefaultsHint')}
            </p>

            {storyContextFeatureEnabled && (
            <div className="mt-2 flex flex-col gap-2 border-t border-[var(--color-dust)] pt-2">
              <label className="flex items-start gap-2 text-xs text-[var(--color-ink)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={storyContextEnabled}
                  onChange={(e) => {
                    markDirty();
                    setStoryContextEnabled(e.target.checked);
                    setValidationError('');
                  }}
                  disabled={isValidating}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-semibold block">{t('settings.api.form.sendStoryContext')}</span>
                  <span className="text-[11px] text-[var(--color-muted)] block leading-tight">
                    {t('settings.api.form.sendStoryContextHint')}
                  </span>
                </span>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="custom-api-context-window"
                    className="text-[11px] font-semibold text-[var(--color-muted)] uppercase mb-1 block"
                  >
                    {t('settings.api.form.contextWindow')}
                  </label>
                  <input
                    id="custom-api-context-window"
                    type="number"
                    min={CUSTOM_API_MIN_CONTEXT_WINDOW}
                    max={CUSTOM_API_MAX_CONTEXT_WINDOW}
                    step={256}
                    placeholder="8192"
                    value={contextWindow}
                    onChange={(e) => {
                      markDirty();
                      setContextWindow(e.target.value);
                    }}
                    disabled={isValidating}
                    className="w-full p-2 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-ink)] transition-colors placeholder:text-[var(--color-muted)]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="custom-api-story-budget"
                    className="text-[11px] font-semibold text-[var(--color-muted)] uppercase mb-1 block"
                  >
                    {t('settings.api.form.storyBudget')}
                  </label>
                  <input
                    id="custom-api-story-budget"
                    type="number"
                    min={STORY_CONTEXT_MIN_TOKEN_BUDGET}
                    max={STORY_CONTEXT_MAX_TOKEN_BUDGET}
                    step={256}
                    placeholder="8192"
                    value={storyContextTokenBudget}
                    onChange={(e) => {
                      markDirty();
                      setStoryContextTokenBudget(e.target.value);
                    }}
                    disabled={isValidating}
                    className="w-full p-2 text-xs bg-[var(--color-paper)] border border-[var(--color-dust)] rounded focus:border-[var(--color-ink)] transition-colors placeholder:text-[var(--color-muted)]"
                  />
                </div>
              </div>
              <p className="text-[11px] text-[var(--color-muted)] leading-tight">
                {t('settings.api.form.defaultsHint')}
              </p>
            </div>
            )}
          </div>
        )}
      </div>
      
      {validationError && <p className="text-xs text-[var(--color-danger)] leading-tight" role="alert">{validationError}</p>}

      <div className="flex gap-2 mt-2">
        <button 
          onClick={handleSave}
          disabled={isValidating}
          className="flex-1 py-2 bg-[var(--color-ink)] text-[var(--color-paper)] text-sm font-bold rounded hover:bg-[var(--color-accent-fill)] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isValidating ? t('settings.api.form.testing') : initialApi ? t('settings.api.form.saveChanges') : t('settings.api.form.saveApi')}
        </button>
        <button 
          onClick={() => void handleCancel()}
          disabled={isValidating}
          className="flex-1 py-2 bg-transparent border border-[var(--color-dust)] text-[var(--color-ink)] text-sm font-bold rounded hover:bg-[var(--color-dust)] transition-colors cursor-pointer disabled:opacity-50"
        >
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
