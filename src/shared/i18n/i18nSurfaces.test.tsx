// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyUiLanguageSetting, useI18n } from './index';
import { useStoredUiLanguage } from './useStoredUiLanguage';
import { ShortcutsModal } from '../../studio/modals/ShortcutsModal';
import ChapterReaderFloatingPill from '../../content/ChapterReaderFloatingPill';
import { STORAGE_KEYS } from '../constants';
import enCatalog from '../../locales/en.json';
import viCatalog from '../../locales/vi.json';
import zhCatalog from '../../locales/zh-CN.json';
import jaCatalog from '../../locales/ja.json';
import koCatalog from '../../locales/ko.json';
import esCatalog from '../../locales/es.json';
import ptBrCatalog from '../../locales/pt-BR.json';
import idCatalog from '../../locales/id.json';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  applyUiLanguageSetting('en');
  delete (globalThis as { chrome?: unknown }).chrome;
  document.documentElement.lang = '';
  vi.restoreAllMocks();
});

describe('UI language surfaces', () => {
  it('renders Studio shortcuts in vi and zh-CN and updates live on language change', async () => {
    applyUiLanguageSetting('en');
    await act(async () => root.render(<ShortcutsModal onClose={() => {}} />));
    expect(container.textContent).toContain(enCatalog.studio.modals.shortcuts.title);
    expect(container.textContent).toContain(enCatalog.studio.modals.shortcuts.keys.topNubDrag);

    await act(async () => {
      applyUiLanguageSetting('vi');
      await Promise.resolve();
    });
    expect(container.textContent).toContain(viCatalog.studio.modals.shortcuts.title);
    expect(container.textContent).toContain(viCatalog.studio.modals.shortcuts.keys.topNubDrag);
    expect(container.textContent).toContain(viCatalog.studio.modals.shortcuts.items.rotate);

    await act(async () => {
      applyUiLanguageSetting('zh-CN');
      await Promise.resolve();
    });
    expect(container.textContent).toContain(zhCatalog.studio.modals.shortcuts.title);
    expect(container.textContent).toContain(zhCatalog.studio.modals.shortcuts.keys.topNubDrag);
    expect(container.textContent).toContain(zhCatalog.studio.modals.shortcuts.items.rotate);
  });

  it('renders the content reader pill in vi and zh-CN', async () => {
    applyUiLanguageSetting('vi');
    await act(async () => root.render(
      <ChapterReaderFloatingPill pageCount={3} opacity={100} onOpen={() => {}} onDismiss={() => {}} />
    ));
    expect(container.textContent).toContain(viCatalog.content.pill.open);
    expect(container.querySelector('button')?.getAttribute('title')).toBe(viCatalog.content.pill.openTitle);

    await act(async () => {
      applyUiLanguageSetting('zh-CN');
      await Promise.resolve();
    });
    expect(container.textContent).toContain(zhCatalog.content.pill.open);
    expect(container.querySelector('button')?.getAttribute('title')).toBe(zhCatalog.content.pill.openTitle);
  });

  it.each([
    ['ja', jaCatalog],
    ['ko', koCatalog],
    ['es', esCatalog],
    ['pt-BR', ptBrCatalog],
    ['id', idCatalog],
  ] as const)('renders Studio shortcuts and the reader pill in %s', async (language, catalog) => {
    applyUiLanguageSetting(language);
    await act(async () => root.render(<ShortcutsModal onClose={() => {}} />));
    expect(container.textContent).toContain(catalog.studio.modals.shortcuts.title);
    expect(container.textContent).toContain(catalog.studio.modals.shortcuts.keys.topNubDrag);
    expect(container.textContent).toContain(catalog.studio.modals.shortcuts.items.rotate);

    await act(async () => root.render(
      <ChapterReaderFloatingPill pageCount={3} opacity={100} onOpen={() => {}} onDismiss={() => {}} />
    ));
    expect(container.textContent).toContain(catalog.content.pill.open);
    expect(container.querySelector('button')?.getAttribute('title')).toBe(catalog.content.pill.openTitle);
  });

  it('applies the stored UI language setting and mirrors documentElement.lang', async () => {
    const listeners: Array<(changes: Record<string, { newValue?: unknown }>, area: string) => void> = [];
    const get = vi.fn((_key: string, callback: (data: Record<string, unknown>) => void) => {
      callback({ [STORAGE_KEYS.POPUP_STATE]: { uiLanguage: 'vi' } });
    });
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: { get },
        onChanged: {
          addListener: (listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void) => {
            listeners.push(listener);
          },
          removeListener: vi.fn(),
        },
      },
    };

    function Harness(): React.ReactElement {
      useStoredUiLanguage();
      const { t } = useI18n();
      return <span>{t('studio.layers.title')}</span>;
    }

    await act(async () => root.render(<Harness />));
    expect(get).toHaveBeenCalledWith(STORAGE_KEYS.POPUP_STATE, expect.any(Function));
    expect(document.documentElement.lang).toBe('vi');
    expect(container.textContent).toBe(viCatalog.studio.layers.title);

    await act(async () => {
      for (const listener of listeners) {
        listener({ [STORAGE_KEYS.POPUP_STATE]: { newValue: { uiLanguage: 'zh-CN' } } }, 'local');
      }
      await Promise.resolve();
    });
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(container.textContent).toBe(zhCatalog.studio.layers.title);
  });
});
