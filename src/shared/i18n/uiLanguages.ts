/**
 * Canonical UI-language catalog and locale resolution for the Kites interface.
 *
 * Single source of truth: the Settings language dropdown, the i18next runtime and the
 * manifest locale files derive their supported language set from this module.
 */

/**
 * Supported UI languages shipped with the extension, in dropdown order.
 *
 * English comes first as the fallback catalog, followed by the original Vietnamese and
 * Simplified Chinese catalogs in their existing order, then the later additions (Japanese,
 * Korean, Spanish, Brazilian Portuguese, Indonesian) in the order they were introduced.
 */
export const UI_LANGUAGES = [
  { id: 'en', label: 'English' },
  { id: 'vi', label: 'Tiếng Việt' },
  { id: 'zh-CN', label: '简体中文' },
  { id: 'ja', label: '日本語' },
  { id: 'ko', label: '한국어' },
  { id: 'es', label: 'Español' },
  { id: 'pt-BR', label: 'Português (Brasil)' },
  { id: 'id', label: 'Bahasa Indonesia' },
] as const;

/** Supported UI language code derived from {@link UI_LANGUAGES}. */
export type UiLanguage = (typeof UI_LANGUAGES)[number]['id'];

/** Stored UI language preference: an explicit language or `auto` (follow the browser). */
export type UiLanguageSetting = 'auto' | UiLanguage;

/** Every valid stored UI language setting, derived from the catalog. */
export const UI_LANGUAGE_SETTINGS: readonly UiLanguageSetting[] = [
  'auto',
  ...UI_LANGUAGES.map((language) => language.id),
];

/** Default stored setting; keeps following Chrome's UI language when it changes later. */
export const DEFAULT_UI_LANGUAGE_SETTING: UiLanguageSetting = 'auto';

/** Language rendered when the browser locale is unsupported or detection fails. */
export const FALLBACK_UI_LANGUAGE: UiLanguage = 'en';

/**
 * Checks whether a stored or supplied value is a valid UI language setting.
 *
 * @param value - Value read from storage, a form control or a message payload.
 * @returns True when the value is `auto` or one of the supported UI language codes.
 */
export function isUiLanguageSetting(value: unknown): value is UiLanguageSetting {
  return value === 'auto' || UI_LANGUAGES.some((language) => language.id === value);
}

/**
 * Normalizes a browser locale tag to a supported UI language.
 *
 * Vietnamese locales map to `vi`. Every Chinese locale maps to `zh-CN`: Simplified variants
 * (`zh-CN`, `zh-Hans`, `zh-SG`) directly, and Traditional variants (`zh-TW`, `zh-HK`, `zh-MO`,
 * `zh-Hant`) because Simplified Chinese is the only Chinese catalog shipped and is closer to
 * Traditional readers than the English fallback. Japanese (`ja*`), Korean (`ko*`), Spanish
 * (`es*`) and Indonesian (`id*`, plus the legacy `in` code) locales map to their single
 * catalogs. Every Portuguese locale (`pt`, `pt-BR`, `pt-PT`, `pt-*`) maps to `pt-BR` because
 * Brazilian Portuguese is the only Portuguese catalog shipped. English locales map to `en`;
 * every other locale falls back to English.
 *
 * @param raw - Raw locale tag such as `vi-VN`, `zh_CN`, `zh-Hant-TW`, `pt-PT`, `in-ID` or `en-US`.
 * @returns Supported UI language code.
 */
export function normalizeUiLanguage(raw: string | null | undefined): UiLanguage {
  if (typeof raw !== 'string') return FALLBACK_UI_LANGUAGE;
  const tag = raw.trim().toLowerCase().replace(/_/g, '-');
  if (!tag) return FALLBACK_UI_LANGUAGE;
  if (tag === 'vi' || tag.startsWith('vi-')) return 'vi';
  if (tag === 'zh' || tag.startsWith('zh-')) return 'zh-CN';
  if (tag === 'ja' || tag.startsWith('ja-')) return 'ja';
  if (tag === 'ko' || tag.startsWith('ko-')) return 'ko';
  if (tag === 'es' || tag.startsWith('es-')) return 'es';
  if (tag === 'pt' || tag.startsWith('pt-')) return 'pt-BR';
  if (tag === 'id' || tag.startsWith('id-') || tag === 'in' || tag.startsWith('in-')) return 'id';
  if (tag === 'en' || tag.startsWith('en-')) return 'en';
  return FALLBACK_UI_LANGUAGE;
}

/**
 * Detects the browser or extension UI locale tag.
 *
 * Prefers `chrome.i18n.getUILanguage()` (Chrome's own UI language), then `navigator.language`,
 * then English. Safe outside extension pages and in tests where `chrome.i18n` is absent.
 *
 * @returns Raw locale tag, or `en` when no browser locale is available.
 */
export function detectBrowserLanguage(): string {
  try {
    const chromeApi = (globalThis as { chrome?: { i18n?: { getUILanguage?: () => string } } }).chrome;
    const chromeLanguage = chromeApi?.i18n?.getUILanguage?.();
    if (typeof chromeLanguage === 'string' && chromeLanguage.trim()) return chromeLanguage;
  } catch {
    // Fall through to navigator.language when the extension API is unavailable.
  }
  if (typeof navigator !== 'undefined' && typeof navigator.language === 'string' && navigator.language.trim()) {
    return navigator.language;
  }
  return FALLBACK_UI_LANGUAGE;
}

/**
 * Resolves the effective UI language from the stored setting and browser locale.
 *
 * An explicit supported language always wins. `auto`, missing and invalid settings follow the
 * browser locale through {@link normalizeUiLanguage}; the stored setting itself stays `auto`
 * so later Chrome language changes are picked up.
 *
 * @param setting - Stored `uiLanguage` value (`auto`, a supported UI language code or an invalid value).
 * @param browserLanguage - Optional locale tag overriding browser detection (used by tests).
 * @returns Supported UI language code to render.
 */
export function resolveUiLanguage(setting: unknown, browserLanguage?: string | null): UiLanguage {
  if (isUiLanguageSetting(setting) && setting !== 'auto') return setting;
  return normalizeUiLanguage(browserLanguage ?? detectBrowserLanguage());
}

/**
 * Returns the endonym label for a supported UI language.
 *
 * @param language - Supported UI language code.
 * @returns Endonym label such as `English`, `Tiếng Việt`, `简体中文` or `Português (Brasil)`.
 */
export function getUiLanguageLabel(language: UiLanguage): string {
  return UI_LANGUAGES.find((entry) => entry.id === language)?.label ?? language;
}
