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

    expect(applyUiLanguageSetting('ja')).toBe('ja');
    expect(getActiveUiLanguage()).toBe('ja');
    expect(t('common.save')).toBe('保存');

    expect(applyUiLanguageSetting('ko')).toBe('ko');
    expect(getActiveUiLanguage()).toBe('ko');
    expect(t('common.save')).toBe('저장');

    expect(applyUiLanguageSetting('es')).toBe('es');
    expect(getActiveUiLanguage()).toBe('es');
    expect(t('common.save')).toBe('Guardar');

    expect(applyUiLanguageSetting('pt-BR')).toBe('pt-BR');
    expect(getActiveUiLanguage()).toBe('pt-BR');
    expect(t('common.save')).toBe('Salvar');

    expect(applyUiLanguageSetting('id')).toBe('id');
    expect(getActiveUiLanguage()).toBe('id');
    expect(t('common.save')).toBe('Simpan');
  });

  it('resolves auto from the browser locale without changing the stored setting', () => {
    expect(applyUiLanguageSetting('auto', 'vi-VN')).toBe('vi');
    expect(t('common.cancel')).toBe('Hủy');

    expect(applyUiLanguageSetting('auto', 'zh-TW')).toBe('zh-CN');
    expect(t('common.cancel')).toBe('取消');

    expect(applyUiLanguageSetting('auto', 'ja-JP')).toBe('ja');
    expect(t('common.cancel')).toBe('キャンセル');

    expect(applyUiLanguageSetting('auto', 'ko-KR')).toBe('ko');
    expect(t('common.cancel')).toBe('취소');

    expect(applyUiLanguageSetting('auto', 'es-MX')).toBe('es');
    expect(t('common.cancel')).toBe('Cancelar');

    expect(applyUiLanguageSetting('auto', 'pt-PT')).toBe('pt-BR');
    expect(t('common.cancel')).toBe('Cancelar');

    expect(applyUiLanguageSetting('auto', 'in-ID')).toBe('id');
    expect(t('common.cancel')).toBe('Batal');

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

    applyUiLanguageSetting('es');
    expect(t('settings.glossary.importSummary.duplicates', { count: 1 })).toBe('1 duplicado omitido');
    expect(t('settings.glossary.importSummary.duplicates', { count: 3 })).toBe('3 duplicados omitidos');

    applyUiLanguageSetting('pt-BR');
    expect(t('settings.glossary.importSummary.duplicates', { count: 1 })).toBe('1 duplicata ignorada');
    expect(t('settings.glossary.importSummary.duplicates', { count: 3 })).toBe('3 duplicatas ignoradas');

    applyUiLanguageSetting('ja');
    expect(t('settings.glossary.importSummary.duplicates', { count: 1 })).toBe('重複 1 件をスキップ');
    expect(t('settings.glossary.importSummary.duplicates', { count: 3 })).toBe('重複 3 件をスキップ');

    applyUiLanguageSetting('ko');
    expect(t('settings.glossary.importSummary.duplicates', { count: 1 })).toBe('중복 1개 건너뜀');
    expect(t('settings.glossary.importSummary.duplicates', { count: 3 })).toBe('중복 3개 건너뜀');

    applyUiLanguageSetting('id');
    expect(t('settings.glossary.importSummary.duplicates', { count: 1 })).toBe('1 duplikat dilewati');
    expect(t('settings.glossary.importSummary.duplicates', { count: 3 })).toBe('3 duplikat dilewati');
  });
});
