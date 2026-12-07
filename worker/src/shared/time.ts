/** Shared UTC time-window helpers. */

/**
 * Returns the first millisecond of the next UTC calendar day.
 *
 * Provider daily limits and the worker's conservative global admission cap reset at 00:00 UTC in
 * this codebase. Using one helper keeps the retry hint and the quota response from disagreeing.
 *
 * @param now - Current epoch timestamp in milliseconds.
 * @returns Epoch timestamp for the next UTC midnight.
 */
export function nextUtcMidnightMs(now: number): number {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}
