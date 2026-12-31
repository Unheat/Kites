/**
 * Per-attempt streaming watchdog for the Worker waterfall.
 *
 * Two independent bounds around one provider attempt:
 * - a first-chunk window that ends when the first non-empty content or reasoning delta arrives,
 * - an idle window re-armed on every later progress delta,
 * - an absolute ceiling that fires regardless of progress.
 *
 * The callback names the bound that fired so the waterfall can record a 408 timeout and close
 * a committed stream with the right error event.
 */

/** Which attempt bound expired. */
export type AttemptTimeoutBound = 'first-chunk' | 'idle' | 'ceiling';

export class AttemptWatchdog {
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private ceilingTimer: ReturnType<typeof setTimeout> | null = null;
  private sawProgress = false;
  private started = false;

  /**
   * @param firstChunkMs - Window for the first progress delta.
   * @param idleMs - Longest silence tolerated between later progress deltas.
   * @param ceilingMs - Absolute attempt ceiling, progress or not.
   * @param onExpire - Called once with the bound that fired.
   */
  constructor(
    private readonly firstChunkMs: number,
    private readonly idleMs: number,
    private readonly ceilingMs: number,
    private readonly onExpire: (bound: AttemptTimeoutBound) => void
  ) {}

  /**
   * Arms the ceiling and first-chunk timers; safe to call once per attempt.
   *
   * @returns This instance for chaining.
   */
  start(): this {
    if (this.started) return this;
    this.started = true;
    this.ceilingTimer = setTimeout(() => this.onExpire('ceiling'), this.ceilingMs);
    this.armIdle(this.firstChunkMs);
    return this;
  }

  /**
   * Records a progress delta (non-empty content or reasoning), switching to the idle window.
   */
  progress(): void {
    if (this.ceilingTimer === null) return;
    this.sawProgress = true;
    this.armIdle(this.idleMs);
  }

  /**
   * Cancels both timers; safe to call more than once.
   */
  stop(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    if (this.ceilingTimer !== null) clearTimeout(this.ceilingTimer);
    this.idleTimer = null;
    this.ceilingTimer = null;
  }

  /**
   * Arms the progress timer with the given window, replacing any pending timer.
   *
   * @param windowMs - Silence budget before the progress bound expires.
   */
  private armIdle(windowMs: number): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(
      () => this.onExpire(this.sawProgress ? 'idle' : 'first-chunk'),
      windowMs
    );
  }
}
