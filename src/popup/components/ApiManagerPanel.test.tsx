// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import ApiManagerPanel from './ApiManagerPanel';
import type { CustomApiConfig, PopupState } from '../../shared/types';
import { DEFAULT_POPUP_STATE } from '../../shared/types';
import { STORAGE_KEYS } from '../../shared/constants';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const SAVED_API: CustomApiConfig = {
  id: 'api_saved',
  provider: 'openai-compatible',
  modelName: 'deepseek-chat',
  apiKey: 'sk-original-secret',
  baseUrl: 'https://api.deepseek.com/v1',
  customPrompt: 'Translate into terse manga dialogue.',
  outputMode: 'json-object',
};

const OTHER_API: CustomApiConfig = {
  id: 'api_other',
  provider: 'openai',
  modelName: 'gpt-4o',
  apiKey: 'sk-other-secret',
};

/** Builds the minimal popup state the panel reads. */
function buildState(customApis: CustomApiConfig[]): PopupState {
  return { ...DEFAULT_POPUP_STATE, storyContextFeatureEnabled: true, customApis, activeEngineId: 'gg-translate' };
}

/**
 * Writes through the native value setter so React's controlled-input tracker emits the change.
 *
 * @param element - The controlled input or textarea to update.
 * @param value - The next value.
 */
function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('ApiManagerPanel editing', () => {
  let container: HTMLDivElement;
  let root: Root | undefined;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = undefined;
    }
    container.remove();
    delete (globalThis as any).chrome;
  });

  it('prefills every saved field except the API key and replaces the key when a new one is typed', async () => {
    const updateState = vi.fn();
    const sendMessage = vi.fn((_message: any, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<ApiManagerPanel state={buildState([SAVED_API])} updateState={updateState} onClose={vi.fn()} />);
    });

    const editButton = container.querySelector('button[title="Edit API"]') as HTMLButtonElement | null;
    expect(editButton).not.toBeNull();

    await act(async () => {
      editButton!.click();
    });

    const provider = container.querySelector('select') as HTMLSelectElement;
    expect(provider.value).toBe('openai-compatible');

    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    expect(modelInput.value).toBe('deepseek-chat');

    const baseUrlInput = container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]') as HTMLInputElement;
    expect(baseUrlInput.value).toBe('https://api.deepseek.com/v1');

    const promptArea = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(promptArea.value).toBe('Translate into terse manga dialogue.');

    const jsonObjectButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'JSON Object'
    ) as HTMLButtonElement;
    expect(jsonObjectButton.getAttribute('aria-pressed')).toBe('true');

    // The saved credential never reaches the DOM; the field is an empty replacement slot.
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    expect(apiKeyInput.value).toBe('');

    await act(async () => {
      typeInto(modelInput, 'deepseek-reasoner');
      typeInto(apiKeyInput, 'sk-replacement-secret');
    });

    const saveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Save Changes'
    ) as HTMLButtonElement;
    expect(saveButton).not.toBeNull();

    await act(async () => {
      saveButton.click();
      await Promise.resolve();
    });

    expect(updateState).toHaveBeenCalledTimes(1);
    expect(updateState).toHaveBeenCalledWith({
      customApis: [
        {
          id: 'api_saved',
          provider: 'openai-compatible',
          modelName: 'deepseek-reasoner',
          apiKey: 'sk-replacement-secret',
          baseUrl: 'https://api.deepseek.com/v1',
          customPrompt: 'Translate into terse manga dialogue.',
          outputMode: 'json-object',
        },
      ],
    });
  });

  it('requires confirmation before deleting a saved API', async () => {
    const updateState = vi.fn();
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<ApiManagerPanel state={buildState([SAVED_API])} updateState={updateState} onClose={vi.fn()} />);
    });

    const trash = container.querySelector('button[title="Delete API"]') as HTMLButtonElement;
    expect(trash.getAttribute('aria-controls')).toBeNull();

    await act(async () => {
      trash.click();
    });

    expect(updateState).not.toHaveBeenCalled();
    expect(trash.getAttribute('aria-controls')).toBe('delete-api-api_saved');
    expect(document.getElementById('delete-api-api_saved')).not.toBeNull();

    const cancel = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Cancel'
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      cancel?.click();
    });
    expect(updateState).not.toHaveBeenCalled();
    expect(trash.getAttribute('aria-controls')).toBeNull();

    await act(async () => {
      trash.click();
    });
    const confirm = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Delete'
    ) as HTMLButtonElement | undefined;
    expect(confirm).toBeDefined();

    await act(async () => {
      confirm?.click();
    });

    expect(updateState).toHaveBeenCalledTimes(1);
    expect(updateState).toHaveBeenCalledWith({
      customApis: [],
      activeEngineId: 'gg-translate',
      fallbackChain: [],
    });
  });

  it('keeps the stored key when the replacement field is left blank', async () => {
    const updateState = vi.fn();
    const sendMessage = vi.fn((_message: any, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<ApiManagerPanel state={buildState([SAVED_API])} updateState={updateState} onClose={vi.fn()} />);
    });

    await act(async () => {
      (container.querySelector('button[title="Edit API"]') as HTMLButtonElement).click();
    });

    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'deepseek-chat-v3');
    });

    const saveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Save Changes'
    ) as HTMLButtonElement;
    await act(async () => {
      saveButton.click();
      await Promise.resolve();
    });

    expect(updateState).toHaveBeenCalledTimes(1);
    expect(updateState.mock.calls[0][0].customApis[0]).toEqual({
      ...SAVED_API,
      modelName: 'deepseek-chat-v3',
    });
  });

  it('opens the add form directly and restores its draft when initialDraftTarget is new', async () => {
    const drafts = {
      new: {
        provider: 'openai-compatible',
        modelName: 'deepseek-chat',
        apiKey: 'sk-draft-secret',
        baseUrl: 'https://api.deepseek.com/v1',
        customPrompt: '',
        showAdvanced: false,
        outputModeOverride: null,
        updatedAt: 1,
      },
    };
    (globalThis as any).chrome = {
      runtime: { sendMessage: vi.fn() },
      storage: {
        local: {
          get: vi.fn(async () => ({ [STORAGE_KEYS.CUSTOM_API_DRAFT]: drafts })),
          set: vi.fn(async () => undefined),
          remove: vi.fn(async () => undefined),
        },
      },
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <ApiManagerPanel
          state={buildState([SAVED_API])}
          updateState={vi.fn()}
          onClose={vi.fn()}
          initialDraftTarget="new"
        />
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect((container.querySelector('select') as HTMLSelectElement | null)?.value).toBe('openai-compatible');
    expect(
      (container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement | null)?.value
    ).toBe('deepseek-chat');
    expect((container.querySelector('input[type="password"]') as HTMLInputElement | null)?.value).toBe('sk-draft-secret');
  });

  it('opens the edit form for an existing API draft without exposing the saved key', async () => {
    const drafts = {
      api_saved: {
        provider: 'openai-compatible',
        modelName: 'deepseek-reasoner',
        apiKey: '',
        baseUrl: 'https://api.deepseek.com/v1',
        customPrompt: 'Translate into terse manga dialogue.',
        showAdvanced: true,
        outputModeOverride: 'json-object',
        updatedAt: 1,
      },
    };
    (globalThis as any).chrome = {
      runtime: { sendMessage: vi.fn() },
      storage: {
        local: {
          get: vi.fn(async () => ({ [STORAGE_KEYS.CUSTOM_API_DRAFT]: drafts })),
          set: vi.fn(async () => undefined),
          remove: vi.fn(async () => undefined),
        },
      },
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <ApiManagerPanel
          state={buildState([SAVED_API])}
          updateState={vi.fn()}
          onClose={vi.fn()}
          initialDraftTarget="api_saved"
        />
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(
      (container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement | null)?.value
    ).toBe('deepseek-reasoner');
    expect((container.querySelector('input[type="password"]') as HTMLInputElement | null)?.value).toBe('');
    expect((container.querySelector('textarea') as HTMLTextAreaElement | null)?.value).toBe(
      'Translate into terse manga dialogue.'
    );
  });

  it('ignores an initialDraftTarget for an API that no longer exists', async () => {
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <ApiManagerPanel
          state={buildState([SAVED_API])}
          updateState={vi.fn()}
          onClose={vi.fn()}
          initialDraftTarget="api_deleted"
        />
      );
    });

    expect(container.querySelector('select')).toBeNull();
    expect(container.textContent).toContain('deepseek-chat');
  });

  it('shows the story context badge only for APIs that opted in', async () => {
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <ApiManagerPanel
          state={buildState([SAVED_API, { ...SAVED_API, id: 'api_story', modelName: 'story-model', storyContextEnabled: true }])}
          updateState={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    });

    const badges = Array.from(container.querySelectorAll('span')).filter(
      (span) => span.textContent?.trim() === 'Story context',
    );
    expect(badges).toHaveLength(1);
    expect(badges[0].getAttribute('title')).toBe('Story context is sent to this API');
  });

  it('hides the story context badge when the feature toggle is off', async () => {
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <ApiManagerPanel
          state={{
            ...buildState([{ ...SAVED_API, id: 'api_story', modelName: 'story-model', storyContextEnabled: true }]),
            storyContextFeatureEnabled: false,
          }}
          updateState={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    });

    const badges = Array.from(container.querySelectorAll('span')).filter(
      (span) => span.textContent?.trim() === 'Story context',
    );
    expect(badges).toHaveLength(0);
  });

  it('resets the active engine and removes the deleted API from the fallback chain', async () => {
    const updateState = vi.fn();
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };
    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      customApis: [SAVED_API, OTHER_API],
      activeEngineId: 'api_saved',
      fallbackChain: ['api_saved', 'api_other'],
    };

    root = createRoot(container);
    await act(async () => {
      root!.render(<ApiManagerPanel state={state} updateState={updateState} onClose={vi.fn()} />);
    });

    await act(async () => {
      (container.querySelector('button[title="Delete API"]') as HTMLButtonElement).click();
    });
    const confirm = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Delete'
    ) as HTMLButtonElement;
    await act(async () => {
      confirm.click();
    });

    expect(updateState).toHaveBeenCalledWith({
      customApis: [OTHER_API],
      activeEngineId: 'gg-translate',
      fallbackChain: ['api_other'],
    });
  });

  it('clears the stored draft for a deleted API while keeping other drafts', async () => {
    const updateState = vi.fn();
    const baseDraft = {
      provider: 'openai-compatible' as const,
      modelName: 'deepseek-chat',
      apiKey: '',
      baseUrl: 'https://api.deepseek.com/v1',
      customPrompt: '',
      showAdvanced: false,
      outputModeOverride: null,
      storyContextEnabled: false,
      contextWindow: '',
      storyContextTokenBudget: '',
      maxInputTokens: '',
      maxOutputTokens: '',
      updatedAt: 1,
    };
    const drafts = {
      api_saved: { ...baseDraft, modelName: 'deepseek-reasoner', apiKey: 'sk-replacement-secret', updatedAt: 3 },
      new: { ...baseDraft, updatedAt: 2 },
    };
    const store: Record<string, unknown> = { [STORAGE_KEYS.CUSTOM_API_DRAFT]: structuredClone(drafts) };
    const local = {
      get: vi.fn(async (keys: string | string[]) => {
        const result: Record<string, unknown> = {};
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          if (key in store) result[key] = structuredClone(store[key]);
        }
        return result;
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        Object.assign(store, structuredClone(items));
      }),
      remove: vi.fn(async (keys: string | string[]) => {
        for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
      }),
    };
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() }, storage: { local } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<ApiManagerPanel state={buildState([SAVED_API])} updateState={updateState} onClose={vi.fn()} />);
    });

    await act(async () => {
      (container.querySelector('button[title="Delete API"]') as HTMLButtonElement).click();
    });
    const confirm = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Delete'
    ) as HTMLButtonElement;
    await act(async () => {
      confirm.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(store[STORAGE_KEYS.CUSTOM_API_DRAFT]).toEqual({ new: drafts.new });
    expect(JSON.stringify(store)).not.toContain('sk-replacement-secret');
  });

  it('adds a new API through the add form and appends it to customApis', async () => {
    const updateState = vi.fn();
    const sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<ApiManagerPanel state={buildState([SAVED_API])} updateState={updateState} onClose={vi.fn()} />);
    });

    await act(async () => {
      (container.querySelector('button[title="Add New API"]') as HTMLButtonElement).click();
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'gpt-4o-mini');
      typeInto(apiKeyInput, 'sk-new-secret');
    });
    const saveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Save API'
    ) as HTMLButtonElement;
    await act(async () => {
      saveButton.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(updateState).toHaveBeenCalledTimes(1);
    const saved = updateState.mock.calls[0][0].customApis;
    expect(saved).toHaveLength(2);
    expect(saved[0]).toEqual(SAVED_API);
    expect(saved[1]).toMatchObject({
      provider: 'openai',
      modelName: 'gpt-4o-mini',
      apiKey: 'sk-new-secret',
    });
    expect(saved[1].id).toMatch(/^api_/);
    expect(container.querySelector('select')).toBeNull();
  });

  it.each(['add', 'edit'] as const)('returns to the API list when cancelling %s', async (mode) => {
    const updateState = vi.fn();
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<ApiManagerPanel state={buildState([SAVED_API])} updateState={updateState} onClose={vi.fn()} />);
    });
    await act(async () => {
      if (mode === 'add') {
        (container.querySelector('button[title="Add New API"]') as HTMLButtonElement).click();
      } else {
        (container.querySelector('button[title="Edit API"]') as HTMLButtonElement).click();
      }
    });
    expect(container.querySelector('select')).not.toBeNull();

    const cancel = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Cancel'
    ) as HTMLButtonElement;
    await act(async () => {
      cancel.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('select')).toBeNull();
    expect(container.textContent).toContain('deepseek-chat');
    expect(updateState).not.toHaveBeenCalled();
  });

  it('shows the empty state when no custom APIs are configured', async () => {
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<ApiManagerPanel state={buildState([])} updateState={vi.fn()} onClose={vi.fn()} />);
    });

    expect(container.textContent).toContain('No custom APIs configured.');
  });

  it('calls onClose when the close button is clicked', async () => {
    const onClose = vi.fn();
    (globalThis as any).chrome = { runtime: { sendMessage: vi.fn() } };

    root = createRoot(container);
    await act(async () => {
      root!.render(<ApiManagerPanel state={buildState([SAVED_API])} updateState={vi.fn()} onClose={onClose} />);
    });
    await act(async () => {
      (container.querySelector('button[title="Close Panel"]') as HTMLButtonElement).click();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('preserves other saved APIs when editing one', async () => {
    const updateState = vi.fn();
    const sendMessage = vi.fn((_message: unknown, callback: (response: unknown) => void) => {
      callback({ status: 'success' });
    });
    (globalThis as any).chrome = { runtime: { sendMessage } };

    root = createRoot(container);
    await act(async () => {
      root!.render(
        <ApiManagerPanel
          state={buildState([SAVED_API, OTHER_API])}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });
    await act(async () => {
      (container.querySelector('button[title="Edit API"]') as HTMLButtonElement).click();
    });
    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'deepseek-reasoner');
    });
    const saveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Save Changes'
    ) as HTMLButtonElement;
    await act(async () => {
      saveButton.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(updateState).toHaveBeenCalledTimes(1);
    const saved = updateState.mock.calls[0][0].customApis;
    expect(saved).toHaveLength(2);
    expect(saved[0]).toMatchObject({ id: 'api_saved', modelName: 'deepseek-reasoner' });
    expect(saved[1]).toEqual(OTHER_API);
  });
});
