import { deleteCachedOnnxAsset, downloadOnnxAsset, readCachedOnnxAsset } from './OnnxModelCache';

/**
 * Cache manager for neural speech bubble detector ONNX models using the browser Cache API.
 */
export class BubbleCacheManager {
  private static CACHE_NAME = 'kites-bubble-models-v1';

  /**
   * Checks if a bubble detector model exists in the Cache API.
   *
   * @param modelUrl - The full remote URL to the ONNX model file.
   * @returns True if cached and resident on disk, false otherwise.
   */
  static async isModelCached(modelUrl: string): Promise<boolean> {
    try {
      if (typeof caches === 'undefined') return false;
      return (await readCachedOnnxAsset(this.CACHE_NAME, modelUrl)) !== null;
    } catch (error) {
      console.warn(`[BubbleCacheManager] Failed to check cache for ${modelUrl}:`, error);
      return false;
    }
  }

  /**
   * Retrieves the model binary as an ArrayBuffer, reading from cache first and fetching if absent.
   *
   * @param modelUrl - The full remote URL to the ONNX model file.
   * @returns An ArrayBuffer holding the model weights.
   */
  static async getModelBuffer(modelUrl: string): Promise<ArrayBuffer> {
    const cached = await readCachedOnnxAsset(this.CACHE_NAME, modelUrl);
    if (cached) return cached;
    await downloadOnnxAsset(this.CACHE_NAME, modelUrl, () => {});
    const downloaded = await readCachedOnnxAsset(this.CACHE_NAME, modelUrl);
    if (!downloaded) throw new Error(`Downloaded model missing from cache: ${modelUrl}`);
    return downloaded;
  }

  /**
   * Removes a model asset from the bubble cache.
   *
   * @param modelUrl - The exact URL used as the cache key.
   * @returns True when a cached entry was removed.
   */
  static async deleteModel(modelUrl: string): Promise<boolean> {
    return deleteCachedOnnxAsset(this.CACHE_NAME, modelUrl);
  }

  /**
   * Downloads a model and streams download progress back via the provided callback.
   *
   * @param modelUrl - The full remote URL to the ONNX model file.
   * @param progressCallback - Callback receiving monotonic progress from 0.0 to 1.0.
   */
  static async downloadModelWithProgress(
    modelUrl: string,
    progressCallback: (progress: number) => void
  ): Promise<void> {
    await downloadOnnxAsset(this.CACHE_NAME, modelUrl, progressCallback);
  }
}
