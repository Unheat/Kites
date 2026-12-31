import fs from 'fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Registries containing on-demand external model downloads.
 */
const REGISTRIES = [
  { name: 'Inpaint', file: 'src/offscreen/engines/inpaint/inpaintRegistry.ts' },
  { name: 'Bubble', file: 'src/offscreen/engines/bubble/bubbleRegistry.ts' },
  { name: 'Color', file: 'src/offscreen/engines/color/colorRegistry.ts' },
  { name: 'OCR', file: 'src/offscreen/engines/ocr/ocrRegistry.ts' },
];

const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2000;

async function validateUrl(url) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      // Use redirect: 'manual' to validate that HuggingFace resolver finds the file (302 redirect)
      // without triggering downstream AWS/Cloudflare CDN rate limits (HTTP 429).
      const res = await fetch(url, {
        method: 'HEAD',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
      });

      // 200 (direct hit) or 300-308 (valid resolve redirect to storage backend)
      const isValid = res.status === 200 || (res.status >= 300 && res.status < 400);

      if (isValid) {
        return { ok: true, status: res.status };
      }

      if (res.status === 404) {
        return { ok: false, status: 404, error: 'File or repository does not exist (404)' };
      }

      // Transient rate limits or server errors: retry with backoff
      if (attempt < MAX_RETRIES && (res.status === 429 || res.status >= 500)) {
        console.log(`  ⚠️ Attempt ${attempt} returned HTTP ${res.status}, retrying in ${RETRY_DELAY_MS * attempt}ms...`);
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * attempt));
        continue;
      }

      return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    } catch (err) {
      if (attempt < MAX_RETRIES) {
        console.log(`  ⚠️ Attempt ${attempt} failed (${err.message}), retrying in ${RETRY_DELAY_MS * attempt}ms...`);
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * attempt));
        continue;
      }
      return { ok: false, error: err.message };
    }
  }
  return { ok: false, error: 'Max retries exceeded' };
}

/**
 * Extracts every external model URL referenced by one registry source file.
 *
 * @param content Registry source text.
 * @param fileName Registry path used to select the OCR template handling.
 * @returns Unique URLs to validate.
 */
export function extractUrlsFromContent(content, fileName) {
  const urls = [];

  // 1. HuggingFace URLs (all registries except OCR, whose templates are expanded below)
  const hfUrls = [...content.matchAll(/https:\/\/huggingface\.co\/[^\s'"`]+/g)]
    .map((m) => m[0])
    .filter((url) => !url.includes('${'));
  urls.push(...hfUrls);

  // 2. Direct GitHub raw/media URLs (if any written literally)
  // EXCLUDE base URL constants (MODEL_BASE_URL, DICT_BASE_URL) which are template variables, not actual model URLs
  const ghDirectUrls = [...content.matchAll(/https:\/\/(?:media|raw)\.githubusercontent\.com\/[^\s'"`]+/g)]
    .map((m) => m[0])
    .filter((url) => !url.includes('${') && !url.endsWith('/main') && !url.endsWith('/main/'));
  urls.push(...ghDirectUrls);

  // 3. OCR registry special handling: template literals with MODEL_BASE_URL / DICT_BASE_URL plus
  // the Hugging Face mirror (`MIRROR_BASE_URL`) used for fallback downloads.
  if (fileName.includes('ocrRegistry')) {
    const commit = content.match(/OCR_MODEL_COMMIT\s*=\s*'([0-9a-f]{40})'/)?.[1];
    if (!commit) {
      throw new Error(`Could not read OCR_MODEL_COMMIT from ${fileName}`);
    }
    const mirrorCommit = content.match(/OCR_MODEL_MIRROR_COMMIT\s*=\s*'([0-9a-f]{40})'/)?.[1];
    if (!mirrorCommit) {
      throw new Error(`Could not read OCR_MODEL_MIRROR_COMMIT from ${fileName}`);
    }
    const MODEL_BASE_URL = `https://media.githubusercontent.com/media/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models/${commit}`;
    const DICT_BASE_URL = `https://raw.githubusercontent.com/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models/${commit}`;
    const MIRROR_BASE_URL = `https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/${mirrorCommit}`;

    // Every registry asset is a `${MODEL_BASE_URL}/...` or `${DICT_BASE_URL}/...` template literal;
    // the Hugging Face mirror serves the same relative path. The entry count guard makes a future
    // registry URL fail loudly instead of being silently skipped by this validator.
    const templateUrls = [...content.matchAll(/`\$\{(MODEL_BASE_URL|DICT_BASE_URL)\}([^`]+)`/g)];
    const entryCount = (content.match(/\bdetectionUrl\s*:\s*`/g) ?? []).length;
    if (entryCount === 0 || templateUrls.length !== entryCount * 3) {
      throw new Error(
        `Expected ${entryCount * 3} OCR registry URL templates (3 per entry) in ${fileName} but found ${templateUrls.length}; ` +
        'update scripts/validate-model-urls.mjs to extract the new URLs'
      );
    }
    for (const [, baseName, suffix] of templateUrls) {
      const primaryBase = baseName === 'MODEL_BASE_URL' ? MODEL_BASE_URL : DICT_BASE_URL;
      urls.push(primaryBase + suffix);
      urls.push(MIRROR_BASE_URL + suffix);
    }
  }

  return [...new Set(urls)];
}

/**
 * Validates every external model URL in the registries.
 *
 * @returns {Promise<void>}
 */
async function main() {
  let totalChecked = 0;
  let totalFailed = 0;

  console.log('--- Validating External Model Registry URLs ---\n');

  for (const registry of REGISTRIES) {
    if (!fs.existsSync(registry.file)) {
      console.warn(`⚠️ Registry file not found: ${registry.file}`);
      continue;
    }

    const content = fs.readFileSync(registry.file, 'utf8');
    const urls = extractUrlsFromContent(content, registry.file);

    console.log(`[${registry.name} Registry] (${urls.length} URLs in ${registry.file}):`);

    if (urls.length === 0) {
      console.log('  (no external model URLs found)');
      continue;
    }

    for (const url of urls) {
      totalChecked++;
      process.stdout.write(`  Validating ${url}... `);
      const result = await validateUrl(url);
      if (result.ok) {
        console.log(`✅ OK (${result.status})`);
      } else {
        console.log(`❌ FAILED (${result.error || `HTTP ${result.status}`})`);
        totalFailed++;
      }
    }
    console.log('');
  }

  console.log(`Summary: ${totalChecked} checked, ${totalChecked - totalFailed} passed, ${totalFailed} failed.`);

  if (totalFailed > 0) {
    console.error('\n❌ One or more model URLs failed validation.');
    process.exit(1);
  } else {
    console.log('\n✅ All external model registry URLs validated successfully.');
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await main();
}