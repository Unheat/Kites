/**
 * Timers that interrupt a generation only when it actually stops making progress.
 *
 * The previous watchdog multiplied the requested token budget by an assumed token rate, so it
 * measured permission rather than progress: a batch that legitimately took longer than the
 * assumption was interrupted mid-answer on a slow device, and a model that hung after two tokens
 * was allowed to keep the GPU busy until the same fixed deadline.
 *
 * Two independent bounds replace it:
 * - an idle window, re-armed every time a token arrives, which catches a genuinely stuck
 *   generation within seconds;
 * - an absolute ceiling, which guarantees the slot is released even if tokens keep trickling in.
 *
 * A slow first token (prompt prefill, queueing) is not the same as silence between tokens, so the
 * first window can be longer than the idle window: `start()` arms `firstTokenMs`, and the first
 * `touch()` switches every later re-arm to `idleMs`.
 */
export class ProgressWatchdog {
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private ceilingTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly idleMs: number;
  private readonly firstTokenMs: number;
  private readonly ceilingMs: number;
  private readonly onExpire: (reason: 'idle' | 'ceiling') => void;

  /**
   * @param idleMs - Longest silence tolerated between two tokens.
   * @param ceilingMs - Longest total time for one generation, progress or not.
   * @param onExpire - Called with the reason when a bound is hit.
   * @param firstTokenMs - Window for the first token before `idleMs` takes over; defaults to
   * `idleMs` so callers without a distinct prefill budget behave as before.
   */
  constructor(
    idleMs: number,
    ceilingMs: number,
    onExpire: (reason: 'idle' | 'ceiling') => void,
    firstTokenMs: number = idleMs
  ) {
    this.idleMs = idleMs;
    this.firstTokenMs = firstTokenMs;
    this.ceilingMs = ceilingMs;
    this.onExpire = onExpire;
  }

  /**
   * Starts the absolute ceiling bound and the first-token idle window; call once per generation.
   *
   * @returns This instance, so construction and start can be chained.
   */
  start(): this {
    this.ceilingTimer = setTimeout(() => this.onExpire('ceiling'), this.ceilingMs);
    this.armIdle(this.firstTokenMs);
    return this;
  }

  /**
   * Records that the generation produced output, re-arming the idle bound.
   *
   * The first call ends the first-token window and switches to the inter-token idle window.
   */
  touch(): void {
    if (this.ceilingTimer === null) return;
    this.armIdle(this.idleMs);
  }

  /**
   * Cancels both bounds; safe to call more than once.
   */
  stop(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    if (this.ceilingTimer !== null) clearTimeout(this.ceilingTimer);
    this.idleTimer = null;
    this.ceilingTimer = null;
  }

  /**
   * Arms the idle bound with the given window, replacing any pending idle timer.
   *
   * @param windowMs - Silence budget before the idle bound expires.
   */
  private armIdle(windowMs: number): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.onExpire('idle'), windowMs);
  }
}
