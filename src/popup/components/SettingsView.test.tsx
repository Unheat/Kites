import { afterEach, describe, it, expect, vi } from 'vitest';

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
import { DEFAULT_POPUP_STATE, type CustomApiConfig, type PopupState } from '../../shared/types';
import { applyUiLanguageSetting } from '../../shared/i18n';

afterEach(() => {
  applyUiLanguageSetting('en');
});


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

  it('renders the Selection toggle regardless of isAuto and handles mode changes', async () => {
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

    const selectionGroup = container.querySelector('[role="group"][aria-label="Selection"]');
    expect(selectionGroup).not.toBeNull();
    expect(container.textContent).not.toContain('Manual Selection Method');

    // Find the Hover and Persistent buttons
    const buttons = Array.from(container.querySelectorAll('button'));
    const hoverBtn = buttons.find((btn) => btn.textContent?.trim() === 'Hover');
    const persistentBtn = buttons.find((btn) => btn.textContent?.trim() === 'Persistent');

    expect(hoverBtn).toBeDefined();
    expect(persistentBtn).toBeDefined();
    expect(hoverBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(persistentBtn?.getAttribute('aria-pressed')).toBe('false');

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
    expect(
      container.querySelector('[role="tablist"][aria-label="Settings sections"]')?.className
    ).toContain('kites-tab-strip');
    expect(tab('Engines')?.className).toContain('kites-tab');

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
    expect(container.querySelector('[role="group"][aria-label="Selection"]')).not.toBeNull();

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

    const slider = container.querySelector<HTMLInputElement>(
      '#settings-panel-advanced input[type="range"]'
    );
    const label = container.querySelector('label[for="max-queue-capacity"]');
    expect(slider?.id).toBe('max-queue-capacity');
    expect(label?.textContent).toBe('Max Capacity');
    expect(slider?.getAttribute('aria-label')).toBeNull();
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
    const slider = container.querySelector(
      '#settings-panel-advanced input[type="range"]'
    ) as HTMLInputElement;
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

  it('renders the Floating Controls section with two uniform cards and writes changes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={updateState} />);
    });
    await openSettingsTab(container, 'Reading');

    const headings = Array.from(container.querySelectorAll('h3')).map((heading) => heading.textContent);
    expect(headings.indexOf('Floating Controls')).toBeGreaterThan(headings.indexOf('Selection'));
    expect(headings.indexOf('Floating Controls')).toBeLessThan(headings.indexOf('History'));
    expect(headings).not.toContain('Reader');

    const translateCard = container.querySelector('[data-kites-control="translateButton"]') as HTMLElement;
    const readerCard = container.querySelector('[data-kites-control="readerPill"]') as HTMLElement;
    expect(translateCard?.getAttribute('role')).toBe('group');
    expect(readerCard?.getAttribute('role')).toBe('group');
    expect(translateCard?.textContent).toContain('Translate Button');
    expect(readerCard?.textContent).toContain('Open Reader Pill');

    const showTranslateSwitch = container.querySelector<HTMLButtonElement>('#show-translate-button');
    expect(showTranslateSwitch?.getAttribute('role')).toBe('switch');
    expect(showTranslateSwitch?.getAttribute('aria-checked')).toBe('true');
    expect(showTranslateSwitch?.getAttribute('aria-label')).toBe('Translate Button');
    expect(showTranslateSwitch?.getAttribute('aria-describedby')).toBe('show-translate-button-description');
    expect(container.querySelector('#show-translate-button-description')?.textContent).toContain(
      'Off hides the floating translate button on images. Right-click an image and choose Translate Image instead.'
    );

    await act(async () => {
      showTranslateSwitch?.click();
    });
    expect(updateState).toHaveBeenCalledWith({ showTranslateButton: false });

    const opacitySlider = container.querySelector<HTMLInputElement>('#translate-button-opacity');
    expect(opacitySlider?.type).toBe('range');
    expect(opacitySlider?.min).toBe('0');
    expect(opacitySlider?.max).toBe('100');
    expect(opacitySlider?.step).toBe('5');
    expect(opacitySlider?.value).toBe('100');
    expect(opacitySlider?.disabled).toBe(false);
    expect(opacitySlider?.getAttribute('aria-label')).toBe('Translate Button opacity');
    expect(opacitySlider?.getAttribute('aria-valuetext')).toBe('100% (Visible)');
    expect(translateCard?.querySelector('[data-kites-opacity-state]')?.textContent).toBe('Visible');
    expect(translateCard?.querySelectorAll('svg.lucide-languages')).toHaveLength(1);
    expect(readerCard?.querySelectorAll('svg.lucide-book-open')).toHaveLength(0);
    const opacityRow = opacitySlider?.parentElement;
    expect(opacityRow?.textContent).toContain('Opacity');
    expect(opacityRow?.textContent).toContain('100%');
    expect(opacityRow?.querySelector('[data-kites-opacity-state]')?.textContent).toBe('Visible');
    expect(
      translateCard?.querySelector<HTMLElement>('[data-kites-opacity-preview="translateButton"]')?.style.opacity
    ).toBe('1');

    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(opacitySlider, '50');
    await act(async () => {
      opacitySlider?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(updateState).toHaveBeenCalledWith({ translateButtonOpacity: 50 });

    const readerSwitch = container.querySelector<HTMLButtonElement>('#show-reader-pill');
    expect(readerSwitch?.getAttribute('role')).toBe('switch');
    expect(readerSwitch?.getAttribute('aria-checked')).toBe('true');
    expect(readerSwitch?.getAttribute('aria-label')).toBe('Open Reader Pill');
    expect(readerSwitch?.getAttribute('aria-describedby')).toBe('show-reader-pill-description');
    expect(container.querySelector('#show-reader-pill-description')?.textContent).toContain(
      'Shows the Open Reader pill at the bottom-right when translated pages are available.'
    );

    await act(async () => {
      readerSwitch?.click();
    });
    expect(updateState).toHaveBeenCalledWith({ showReaderPill: false });

    const readerSlider = container.querySelector<HTMLInputElement>('#reader-pill-opacity');
    expect(readerSlider?.type).toBe('range');
    expect(readerSlider?.min).toBe('0');
    expect(readerSlider?.max).toBe('100');
    expect(readerSlider?.step).toBe('5');
    expect(readerSlider?.value).toBe('100');
    expect(readerSlider?.disabled).toBe(false);
    expect(readerSlider?.getAttribute('aria-label')).toBe('Open Reader Pill opacity');
    expect(readerSlider?.getAttribute('aria-valuetext')).toBe('100% (Visible)');
    expect(readerCard?.querySelector('[data-kites-opacity-state]')?.textContent).toBe('Visible');
    expect(
      readerCard?.querySelector<HTMLElement>('[data-kites-opacity-preview="readerPill"]')?.style.opacity
    ).toBe('1');

    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(readerSlider, '50');
    await act(async () => {
      readerSlider?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(updateState).toHaveBeenCalledWith({ readerPillOpacity: 50 });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('reflects opacity states, turns the switch off at 0%, and restores 100% when turned on', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    const renderWith = async (overrides: Partial<PopupState>) => {
      await act(async () => {
        root.render(<SettingsView state={{ ...DEFAULT_POPUP_STATE, ...overrides }} updateState={updateState} />);
      });
    };
    const translateCard = () => container.querySelector('[data-kites-control="translateButton"]') as HTMLElement;
    const readerCard = () => container.querySelector('[data-kites-control="readerPill"]') as HTMLElement;

    await renderWith({ translateButtonOpacity: 50, readerPillOpacity: 25 });
    await openSettingsTab(container, 'Reading');
    expect(translateCard().querySelector('[data-kites-opacity-state]')?.textContent).toBe('Faint');
    expect(
      container.querySelector<HTMLInputElement>('#translate-button-opacity')?.getAttribute('aria-valuetext')
    ).toBe('50% (Faint)');
    expect(
      translateCard().querySelector<HTMLElement>('[data-kites-opacity-preview="translateButton"]')?.style.opacity
    ).toBe('0.5');
    expect(readerCard().querySelector('[data-kites-opacity-state]')?.textContent).toBe('Dim');
    expect(
      readerCard().querySelector<HTMLElement>('[data-kites-opacity-preview="readerPill"]')?.style.opacity
    ).toBe('0.25');

    await renderWith({ translateButtonOpacity: 25 });
    expect(translateCard().querySelector('[data-kites-opacity-state]')?.textContent).toBe('Dim');
    expect(
      translateCard().querySelector<HTMLElement>('[data-kites-opacity-preview="translateButton"]')?.style.opacity
    ).toBe('0.25');

    await renderWith({ showTranslateButton: false, translateButtonOpacity: 50 });
    expect(container.querySelector<HTMLButtonElement>('#show-translate-button')?.getAttribute('aria-checked')).toBe('false');
    expect(container.querySelector<HTMLInputElement>('#translate-button-opacity')?.disabled).toBe(true);
    expect(translateCard().querySelector('[data-kites-opacity-state]')?.textContent).toBe('Hidden');

    await renderWith({ showReaderPill: false, readerPillOpacity: 50 });
    expect(container.querySelector<HTMLButtonElement>('#show-reader-pill')?.getAttribute('aria-checked')).toBe('false');
    expect(container.querySelector<HTMLInputElement>('#reader-pill-opacity')?.disabled).toBe(true);
    expect(readerCard().querySelector('[data-kites-opacity-state]')?.textContent).toBe('Hidden');

    await renderWith({ translateButtonOpacity: 0 });
    expect(translateCard().querySelector('[data-kites-opacity-state]')?.textContent).toBe('Hidden');
    expect(container.querySelector<HTMLButtonElement>('#show-translate-button')?.getAttribute('aria-checked')).toBe('false');

    updateState.mockClear();
    await renderWith({ translateButtonOpacity: 50 });
    const slider = container.querySelector<HTMLInputElement>('#translate-button-opacity')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '0');
    await act(async () => {
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(updateState).toHaveBeenCalledWith({ translateButtonOpacity: 0, showTranslateButton: false });

    updateState.mockClear();
    await renderWith({ showTranslateButton: false, translateButtonOpacity: 0 });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('#show-translate-button')?.click();
    });
    expect(updateState).toHaveBeenCalledWith({ showTranslateButton: true, translateButtonOpacity: 100 });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('opens the Custom API form with its restored draft from initial navigation props', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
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
    (globalThis as any).chrome.storage = {
      local: {
        get: vi.fn(async () => ({ customApiDraft: drafts })),
        set: vi.fn(async () => undefined),
        remove: vi.fn(async () => undefined),
      },
    };

    await act(async () => {
      root.render(
        <SettingsView
          state={DEFAULT_POPUP_STATE}
          updateState={vi.fn()}
          initialPane="advanced"
          initialPanel="api"
          initialDraftTarget="new"
        />
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect((container.querySelector('#settings-panel-advanced') as HTMLElement | null)?.hidden).toBe(false);
    expect(container.textContent).toContain('Manage Custom APIs');
    expect(
      (container.querySelector('input[placeholder="e.g. gpt-4o or claude-3-5-sonnet"]') as HTMLInputElement | null)?.value
    ).toBe('deepseek-chat');
    expect(
      (container.querySelector('input[placeholder="https://openrouter.ai/api/v1"]') as HTMLInputElement | null)?.value
    ).toBe('https://api.deepseek.com/v1');

    await act(async () => {
      root.unmount();
    });
    delete (globalThis as any).chrome.storage;
    container.remove();
  });

  it('offers auto plus every supported UI language and shows the detected language while auto', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={updateState} />);
    });

    const select = container.querySelector('#ui-language') as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(select.getAttribute('aria-label')).toBe('Interface language');
    expect(container.querySelector('h3')?.textContent).toBe('Interface language');
    expect(container.textContent?.match(/Interface language/g)).toHaveLength(1);
    expect(select.value).toBe('auto');
    expect(Array.from(select.options).map((option) => [option.value, option.textContent])).toEqual([
      ['auto', 'Auto (follow browser)'],
      ['en', 'English'],
      ['vi', 'Tiếng Việt'],
      ['zh-CN', '简体中文'],
      ['ja', '日本語'],
      ['ko', '한국어'],
      ['es', 'Español'],
      ['pt-BR', 'Português (Brasil)'],
      ['id', 'Bahasa Indonesia'],
    ]);
    expect(container.querySelector('#ui-language-detected')?.textContent).toBe('Detected: English');
    expect(select.getAttribute('aria-describedby')).toBe('ui-language-detected');

    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'vi');
    await act(async () => {
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(updateState).toHaveBeenCalledWith({ uiLanguage: 'vi' });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('hides the detected line for an explicit language and re-renders when the active language changes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <SettingsView state={{ ...DEFAULT_POPUP_STATE, uiLanguage: 'vi' }} updateState={vi.fn()} />
      );
    });

    const select = container.querySelector('#ui-language') as HTMLSelectElement;
    expect(select.value).toBe('vi');
    expect(container.querySelector('#ui-language-detected')).toBeNull();
    expect(select.getAttribute('aria-describedby')).toBeNull();

    await act(async () => {
      applyUiLanguageSetting('vi');
    });
    expect(select.getAttribute('aria-label')).toBe('Ngôn ngữ giao diện');
    expect(container.querySelector('#settings-panel-engines h3')?.textContent).toBe('Ngôn ngữ giao diện');
    expect(container.querySelector('#settings-panel-engines')?.textContent?.match(/Ngôn ngữ giao diện/g)).toHaveLength(1);
    expect(container.querySelector('#ui-language option[value="auto"]')?.textContent).toBe(
      'Tự động (theo trình duyệt)'
    );

    await act(async () => {
      applyUiLanguageSetting('zh-CN');
    });
    expect(select.getAttribute('aria-label')).toBe('界面语言');
    expect(container.querySelector('#settings-panel-engines h3')?.textContent).toBe('界面语言');
    expect(container.querySelector('#settings-panel-engines')?.textContent?.match(/界面语言/g)).toHaveLength(1);
    expect(container.querySelector('#ui-language option[value="auto"]')?.textContent).toBe(
      '自动（跟随浏览器）'
    );

    await act(async () => {
      applyUiLanguageSetting('ja');
    });
    expect(select.getAttribute('aria-label')).toBe('表示言語');
    expect(container.querySelector('#settings-panel-engines h3')?.textContent).toBe('表示言語');
    expect(container.querySelector('#settings-panel-engines')?.textContent?.match(/表示言語/g)).toHaveLength(1);
    expect(container.querySelector('#ui-language option[value="auto"]')?.textContent).toBe(
      '自動（ブラウザに従う）'
    );

    await act(async () => {
      applyUiLanguageSetting('pt-BR');
    });
    expect(select.getAttribute('aria-label')).toBe('Idioma da interface');
    expect(container.querySelector('#settings-panel-engines h3')?.textContent).toBe('Idioma da interface');
    expect(container.querySelector('#settings-panel-engines')?.textContent?.match(/Idioma da interface/g)).toHaveLength(1);
    expect(container.querySelector('#ui-language option[value="auto"]')?.textContent).toBe(
      'Automático (seguir navegador)'
    );

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it.each([
    { label: 'Configure Fallback Chain', marker: 'Waterfall Fallback Chain' },
    { label: 'Name Dictionary', marker: 'Translation Glossary' },
    { label: 'Site Rules & Domains', marker: 'Disabled Sites (0)' },
  ])('opens the $label panel and closes it via the back button', async ({ label, marker }) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={vi.fn()} />);
    });
    await openSettingsTab(container, 'Advanced');

    const openButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes(label)
    )!;
    await act(async () => {
      openButton.click();
    });
    expect(container.textContent).toContain(marker);

    const backButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Advanced' && button.getAttribute('role') !== 'tab'
    )!;
    expect(backButton).toBeDefined();
    await act(async () => {
      backButton.click();
    });
    expect(container.textContent).not.toContain(marker);
    expect(container.textContent).toContain('Manage Custom APIs');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('updates historyRetention when the retention select changes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={updateState} />);
    });
    await openSettingsTab(container, 'Reading');

    const select = container.querySelector<HTMLSelectElement>('#history-retention')!;
    expect(select.value).toBe('1week');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, '1month');
    await act(async () => {
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(updateState).toHaveBeenCalledWith({ historyRetention: '1month' });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('switches manual mode back to hover', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <SettingsView
          state={{ ...DEFAULT_POPUP_STATE, manualMode: 'persistent' }}
          updateState={updateState}
        />
      );
    });
    await openSettingsTab(container, 'Reading');

    const hoverButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Hover'
    )!;
    await act(async () => {
      hoverButton.click();
    });
    expect(updateState).toHaveBeenCalledWith({ manualMode: 'hover' });

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('wraps to the last pane on ArrowLeft and ignores ArrowUp and ArrowDown', async () => {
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
    const engines = tab('Engines')!;
    expect(engines.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      engines.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(tab('Engines')?.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      engines.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(tab('Engines')?.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      engines.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(tab('Advanced')?.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it.each([
    { stored: 0, clamped: 1 },
    { stored: 9, clamped: 5 },
  ])('clamps the displayed concurrency for stored value $stored', async ({ stored, clamped }) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <SettingsView
          state={{ ...DEFAULT_POPUP_STATE, concurrency: stored }}
          updateState={vi.fn()}
        />
      );
    });
    await openSettingsTab(container, 'Advanced');

    const slider = container.querySelector<HTMLInputElement>('#max-queue-capacity')!;
    expect(slider.value).toBe(String(clamped));
    expect(slider.getAttribute('aria-valuetext')).toBe(`${clamped} of 5`);
    const label = container.querySelector('label[for="max-queue-capacity"]')!;
    const display = label.parentElement?.parentElement?.lastElementChild?.textContent;
    expect(display).toBe(String(clamped));

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('uses one label per meaning in the Reading sections', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={vi.fn()} />);
    });
    await openSettingsTab(container, 'Reading');

    const reading = container.querySelector('#settings-panel-reading') as HTMLElement;
    const headings = Array.from(reading.querySelectorAll('h3')).map((heading) => heading.textContent);
    expect(headings).toEqual(['Selection', 'Floating Controls', 'History']);
    expect(reading.textContent).not.toContain('Manual Selection Method');
    expect(reading.querySelector('label[for="history-retention"]')?.textContent).toBe('Auto-delete');
    expect(reading.textContent).not.toContain('Auto-delete History');
    expect(reading.textContent).not.toContain('Sound Effects');
    const soundLabel = reading.querySelector<HTMLLabelElement>('label[for="sfx-policy"]');
    const sfxSelect = reading.querySelector<HTMLSelectElement>('#sfx-policy');
    expect(soundLabel?.textContent).toBe('Sound');
    expect(soundLabel?.control).toBe(sfxSelect);
    expect(sfxSelect?.getAttribute('aria-label')).toBeNull();
    expect(sfxSelect?.getAttribute('aria-describedby')).toBe('sfx-policy-description');
    expect(reading.querySelector('#sfx-policy-description')?.textContent).toContain(
      'Sound effects stay as drawn.'
    );
    expect(reading.textContent).toContain('Keyboard Shortcuts');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('uses one label per meaning in the Advanced pane', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={vi.fn()} />);
    });
    await openSettingsTab(container, 'Advanced');

    const advanced = container.querySelector('#settings-panel-advanced') as HTMLElement;
    expect(advanced.querySelector('label[for="max-queue-capacity"]')?.textContent).toBe('Max Capacity');
    expect(advanced.textContent).not.toContain('Max Queue Capacity');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});

describe('SettingsView Story context placement', () => {
  it('lists Story context in Advanced -> Integrations with scope labels and the feature toggle off by default', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<SettingsView state={DEFAULT_POPUP_STATE} updateState={vi.fn()} />);
    });
    await openSettingsTab(container, 'Reading');
    expect(container.querySelector('#settings-panel-reading')?.textContent).not.toContain('Story context');

    await openSettingsTab(container, 'Advanced');
    const advanced = container.querySelector('#settings-panel-advanced') as HTMLElement;
    expect(advanced.textContent).toContain('Story context');
    expect(advanced.textContent).toContain('This chapter / this Studio project only');
    expect(advanced.textContent).toContain('Applies to all images');

    const storyContextRow = Array.from(advanced.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Story context')
    ) as HTMLButtonElement | undefined;
    expect(storyContextRow).toBeDefined();
    await act(async () => {
      storyContextRow!.click();
    });

    const toggle = advanced.querySelector<HTMLButtonElement>('#story-context-feature-toggle');
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    expect(advanced.querySelector('#story-context-feature-label')?.textContent).toBe('Enable');
    expect(advanced.textContent).not.toContain('Enable Story context');
    expect(advanced.querySelector('textarea[aria-label="Chapter story context"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  /**
   * Renders SettingsView and opens the Story context integration panel.
   *
   * @param state - Popup state to render.
   * @param updateState - State update callback.
   * @returns The rendered container, root, and Advanced pane element.
   */
  async function renderStoryContext(state: PopupState, updateState = vi.fn()) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<SettingsView state={state} updateState={updateState} />);
    });
    await openSettingsTab(container, 'Advanced');
    const advanced = container.querySelector('#settings-panel-advanced') as HTMLElement;
    const storyContextRow = Array.from(advanced.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Story context')
    ) as HTMLButtonElement;
    await act(async () => {
      storyContextRow.click();
    });
    return { container, root, advanced };
  }

  it('opens Manage Custom APIs from the Story context engine status action', async () => {
    const { container, root, advanced } = await renderStoryContext({
      ...DEFAULT_POPUP_STATE,
      storyContextFeatureEnabled: true,
      activeEngineId: 'gg-translate',
      customApis: [],
    });
    const status = advanced.querySelector('[data-story-context-engine-status="unsupported"]')!;
    expect(status.textContent).toContain('Active engine: Google Translate.');
    const manageButton = Array.from(status.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Manage Custom APIs',
    ) as HTMLButtonElement;
    await act(async () => {
      manageButton.click();
    });
    expect(advanced.textContent).toContain('No custom APIs configured.');
    expect(advanced.querySelector('#story-context-feature-toggle')).toBeNull();
    await act(async () => root.unmount());
    container.remove();
  });

  it('opens the active API edit form from the Story context engine status action', async () => {
    const api: CustomApiConfig = {
      id: 'api-1',
      provider: 'openai',
      modelName: 'gpt-4o',
      apiKey: 'key',
      storyContextEnabled: false,
    };
    const { container, root, advanced } = await renderStoryContext({
      ...DEFAULT_POPUP_STATE,
      storyContextFeatureEnabled: true,
      activeEngineId: 'api-1',
      customApis: [api],
    });
    const status = advanced.querySelector('[data-story-context-engine-status="api-off"]')!;
    const editButton = Array.from(status.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Edit API',
    ) as HTMLButtonElement;
    await act(async () => {
      editButton.click();
    });
    expect(advanced.textContent).toContain('Save Changes');
    expect(Array.from(advanced.querySelectorAll('input')).some((input) => input.value === 'gpt-4o')).toBe(true);
    await act(async () => root.unmount());
    container.remove();
  });

  it('switches the active engine to an opted-in API from the Story context status action', async () => {
    const api: CustomApiConfig = {
      id: 'api-1',
      provider: 'openai',
      modelName: 'gpt-4o',
      apiKey: 'key',
      storyContextEnabled: true,
    };
    const updateState = vi.fn();
    const { container, root, advanced } = await renderStoryContext(
      {
        ...DEFAULT_POPUP_STATE,
        storyContextFeatureEnabled: true,
        activeEngineId: 'gg-translate',
        customApis: [api],
      },
      updateState,
    );
    const status = advanced.querySelector('[data-story-context-engine-status="unsupported"]')!;
    const switchButton = Array.from(status.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Switch to openai/gpt-4o',
    ) as HTMLButtonElement;
    await act(async () => {
      switchButton.click();
    });
    expect(updateState).toHaveBeenCalledWith({ activeEngineId: 'api-1' });
    await act(async () => root.unmount());
    container.remove();
  });
});
