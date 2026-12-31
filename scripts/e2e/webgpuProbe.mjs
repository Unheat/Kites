/**
 * Hardware WebGPU probe result checks shared by browser e2e flows.
 *
 * @e2e
 */

/**
 * Evaluate the in-page WebGPU probe result and fail fast when real hardware is unavailable.
 *
 * @param gpu Probe result returned by the offscreen document.
 */
export function assertWebGpuProbe(gpu) {
  if (!gpu?.supported) throw new Error('navigator.gpu is not available in the offscreen document.');
  if (!gpu.adapterAvailable) {
    throw new Error('No high-performance WebGPU adapter is available; real hardware is required.');
  }
  if (gpu.isFallbackAdapter) {
    throw new Error('WebGPU is using a software fallback adapter (SwiftShader); real hardware is required.');
  }
}
