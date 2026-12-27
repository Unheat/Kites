// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import AddApiForm from './AddApiForm';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/** Debounce window used by the form's draft autosave, plus scheduling slack. */
const DRAFT_SETTLE_MS = 400;

/**
 * Installs an in-memory `chrome.storage.local` fake and the extension APIs the form touches.
 *
 * @param initial - Optional persisted entries to seed the fake store with.
 * @returns The backing map and the mocked storage API.
 */
function installFakeChrome(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  const local = {
    get: vi.fn(async (keys?: string | string[] | null) => {
      if (keys == null) return Object.fromEntries(store);
      const list = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of list) {
        if (store.has(key)) result[key] = structuredClone(store.get(key));
      }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) {
        store.set(key, structuredClone(value));
      }
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) store.delete(key);
    }),
  };
  (globalThis as any).chrome = {
    runtime: {
      lastError: undefined,
      sendMessage: vi.fn(),
      getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
    },
    tabs: { create: vi.fn() },
    storage: { local },
  };
  return { store, local };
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

/**
 * Selects an option on a controlled `<select>` through the native setter.
 *
 * @param element - The select element to update.
 * @param value - The option value to select.
 */
function selectOption(element: HTMLSelectElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Finds a button by its trimmed visible text.
 *
 * @param container - Root element to search.
 * @param text - Exact visible label.
 * @returns The matching button, if any.
 */
function findButton(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === text
  ) as HTMLButtonElement | undefined;
}

/**
 * Waits for the debounced draft write and React's async restore to settle.
 *
 * @param ms - Milliseconds to wait.
 */
async function settle(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe('AddApiForm draft persistence', () => {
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
  });

  it('restores every entered field after the popup closes and the form remounts', async () => {
    installFakeChrome();

    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });

    const provider = container.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      selectOption(provider, 'openai-compatible');
    });

    const modelInput = container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement;
    const baseUrlInput = container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]') as HTMLInputElement;
    const apiKeyInput = container.querySelector('input[type="password"]') as HTMLInputElement;
    await act(async () => {
      typeInto(modelInput, 'deepseek-chat');
      typeInto(baseUrlInput, 'https://api.deepseek.com/v1');
      typeInto(apiKeyInput, 'sk-draft-secret');
    });

    const advancedToggle = findButton(container, '▸ Custom Prompt Override (Optional)');
    await act(async () => {
      advancedToggle?.click();
    });
    const promptArea = container.querySelector('textarea') as HTMLTextAreaElement;
    await act(async () => {
      typeInto(promptArea, 'Translate into terse manga dialogue.');
    });

    const jsonObjectButton = findButton(container, 'JSON Object');
    await act(async () => {
      jsonObjectButton?.click();
    });

    await settle(DRAFT_SETTLE_MS);

    // Closing the popup destroys the React tree; reopening mounts a fresh form.
    await act(async () => {
      root!.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root!.render(<AddApiForm onSave={vi.fn()} onCancel={vi.fn()} />);
    });
    await settle(20);

    expect((container.querySelector('select') as HTMLSelectElement).value).toBe('openai-compatible');
    expect((container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement).value).toBe('deepseek-chat');
    expect((container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]') as HTMLInputElement).value).toBe('https://api.deepseek.com/v1');
    expect((container.querySelector('input[type="password"]') as HTMLInputElement).value).toBe('sk-draft-secret');
    expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Translate into terse manga dialogue.');
    expect(findButton(container, 'JSON Object')?.getAttribute('aria-pressed')).toBe('true');
  });
});
