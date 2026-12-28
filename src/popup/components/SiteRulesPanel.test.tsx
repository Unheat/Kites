// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import SiteRulesPanel from './SiteRulesPanel';
import { DEFAULT_POPUP_STATE, type PopupState } from '../../shared/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const setFieldValue = (field: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('SiteRulesPanel UI', () => {
  let roots: Array<ReturnType<typeof createRoot>> = [];

  beforeEach(async () => {
    document.body.innerHTML = '';
    await act(async () => {
      roots.forEach((root) => {
        try {
          root.unmount();
        } catch {}
      });
    });
    roots = [];
  });

  it('renders disabled domains tab and allows adding and removing domains', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    const updateState = vi.fn();
    const onClose = vi.fn();
    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      disabledDomains: ['mangadex.org'],
    };

    await act(async () => {
      root.render(
        <SiteRulesPanel state={state} updateState={updateState} onClose={onClose} />
      );
    });

    expect(container.textContent).toContain('Site Rules & Domains');
    expect(container.textContent).toContain('mangadex.org');

    const input = container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(input).toBeDefined();

    await act(async () => {
      setFieldValue(input, 'bato.to');
    });

    const addBtn = container.querySelector('button[title="Add to disabled sites"]') as HTMLButtonElement;
    expect(addBtn).toBeDefined();
    await act(async () => {
      addBtn.click();
    });
    expect(updateState).toHaveBeenCalledWith({ disabledDomains: ['mangadex.org', 'bato.to'] });

    const removeBtn = container.querySelector('button[title="Re-enable domain"]') as HTMLButtonElement;
    expect(removeBtn).toBeDefined();
    await act(async () => {
      removeBtn.click();
    });

    expect(updateState).toHaveBeenCalledWith({ disabledDomains: [] });
  });

  it('allows switching to Custom Selectors tab and managing rules', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    const updateState = vi.fn();
    const onClose = vi.fn();
    const state: PopupState = {
      ...DEFAULT_POPUP_STATE,
      siteRules: [
        { domain: 'mangadex.org', selector: '#readerarea img', enabled: true },
      ],
    };

    await act(async () => {
      root.render(
        <SiteRulesPanel state={state} updateState={updateState} onClose={onClose} />
      );
    });

    // Switch to Custom Selectors tab
    const tabButtons = container.querySelectorAll('button');
    const selectorsTabBtn = Array.from(tabButtons).find((b) => b.textContent?.includes('Custom Selectors'));
    expect(selectorsTabBtn).toBeDefined();

    await act(async () => {
      selectorsTabBtn?.click();
    });

    expect(container.textContent).toContain('mangadex.org');
    expect(container.textContent).toContain('#readerarea img');

    // Toggle rule
    const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox).toBeDefined();
    expect(checkbox.checked).toBe(true);

    await act(async () => {
      checkbox.click();
    });

    expect(updateState).toHaveBeenCalledWith({
      siteRules: [
        { domain: 'mangadex.org', selector: '#readerarea img', enabled: false },
      ],
    });
  });

  it('normalizes a disabled domain URL and clears the input after adding', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <SiteRulesPanel
          state={{ ...DEFAULT_POPUP_STATE, disabledDomains: ['mangadex.org'] }}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(async () => {
      setFieldValue(input, '  https://BATO.TO/path  ');
    });
    const addBtn = container.querySelector<HTMLButtonElement>('button[title="Add to disabled sites"]')!;
    expect(addBtn.disabled).toBe(false);
    await act(async () => {
      addBtn.click();
    });

    expect(updateState).toHaveBeenCalledWith({
      disabledDomains: ['mangadex.org', 'bato.to'],
    });
    expect(input.value).toBe('');
  });

  it('ignores adding a duplicate disabled domain and clears the input', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <SiteRulesPanel
          state={{ ...DEFAULT_POPUP_STATE, disabledDomains: ['mangadex.org'] }}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(async () => {
      setFieldValue(input, 'MANGADEX.ORG');
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[title="Add to disabled sites"]')!.click();
    });

    expect(updateState).not.toHaveBeenCalled();
    expect(input.value).toBe('');
  });

  it('adds a disabled domain when Enter is pressed', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <SiteRulesPanel
          state={{ ...DEFAULT_POPUP_STATE, disabledDomains: [] }}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const input = container.querySelector<HTMLInputElement>('input[type="text"]')!;
    await act(async () => {
      setFieldValue(input, 'bato.to');
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(updateState).toHaveBeenCalledWith({ disabledDomains: ['bato.to'] });
    expect(input.value).toBe('');
  });

  it('adds a custom selector rule for a new domain', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <SiteRulesPanel
          state={{ ...DEFAULT_POPUP_STATE, siteRules: [] }}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const selectorsTab = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Custom Selectors')
    )!;
    await act(async () => {
      selectorsTab.click();
    });

    const domainInput = container.querySelector<HTMLInputElement>('input[placeholder="Domain (e.g. mangadex.org)"]')!;
    const selectorInput = container.querySelector<HTMLInputElement>('input[placeholder="CSS Selector (e.g. #readerarea img)"]')!;
    await act(async () => {
      setFieldValue(domainInput, '  https://MANGADEX.org/chapter  ');
      setFieldValue(selectorInput, '  #readerarea img  ');
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[title="Save site selector rule"]')!.click();
    });

    expect(updateState).toHaveBeenCalledWith({
      siteRules: [{ domain: 'mangadex.org', selector: '#readerarea img', enabled: true }],
    });
    expect(domainInput.value).toBe('');
    expect(selectorInput.value).toBe('');
  });

  it('adds a custom selector rule when Enter is pressed in the selector input', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <SiteRulesPanel
          state={{ ...DEFAULT_POPUP_STATE, siteRules: [] }}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const selectorsTab = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Custom Selectors')
    )!;
    await act(async () => {
      selectorsTab.click();
    });

    const domainInput = container.querySelector<HTMLInputElement>('input[placeholder="Domain (e.g. mangadex.org)"]')!;
    const selectorInput = container.querySelector<HTMLInputElement>('input[placeholder="CSS Selector (e.g. #readerarea img)"]')!;
    await act(async () => {
      setFieldValue(domainInput, 'mangadex.org');
      setFieldValue(selectorInput, '#readerarea img');
    });
    await act(async () => {
      selectorInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(updateState).toHaveBeenCalledWith({
      siteRules: [{ domain: 'mangadex.org', selector: '#readerarea img', enabled: true }],
    });
  });

  it('replaces an existing selector rule for the same domain', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <SiteRulesPanel
          state={{
            ...DEFAULT_POPUP_STATE,
            siteRules: [{ domain: 'mangadex.org', selector: '#old img', enabled: false }],
          }}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const selectorsTab = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Custom Selectors')
    )!;
    await act(async () => {
      selectorsTab.click();
    });

    const domainInput = container.querySelector<HTMLInputElement>('input[placeholder="Domain (e.g. mangadex.org)"]')!;
    const selectorInput = container.querySelector<HTMLInputElement>('input[placeholder="CSS Selector (e.g. #readerarea img)"]')!;
    await act(async () => {
      setFieldValue(domainInput, 'MANGADEX.ORG');
      setFieldValue(selectorInput, '#new img');
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[title="Save site selector rule"]')!.click();
    });

    expect(updateState).toHaveBeenCalledWith({
      siteRules: [{ domain: 'mangadex.org', selector: '#new img', enabled: true }],
    });
  });

  it('rejects an invalid CSS selector without updating state', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <SiteRulesPanel
          state={{ ...DEFAULT_POPUP_STATE, siteRules: [] }}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const selectorsTab = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Custom Selectors')
    )!;
    await act(async () => {
      selectorsTab.click();
    });

    const domainInput = container.querySelector<HTMLInputElement>('input[placeholder="Domain (e.g. mangadex.org)"]')!;
    const selectorInput = container.querySelector<HTMLInputElement>('input[placeholder="CSS Selector (e.g. #readerarea img)"]')!;
    await act(async () => {
      setFieldValue(domainInput, 'mangadex.org');
      setFieldValue(selectorInput, 'div{');
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[title="Save site selector rule"]')!.click();
    });

    expect(updateState).not.toHaveBeenCalled();
    expect(domainInput.value).toBe('mangadex.org');
    expect(selectorInput.value).toBe('div{');
  });

  it('removes a custom selector rule', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <SiteRulesPanel
          state={{
            ...DEFAULT_POPUP_STATE,
            siteRules: [
              { domain: 'mangadex.org', selector: '#readerarea img', enabled: true },
              { domain: 'bato.to', selector: '.page img', enabled: true },
            ],
          }}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const selectorsTab = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Custom Selectors')
    )!;
    await act(async () => {
      selectorsTab.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[title="Delete rule"]')!.click();
    });

    expect(updateState).toHaveBeenCalledWith({
      siteRules: [{ domain: 'bato.to', selector: '.page img', enabled: true }],
    });
  });

  it('calls onClose when the close button is clicked', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <SiteRulesPanel state={DEFAULT_POPUP_STATE} updateState={vi.fn()} onClose={onClose} />
      );
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close site rules panel"]')!.click();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows empty states for disabled domains and custom selectors', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => {
      root.render(
        <SiteRulesPanel
          state={{ ...DEFAULT_POPUP_STATE, disabledDomains: [], siteRules: [] }}
          updateState={vi.fn()}
          onClose={vi.fn()}
        />
      );
    });

    expect(container.textContent).toContain(
      'No domains disabled. Kites is active on all supported pages.'
    );

    const selectorsTab = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Custom Selectors')
    )!;
    await act(async () => {
      selectorsTab.click();
    });
    expect(container.textContent).toContain(
      'No custom rules. Standard auto-detection and built-in manga presets are used.'
    );
  });
});
