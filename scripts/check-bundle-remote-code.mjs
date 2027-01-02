/**
 * Bundle remote-code gate: Chrome Web Store rejects Manifest V3 packages that reference
 * remotely-hosted code. Scans the built extension directory (default `dist/`) for CDN hosts,
 * remote .js/.mjs/.cjs/.wasm URLs, and remote importScripts()/import() calls. Remote
 * model/font/data URLs (`.onnx`, `.woff2`, `.json`, docs links) are allowed.
 *
 * Usage: node scripts/check-bundle-remote-code.mjs [bundleDir]
 */
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_BUNDLE_DIR = 'dist';
const SCANNED_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.html', '.htm', '.json', '.css']);
const REMOTE_CODE_HOSTS = [
  'jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'esm.sh',
  'skypack.dev',
  'jspm.io',
];
const REMOTE_CODE_EXTENSIONS = ['.js', '.mjs', '.cjs', '.wasm'];
const SNIPPET_PADDING = 40;
const MAX_SNIPPET_LENGTH = 220;

const URL_PATTERN = /https?:\/\/[^\s"'`<>)\]\\]+/g;
const PROTOCOL_RELATIVE_HOST_PATTERN =
  /(?<![:a-z0-9.-])\/\/(?:[a-z0-9-]+\.)*(?:jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|skypack\.dev|jspm\.io)\b/gi;
const REMOTE_IMPORT_SCRIPTS_PATTERN = /\bimportScripts\s*\(\s*(['"`])(?:https?:)?\/\//g;
const REMOTE_DYNAMIC_IMPORT_PATTERN = /\bimport\s*\(\s*(['"`])(?:https?:)?\/\//g;
const TRAILING_URL_PUNCTUATION = /[.,;:]+$/;

/** Return true when the URL hostname is one of the blocklisted remote code hosts. */
function isBlockedHost(hostname) {
  const normalized = hostname.toLowerCase();
  return REMOTE_CODE_HOSTS.some((host) => normalized === host || normalized.endsWith(`.${host}`));
}

/** Collapse whitespace and keep a readable window around a match. */
function buildSnippet(content, index, length) {
  const start = Math.max(0, index - SNIPPET_PADDING);
  const end = Math.min(content.length, index + length + SNIPPET_PADDING);
  const snippet = content.slice(start, end).replace(/\s+/g, ' ').trim();
  return snippet.length > MAX_SNIPPET_LENGTH ? `${snippet.slice(0, MAX_SNIPPET_LENGTH)}…` : snippet;
}

/** Convert a string offset to a 1-based line number. */
function lineNumberAt(content, index) {
  let line = 1;
  for (let position = 0; position < index; position += 1) {
    if (content.charCodeAt(position) === 10) line += 1;
  }
  return line;
}

/** Collect remote-code hits in one text file. */
function scanContent(relativeFile, content) {
  const hits = [];
  const record = (index, length, rule) => {
    hits.push({
      file: relativeFile,
      line: lineNumberAt(content, index),
      rule,
      snippet: buildSnippet(content, index, length),
    });
  };

  for (const match of content.matchAll(URL_PATTERN)) {
    const rawUrl = match[0].replace(TRAILING_URL_PUNCTUATION, '');
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      continue;
    }
    if (isBlockedHost(url.hostname)) {
      record(match.index, rawUrl.length, 'remote-code-host');
      continue;
    }
    const pathname = url.pathname.toLowerCase();
    if (REMOTE_CODE_EXTENSIONS.some((extension) => pathname.endsWith(extension))) {
      record(match.index, rawUrl.length, 'remote-code-url');
    }
  }

  for (const match of content.matchAll(PROTOCOL_RELATIVE_HOST_PATTERN)) {
    record(match.index, match[0].length, 'remote-code-host');
  }

  for (const match of content.matchAll(REMOTE_IMPORT_SCRIPTS_PATTERN)) {
    record(match.index, match[0].length, 'remote-import-script');
  }

  for (const match of content.matchAll(REMOTE_DYNAMIC_IMPORT_PATTERN)) {
    record(match.index, match[0].length, 'remote-dynamic-import');
  }

  return hits;
}

/** Recursively list scannable text files under the bundle directory. */
function collectFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath));
    } else if (entry.isFile() && SCANNED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(fullPath);
    }
  }
  return files;
}

const bundleDir = path.resolve(process.argv[2] ?? DEFAULT_BUNDLE_DIR);
if (!fs.existsSync(bundleDir) || !fs.statSync(bundleDir).isDirectory()) {
  console.error(`[bundle-gate] ERROR: bundle directory not found: ${bundleDir}`);
  process.exit(1);
}

const files = collectFiles(bundleDir).sort();
const hits = [];
for (const file of files) {
  const relativeFile = path.relative(bundleDir, file).split(path.sep).join('/');
  hits.push(...scanContent(relativeFile, fs.readFileSync(file, 'utf8')));
}

if (hits.length > 0) {
  for (const hit of hits) {
    console.error(`[bundle-gate] FAIL ${hit.file}:${hit.line}: [${hit.rule}] ${hit.snippet}`);
  }
  console.error(
    `[bundle-gate] FAIL: ${hits.length} remote-code hit(s) in ${bundleDir}. ` +
      'Manifest V3 forbids remotely-hosted code.'
  );
  process.exit(1);
}

console.log(`[bundle-gate] OK: scanned ${files.length} files in ${bundleDir}; no remotely-hosted code found.`);
