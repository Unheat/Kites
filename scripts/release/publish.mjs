/**
 * Single validated path for publishing a Kites GitHub release.
 *
 * Checks that the checked-in note passes the template contract, that the tag exists on the current
 * history, and that the packaged zip exists, then calls `gh release create` with the metadata title
 * and the note file verbatim. A dry run prints the command without publishing.
 *
 * Usage:
 *   npm run release:publish -- --version 1.5.6
 *   npm run release:publish -- --version 1.5.6 --dry-run
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const packageVersion = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? null : args[index + 1] ?? '';
};
const version = option('--version') || packageVersion;
const dryRun = args.includes('--dry-run');
const notes = path.join(REPO_ROOT, 'docs', 'releases', `v${version}.md`);
const asset = path.join(REPO_ROOT, option('--asset') || `kites-v${version}.zip`);
const tag = `v${version}`;

const metadataTitle = fs.existsSync(notes)
  ? /<!--\s*release-title:\s*(.+?)\s*-->/.exec(fs.readFileSync(notes, 'utf8'))?.[1] ?? null
  : null;
const title = option('--title') || metadataTitle;
if (!title) {
  console.error(`[release:publish] ${notes} has no release-title metadata; add it before publishing.`);
  process.exit(1);
}

const validation = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/release/check-notes.mjs'), notes, '--version', version, '--title', title], { stdio: 'inherit' });
if (validation.status !== 0) process.exit(validation.status ?? 1);

const runGit = (gitArgs) => spawnSync('git', gitArgs, { cwd: REPO_ROOT, encoding: 'utf8' });
if (runGit(['rev-parse', '--verify', `refs/tags/${tag}`]).status !== 0) {
  console.error(`[release:publish] tag ${tag} does not exist; create and push it first.`);
  process.exit(1);
}
const head = runGit(['rev-parse', 'HEAD']).stdout.trim();
const tagged = runGit(['rev-parse', `${tag}^{commit}`]).stdout.trim();
if (head !== tagged) {
  console.error(`[release:publish] ${tag} points at ${tagged.slice(0, 9)}, not HEAD ${head.slice(0, 9)}; check out the released commit.`);
  process.exit(1);
}
if (runGit(['status', '--porcelain']).stdout.trim()) {
  console.error('[release:publish] working tree is dirty; commit the release changes before publishing.');
  process.exit(1);
}
if (!fs.existsSync(asset)) {
  console.error(`[release:publish] missing ${asset}; run npm run package first.`);
  process.exit(1);
}

// Prove the asset was built from this release, not left over from an earlier one.
const readZipManifest = () => {
  const unzip = spawnSync('unzip', ['-p', asset, 'manifest.json'], { encoding: 'utf8' });
  if (!unzip.error) return unzip.status === 0 ? unzip.stdout : null;
  const tar = spawnSync('tar', ['-xOf', asset, 'manifest.json'], { encoding: 'utf8' });
  return tar.status === 0 ? tar.stdout : null;
};
const zipManifest = readZipManifest();
if (!zipManifest) {
  console.error(`[release:publish] could not read manifest.json from ${path.basename(asset)}; rebuild with npm run package.`);
  process.exit(1);
}
const zipVersion = JSON.parse(zipManifest).version;
if (zipVersion !== version) {
  console.error(`[release:publish] ${path.basename(asset)} contains manifest ${zipVersion}, expected ${version}; rebuild it.`);
  process.exit(1);
}

const command = ['release', 'create', tag, '--title', title, '--notes-file', notes, '--latest', asset];
if (dryRun) {
  console.log(`[release:publish] dry run: gh ${command.join(' ')}`);
  process.exit(0);
}
const release = spawnSync('gh', command, { cwd: REPO_ROOT, stdio: 'inherit' });
process.exit(release.status ?? 1);
