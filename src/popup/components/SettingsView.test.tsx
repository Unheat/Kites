import { describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as any).chrome = {
    ...((globalThis as any).chrome || {}),
    runtime: {
      ...((globalThis as any).chrome?.runtime || {}),
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
  };
});

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import SettingsView from './SettingsView';
import { DEFAULT_POPUP_STATE, type PopupState } from '../../shared/types';


/**
 * Clicks one Settings pane tab inside React's act queue.
 * @param container - Rendered SettingsView root.
 * @param name - Visible tab label.
 * @returns Nothing.
 */
async function openSettingsTab(container: HTMLElement, name: string) {
  const tab = Array.from(container.querySelectorAll('[role="tab"]')).find(
    (element) => element.textContent?.trim() === name
  ) as HTMLElement | undefined;
  await act(async () => {
    tab?.click();
  });
}

describe('SettingsView', () => {
  it('renders Render Font after OCR and handles preset changes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      renderFontPresetId: 'standard',
    };

    await act(async () => {
      root.render(<SettingsView state={state} updateState={updateState} />);
    });

    const headings = Array.from(container.querySelectorAll('h4'));
    const ocrHeading = headings.find((heading) => heading.textContent === 'OCR Engine');
    const renderFontHeading = headings.find((heading) => heading.textContent === 'Render Font');
    expect(ocrHeading).toBeDefined();
    expect(renderFontHeading).toBeDefined();
    expect(ocrHeading && renderFontHeading
      ? ocrHeading.compareDocumentPosition(renderFontHeading) & Node.DOCUMENT_POSITION_FOLLOWING
      : 0).toBeTruthy();

    const trigger = container.querySelector('button[aria-label="Render Font"]') as HTMLButtonElement | null;
    expect(trigger?.textContent).toContain('Standard');

    await act(async () => {
      trigger?.click();
    });

    const fontButtons = Array.from(trigger?.parentElement?.querySelectorAll('button') ?? []);
    const optionLabels = fontButtons.slice(1).map((button) => button.querySelector('span')?.textContent?.trim()).filter(Boolean);
    // Presets are offered in one searchable list.
    for (const expected of ['Standard', 'Wild Words', 'Anime Ace', 'Comic Hand', 'Serif', 'Monospace']) {
      expect(optionLabels).toContain(expected);
    }
    // Catalog fonts are offered for on-demand download alongside them.
    const downloadButtons = trigger?.parentElement?.querySelectorAll('button[aria-label^="Download"]') ?? [];
    expect(downloadButtons.length).toBeGreaterThanOrEqual(10);

    const wildWordsOption = fontButtons.find((button) => button.querySelector('span')?.textContent?.trim() === 'Wild Words');
    await act(async () => {
      wildWordsOption?.click();
    });

    expect(updateState).toHaveBeenCalledWith({ renderFontPresetId: 'comic' });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('renders Manual Selection Method regardless of isAuto and handles mode changes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    // Verify it renders even when isAuto is true
    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      isAuto: true,
      manualMode: 'hover',
    };

    await act(async () => {
      root.render(<SettingsView state={state} updateState={updateState} />);
    });

    await openSettingsTab(container, 'Reading');

    const manualMethodHeader = Array.from(container.querySelectorAll('span')).find(
      (span) => span.textContent === 'Manual Selection Method'
    );
    expect(manualMethodHeader).toBeDefined();

    // Find the Hover and Persistent buttons
    const buttons = Array.from(container.querySelectorAll('button'));
    const hoverBtn = buttons.find((btn) => btn.textContent?.trim() === 'Hover');
    const persistentBtn = buttons.find((btn) => btn.textContent?.trim() === 'Persistent');

    expect(hoverBtn).toBeDefined();
    expect(persistentBtn).toBeDefined();

    // Hover button should have active styles (bg-[var(--color-paper)])
    expect(hoverBtn?.className).toContain('bg-[var(--color-paper)]');

    // Clicking Persistent triggers updateState
    await act(async () => {
      persistentBtn?.click();
    });

    expect(updateState).toHaveBeenCalledWith({ manualMode: 'persistent' });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('renders integration action buttons with the edit icon using color-editorial', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={updateState} />);
    });

    await openSettingsTab(container, 'Advanced');

    const labels = [
      'Manage Custom APIs',
      'Configure Fallback Chain',
      'Name Dictionary',
      'Custom Prompt',
      'Site Rules & Domains',
    ];

    for (const label of labels) {
      const labelSpan = Array.from(container.querySelectorAll('span')).find(
        (span) => span.textContent?.trim() === label
      );
      expect(labelSpan).toBeDefined();
      const button = labelSpan?.closest('button');
      expect(button).toBeDefined();

      const pencilSvg = button?.querySelector('svg.lucide-pencil');
      expect(pencilSvg).toBeDefined();
      expect(pencilSvg?.classList.contains('text-[var(--color-editorial)]')).toBe(true);
    }

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('switches between Engines, Reading and Advanced panes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={vi.fn()} />);
    });

    const tab = (name: string) =>
      Array.from(container.querySelectorAll('[role="tab"]')).find(
        (element) => element.textContent?.trim() === name
      ) as HTMLElement | undefined;

    expect(tab('Engines')).toBeDefined();
    expect(tab('Reading')).toBeDefined();
    expect(tab('Advanced')).toBeDefined();

    const panel = (id: string) =>
      container.querySelector(`#settings-panel-${id}`) as HTMLElement;

    expect(panel('engines').hidden).toBe(false);
    expect(panel('reading').hidden).toBe(true);

    await act(async () => {
      tab('Reading')?.click();
    });
    expect(panel('engines').hidden).toBe(true);
    expect(panel('reading').hidden).toBe(false);

    await act(async () => {
      tab('Advanced')?.click();
    });
    expect(container.textContent).toContain('Manage Custom APIs');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('moves between Settings panes with arrow keys', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={vi.fn()} />);
    });

    const tab = (name: string) =>
      Array.from(container.querySelectorAll('[role="tab"]')).find(
        (element) => element.textContent?.trim() === name
      ) as HTMLElement | undefined;

    const engines = tab('Engines');
    expect(engines?.getAttribute('aria-selected')).toBe('true');
    engines?.focus();

    await act(async () => {
      engines?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });

    expect(tab('Reading')?.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('Manual Selection Method');

    await act(async () => {
      engines?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(tab('Advanced')?.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      engines?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(tab('Engines')?.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('gives the queue slider an accessible name and value text', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={vi.fn()} />);
    });

    await openSettingsTab(container, 'Advanced');

    const slider = container.querySelector<HTMLInputElement>('input[type="range"]');
    expect(slider?.getAttribute('aria-label')).toBe('Max queue capacity');
    expect(slider?.getAttribute('aria-valuetext')).toBe(
      `${DEFAULT_POPUP_STATE.concurrency} of 5`
    );

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('keeps an integration draft while switching panes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={vi.fn()} />);
    });
    await openSettingsTab(container, 'Advanced');

    const promptButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Custom Prompt')
    ) as HTMLButtonElement | undefined;
    expect(promptButton).toBeDefined();
    await act(async () => {
      promptButton?.click();
    });

    const area = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(area).not.toBeNull();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      area,
      'draft prompt'
    );
    await act(async () => {
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const tab = (name: string) =>
      Array.from(container.querySelectorAll('[role="tab"]')).find(
        (element) => element.textContent?.trim() === name
      ) as HTMLElement | undefined;
    await act(async () => {
      tab('Reading')?.click();
    });
    await act(async () => {
      tab('Advanced')?.click();
    });

    expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('draft prompt');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('writes sound and queue changes through updateState', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={updateState} />);
    });
    await openSettingsTab(container, 'Reading');

    const sfx = container.querySelector('#sfx-policy') as HTMLSelectElement;
    const nextSfx = Array.from(sfx.options)
      .map((option) => option.value)
      .find((value) => value !== sfx.value)!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sfx, nextSfx);
    await act(async () => {
      sfx.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(updateState).toHaveBeenCalledWith({ sfxPolicy: nextSfx });

    await openSettingsTab(container, 'Advanced');
    const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '3');
    await act(async () => {
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(updateState).toHaveBeenCalledWith({ concurrency: 3 });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('shows the retention default as a plain value', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={vi.fn()} />);
    });

    await openSettingsTab(container, 'Reading');

    const weekly = Array.from(container.querySelectorAll('option')).find(
      (option) => option.value === '1week'
    );
    expect(weekly?.textContent).toBe('1 week');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
