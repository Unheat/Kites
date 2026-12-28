import { useEffect, useMemo, useRef, useState } from 'react';
import type { CustomApiConfig } from '../../shared/types';
import {
  STRUCTURED_OUTPUT_MODES,
  detectStructuredOutputMode,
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

/**
 * Matches upstream rejections caused by the structured-output request fields themselves, so the
 * inline error can name the exact control the user has to change.
 */
const STRUCTURED_OUTPUT_REJECTION_PATTERN = /response_format|json_schema|json_object|structured output/i;

/** Appended to a rejection error so the fix is actionable without reading provider docs. */
const STRUCTURED_OUTPUT_REJECTION_HINT =
  ' This endpoint rejected structured output; switch Output Constraints to JSON Object or Prompt Only and retry.';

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
  onSave: (api: CustomApiConfig) => void | Promise<void>;
  onCancel: () => void | Promise<void>;
}

export default function AddApiForm({ initialApi, onSave, onCancel }: AddApiFormProps) {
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
  const [showAdvanced, setShowAdvanced] = useState(Boolean(initialApi?.customPrompt));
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
    },
    (restored) => {
      setProvider(restored.provider);
      setNewModelName(restored.modelName);
      setNewApiKey(restored.apiKey);
      setNewBaseUrl(restored.baseUrl);
      setCustomPrompt(restored.customPrompt);
      setShowAdvanced(restored.showAdvanced);
      setOutputModeOverride(restored.outputModeOverride);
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

  /**
   * Validates the provider fields, tests the connection via offscreen, and saves on success.
   *
   * @returns Nothing; displays an inline error when verification fails.
   */
  const handleSave = async () => {
    const effectiveApiKey = newApiKey.trim() || initialApi?.apiKey;
    if (!newModelName.trim() || !effectiveApiKey) {
      setValidationError(
        initialApi ? 'Model name is required.' : 'Model name and API key are required.'
      );
      return;
    }

    const compatibleBaseUrl = provider === 'openai-compatible'
      ? validateCompatibleBaseUrl(newBaseUrl)
      : undefined;
    if (compatibleBaseUrl?.error) {
      setValidationError(compatibleBaseUrl.error);
      return;
    }

    const trimmedCustomPrompt = customPrompt.trim().slice(0, 4000);
    const newApi: CustomApiConfig = {
      id: initialApi?.id ?? `api_${crypto.randomUUID()}`,
      provider,
      modelName: newModelName.trim(),
      apiKey: effectiveApiKey,
      ...(compatibleBaseUrl?.normalized ? { baseUrl: compatibleBaseUrl.normalized } : {}),
      ...(trimmedCustomPrompt ? { customPrompt: trimmedCustomPrompt } : {}),
      ...(showOutputModeControl ? { outputMode: effectiveOutputMode } : {}),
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
            resolve(res || { status: 'error', error: 'No response from background validator.' });
          }
        });
      });

      if (response.status === 'success') {
        await draftState.clear();
        await onSave(newApi);
        closeSidePanel();
      } else {
        const message = response.error || 'Failed to connect to API with provided credentials.';
        setValidationError(
          STRUCTURED_OUTPUT_REJECTION_PATTERN.test(message)
            ? `${message}${STRUCTURED_OUTPUT_REJECTION_HINT}`
            : message
        );
      }
    } catch (err: any) {
      setValidationError(err?.message || 'Error validating custom API.');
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
          {draftState.restored ? 'Restored unsaved draft.' : 'Draft saves automatically.'}
        </span>
        {!isSidePanelView && canOpenSidePanel && (
          <button
            type="button"
            onClick={handleOpenInSidebar}
            disabled={isValidating}
            title="Open this form in the browser side panel so it stays open while you copy values from other windows"
            className="text-[11px] text-[var(--color-editorial)] hover:underline shrink-0 cursor-pointer disabled:opacity-50"
          >
            Open in sidebar
          </button>
        )}
      </div>
      <div>
        <label className="text-xs font-semibold text-[var(--color-muted)] uppercase mb-1 block">Provider</label>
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
          <option value="openai">OpenAI</option>
          <option value="openai-compatible">OpenAI Compatible (e.g. OpenRouter)</option>
          <option value="gemini">Google Gemini</option>
          <option value="claude">Anthropic Claude</option>
        </select>
      </div>

      <div>
        <label className="text-xs font-semibold text-[var(--color-muted)] uppercase mb-1 block">Model Name</label>
        <input 
          autoFocus
          type="text" 
          placeholder="e.g. gpt-4o or claude-3-5-sonnet" 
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
          <label className="text-xs font-semibold text-[var(--color-muted)] uppercase mb-1 block">Base URL</label>
          <input 
            type="text" 
            placeholder="https://openrouter.ai/api/v1" 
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
            <label className="text-xs font-semibold text-[var(--color-muted)] uppercase">Output Constraints</label>
            {outputModeOverride === null ? (
              <span className="text-[11px] text-[var(--color-muted)] truncate">
                Auto-detected: {effectiveOutputModeEntry.label}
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
                Manual · reset to auto
              </button>
            )}
          </div>
          <div role="group" aria-label="Output constraints" className="grid grid-cols-3 gap-1">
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
                  {mode.label}
                </button>
              );
            })}
          </div>
          <p className="mt-1 text-[11px] text-[var(--color-muted)] leading-tight">
            {effectiveOutputModeEntry.description}
          </p>
        </div>
      )}

      <div>
        <label className="text-xs font-semibold text-[var(--color-muted)] uppercase mb-1 block">API Key</label>
        <input 
          type="password" 
          autoComplete="new-password"
          placeholder={initialApi ? 'Leave blank to keep the current key' : 'sk-...'} 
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
          <span>{showAdvanced ? '▾' : '▸'} Custom Prompt Override (Optional)</span>
        </button>

        {showAdvanced && (
          <div className="mt-2 flex flex-col gap-1">
            <textarea
              placeholder="Detailed system prompt for this API (overrides global prompt)..."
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
              <span>Overrides global Custom Prompt for this API.</span>
              <span className="font-mono">{customPrompt.length}/4000</span>
            </div>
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
          {isValidating ? 'Testing API...' : initialApi ? 'Save Changes' : 'Save API'}
        </button>
        <button 
          onClick={() => void handleCancel()}
          disabled={isValidating}
          className="flex-1 py-2 bg-transparent border border-[var(--color-dust)] text-[var(--color-ink)] text-sm font-bold rounded hover:bg-[var(--color-dust)] transition-colors cursor-pointer disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
