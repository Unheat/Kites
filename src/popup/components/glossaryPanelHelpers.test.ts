import { afterEach, describe, expect, it } from 'vitest';
import { localizeGlossaryImportError } from './glossaryPanelHelpers';
import { GlossaryFileError } from '../../shared/glossary';
import { applyUiLanguageSetting, t } from '../../shared/i18n';

describe('localizeGlossaryImportError', () => {
  afterEach(() => {
    applyUiLanguageSetting('en');
  });

  it('maps known parser errors to localized catalog strings', () => {
    expect(localizeGlossaryImportError(new GlossaryFileError('Invalid JSON: Unexpected token'), t)).toBe(
      'not valid JSON.',
    );
    expect(
      localizeGlossaryImportError(new GlossaryFileError('Expected a JSON array of glossary entries.'), t),
    ).toBe('expected a JSON array of glossary entries.');
    expect(localizeGlossaryImportError(new GlossaryFileError('Entry 2: expected an object.'), t)).toBe(
      'entry 2 must be an object.',
    );
    expect(
      localizeGlossaryImportError(new GlossaryFileError('Entry 3: aliases must be an array of strings.'), t),
    ).toBe('entry 3 has a field with an invalid value.');
    expect(localizeGlossaryImportError(new GlossaryFileError('Entry 4: target must not be empty.'), t)).toBe(
      'entry 4 is missing a source or target.',
    );
    expect(
      localizeGlossaryImportError(new GlossaryFileError('Line 5: expected 2 or 3 tab-separated fields.'), t),
    ).toBe('line 5: expected 2 or 3 tab-separated fields.');
    expect(localizeGlossaryImportError(new GlossaryFileError('Line 6: source must not be empty.'), t)).toBe(
      'line 6 is missing a source or target.',
    );
    expect(
      localizeGlossaryImportError(
        new GlossaryFileError('Unsupported glossary format. Use JSON, TSV, or TXT.'),
        t,
      ),
    ).toBe('unsupported glossary format; use JSON, TSV, or TXT.');
  });

  it('falls back to the localized generic message for unknown failures', () => {
    expect(localizeGlossaryImportError(new Error('Failed to read file'), t)).toBe(
      'could not import glossary file.',
    );
    expect(localizeGlossaryImportError(new GlossaryFileError('Unexpected parser failure'), t)).toBe(
      'could not import glossary file.',
    );
    expect(localizeGlossaryImportError('not an error', t)).toBe('could not import glossary file.');
  });

  it('uses the active UI language instead of English parser text', () => {
    applyUiLanguageSetting('vi');
    expect(localizeGlossaryImportError(new GlossaryFileError('Invalid JSON: Unexpected token'), t)).toBe(
      'không phải JSON hợp lệ.',
    );
  });
});
