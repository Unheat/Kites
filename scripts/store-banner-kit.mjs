// Shared helpers for the Chrome store screenshot and promo generators.
// Keeping the guard in one place prevents one output from regressing while the other is fixed.
import fs from 'fs';
import path from 'path';

// Approved copy for the on-device mode. Keep the general percentage guard intact.
export const ON_DEVICE_PRICE = '100% free on-device';

// Store-review hazards: named sites, AI vendors or models, and unqualified
// privacy/cost claims. The rendered text is checked before any JPEG is written.
export const BANNED_COPY = [
  /twitter/i,
  /pixiv/i,
  /instagram/i,
  /pbs\.twimg/i,
  /rolascan/i,
  /google translate/i,
  /paddleocr/i,
  /qwen/i,
  /gemma/i,
  /llama/i,
  /\b100\s*%/i,
  /\bzero\b/i,
];

/**
 * Reject rendered text that would leak a store-review keyword or an unqualified claim.
 * @param {string} text Visible page text after the document is mounted.
 * @param {string} label Output filename used in the failure message.
 * @returns {void}
 */
export function assertCleanCopy(text, label) {
  const match = BANNED_COPY.find((pattern) => pattern.test(text));
  if (match) throw new Error(`Banned store copy in ${label}: ${match}`);
}

/**
 * Build a repository-relative image reader for one generator root.
 * @param {string} rootDir Repository root.
 * @returns {(relPath: string) => string} Function returning a base64 data URL.
 */
export function createAssetReader(rootDir) {
  return (relPath) => {
    const absPath = path.resolve(rootDir, relPath);
    const data = fs.readFileSync(absPath);
    const ext = path.extname(relPath).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
    return `data:${mime};base64,${data.toString('base64')}`;
  };
}
