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
  CUSTOM_API_DRAFT_SAVE_DELAY_MS,
  NEW_CUSTOM_API_DRAFT_TARGET,
  buildCustomApiTabPath,
  clearCustomApiDraft,
  customApiDraftTarget,
  isCustomApiDraftBlank,
  parseCustomApiPanelLink,
  readCustomApiDraft,
  saveCustomApiDraft,
  type CustomApiFormDraftInput,
} from '../services/customApiDraft';

/**
 * Matches upstream rejections caused by the structured-output request fields themselves, so the
 * inline error can name the exact control the user has to change.
 */
const STRUCTURED_OUTPUT_REJECTION_PATTERN = /response_format|json_schema|json_object|structured output/i;

/** Appended to a rejection error so the fix is actionable without reading provider docs. */
const STRUCTURED_OUTPUT_REJECTION_HINT =
  ' This endpoint rejected structured output; switch Output Constraints to JSON Object or Prompt Only and retry.';

interface AddApiFormProps {
  /** Existing configuration to edit; omitted when creating a new API. */
  initialApi?: CustomApiConfig;
  onSave: (api: CustomApiConfig) => void;
  onCancel: () => void;
}

/**
 * Writes the current draft unless the form was saved or cancelled.
 *
 * @param target - `new` or the edited API id.
 * @param draft - Latest form values, or null before the first render snapshot.
 * @param cleared - True once save or cancel has taken ownership of clearing the draft.
 * @returns A promise that settles after the storage write attempt.
 */
function persistDraft(
  target: string,
  draft: CustomApiFormDraftInput | null,
  cleared: boolean
): Promise<void> {
  if (cleared || !draft) return Promise.resolve();
  if (target === NEW_CUSTOM_API_DRAFT_TARGET && isCustomApiDraftBlank(draft)) {
    return clearCustomApiDraft(target);
  }
  return saveCustomApiDraft(target, draft);
}

export default function AddApiForm({ initialApi, onSave, onCancel }: AddApiFormProps) {
  const draftTarget = customApiDraftTarget(initialApi);
  const [isTabView] = useState(() => parseCustomApiPanelLink(window.location.search) !== null);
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
  const [draftRestored, setDraftRestored] = useState(false);
  const dirtyRef = useRef(false);
  const clearedRef = useRef(false);
  const draftRef = useRef<CustomApiFormDraftInput | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const markDirty = () => {
    dirtyRef.current = true;
  };

  // Restore an unsaved draft when the popup reopens or the form remounts.
  useEffect(() => {
    let cancelled = false;
    void readCustomApiDraft(draftTarget).then((draft) => {
      if (cancelled || !draft || dirtyRef.current) return;
      dirtyRef.current = true;
      draftRef.current = {
        provider: draft.provider,
        modelName: draft.modelName,
        apiKey: draft.apiKey,
        baseUrl: draft.baseUrl,
        customPrompt: draft.customPrompt,
        showAdvanced: draft.showAdvanced,
        outputModeOverride: draft.outputModeOverride,
      };
      setProvider(draft.provider);
      setNewModelName(draft.modelName);
      setNewApiKey(draft.apiKey);
      setNewBaseUrl(draft.baseUrl);
      setCustomPrompt(draft.customPrompt);
      setShowAdvanced(draft.showAdvanced);
      setOutputModeOverride(draft.outputModeOverride);
      setDraftRestored(true);
    });
    return () => {
      cancelled = true;
    };
  }, [draftTarget]);

  // Debounced autosave: Chrome can destroy the popup at any moment on focus loss.
  useEffect(() => {
    if (!dirtyRef.current) return;
    draftRef.current = {
      provider,
      modelName: newModelName,
      apiKey: newApiKey,
      baseUrl: newBaseUrl,
      customPrompt,
      showAdvanced,
      outputModeOverride,
    };
    if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void persistDraft(draftTarget, draftRef.current, clearedRef.current);
    }, CUSTOM_API_DRAFT_SAVE_DELAY_MS);
    return () => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [provider, newModelName, newApiKey, newBaseUrl, customPrompt, showAdvanced, outputModeOverride, draftTarget]);

  // Flush the pending draft when the popup unloads or the form unmounts mid-edit.
  useEffect(() => {
    const flushDraft = () => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (!dirtyRef.current) return;
      void persistDraft(draftTarget, draftRef.current, clearedRef.current);
    };
    window.addEventListener('pagehide', flushDraft);
    return () => {
      window.removeEventListener('pagehide', flushDraft);
      flushDraft();
    };
  }, [draftTarget]);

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
        clearedRef.current = true;
        if (saveTimerRef.current !== null) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        await clearCustomApiDraft(draftTarget);
        onSave(newApi);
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
   * Discards the in-progress draft and closes the form.
   *
   * @returns Nothing; clears the stored draft before invoking the cancel callback.
   */
  const handleCancel = async () => {
    clearedRef.current = true;
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await clearCustomApiDraft(draftTarget);
    onCancel();
  };

  /**
   * Flushes the draft and reopens the same form in a full browser tab, where focus loss
   * does not close the page while the user copies values from other windows.
   *
   * @returns Nothing; opens the extension popup page in a new tab.
   */
  const handleOpenInTab = async () => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await persistDraft(draftTarget, draftRef.current, clearedRef.current);
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
      chrome.tabs.create({ url: chrome.runtime.getURL(buildCustomApiTabPath(draftTarget)) });
    }
  };

  return (
    <div className="p-3 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded flex flex-col gap-3 mt-2 text-left">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-[var(--color-muted)]">
          {draftRestored ? 'Restored unsaved draft.' : 'Draft saves automatically.'}
        </span>
        {!isTabView && (
          <button
            type="button"
            onClick={() => void handleOpenInTab()}
            disabled={isValidating}
            title="Open this form in a full browser tab so it stays open while you copy values from other windows"
            className="text-[11px] text-[var(--color-editorial)] hover:underline shrink-0 cursor-pointer disabled:opacity-50"
          >
            Open in tab ↗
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
