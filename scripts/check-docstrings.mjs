/**
 * Docstring shape gate for the TypeDoc-scoped layers (`src/offscreen`, `src/shared`).
 *
 * TypeDoc only extracts TSDoc: a malformed or stale comment silently produces wrong reference pages.
 * This check enforces the shape the reference relies on:
 *
 *   1. no legacy `@file` block tag (TypeDoc reports it as unknown);
 *   2. `@param` names must match the actual parameter names exactly;
 *   3. every documented function documents all of its parameters, including when it has no
 *      `@param` tag yet (a summary-only comment). Historical summary-only functions are recorded
 *      by symbol identity in `docs/docstring-shape-baseline.json`; a new symbol missing `@param`
 *      fails even when an old one was fixed;
 *   4. a documented symbol starts with a one-line summary, not with a block tag.
 *
 * Symbols without any comment are counted by `check-docs.mjs` instead; this script guards the
 * shape of comments that exist, so it can run green while the backlog is burned down.
 *
 * Usage: node scripts/check-docstrings.mjs [--update]
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const ROOTS = ['src/offscreen', 'src/shared'];
const SKIP = [/\.test\.tsx?$/, /hypherData/];
const BASELINE_PATH = 'docs/docstring-shape-baseline.json';
const LEGACY_PARAM_RULE = 'param-tag-missing';

/**
 * Lists TypeScript sources under a directory, skipping tests and bundled data.
 *
 * @param {string} dir - Directory to walk.
 * @param {string[]} [out] - Accumulator.
 * @returns {string[]} File paths.
 */
function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (!SKIP.some((pattern) => pattern.test(path))) walk(path, out);
    } else if (/\.tsx?$/.test(entry) && !SKIP.some((pattern) => pattern.test(path))) {
      out.push(path);
    }
  }
  return out;
}

/**
 * Returns the JSDoc comments attached to a node.
 *
 * @param {ts.Node} node - Declaration node.
 * @returns {ts.JSDoc[]} Attached doc comments.
 */
function docsOf(node) {
  return node.jsDoc?.filter((doc) => ts.isJSDoc(doc)) ?? [];
}

/**
 * Summarizes violations by rule identifier.
 *
 * @param {{ rule: string }[]} items - Violations to count.
 * @returns {Record<string, number>} Count per rule.
 */
function countByRule(items) {
  return items.reduce((accumulator, violation) => {
    accumulator[violation.rule] = (accumulator[violation.rule] ?? 0) + 1;
    return accumulator;
  }, {});
}

/**
 * Builds a stable per-symbol identity from the file, owner chain, and declaration name.
 *
 * @param {ts.Node} node - Documented declaration node.
 * @param {ts.SourceFile} source - Owning source file.
 * @param {string[]} scope - Enclosing class, interface, module, and function names.
 * @returns Identity string used by the legacy baseline.
 */
function declarationIdentity(node, source, scope) {
  const name = node.name?.getText(source) ?? '<anonymous>';
  const owner = scope.length > 0 ? `${scope.join('.')}.` : '';
  return `${source.fileName}:${owner}${name}`;
}

/**
 * Returns the scope path that children of a node inherit.
 *
 * @param {ts.Node} node - Current declaration node.
 * @param {ts.SourceFile} source - Owning source file.
 * @param {string[]} scope - Enclosing owner names.
 * @returns Scope path for child declarations.
 */
function childScope(node, source, scope) {
  const name = node.name?.getText(source);
  if (!name) return scope;
  if (
    ts.isClassDeclaration(node)
    || ts.isClassExpression(node)
    || ts.isInterfaceDeclaration(node)
    || ts.isModuleDeclaration(node)
    || ts.isFunctionDeclaration(node)
    || ts.isFunctionExpression(node)
  ) {
    return [...scope, name];
  }
  return scope;
}

/**
 * Visits a node and its children, validating each documented declaration.
 *
 * @param {ts.Node} node - Node to inspect.
 * @param {ts.SourceFile} source - Owning source file.
 * @param {{ file: string; line: number; rule: string; detail: string; identity?: string }[]} violations - Collected output.
 * @param {string[]} [scope] - Enclosing class, interface, module, and function names.
 * @returns {void}
 */
function visit(node, source, violations, scope = []) {
  const docs = docsOf(node);
  if (docs.length > 0) {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const file = source.fileName;
    const identity = declarationIdentity(node, source, scope);
    for (const doc of docs) {
      const text = doc.getText(source);
      if (/@file\b/.test(text)) {
        violations.push({ file, line, rule: 'no-@file', detail: 'replace the @file tag with a plain summary line' });
      }
      const comment = (doc.comment ?? '').toString().trim();
      const tags = (doc.tags ?? []).map((tag) => tag.getText(source));
      if (!comment && tags.length === 0) {
        violations.push({ file, line, rule: 'empty-comment', detail: '/** */ with no content' });
      }
      if (comment.startsWith('@')) {
        violations.push({ file, line, rule: 'summary-first', detail: 'documented symbol starts with a block tag' });
      }
      // Parameter names must match the declaration exactly.
      const params = ts.isFunctionLike(node) ? node.parameters
        : ts.isVariableDeclaration(node) && node.initializer && ts.isFunctionLike(node.initializer) ? node.initializer.parameters
        : ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) ? []
        : [];
      const paramTags = (doc.tags ?? []).filter((tag) => tag.tagName.text === 'param');
      if (params.length > 0 && paramTags.length === 0) {
        violations.push({
          file,
          line,
          rule: LEGACY_PARAM_RULE,
          identity,
          detail: `documented function has ${params.length} parameter(s) but no @param tags`,
        });
      }
      if (params.length > 0 && paramTags.length > 0) {
        const declared = params.map((param) => param.name.getText(source));
        for (const tag of paramTags) {
          const name = tag.name?.getText(source).replace(/^[[{]/,'').replace(/[\]}]$/,'');
          if (!declared.some((param) => param === name || param.startsWith(`${name}:`))) {
            violations.push({ file, line, rule: 'param-name', detail: `@param ${name} not in (${declared.join(', ')})` });
          }
        }
        const documented = new Set(paramTags.map((tag) => tag.name?.getText(source)));
        for (const param of declared) {
          if (!documented.has(param)) {
            violations.push({ file, line, rule: 'param-missing', detail: `parameter ${param} has no @param` });
          }
        }
      }
    }
  }
  const nextScope = childScope(node, source, scope);
  ts.forEachChild(node, (child) => visit(child, source, violations, nextScope));
}

const violations = [];
for (const root of ROOTS) {
  for (const file of walk(root)) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    visit(source, source, violations);
  }
}

const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
const legacyViolations = violations.filter((violation) => violation.rule === LEGACY_PARAM_RULE);
const enforcedViolations = violations.filter((violation) => violation.rule !== LEGACY_PARAM_RULE);
const baselineSymbols = new Set(
  Array.isArray(baseline.rules?.[LEGACY_PARAM_RULE]) ? baseline.rules[LEGACY_PARAM_RULE] : [],
);
const currentSymbols = new Set(legacyViolations.map((violation) => violation.identity));
const newSymbols = new Set([...currentSymbols].filter((identity) => !baselineSymbols.has(identity)));
const removedSymbols = new Set([...baselineSymbols].filter((identity) => !currentSymbols.has(identity)));

if (process.argv.includes('--update')) {
  const rules = { ...(baseline.rules ?? {}), [LEGACY_PARAM_RULE]: [...currentSymbols].sort() };
  writeFileSync(
    BASELINE_PATH,
    `${JSON.stringify({ rules, recordedAt: new Date().toISOString() }, null, 2)}\n`,
  );
  console.log(`[docs] docstring shape baseline updated: ${LEGACY_PARAM_RULE}=${currentSymbols.size} symbol(s)`);
  if (enforcedViolations.length > 0) {
    console.error(`[docs] docstring shape violations: ${enforcedViolations.length}`, countByRule(enforcedViolations));
    process.exit(1);
  }
  process.exit(0);
}

console.log(`[docs] docstring shape violations: ${enforcedViolations.length}`, countByRule(enforcedViolations));
console.log(
  `[docs] legacy ${LEGACY_PARAM_RULE}: ${legacyViolations.length} occurrence(s) on ${currentSymbols.size} symbol(s) `
  + `(baseline ${baselineSymbols.size} symbol(s), new ${newSymbols.size}, removed ${removedSymbols.size})`,
);
for (const violation of enforcedViolations.slice(0, 200)) {
  console.log(`  ${violation.file}:${violation.line} [${violation.rule}] ${violation.detail}`);
}
if (enforcedViolations.length > 200) console.log(`  … ${enforcedViolations.length - 200} more`);
const newLegacyViolations = legacyViolations.filter((violation) => newSymbols.has(violation.identity));
for (const violation of newLegacyViolations.slice(0, 200)) {
  console.log(`  ${violation.file}:${violation.line} [${violation.rule}] ${violation.identity}: ${violation.detail}`);
}
if (enforcedViolations.length > 0 || newSymbols.size > 0) {
  if (newSymbols.size > 0) {
    console.error(
      `[docs] Documentation regression: ${newSymbols.size} new symbol(s) have a documented function with parameters `
      + 'but no @param tags. Add @param for every parameter; do not raise the baseline to hide new code.',
    );
  }
  process.exit(1);
}
