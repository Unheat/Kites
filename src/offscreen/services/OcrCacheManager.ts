import { getOcrMirrorUrl, ocrRegistry, resolveOcrTier } from '../engines/ocr/ocrRegistry';
import { deleteCachedOnnxAsset, downloadOnnxAsset, readCachedOnnxAsset } from './OnnxModelCache';

/**
 * Cache and download manager for OCR models and character dictionaries.
 * Stores weights in Cache API under 'kites-ocr-models-v2' to ensure 100% offline
 * loading and zero network latency during active translation jobs.
 */
export class OcrCacheManager {
  private static CACHE_NAME = 'kites-ocr-models-v2';

  /**
   * Checks if an exact URL is cached in the Cache API.
   *
   * @param url - The absolute URL of the model file or dictionary.
   * @returns Promise resolving to true if cached, false otherwise.
   */
  static async isUrlCached(url: string): Promise<boolean> {
    try {
      if (typeof caches === 'undefined') return false;
      return (await readCachedOnnxAsset(this.CACHE_NAME, url)) !== null;
    } catch (e) {
      console.warn(`[OcrCacheManager] Failed to check cache for ${url}:`, e);
      return false;
    }
  }

  /**
   * Checks if all 3 components of an OCR model (detection, recognition, dictionary)
   * are fully cached and ready for inference.
   *
   * @param modelId - The OCR model tier ID (e.g. 'v6-small').
   * @returns Promise resolving to true if completely cached, false otherwise.
   */
  static async isModelCached(modelId: string): Promise<boolean> {
    try {
      if (typeof caches === 'undefined') return false;
      const entry = this.resolveEntry(modelId);
      if (!entry) return false;

      const urls = [entry.detectionUrl, entry.recognitionUrl, entry.charactersDictionaryUrl];
      const matches = await Promise.all(urls.map((url) => this.isUrlCached(url)));
      return matches.every(Boolean);
    } catch (e) {
      console.warn(`[OcrCacheManager] Failed to check model cache for ${modelId}:`, e);
      return false;
    }
  }

  /**
   * Retrieves an ArrayBuffer for a given model URL, serving from cache when available
   * or downloading and caching automatically. Registry URLs fall back to the pinned
   * Hugging Face mirror when the primary host fails; the cache entry stays keyed by
   * the requested URL.
   *
   * @param url - The absolute URL of the asset.
   * @returns ArrayBuffer of the requested asset.
   */
  static async getModelBuffer(url: string): Promise<ArrayBuffer> {
    const fallbackUrls = this.fallbackUrls(url);
    if (typeof caches === 'undefined') {
      const response = await this.fetchWithFallback(url, fallbackUrls);
      return await response.arrayBuffer();
    }
    const cached = await readCachedOnnxAsset(this.CACHE_NAME, url);
    if (cached) return cached;
    await downloadOnnxAsset(this.CACHE_NAME, url, () => {}, fallbackUrls);
    const downloaded = await readCachedOnnxAsset(this.CACHE_NAME, url);
    if (!downloaded) throw new Error(`Downloaded model missing from cache: ${url}`);
    return downloaded;
  }

  /**
   * Resolves the mirror URLs to try when a primary OCR asset URL fails.
   *
   * @param url - Primary asset URL from the OCR registry.
   * @returns Ordered fallback URLs; empty when the URL has no mirror mapping.
   */
  private static fallbackUrls(url: string): string[] {
    const mirrorUrl = getOcrMirrorUrl(url);
    return mirrorUrl ? [mirrorUrl] : [];
  }

  /**
   * Fetches an OCR asset from the primary URL, falling back to the mirror when it fails.
   *
   * @param url - Primary asset URL.
   * @param fallbackUrls - Ordered fallback URLs.
   * @returns The first successful response.
   */
  private static async fetchWithFallback(url: string, fallbackUrls: readonly string[]): Promise<Response> {
    let lastError: unknown;
    for (const candidateUrl of [url, ...fallbackUrls]) {
      try {
        const response = await fetch(candidateUrl);
        if (response.ok) return response;
        await response.body?.cancel();
        lastError = new Error(`Failed to fetch ${candidateUrl}: ${response.statusText}`);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /**
   * Downloads a single resource while tracking streamed bytes to update progress.
   *
   * @param url - Resource URL to download.
   * @param progressCallback - Callback receiving fractional progress (0 to 1).
   */
  private static async downloadUrlWithStreamProgress(
    url: string,
    progressCallback: (fraction: number) => void
  ): Promise<void> {
    if (typeof caches === 'undefined') {
      progressCallback(1);
      return;
    }
    await downloadOnnxAsset(this.CACHE_NAME, url, progressCallback, this.fallbackUrls(url));
  }

  /**
   * Removes every cached file belonging to an OCR tier.
   *
   * @param modelId - OCR tier ID whose files should be removed.
   * @returns Number of cache entries removed.
   */
  static async deleteModel(modelId: string): Promise<number> {
    if (typeof caches === 'undefined') return 0;
    const entry = this.resolveEntry(modelId);
    if (!entry) throw new Error(`Unknown OCR model: ${modelId}`);
    const urls = [entry.detectionUrl, entry.recognitionUrl, entry.charactersDictionaryUrl];
    return (await Promise.all(urls.map((url) => deleteCachedOnnxAsset(this.CACHE_NAME, url))))
      .filter(Boolean).length;
  }

  /**
   * Resolves a known OCR tier id, including the legacy `paddle-dbnet` alias.
   *
   * @param modelId - OCR tier id from settings or a message.
   * @returns Registry entry, or undefined when the id is unknown.
   */
  private static resolveEntry(modelId: string) {
    if (modelId !== 'paddle-dbnet' && !ocrRegistry[modelId]) return undefined;
    return ocrRegistry[resolveOcrTier(modelId)];
  }

  /**
   * Downloads the detection model, recognition model, and character dictionary
   * sequentially with monotonic progress reporting (0 to 1). Each asset falls back
   * to the pinned Hugging Face mirror when its primary URL fails.
   *
   * @param modelId - OCR tier ID to download.
   * @param progressCallback - Callback receiving progress number (0 to 1).
   */
  static async downloadModelWithProgress(
    modelId: string,
    progressCallback: (progress: number) => void
  ): Promise<void> {
    const entry = this.resolveEntry(modelId);
    if (!entry) {
      throw new Error(`[OcrCacheManager] Unknown OCR model: ${modelId}`);
    }

    // Allocation ratios for overall progress:
    // Detection (approx 30%), Recognition (approx 65%), Dictionary (approx 5%)
    const DET_WEIGHT = 0.30;
    const REC_WEIGHT = 0.65;
    const DICT_WEIGHT = 0.05;

    // 1. Download Detection Model
    await this.downloadUrlWithStreamProgress(entry.detectionUrl, (p) => {
      progressCallback(p * DET_WEIGHT);
    });

    // 2. Download Recognition Model
    await this.downloadUrlWithStreamProgress(entry.recognitionUrl, (p) => {
      progressCallback(DET_WEIGHT + p * REC_WEIGHT);
    });

    // 3. Download Character Dictionary
    await this.downloadUrlWithStreamProgress(entry.charactersDictionaryUrl, (p) => {
      progressCallback(DET_WEIGHT + REC_WEIGHT + p * DICT_WEIGHT);
    });

    progressCallback(1);
  }
}
