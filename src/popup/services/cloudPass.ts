/**
 * Shared constants and labels for the Kites Cloud Pass quota.
 *
 * The daily allowance only applies to the Cloud Shared Pool translation engine
 * (`cloudflare-translate`); Google Translate, WebGPU models and custom APIs do not
 * consume it.
 */

/** Translation engine id for the Cloud Shared Pool (Kites Cloud Pass). */
export const CLOUD_SHARED_POOL_ENGINE_ID = 'cloudflare-translate';

/** Daily translation allowance for the Kites Cloud Pass. */
export const CLOUD_PASS_DAILY_QUOTA = 100;

/**
 * Formats the remaining Cloud Pass quota for inline display.
 *
 * @param remaining - Translations left today; defaults to the full daily allowance.
 * @returns Quota label such as `100 / 100 translations left`.
 */
export function formatCloudQuota(remaining?: number): string {
  return `${remaining ?? CLOUD_PASS_DAILY_QUOTA} / ${CLOUD_PASS_DAILY_QUOTA} translations left`;
}
