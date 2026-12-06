/**
 * Validates Kites release notes against the repository template.
 *
 * A release is public copy, so it has to stay consistent even when a future agent writes it under
 * time pressure. The checker requires the product-release shape: Highlights, all five change
 * categories with linked entries, an optional Upgrade notes section, and a compare link for the
 * released version. Install and Verification are rejected because they belong in the README and
 * CI respectively. It runs in CI for checked-in notes and in the `release: published` workflow for
 * the body that is actually visible on GitHub.
 *
 * Usage:
 *   node scripts/release/check-notes.mjs
 *   node scripts/release/check-notes.mjs docs/releases/v1.5.5.md --version 1.5.5
 *   node scripts/release/check-notes.mjs release-body.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RELEASES_DIR = path.join(REPO_ROOT, 'docs', 'releases');
const REQUIRED_SECTIONS = ['Highlights', 'What changed', 'Full changelog'];
const CHANGE_CATEGORIES = ['Added', 'Changed', 'Fixed', 'Removed', 'Security'];
const ALLOWED_SECTIONS = ['Highlights', 'What changed', 'Upgrade notes', 'Full changelog'];
const FORBIDDEN_SECTIONS = ['Install', 'Verification'];
const PR_LINK = /https:\/\/github\.com\/Unheat\/Kites\/pull\/\d+/;
const ENTRY_LINK = /https:\/\/github\.com\/Unheat\/Kites\/(?:pull|commit)\/[\w-]+/;
const PLACEHOLDER = /\b(TODO|TBD|FIXME|lorem ipsum|vX\.Y\.Z)\b/i;

const argv = process.argv.slice(2);
let version = null;
let title = null;
let current = false;
const files = [];
for (let index = 0; index < argv.length; index += 1) {
  if (argv[index] === '--version') {
    version = argv[index + 1] ?? '';
    index += 1;
  } else if (argv[index] === '--title') {
    title = argv[index + 1] ?? '';
    index += 1;
  } else if (argv[index] === '--current') {
    current = true;
  } else if (argv[index].startsWith('--')) {
    console.error(`[release:check] unknown option ${argv[index]}`);
    process.exit(2);
  } else {
    files.push(path.resolve(REPO_ROOT, argv[index]));
  }
}

if (current) {
  const packageVersion = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;
  if (version && version !== packageVersion) {
    console.error(`[release:check] --current (${packageVersion}) conflicts with --version ${version}`);
    process.exit(2);
  }
  version = packageVersion;
}

if (version && !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`[release:check] --version must be X.Y.Z, got "${version}"`);
  process.exit(2);
}

if (files.length === 0) {
  if (version) {
    files.push(path.join(RELEASES_DIR, `v${version}.md`));
  } else if (fs.existsSync(RELEASES_DIR)) {
    files.push(
      ...fs
        .readdirSync(RELEASES_DIR)
        .filter((name) => /^v\d+\.\d+\.\d+\.md$/.test(name))
        .map((name) => path.join(RELEASES_DIR, name))
    );
  }
}

if (files.length === 0) {
  console.log('[release:check] no release notes found; nothing to validate.');
  process.exit(0);
}

/** Extract a `## Section` body, or null when absent. */
function sectionBody(markdown, heading) {
  const expression = new RegExp(`^## ${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm');
  const match = expression.exec(markdown);
  if (!match) return null;
  const rest = markdown.slice(match.index + match[0].length);
  const next = /^## /m.exec(rest);
  return (next ? rest.slice(0, next.index) : rest).trim();
}

/** Count exact `## Heading` occurrences. */
function headingCount(markdown, heading) {
  const expression = new RegExp(`^## ${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'gm');
  return [...markdown.matchAll(expression)].length;
}

/** Strip HTML comments before checking whether a section has content. */
function visibleText(body) {
  return body.replace(/<!--[\s\S]*?-->/g, '').trim();
}

const errors = [];
for (const file of files) {
  const label = path.relative(REPO_ROOT, file);
  if (!fs.existsSync(file)) {
    errors.push(`${label}: file does not exist`);
    continue;
  }
  const markdown = fs.readFileSync(file, 'utf8');
  if (PLACEHOLDER.test(markdown)) {
    errors.push(`${label}: contains placeholder text (TODO/TBD/vX.Y.Z/lorem ipsum)`);
  }
  if (/^#\s/m.test(markdown)) {
    errors.push(`${label}: put the release title in GitHub's title field, not an H1 in the body`);
  }

  const headings = [...markdown.matchAll(/^## (.+)$/gm)].map((match) => match[1].trim());
  for (const heading of headings) {
    if (FORBIDDEN_SECTIONS.includes(heading)) {
      errors.push(`${label}: remove "## ${heading}" — install steps belong in the README and test results belong in CI`);
    } else if (!ALLOWED_SECTIONS.includes(heading)) {
      errors.push(`${label}: unexpected section "## ${heading}"`);
    }
  }

  let lastIndex = -1;
  for (const heading of REQUIRED_SECTIONS) {
    const body = sectionBody(markdown, heading);
    if (body === null) {
      errors.push(`${label}: missing "## ${heading}"`);
      continue;
    }
    if (headingCount(markdown, heading) > 1) {
      errors.push(`${label}: duplicate "## ${heading}" heading`);
    }
    if (!visibleText(body)) errors.push(`${label}: "## ${heading}" is empty`);
    const index = markdown.indexOf(`## ${heading}`);
    if (index < lastIndex) errors.push(`${label}: "## ${heading}" is out of template order`);
    lastIndex = index;
  }

  const highlights = sectionBody(markdown, 'Highlights');
  if (highlights !== null && !/^-\s+\S/m.test(visibleText(highlights))) {
    errors.push(`${label}: "## Highlights" needs at least one bullet`);
  }

  const upgrade = sectionBody(markdown, 'Upgrade notes');
  if (upgrade !== null && !/^-\s+\S/m.test(visibleText(upgrade))) {
    errors.push(`${label}: "## Upgrade notes" needs at least one bullet`);
  }

  const changelog = sectionBody(markdown, 'Full changelog') ?? '';
  if (changelog && !/https:\/\/github\.com\/Unheat\/Kites\/compare\//.test(changelog)) {
    errors.push(`${label}: "## Full changelog" needs a GitHub compare link`);
  }
  if (version && changelog && !changelog.includes(`v${version}`)) {
    errors.push(`${label}: "## Full changelog" must end at v${version}`);
  }

  const changeBody = sectionBody(markdown, 'What changed') ?? '';
  const categories = [...changeBody.matchAll(/^### (.+)$/gm)].map((match) => match[1].trim());
  const seenCategories = new Set();
  for (const category of categories) {
    if (seenCategories.has(category)) errors.push(`${label}: duplicate "### ${category}" category`);
    seenCategories.add(category);
  }
  for (const category of CHANGE_CATEGORIES) {
    if (!seenCategories.has(category)) errors.push(`${label}: missing "### ${category}" category`);
  }
  for (const category of categories) {
    if (!CHANGE_CATEGORIES.includes(category)) {
      errors.push(`${label}: unknown change category "### ${category}"`);
      continue;
    }
    const start = changeBody.indexOf(`### ${category}`);
    const next = changeBody.indexOf('\n### ', start + 1);
    const body = visibleText(changeBody.slice(start, next === -1 ? undefined : next));
    if (!/^-\s+\S/m.test(body)) errors.push(`${label}: "### ${category}" has no bullet entries`);
    if (!PR_LINK.test(body)) errors.push(`${label}: "### ${category}" needs at least one PR link`);
    const entries = body.replace(/^### .+\n?/, '').trim();
    for (const entry of entries.split(/\n(?=-\s)/).filter((entry) => /^-\s/.test(entry))) {
      if (!ENTRY_LINK.test(entry)) errors.push(`${label}: "### ${category}" has an entry without a PR or commit link`);
    }
  }

  // The title is part of the note contract so CI can enforce it before publication, not only
  // after the release-event workflow sees the live title.
  const metadataTitle = /<!--\s*release-title:\s*(.+?)\s*-->/.exec(markdown)?.[1] ?? null;
  if (!metadataTitle) {
    errors.push(`${label}: missing "<!-- release-title: Kites vX.Y.Z — <headline> -->"`);
  }
  if (title && metadataTitle && title !== metadataTitle) {
    errors.push(`${label}: GitHub title does not match the release-title metadata`);
  }
  const effectiveTitle = title ?? metadataTitle;
  if (effectiveTitle) {
    const expectedTitle = version
      ? new RegExp(`^Kites v${version.replace(/\./g, '\\.')} [—-] \\S`)
      : /^Kites v\d+\.\d+\.\d+ [—-] \S/;
    if (!expectedTitle.test(effectiveTitle)) {
      errors.push(`${label}: title must be "Kites vX.Y.Z — <headline>" (got "${effectiveTitle}")`);
    }
  }

  if (version) {
    const expected = path.join(RELEASES_DIR, `v${version}.md`);
    // A release-event check writes the published body to a temporary file; only a checked-in
    // notes file has to live at docs/releases/vX.Y.Z.md.
    if (path.dirname(file) === RELEASES_DIR && file !== expected) {
      errors.push(`${label}: does not match --version ${version}`);
    }
    const packageVersion = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;
    const manifestVersion = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'manifest.json'), 'utf8')).version;
    if (packageVersion !== version) errors.push(`package.json is ${packageVersion}, expected ${version}`);
    if (manifestVersion !== version) errors.push(`manifest.json is ${manifestVersion}, expected ${version}`);
  }
}

if (errors.length > 0) {
  console.error(`[release:check] ${errors.length} violation(s):`);
  for (const error of errors) console.error(`  - ${error}`);
  console.error('\nCopy docs/releases/TEMPLATE.md and keep only categories with real entries.');
  process.exit(1);
}

console.log(`[release:check] OK — ${files.length} release note file(s) follow the template.`);
