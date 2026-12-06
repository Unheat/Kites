import { deleteCachedOnnxAsset, downloadOnnxAsset, readCachedOnnxAsset } from './OnnxModelCache';

/** Cache API lifecycle for inpainting model and external-data assets. */
export class InpaintCacheManager {
  private static CACHE_NAME = 'kites-inpaint-models-v1';

  /**
   * Checks if a model exists in the Cache API.
   * @param modelUrl The full URL to the ONNX model or data file.
   * @returns true if cached, false otherwise.
   */
  static async isModelCached(modelUrl: string): Promise<boolean> {
    try {
      if (typeof caches === 'undefined') return false;
      return (await readCachedOnnxAsset(this.CACHE_NAME, modelUrl)) !== null;
    } catch (e) {
      console.warn(`[InpaintCacheManager] Failed to check cache for ${modelUrl}:`, e);
      return false;
    }
  }

  /**
   * Fetches the model as an ArrayBuffer, preferring the cache.
   * If not cached, it will download it (without progress tracking) and cache it.
   * @param modelUrl The full URL to the ONNX model or data file.
   * @returns ArrayBuffer of the model.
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
   * Removes one cached inpainting asset.
   *
   * @param modelUrl - Exact URL used as the cache key.
   * @returns True when an entry was removed.
   */
  static async deleteModel(modelUrl: string): Promise<boolean> {
    return deleteCachedOnnxAsset(this.CACHE_NAME, modelUrl);
  }

  /**
   * Downloads a model and streams progress back via the provided callback.
   * @param modelUrl The full URL to the ONNX model or data file.
   * @param progressCallback Callback with progress from 0 to 1.
   */
  static async downloadModelWithProgress(
    modelUrl: string,
    progressCallback: (progress: number) => void
  ): Promise<void> {
    await downloadOnnxAsset(this.CACHE_NAME, modelUrl, progressCallback);
  }
}
