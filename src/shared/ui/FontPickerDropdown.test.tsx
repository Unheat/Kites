import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FontPickerDropdown } from './FontPickerDropdown';
import { downloadCatalogFont, importFontFile } from '../fontLibrary';
import { applyUiLanguageSetting } from '../i18n';

/** Builds a coded font-library rejection like the real FontLibraryError. */
function codedFontError(code: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error('raw internal detail'), { code, ...extra });
}

// Library mock resolves asynchronously with an installed face, replaying the live
// sequence that previously crashed the picker: open → installed resolves → items
// change → search index rebuilt. MiniSearch.add throws on duplicate ids, so the
// old addAll-on-items-change pattern unmounted the whole popup.
const listLibraryMock = vi.fn(async () => ({
  installed: [{ id: 'bangers', family: 'Bangers', label: 'Bangers', source: 'catalog' as const }],
  pending: [],
}));

vi.mock('../fontLibrary', () => ({
  listLibrary: (...args: unknown[]) => listLibraryMock(...(args as [])),
  downloadCatalogFont: vi.fn(),
  importFontFile: vi.fn(),
  deleteFont: vi.fn(),
  ensureFontsRegistered: vi.fn(async () => undefined),
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.mocked(downloadCatalogFont).mockReset();
  vi.mocked(importFontFile).mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  listLibraryMock.mockClear();
  applyUiLanguageSetting('en');
});

/** Changes a controlled input through its native setter and input event. */
function fillInput(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Renders the picker, opens it, and flushes the async library refresh. */
async function openPicker(onSelect: (selection: unknown) => void = () => {}): Promise<void> {
  await act(async () => {
    root.render(
      <FontPickerDropdown
        variant="popup"
        ariaLabel="Font"
        selection={{ type: 'preset', presetId: 'standard' }}
        onSelect={onSelect as any}
      />,
    );
  });
  const trigger = container.querySelector('button[aria-label="Font"]') as HTMLButtonElement;
  await act(async () => { trigger.click(); });
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await Promise.resolve(); });
}

describe('FontPickerDropdown', () => {
  it('survives the async library refresh after opening and lists installed faces', async () => {
    await openPicker();

    // The picker did not unmount its host (no duplicate-id index crash)…
    expect(container.querySelector('input[placeholder="Search fonts…"]')).not.toBeNull();
    // …and the installed face plus catalog entries are listed.
    expect(container.textContent).toContain('Bangers');
    expect(container.textContent).toContain('Comic Neue');
    expect(container.textContent).toContain('Comic Relief');
    expect(container.textContent).toContain('Klee One');
  });

  it('shows the real download size and license for new catalog entries', async () => {
    await openPicker();
    expect(container.textContent).toContain('12 KB · OFL');
    expect(container.textContent).toContain('17 KB · Apache-2.0');
    expect(container.textContent).toContain('8520 KB · OFL');
  });

  it('downloads a catalog entry and selects its family', async () => {
    const onSelect = vi.fn();
    vi.mocked(downloadCatalogFont).mockResolvedValueOnce({
      id: 'comic-relief', family: 'Comic Relief', label: 'Comic Relief', source: 'catalog',
    });
    await openPicker(onSelect);
    const download = container.querySelector('button[aria-label="Download Comic Relief"]') as HTMLButtonElement;

    await act(async () => { download.click(); });
    await act(async () => { await Promise.resolve(); });

    expect(downloadCatalogFont).toHaveBeenCalledWith(expect.objectContaining({ id: 'comic-relief', family: 'Comic Relief' }));
    expect(onSelect).toHaveBeenCalledWith({ type: 'family', family: 'Comic Relief' });
  });

  it('filters items by search query and shows a no-match message', async () => {
    await openPicker();
    const search = container.querySelector('input[placeholder="Search fonts…"]') as HTMLInputElement;

    await act(async () => { fillInput(search, 'Comic'); });
    expect(container.textContent).toContain('Comic Neue');
    expect(container.textContent).not.toContain('Bangers');

    await act(async () => { fillInput(search, 'zzzz'); });
    expect(container.textContent).toContain('No fonts match “zzzz”.');
  });

  it('localizes a catalog download integrity failure and re-enables the download button', async () => {
    vi.mocked(downloadCatalogFont).mockRejectedValueOnce(codedFontError('integrity-failed'));
    await openPicker();
    const download = container.querySelector('button[aria-label="Download Comic Neue"]') as HTMLButtonElement;

    await act(async () => { download.click(); });
    await act(async () => { await Promise.resolve(); });

    expect(container.textContent).toContain('The downloaded font failed its integrity check and was not installed.');
    expect(container.textContent).not.toContain('raw internal detail');
    expect((container.querySelector('button[aria-label="Download Comic Neue"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('localizes HTTP download failures with the status code', async () => {
    vi.mocked(downloadCatalogFont).mockRejectedValueOnce(codedFontError('http-error', { status: 404 }));
    await openPicker();
    const download = container.querySelector('button[aria-label="Download Comic Neue"]') as HTMLButtonElement;

    await act(async () => { download.click(); });
    await act(async () => { await Promise.resolve(); });

    expect(container.textContent).toContain('Could not download the font (HTTP 404).');
    expect(container.textContent).not.toContain('raw internal detail');
  });

  it('localizes an import failure without interpolating browser error text', async () => {
    vi.mocked(importFontFile).mockRejectedValueOnce(codedFontError('invalid-font'));
    await openPicker();
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['bad'], 'broken.ttf', { type: 'font/ttf' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => { await Promise.resolve(); });

    expect(container.textContent).toContain('That file is not a valid font.');
    expect(container.textContent).not.toContain('raw internal detail');
  });

  it('uses a localized generic fallback for uncoded errors', async () => {
    vi.mocked(downloadCatalogFont).mockRejectedValueOnce(new Error('raw browser failure'));
    vi.mocked(importFontFile).mockRejectedValueOnce(new Error('raw parser failure'));
    await openPicker();
    const download = container.querySelector('button[aria-label="Download Comic Neue"]') as HTMLButtonElement;

    await act(async () => { download.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain('Could not download that font.');
    expect(container.textContent).not.toContain('raw browser failure');

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['bad'], 'broken.ttf', { type: 'font/ttf' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain('Could not load that file as a font.');
    expect(container.textContent).not.toContain('raw parser failure');
  });

  it('renders font import errors in the active UI language', async () => {
    applyUiLanguageSetting('vi');
    vi.mocked(importFontFile).mockRejectedValueOnce(codedFontError('invalid-font'));
    await openPicker();
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['bad'], 'broken.ttf', { type: 'font/ttf' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => { await Promise.resolve(); });

    expect(container.textContent).toContain('Tệp đó không phải là phông chữ hợp lệ.');
  });

  it('reports the selected preset or installed family and closes the panel', async () => {
    const onSelect = vi.fn();
    await openPicker(onSelect);

    const installedRow = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Bangers')) as HTMLButtonElement;
    await act(async () => { installedRow.click(); });
    expect(onSelect).toHaveBeenCalledWith({ type: 'family', family: 'Bangers' });
    expect(container.querySelector('input[placeholder="Search fonts…"]')).toBeNull();

    await act(async () => {
      (container.querySelector('button[aria-label="Font"]') as HTMLButtonElement).click();
    });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); });
    const presetRow = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Wild Words')) as HTMLButtonElement;
    await act(async () => { presetRow.click(); });
    expect(onSelect).toHaveBeenCalledWith({ type: 'preset', presetId: 'comic' });
  });
});
