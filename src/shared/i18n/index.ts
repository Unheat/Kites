/**
 * Shared i18next runtime for the Kites UI.
 *
 * One bundled i18next instance serves the popup, side panel, Studio and content script. Catalogs
 * live in `src/locales/<language>.json` with `en.json` as the source of truth; missing keys fall
 * back to English through i18next's `fallbackLng`. React components use {@link useI18n} so they
 * re-render on language changes; plain helpers and non-React contexts use {@link t}.
 */
import i18next, { type i18n as I18nInstance, type TOptions } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import en from '../../locales/en.json';
import vi from '../../locales/vi.json';
import zhCN from '../../locales/zh-CN.json';
import ja from '../../locales/ja.json';
import ko from '../../locales/ko.json';
import es from '../../locales/es.json';
import ptBR from '../../locales/pt-BR.json';
import id from '../../locales/id.json';
import {
  FALLBACK_UI_LANGUAGE,
  resolveUiLanguage,
  UI_LANGUAGES,
  type UiLanguage,
} from './uiLanguages';

/** Translation function signature shared by React components and plain helpers. */
export type TranslateFn = (key: string, options?: Record<string, unknown>) => string;

/** Bundled translation resources keyed by supported UI language code. */
const RESOURCES = {
  en: { translation: en },
  vi: { translation: vi },
  'zh-CN': { translation: zhCN },
  ja: { translation: ja },
  ko: { translation: ko },
  es: { translation: es },
  'pt-BR': { translation: ptBR },
  id: { translation: id },
} as const;

/** Shared i18next instance used by every extension surface. */
export const i18n: I18nInstance = i18next;

i18n.use(initReactI18next).init({
  resources: RESOURCES,
  lng: FALLBACK_UI_LANGUAGE,
  fallbackLng: FALLBACK_UI_LANGUAGE,
  supportedLngs: UI_LANGUAGES.map((language) => language.id),
  interpolation: { escapeValue: false },
  initAsync: false,
  returnNull: false,
  react: { useSuspense: false },
});

/**
 * Translates a catalog key with the active UI language.
 *
 * Non-React callers (services, content scripts, helpers) use this helper; React components use
 * {@link useI18n} so they re-render when the language changes. Missing keys fall back to English
 * through i18next's `fallbackLng`, and keys missing everywhere return the key itself.
 *
 * @param key - Dot-separated catalog key such as `popup.home.cropLabel`.
 * @param options - Optional interpolation values, plural `count` and `defaultValue`.
 * @returns Translated string.
 */
export function t(key: string, options?: Record<string, unknown>): string {
  return i18n.t(key, options as TOptions) as string;
}

/**
 * Applies a stored UI language setting to the shared i18next instance.
 *
 * `auto` resolves from the browser locale and keeps the stored value untouched; an explicit
 * supported language switches immediately. The language change is synchronous because all
 * catalogs are bundled.
 *
 * @param setting - Stored `uiLanguage` value.
 * @param browserLanguage - Optional locale tag overriding browser detection (used by tests).
 * @returns The resolved UI language that is now active.
 */
export function applyUiLanguageSetting(setting: unknown, browserLanguage?: string | null): UiLanguage {
  const resolved = resolveUiLanguage(setting, browserLanguage);
  if (i18n.language !== resolved) {
    void i18n.changeLanguage(resolved);
  }
  return resolved;
}

/**
 * Returns the currently active UI language code.
 *
 * @returns Active supported UI language code.
 */
export function getActiveUiLanguage(): UiLanguage {
  return resolveUiLanguage(i18n.language);
}

/**
 * React hook returning the translator and active language for popup, side panel and Studio UI.
 *
 * Subscribes to i18next language changes so components re-render when the Settings language
 * dropdown changes the UI language.
 *
 * @returns Translator function, active UI language code and the i18next instance.
 */
export function useI18n(): { t: TranslateFn; language: UiLanguage; i18n: I18nInstance } {
  const { t: translate, i18n: instance } = useTranslation();
  const language = resolveUiLanguage(instance.resolvedLanguage ?? instance.language ?? FALLBACK_UI_LANGUAGE);
  return {
    t: translate as unknown as TranslateFn,
    language,
    i18n: instance,
  };
}
