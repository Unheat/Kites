/**
 * Canonical UI-language catalog and locale resolution for the Kites interface.
 *
 * Single source of truth: the Settings language dropdown, the i18next runtime and the
 * manifest locale files derive their supported language set from this module.
 */

/** Supported UI languages shipped with the extension, in dropdown order. */
export const UI_LANGUAGES = [
  { id: 'en', label: 'English' },
  { id: 'vi', label: 'Tiếng Việt' },
  { id: 'zh-CN', label: '简体中文' },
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
 * Traditional readers than the English fallback. English locales map to `en`; every other
 * locale falls back to English.
 *
 * @param raw - Raw locale tag such as `vi-VN`, `zh_CN`, `zh-Hant-TW` or `en-US`.
 * @returns Supported UI language code.
 */
export function normalizeUiLanguage(raw: string | null | undefined): UiLanguage {
  if (typeof raw !== 'string') return FALLBACK_UI_LANGUAGE;
  const tag = raw.trim().toLowerCase().replace(/_/g, '-');
  if (!tag) return FALLBACK_UI_LANGUAGE;
  if (tag === 'vi' || tag.startsWith('vi-')) return 'vi';
  if (tag === 'zh' || tag.startsWith('zh-')) return 'zh-CN';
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
 * @param setting - Stored `uiLanguage` value (`auto`, `en`, `vi`, `zh-CN` or an invalid value).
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
 * @returns Endonym label such as `English`, `Tiếng Việt` or `简体中文`.
 */
export function getUiLanguageLabel(language: UiLanguage): string {
  return UI_LANGUAGES.find((entry) => entry.id === language)?.label ?? language;
}
