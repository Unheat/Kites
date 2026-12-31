import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProgressWatchdog } from './ProgressWatchdog';

describe('ProgressWatchdog', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('defaults the first-token window to the idle window', () => {
    const onExpire = vi.fn();
    const watchdog = new ProgressWatchdog(1_000, 10_000, onExpire).start();

    vi.advanceTimersByTime(999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledWith('idle');
  });

  it('gives the first token its own longer window, then switches to the idle window', () => {
    const onExpire = vi.fn();
    const watchdog = new ProgressWatchdog(1_000, 10_000, onExpire, 5_000).start();

    // Five times the idle window passes before the first token: still allowed.
    vi.advanceTimersByTime(4_999);
    expect(onExpire).not.toHaveBeenCalled();

    watchdog.touch();
    // The first touch re-arms with the 1 s idle window instead of restarting the 5 s window.
    vi.advanceTimersByTime(999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledWith('idle');
  });

  it('expires a silent generation at the first-token window', () => {
    const onExpire = vi.fn();
    new ProgressWatchdog(1_000, 10_000, onExpire, 5_000).start();

    vi.advanceTimersByTime(4_999);
    expect(onExpire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onExpire).toHaveBeenCalledWith('idle');
  });

  it('fires the ceiling even while tokens keep arriving', () => {
    const onExpire = vi.fn();
    const watchdog = new ProgressWatchdog(1_000, 3_000, onExpire, 2_000).start();

    for (let elapsed = 0; elapsed < 3_000; elapsed += 500) {
      watchdog.touch();
      vi.advanceTimersByTime(500);
    }

    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(onExpire).toHaveBeenCalledWith('ceiling');
  });

  it('cancels both bounds on stop', () => {
    const onExpire = vi.fn();
    const watchdog = new ProgressWatchdog(1_000, 3_000, onExpire, 2_000).start();

    watchdog.stop();
    vi.advanceTimersByTime(10_000);
    expect(onExpire).not.toHaveBeenCalled();
  });

  it('ignores touches before start or after stop', () => {
    const onExpire = vi.fn();
    const watchdog = new ProgressWatchdog(1_000, 3_000, onExpire, 2_000);

    watchdog.touch();
    vi.advanceTimersByTime(10_000);
    expect(onExpire).not.toHaveBeenCalled();

    watchdog.start();
    watchdog.stop();
    watchdog.touch();
    vi.advanceTimersByTime(10_000);
    expect(onExpire).not.toHaveBeenCalled();
  });
});
