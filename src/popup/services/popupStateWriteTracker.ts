/** Default number of self-written snapshots retained for echo matching. */
const DEFAULT_MAX_PENDING_WRITES = 64;

/**
 * Serializes a popup state snapshot into a canonical string for equality checks.
 *
 * Object keys are sorted recursively and `undefined` object properties are omitted,
 * matching how `chrome.storage.local` round-trips JSON-like values.
 *
 * @param value - Snapshot value to serialize.
 * @returns Canonical string representation of the value.
 */
export function serializePopupStateSnapshot(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }
  if (Array.isArray(value)) {
    return `[${value
      .map((item) =>
        item === undefined || typeof item === 'function' || typeof item === 'symbol'
          ? 'null'
          : serializePopupStateSnapshot(item)
      )
      .join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(
      ([, entryValue]) =>
        entryValue !== undefined &&
        typeof entryValue !== 'function' &&
        typeof entryValue !== 'symbol'
    )
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${serializePopupStateSnapshot(entryValue)}`)
    .join(',')}}`;
}

/**
 * Tracks snapshots written by this popup so their storage echoes can be ignored.
 *
 * `chrome.storage.onChanged` fires for the popup's own `chrome.storage.local.set`
 * calls as well as external writes. Applying an echo of an older write would
 * overwrite newer local state (for example while dragging an opacity slider), so
 * each write is recorded before it is sent and consumed when its echo arrives.
 */
export class PopupStateWriteTracker {
  private readonly pending: string[] = [];
  private readonly maxPending: number;

  /**
   * Creates a tracker that retains at most `maxPending` unmatched snapshots.
   *
   * @param maxPending - Maximum number of pending self-written snapshots to remember.
   */
  constructor(maxPending: number = DEFAULT_MAX_PENDING_WRITES) {
    this.maxPending = maxPending;
  }

  /**
   * Records a snapshot that this popup is about to persist.
   *
   * @param snapshot - State snapshot passed to `chrome.storage.local.set`.
   * @returns Nothing.
   */
  record(snapshot: unknown): void {
    this.pending.push(serializePopupStateSnapshot(snapshot));
    if (this.pending.length > this.maxPending) {
      this.pending.shift();
    }
  }

  /**
   * Removes one recorded snapshot after its write failed and will never echo.
   *
   * @param snapshot - State snapshot whose write failed.
   * @returns Nothing.
   */
  forget(snapshot: unknown): void {
    const serialized = serializePopupStateSnapshot(snapshot);
    const index = this.pending.indexOf(serialized);
    if (index !== -1) {
      this.pending.splice(index, 1);
    }
  }

  /**
   * Consumes an incoming storage change when it matches a pending self-write.
   *
   * @param incoming - `newValue` from the `chrome.storage.onChanged` event.
   * @returns True when the change is an echo of this popup's own write.
   */
  consumeSelfWrite(incoming: unknown): boolean {
    const serialized = serializePopupStateSnapshot(incoming);
    const index = this.pending.indexOf(serialized);
    if (index === -1) {
      return false;
    }
    this.pending.splice(index, 1);
    return true;
  }
}
