import { afterEach, describe, expect, it } from 'vitest';
import { applyUiLanguageSetting, getActiveUiLanguage, i18n, t } from './index';

afterEach(() => {
  applyUiLanguageSetting('en');
});

describe('shared i18n runtime', () => {
  it('starts in English with the bundled catalog', () => {
    expect(getActiveUiLanguage()).toBe('en');
    expect(t('common.save')).toBe('Save');
    expect(t('settings.language.auto')).toBe('Auto (follow browser)');
  });

  it('switches languages synchronously for explicit settings', () => {
    expect(applyUiLanguageSetting('vi')).toBe('vi');
    expect(getActiveUiLanguage()).toBe('vi');
    expect(t('common.save')).toBe('Lưu');

    expect(applyUiLanguageSetting('zh-CN')).toBe('zh-CN');
    expect(getActiveUiLanguage()).toBe('zh-CN');
    expect(t('common.save')).toBe('保存');
  });

  it('resolves auto from the browser locale without changing the stored setting', () => {
    expect(applyUiLanguageSetting('auto', 'vi-VN')).toBe('vi');
    expect(t('common.cancel')).toBe('Hủy');

    expect(applyUiLanguageSetting('auto', 'zh-TW')).toBe('zh-CN');
    expect(t('common.cancel')).toBe('取消');

    expect(applyUiLanguageSetting('auto', 'fr-FR')).toBe('en');
    expect(t('common.cancel')).toBe('Cancel');
  });

  it('lets an explicit language override the browser locale', () => {
    expect(applyUiLanguageSetting('en', 'vi-VN')).toBe('en');
    expect(t('common.save')).toBe('Save');
  });

  it('treats an invalid stored setting as auto', () => {
    expect(applyUiLanguageSetting('klingon', 'vi-VN')).toBe('vi');
    expect(t('common.delete')).toBe('Xóa');
  });

  it('falls back to English for keys missing from the active language', () => {
    const enBundle = i18n.getResourceBundle('en', 'translation') as Record<string, unknown>;
    i18n.addResource('en', 'translation', '__testOnlyEnglish', 'English only');
    try {
      applyUiLanguageSetting('vi');
      expect(t('__testOnlyEnglish')).toBe('English only');
      expect(t('definitely.missing.key')).toBe('definitely.missing.key');
    } finally {
      delete enBundle.__testOnlyEnglish;
    }
  });

  it('interpolates values and honors defaultValue', () => {
    expect(t('settings.engines.showingMatches', { shown: 5, total: 12 })).toBe(
      'Showing 5 of 12 — refine your search.'
    );
    expect(t('catalog.missing.key', { defaultValue: 'Fallback' })).toBe('Fallback');
  });

  it('selects plural forms from the count', () => {
    expect(t('settings.glossary.importSummary.duplicates', { count: 1 })).toBe('1 duplicate skipped');
    expect(t('settings.glossary.importSummary.duplicates', { count: 2 })).toBe('2 duplicates skipped');

    applyUiLanguageSetting('vi');
    expect(t('settings.glossary.importSummary.duplicates', { count: 1 })).toBe('bỏ qua 1 mục trùng');
    expect(t('settings.glossary.importSummary.duplicates', { count: 3 })).toBe('bỏ qua 3 mục trùng');
  });
});
