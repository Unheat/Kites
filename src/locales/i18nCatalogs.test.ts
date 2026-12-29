import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import en from './en.json';
import vi from './vi.json';
import zhCN from './zh-CN.json';
import ja from './ja.json';
import ko from './ko.json';
import es from './es.json';
import ptBR from './pt-BR.json';
import id from './id.json';
import { UI_LANGUAGES } from '../shared/i18n/uiLanguages';
import { BUBBLE_MODE_CATALOG } from '../shared/bubbleTiers';
import { INPAINT_TIER_CATALOG } from '../shared/inpaintTiers';
import { COLOR_TIER_CATALOG } from '../shared/colorTiers';
import { OCR_TIER_CATALOG } from '../shared/ocrTiers';
import { SFX_POLICIES } from '../shared/sfx/sfxPolicy';
import { STRUCTURED_OUTPUT_MODES } from '../shared/translation/outputModes';

type CatalogNode = { [key: string]: string | CatalogNode };

/**
 * Flattens a nested catalog into dot-separated leaf keys.
 * @param node - Catalog object or subtree.
 * @param prefix - Key path accumulated so far.
 * @returns Map of dot-separated key to leaf value.
 */
function flattenCatalog(node: CatalogNode, prefix = ''): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      Object.assign(flat, flattenCatalog(value as CatalogNode, path));
    } else {
      flat[path] = value;
    }
  }
  return flat;
}

/**
 * Extracts sorted interpolation placeholder names from a catalog string.
 * @param value - Catalog string such as `Showing {{shown}} of {{total}}`.
 * @returns Sorted placeholder names.
 */
function placeholders(value: string): string[] {
  return [...value.matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((match) => match[1]).sort();
}

/**
 * Extracts sorted custom Trans tag names from a catalog string.
 * @param value - Catalog string such as `<cpu>CPU</cpu>`.
 * @returns Sorted tag names.
 */
function transTags(value: string): string[] {
  return [...value.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)\s*\/?>/g)].map((match) => match[1]).sort();
}

const catalogs = {
  en: flattenCatalog(en as CatalogNode),
  vi: flattenCatalog(vi as CatalogNode),
  'zh-CN': flattenCatalog(zhCN as CatalogNode),
  ja: flattenCatalog(ja as CatalogNode),
  ko: flattenCatalog(ko as CatalogNode),
  es: flattenCatalog(es as CatalogNode),
  'pt-BR': flattenCatalog(ptBR as CatalogNode),
  id: flattenCatalog(id as CatalogNode),
};

const root = process.cwd();

describe('UI translation catalogs', () => {
  it('keeps every language in key parity with English and free of empty values', () => {
    const englishKeys = Object.keys(catalogs.en).sort();
    expect(englishKeys.length).toBeGreaterThan(0);

    for (const [language, catalog] of Object.entries(catalogs)) {
      expect(Object.keys(catalog).sort(), `${language} keys`).toEqual(englishKeys);
      for (const [key, value] of Object.entries(catalog)) {
        expect(typeof value, `${language} ${key} type`).toBe('string');
        expect((value as string).trim(), `${language} ${key} empty`).not.toBe('');
      }
    }
  });

  it('keeps interpolation placeholders and Trans tags in parity with English', () => {
    for (const [language, catalog] of Object.entries(catalogs)) {
      if (language === 'en') continue;
      for (const [key, englishValue] of Object.entries(catalogs.en)) {
        const translatedValue = catalog[key] as string;
        expect(placeholders(translatedValue), `${language} ${key} placeholders`).toEqual(
          placeholders(englishValue as string)
        );
        expect(transTags(translatedValue), `${language} ${key} tags`).toEqual(
          transTags(englishValue as string)
        );
      }
    }
  });

  it('translates core UI strings in every non-English catalog', () => {
    const coreKeys = [
      'common.save',
      'common.cancel',
      'settings.language.section',
      'settings.language.auto',
      'popup.tabs.home',
      'popup.tabs.settings',
    ];
    for (const [language, catalog] of Object.entries(catalogs)) {
      if (language === 'en') continue;
      for (const key of coreKeys) {
        expect(catalog[key], `${language} ${key} translated`).not.toBe(catalogs.en[key]);
      }
    }
  });

  it('covers every shared catalog entry with a translated label', () => {
    const english = en as unknown as {
      catalog: {
        sfx: Record<string, { label: string; description: string }>;
        opacityStates: Record<string, string>;
        floatingControls: Record<string, { label: string; hint: string }>;
        engines: Record<string, string>;
        outputModes: Record<string, { label: string; description: string }>;
        bubbleModes: Record<string, { name: string; tooltip: string }>;
        inpaintTiers: Record<string, { name: string; tag: string }>;
        colorTiers: Record<string, { name: string; tag: string }>;
        ocrTiers: Record<string, { name: string; tag: string }>;
      };
    };

    for (const policy of SFX_POLICIES) {
      expect(english.catalog.sfx[policy.id]?.label).toBe(policy.label);
      expect(english.catalog.sfx[policy.id]?.description).toBe(policy.description);
    }
    for (const state of ['hidden', 'dim', 'faint', 'visible']) {
      expect(english.catalog.opacityStates[state]).toBeTruthy();
    }
    for (const control of ['translateButton', 'readerPill']) {
      expect(english.catalog.floatingControls[control]?.label).toBeTruthy();
      expect(english.catalog.floatingControls[control]?.hint).toBeTruthy();
    }
    for (const engine of ['custom-api', 'webllm', 'cloudflare-translate', 'gg-translate']) {
      expect(english.catalog.engines[engine]).toBeTruthy();
    }
    for (const mode of STRUCTURED_OUTPUT_MODES) {
      expect(english.catalog.outputModes[mode.id]?.label).toBe(mode.label);
      expect(english.catalog.outputModes[mode.id]?.description).toBe(mode.description);
    }
    for (const mode of BUBBLE_MODE_CATALOG) {
      expect(english.catalog.bubbleModes[mode.id]?.name).toBe(mode.name);
      expect(english.catalog.bubbleModes[mode.id]?.tooltip).toBe(mode.tooltip);
    }
    for (const tier of INPAINT_TIER_CATALOG) {
      expect(english.catalog.inpaintTiers[tier.id]?.name).toBe(tier.name);
      expect(english.catalog.inpaintTiers[tier.id]?.tag).toBe(tier.tag);
    }
    for (const tier of COLOR_TIER_CATALOG) {
      expect(english.catalog.colorTiers[tier.id]?.name).toBe(tier.name);
      expect(english.catalog.colorTiers[tier.id]?.tag).toBe(tier.tag);
    }
    for (const tier of OCR_TIER_CATALOG) {
      expect(english.catalog.ocrTiers[tier.id]?.name).toBe(tier.name);
      expect(english.catalog.ocrTiers[tier.id]?.tag).toBe(tier.tag);
    }
  });
});

describe('manifest locales', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')) as {
    default_locale?: string;
    name?: string;
    description?: string;
    commands?: Record<string, { description?: string }>;
  };
  const localeRoot = join(root, '_locales');
  const localeDirs = readdirSync(localeRoot)
    .filter((name) => statSync(join(localeRoot, name)).isDirectory())
    .sort();
  const readMessages = (dir: string): Record<string, { message?: string }> =>
    JSON.parse(readFileSync(join(localeRoot, dir, 'messages.json'), 'utf8'));

  it('ships one _locales folder per supported UI language', () => {
    const expected = UI_LANGUAGES.map((language) => language.id.replace('-', '_')).sort();
    expect(localeDirs).toEqual(expected);
    expect(manifest.default_locale).toBe('en');
  });

  it('keeps every locale message file in key parity with English', () => {
    const englishMessages = readMessages('en');
    const englishKeys = Object.keys(englishMessages).sort();
    expect(englishKeys.length).toBeGreaterThan(0);

    for (const dir of localeDirs) {
      const messages = readMessages(dir);
      expect(Object.keys(messages).sort(), `${dir} keys`).toEqual(englishKeys);
      for (const [key, entry] of Object.entries(messages)) {
        expect(typeof entry.message, `${dir} ${key}`).toBe('string');
        expect(entry.message?.trim(), `${dir} ${key} empty`).not.toBe('');
      }
    }
  });

  it('resolves every __MSG_*__ placeholder in the manifest', () => {
    const englishMessages = readMessages('en');
    const referenced = new Set(
      [...JSON.stringify(manifest).matchAll(/__MSG_([A-Za-z0-9_]+)__/g)].map((match) => match[1])
    );
    expect(referenced.size).toBeGreaterThan(0);
    expect([...referenced].sort()).toEqual(Object.keys(englishMessages).sort());
    expect(manifest.name).toBe('__MSG_ext_name__');
    expect(manifest.description).toBe('__MSG_ext_description__');
  });
});

describe('UI hardcoded-string gate', () => {
  const USER_FACING_ATTRS = new Set(['title', 'aria-label', 'placeholder', 'alt', 'aria-valuetext']);
  const USER_FACING_PROPS = new Set(['label', 'title', 'message', 'description', 'hint', 'tooltip', 'placeholder', 'ariaLabel', 'key']);
  const SETTER_NAME = /^set(Error|Status|DeletionNotice|Notice|Message|Warning|Info|Feedback)$/;
  const CONST_NAME = /(_TITLE|_LABEL|_HINT|_MESSAGE|_NOTE|_PLACEHOLDER|_DESCRIPTION|_TEXT|_ERROR|Desc)$/;
  const LETTER = /\p{L}/u;
  const ALLOWED_LITERALS = new Set([
    'Kites',
    'JSON',
    'TSV',
    'TXT',
    '.ttf .otf .woff',
    '0 MB',
    'Ctrl / Alt + Shift',
    'px',
    'x',
    'KB',
    'MB',
    'ASC',
    'DESC',
    'RTL',
    'LTR',
    'Esc',
    'F',
  ]);
  const HTML_ENTITY = /^&[a-z0-9]+;$/i;
  const TECHNICAL_TOKEN = /^[a-z0-9.:_-]+$/;
  const TECHNICAL_CONSTANT = /^[A-Z0-9]+(_[A-Z0-9]+)+$/;

  /**
   * Collects TS/TSX files that render or build user-facing UI across popup, Studio, content script
   * and shared UI. Canonical English catalogs that are not rendered in the UI are excluded.
   * @returns Absolute paths of scanned files.
   */
  function collectUiFiles(): string[] {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (
          /\.(ts|tsx)$/.test(entry.name) &&
          !/\.test\.(ts|tsx)$/.test(entry.name) &&
          entry.name !== 'LanguageSelector.tsx' &&
          !full.endsWith('src/studio/layers/catalog.ts')
        ) {
          files.push(full);
        }
      }
    };
    for (const dir of ['src/popup', 'src/studio', 'src/content', 'src/shared/ui']) {
      walk(join(root, dir));
    }
    files.push(join(root, 'src/App.tsx'));
    return files;
  }

  /**
   * Checks whether a literal carries user-facing text worth translating.
   * @param text - Literal text to inspect.
   * @returns True when the literal has letters and is not an allowlisted technical token.
   */
  function isUserFacingLiteral(text: string): boolean {
    const trimmed = text.trim();
    if (!LETTER.test(trimmed)) return false;
    if (ALLOWED_LITERALS.has(trimmed)) return false;
    if (HTML_ENTITY.test(trimmed)) return false;
    const words = trimmed.split(/\s+/).filter((word) => LETTER.test(word));
    if (words.length > 0 && words.every((word) =>
      ALLOWED_LITERALS.has(word) || TECHNICAL_TOKEN.test(word) || TECHNICAL_CONSTANT.test(word)
    )) {
      return false;
    }
    return true;
  }

  /**
   * Extracts literal text from a string-like expression, including conditional and logical
   * branches, so fallback copy cannot hide behind a ternary or `||`.
   * @param node - Expression to inspect.
   * @returns Literal texts found in the expression.
   */
  function literalTexts(node: ts.Node): string[] {
    if (ts.isParenthesizedExpression(node)) return literalTexts(node.expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isTemplateExpression(node)) {
      return [[node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join('')];
    }
    if (ts.isConditionalExpression(node)) {
      return [...literalTexts(node.whenTrue), ...literalTexts(node.whenFalse)];
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken ||
        operator === ts.SyntaxKind.AmpersandAmpersandToken ||
        operator === ts.SyntaxKind.PlusToken
      ) {
        return [...literalTexts(node.left), ...literalTexts(node.right)];
      }
    }
    return [];
  }

  it('finds no hardcoded user-facing strings in UI components', () => {
    const findings: string[] = [];

    for (const file of collectUiFiles()) {
      const source = ts.createSourceFile(
        file,
        readFileSync(file, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
      );
      const rel = relative(root, file);
      const report = (node: ts.Node, kind: string, text: string): void => {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        findings.push(`${rel}:${line + 1} [${kind}] ${JSON.stringify(text)}`);
      };

      const visit = (node: ts.Node): void => {
        if (ts.isJsxText(node) && isUserFacingLiteral(node.text.trim())) {
          report(node, 'jsx-text', node.text.trim());
        }

        if (ts.isJsxAttribute(node) && USER_FACING_ATTRS.has(node.name.getText(source))) {
          const init = node.initializer;
          if (init && ts.isStringLiteral(init) && isUserFacingLiteral(init.text)) {
            report(node, 'jsx-attr', init.text);
          }
          if (init && ts.isJsxExpression(init) && init.expression) {
            for (const text of literalTexts(init.expression)) {
              if (isUserFacingLiteral(text)) report(node, 'jsx-attr', text);
            }
          }
        }

        if (
          ts.isJsxExpression(node) &&
          (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) &&
          node.expression
        ) {
          const parentTag = ts.isJsxElement(node.parent)
            ? node.parent.openingElement.tagName.getText(source)
            : '';
          if (parentTag !== 'style' && parentTag !== 'script') {
            for (const text of literalTexts(node.expression)) {
              if (isUserFacingLiteral(text)) report(node, 'jsx-expr', text);
            }
          }
        }

        if (ts.isPropertyAssignment(node)) {
          const name = ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : null;
          if (name && USER_FACING_PROPS.has(name)) {
            for (const text of literalTexts(node.initializer)) {
              if (isUserFacingLiteral(text)) report(node, 'prop', text);
            }
          }
        }

        if (ts.isCallExpression(node)) {
          const callee = node.expression;
          const name = ts.isIdentifier(callee)
            ? callee.text
            : ts.isPropertyAccessExpression(callee)
              ? callee.name.text
              : '';
          if (SETTER_NAME.test(name) || name === 'Error') {
            const arg = node.arguments[0];
            if (arg) {
              for (const text of literalTexts(arg)) {
                if (isUserFacingLiteral(text)) report(node, name === 'Error' ? 'error' : 'setter', text);
              }
            }
          }
        }

        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          CONST_NAME.test(node.name.text) &&
          node.initializer
        ) {
          for (const text of literalTexts(node.initializer)) {
            if (isUserFacingLiteral(text)) report(node, 'const', text);
          }
        }

        ts.forEachChild(node, visit);
      };

      visit(source);
    }

    expect(findings, `Hardcoded UI strings found:\n${findings.join('\n')}`).toEqual([]);
  });
});

describe('UI translation key usage', () => {
  const PLURAL_SUFFIXES = ['_one', '_other'];

  /**
   * Collects TS/TSX source files that call the translator across popup, Studio, content script and shared UI.
   * @returns Absolute paths of scanned files.
   */
  function collectUiCodeFiles(): string[] {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (
          /\.(ts|tsx)$/.test(entry.name) &&
          !/\.test\.(ts|tsx)$/.test(entry.name) &&
          entry.name !== 'LanguageSelector.tsx'
        ) {
          files.push(full);
        }
      }
    };
    for (const dir of ['src/popup', 'src/studio', 'src/content', 'src/shared/ui']) {
      walk(join(root, dir));
    }
    files.push(join(root, 'src/App.tsx'));
    files.push(join(root, 'src/shared/i18n/engineLabels.ts'));
    files.push(join(root, 'src/shared/translationErrors.ts'));
    return files;
  }

  /**
   * Collects literal key strings from a translator argument, including conditional and logical
   * branches such as `t(flag ? 'a' : 'b')`.
   * @param node - Argument expression to inspect.
   * @returns Literal key strings found in the expression.
   */
  function literalKeys(node: ts.Node): string[] {
    if (ts.isParenthesizedExpression(node)) return literalKeys(node.expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isConditionalExpression(node)) {
      return [...literalKeys(node.whenTrue), ...literalKeys(node.whenFalse)];
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken ||
        operator === ts.SyntaxKind.AmpersandAmpersandToken
      ) {
        return [...literalKeys(node.left), ...literalKeys(node.right)];
      }
    }
    return [];
  }

  it('resolves every literal t() and Trans i18nKey to an English catalog key', () => {
    const englishKeys = new Set(Object.keys(catalogs.en));
    const missing: string[] = [];
    const record = (file: string, key: string): void => {
      const exists =
        englishKeys.has(key) || PLURAL_SUFFIXES.some((suffix) => englishKeys.has(`${key}${suffix}`));
      if (!exists) missing.push(`${relative(root, file)}: ${key}`);
    };
    const recordDynamicFamily = (file: string, prefix: string, suffix: string): void => {
      const exists = [...englishKeys].some((key) => key.startsWith(prefix) && key.endsWith(suffix));
      if (!exists) missing.push(`${relative(root, file)}: ${prefix}*${suffix}`);
    };

    for (const file of collectUiCodeFiles()) {
      const source = ts.createSourceFile(
        file,
        readFileSync(file, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
      );
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
          const callee = node.expression;
          const name = ts.isIdentifier(callee)
            ? callee.text
            : ts.isPropertyAccessExpression(callee)
              ? callee.name.text
              : '';
          const arg = node.arguments[0];
          if (name === 't' && arg) {
            for (const key of literalKeys(arg)) record(file, key);
            if (ts.isTemplateExpression(arg)) {
              const prefix = arg.head.text;
              const suffix = arg.templateSpans[arg.templateSpans.length - 1]?.literal.text ?? '';
              recordDynamicFamily(file, prefix, suffix);
            }
          }
        }
        if (ts.isJsxAttribute(node) && node.name.getText(source) === 'i18nKey') {
          const init = node.initializer;
          if (init && ts.isStringLiteral(init)) record(file, init.text);
          if (init && ts.isJsxExpression(init) && init.expression) {
            for (const key of literalKeys(init.expression)) record(file, key);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }

    expect(missing, `Unknown translation keys:\n${missing.join('\n')}`).toEqual([]);
  });

  it('covers every dynamic key family variant used by UI templates', () => {
    const families: Record<string, string[]> = {
      'studio.layers.defaultNames.': ['background', 'raster', 'image', 'text', 'textIndexed', 'imageIndexed'],
      'studio.tools.paint.modes.': ['color', 'pattern', 'blur', 'transparency'],
      'studio.tools.pageInfo.status.': ['completed', 'error', 'processing', 'queued', 'downloading'],
    };
    for (const [prefix, ids] of Object.entries(families)) {
      for (const id of ids) {
        expect(catalogs.en[`${prefix}${id}`], `${prefix}${id}`).toBeTruthy();
      }
    }
  });
});
