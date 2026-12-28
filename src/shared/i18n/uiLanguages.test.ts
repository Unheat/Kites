import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_UI_LANGUAGE_SETTING,
  FALLBACK_UI_LANGUAGE,
  UI_LANGUAGES,
  UI_LANGUAGE_SETTINGS,
  detectBrowserLanguage,
  getUiLanguageLabel,
  isUiLanguageSetting,
  normalizeUiLanguage,
  resolveUiLanguage,
} from './uiLanguages';

const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome');

/**
 * Replaces the global `chrome` object for one test.
 * @param value - Fake extension API object, or undefined to remove the global.
 */
function setChrome(value: unknown): void {
  Object.defineProperty(globalThis, 'chrome', {
    value,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  if (originalChromeDescriptor) {
    Object.defineProperty(globalThis, 'chrome', originalChromeDescriptor);
  } else {
    delete (globalThis as Record<string, unknown>).chrome;
  }
});

describe('UI language catalog', () => {
  it('ships all supported languages in dropdown order', () => {
    expect(UI_LANGUAGES.map((language) => language.id)).toEqual([
      'en',
      'vi',
      'zh-CN',
      'ja',
      'ko',
      'es',
      'pt-BR',
      'id',
    ]);
    expect(UI_LANGUAGES.map((language) => language.label)).toEqual([
      'English',
      'Tiếng Việt',
      '简体中文',
      '日本語',
      '한국어',
      'Español',
      'Português (Brasil)',
      'Bahasa Indonesia',
    ]);
    expect(UI_LANGUAGE_SETTINGS).toEqual(['auto', 'en', 'vi', 'zh-CN', 'ja', 'ko', 'es', 'pt-BR', 'id']);
    expect(DEFAULT_UI_LANGUAGE_SETTING).toBe('auto');
    expect(FALLBACK_UI_LANGUAGE).toBe('en');
  });

  it('returns endonym labels for supported languages', () => {
    expect(getUiLanguageLabel('en')).toBe('English');
    expect(getUiLanguageLabel('vi')).toBe('Tiếng Việt');
    expect(getUiLanguageLabel('zh-CN')).toBe('简体中文');
    expect(getUiLanguageLabel('ja')).toBe('日本語');
    expect(getUiLanguageLabel('ko')).toBe('한국어');
    expect(getUiLanguageLabel('es')).toBe('Español');
    expect(getUiLanguageLabel('pt-BR')).toBe('Português (Brasil)');
    expect(getUiLanguageLabel('id')).toBe('Bahasa Indonesia');
  });

  it.each(['auto', 'en', 'vi', 'zh-CN', 'ja', 'ko', 'es', 'pt-BR', 'id'])(
    'accepts %s as a stored setting',
    (value) => {
      expect(isUiLanguageSetting(value)).toBe(true);
    }
  );

  it.each([
    'zh',
    'zh-TW',
    'EN',
    'vi-VN',
    'pt',
    'pt-PT',
    'ja-JP',
    'ko-KR',
    'es-ES',
    'in',
    'id-ID',
    '',
    null,
    undefined,
    1,
    {},
  ])('rejects %s as a stored setting', (value) => {
    expect(isUiLanguageSetting(value)).toBe(false);
  });
});

describe('normalizeUiLanguage', () => {
  it.each([
    ['vi', 'vi'],
    ['vi-VN', 'vi'],
    ['vi_VN', 'vi'],
    ['VI-vn', 'vi'],
    ['zh', 'zh-CN'],
    ['zh-CN', 'zh-CN'],
    ['zh_CN', 'zh-CN'],
    ['zh-Hans', 'zh-CN'],
    ['zh-Hans-CN', 'zh-CN'],
    ['zh-SG', 'zh-CN'],
    ['zh-TW', 'zh-CN'],
    ['zh-HK', 'zh-CN'],
    ['zh-MO', 'zh-CN'],
    ['zh-Hant', 'zh-CN'],
    ['zh-Hant-TW', 'zh-CN'],
    ['ja', 'ja'],
    ['ja-JP', 'ja'],
    ['ja_JP', 'ja'],
    ['JA-jp', 'ja'],
    ['ko', 'ko'],
    ['ko-KR', 'ko'],
    ['ko_KR', 'ko'],
    ['es', 'es'],
    ['es-ES', 'es'],
    ['es-MX', 'es'],
    ['es_419', 'es'],
    ['es-AR', 'es'],
    ['pt', 'pt-BR'],
    ['pt-BR', 'pt-BR'],
    ['pt_BR', 'pt-BR'],
    ['pt-PT', 'pt-BR'],
    ['pt-AO', 'pt-BR'],
    ['id', 'id'],
    ['id-ID', 'id'],
    ['id_ID', 'id'],
    ['in', 'id'],
    ['in-ID', 'id'],
    ['in_ID', 'id'],
    ['en', 'en'],
    ['en-US', 'en'],
    ['en_GB', 'en'],
  ])('maps %s to %s', (raw, expected) => {
    expect(normalizeUiLanguage(raw)).toBe(expected);
  });

  it.each(['fr', 'fr-FR', 'de-DE', 'ru-RU', 'ar', '', '   ', null, undefined])(
    'falls back to English for %s',
    (raw) => {
      expect(normalizeUiLanguage(raw)).toBe('en');
    }
  );
});

describe('resolveUiLanguage', () => {
  it.each(['en', 'vi', 'zh-CN', 'ja', 'ko', 'es', 'pt-BR', 'id'] as const)(
    'lets explicit %s win over the browser locale',
    (setting) => {
      expect(resolveUiLanguage(setting, 'vi-VN')).toBe(setting);
      expect(resolveUiLanguage(setting, 'zh-TW')).toBe(setting);
      expect(resolveUiLanguage(setting, 'fr-FR')).toBe(setting);
    }
  );

  it('follows the browser locale when the setting is auto', () => {
    expect(resolveUiLanguage('auto', 'vi-VN')).toBe('vi');
    expect(resolveUiLanguage('auto', 'zh-TW')).toBe('zh-CN');
    expect(resolveUiLanguage('auto', 'ja-JP')).toBe('ja');
    expect(resolveUiLanguage('auto', 'ko-KR')).toBe('ko');
    expect(resolveUiLanguage('auto', 'es-MX')).toBe('es');
    expect(resolveUiLanguage('auto', 'pt-PT')).toBe('pt-BR');
    expect(resolveUiLanguage('auto', 'in-ID')).toBe('id');
    expect(resolveUiLanguage('auto', 'en-GB')).toBe('en');
    expect(resolveUiLanguage('auto', 'fr-FR')).toBe('en');
  });

  it('treats missing or invalid settings as auto', () => {
    expect(resolveUiLanguage(undefined, 'vi-VN')).toBe('vi');
    expect(resolveUiLanguage(null, 'zh-CN')).toBe('zh-CN');
    expect(resolveUiLanguage('klingon', 'vi-VN')).toBe('vi');
    expect(resolveUiLanguage(42, 'fr-FR')).toBe('en');
  });

  it('detects the browser locale when no override is passed', () => {
    setChrome({ i18n: { getUILanguage: () => 'vi-VN' } });
    expect(resolveUiLanguage('auto')).toBe('vi');
  });
});

describe('detectBrowserLanguage', () => {
  it('prefers chrome.i18n.getUILanguage over navigator.language', () => {
    setChrome({ i18n: { getUILanguage: () => 'zh-CN' } });
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('vi-VN');
    expect(detectBrowserLanguage()).toBe('zh-CN');
  });

  it('falls back to navigator.language when chrome.i18n is unavailable', () => {
    setChrome(undefined);
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('vi-VN');
    expect(detectBrowserLanguage()).toBe('vi-VN');
  });

  it('falls back to navigator.language when chrome.i18n.getUILanguage throws', () => {
    setChrome({ i18n: { getUILanguage: () => { throw new Error('no i18n'); } } });
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-TW');
    expect(detectBrowserLanguage()).toBe('zh-TW');
  });

  it('returns English when no browser locale is available', () => {
    setChrome(undefined);
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('');
    expect(detectBrowserLanguage()).toBe('en');
  });
});
