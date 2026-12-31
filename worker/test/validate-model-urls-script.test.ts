import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface ValidateUrlsModule {
  extractUrlsFromContent: (content: string, fileName: string) => string[];
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const scriptUrl = pathToFileURL(path.join(repoRoot, 'scripts/validate-model-urls.mjs')).href;
const script = (await import(/* @vite-ignore */ scriptUrl)) as ValidateUrlsModule;
const registryPath = 'src/offscreen/engines/ocr/ocrRegistry.ts';
const content = readFileSync(path.join(repoRoot, registryPath), 'utf8');

describe('validate-model-urls OCR mirror extraction', () => {
  it('extracts both primary and Hugging Face mirror OCR URLs', () => {
    const urls = script.extractUrlsFromContent(content, registryPath);
    const commit = content.match(/OCR_MODEL_COMMIT\s*=\s*'([0-9a-f]{40})'/)?.[1];
    const mirrorCommit = content.match(/OCR_MODEL_MIRROR_COMMIT\s*=\s*'([0-9a-f]{40})'/)?.[1];
    expect(commit).toBeDefined();
    expect(mirrorCommit).toBeDefined();

    const primaryPrefixes = [
      `https://media.githubusercontent.com/media/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models/${commit}/`,
      `https://raw.githubusercontent.com/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models/${commit}/`,
    ];
    const mirrorPrefix = `https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/${mirrorCommit}/`;

    const primary = urls.filter((url) => primaryPrefixes.some((prefix) => url.startsWith(prefix)));
    const mirror = urls.filter((url) => url.startsWith(mirrorPrefix));
    expect(primary.length).toBeGreaterThan(0);
    expect(mirror).toHaveLength(primary.length);

    const mirrorSuffixes = new Set(mirror.map((url) => url.slice(mirrorPrefix.length)));
    for (const url of primary) {
      const prefix = primaryPrefixes.find((candidate) => url.startsWith(candidate))!;
      expect(mirrorSuffixes.has(url.slice(prefix.length))).toBe(true);
    }
    expect(urls).toContain(`${mirrorPrefix}detection/PP-OCRv6_small_det.onnx`);
    expect(urls).toContain(`${mirrorPrefix}recognition/ppocrv6_dict.txt`);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it('fails loudly when the mirror commit or a registry URL template is missing', () => {
    expect(() =>
      script.extractUrlsFromContent(
        "export const OCR_MODEL_COMMIT = '60c7c79a407c434c4dee94221703fd3278471f57';",
        'ocrRegistry.ts'
      )
    ).toThrow('OCR_MODEL_MIRROR_COMMIT');

    const withoutMirror = content.replace(/OCR_MODEL_MIRROR_COMMIT\s*=\s*'[0-9a-f]{40}'/, "OCR_MODEL_MIRROR_COMMIT = ''");
    expect(() => script.extractUrlsFromContent(withoutMirror, 'ocrRegistry.ts')).toThrow('OCR_MODEL_MIRROR_COMMIT');

    const skippedEntryUrl = content.replace(/charactersDictionaryUrl:\s*`[^`]+`,\n(\s*isAdvanced: false\n\s*\},)/, '$1');
    expect(skippedEntryUrl).not.toBe(content);
    expect(() => script.extractUrlsFromContent(skippedEntryUrl, 'ocrRegistry.ts')).toThrow(
      'update scripts/validate-model-urls.mjs'
    );
  });
});
