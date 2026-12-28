import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTO_TRANSLATE_MAX_RETRIES,
  autoTranslateRetryDelay,
  createAutoTranslateRetryScheduler,
  isTargetAlreadyTranslated,
  shouldQueueAutoTranslateTarget,
} from './autoTranslateState';

describe('isTargetAlreadyTranslated', () => {
  it.each([
    ['source element', (target: { sourceElement: Element; surfaceElement: Element; imgElement: Element }) => target.sourceElement],
    ['surface element', (target: { sourceElement: Element; surfaceElement: Element; imgElement: Element }) => target.surfaceElement],
    ['image element', (target: { sourceElement: Element; surfaceElement: Element; imgElement: Element }) => target.imgElement],
  ])('skips a target whose %s carries the translated marker', (_label, pick) => {
    const target = {
      sourceElement: document.createElement('img'),
      surfaceElement: document.createElement('div'),
      imgElement: document.createElement('img'),
    };
    pick(target).setAttribute('data-kites-translated', 'true');

    expect(isTargetAlreadyTranslated(target)).toBe(true);
  });

  it('does not skip an untouched original image', () => {
    const img = document.createElement('img');

    expect(
      isTargetAlreadyTranslated({ sourceElement: img, surfaceElement: img, imgElement: img })
    ).toBe(false);
  });

  it.each(['false', '1', ''])('does not treat marker value %j as translated', (marker) => {
    const img = document.createElement('img');
    img.setAttribute('data-kites-translated', marker);

    expect(
      isTargetAlreadyTranslated({ sourceElement: img, surfaceElement: img, imgElement: img })
    ).toBe(false);
  });

  it('returns false when all elements are missing', () => {
    expect(
      isTargetAlreadyTranslated({ sourceElement: null, surfaceElement: undefined, imgElement: null } as any)
    ).toBe(false);
  });
});

describe('autoTranslateRetryDelay', () => {
  it('backs off 5s, 10s, then 20s before giving up', () => {
    expect(autoTranslateRetryDelay(0)).toBe(5_000);
    expect(autoTranslateRetryDelay(1)).toBe(10_000);
    expect(autoTranslateRetryDelay(2)).toBe(20_000);
    expect(autoTranslateRetryDelay(AUTO_TRANSLATE_MAX_RETRIES)).toBeNull();
  });

  it.each([
    [-1, 2_500],
    [AUTO_TRANSLATE_MAX_RETRIES + 1, null],
  ])('returns %s retries as %s', (completedRetries, expected) => {
    expect(autoTranslateRetryDelay(completedRetries)).toBe(expected);
  });
});

describe('shouldQueueAutoTranslateTarget', () => {
  const makeTarget = () => {
    const img = document.createElement('img');
    return {
      img,
      target: {
        sourceElement: img,
        surfaceElement: img,
        imgElement: img,
        srcUrl: 'https://cdn.test/page.png',
      },
      state: {
        translatedElements: new WeakSet<Element>(),
        queuedUrls: new Set<string>(),
        retryPending: false,
      },
    };
  };

  it('queues an untouched target with no pending work', () => {
    const { target, state } = makeTarget();
    expect(shouldQueueAutoTranslateTarget(target, state)).toBe(true);
  });

  it.each([
    ['already translated', (fixture: ReturnType<typeof makeTarget>) => {
      fixture.img.setAttribute('data-kites-translated', 'true');
    }],
    ['tracked as translated', (fixture: ReturnType<typeof makeTarget>) => {
      fixture.state.translatedElements.add(fixture.img);
    }],
    ['already queued', (fixture: ReturnType<typeof makeTarget>) => {
      fixture.state.queuedUrls.add(fixture.target.srcUrl);
    }],
    ['waiting on a retry', (fixture: ReturnType<typeof makeTarget>) => {
      fixture.state.retryPending = true;
    }],
  ])('skips a target that is %s', (_label, arrange) => {
    const fixture = makeTarget();
    arrange(fixture);

    expect(shouldQueueAutoTranslateTarget(fixture.target, fixture.state)).toBe(false);
  });
});

describe('auto-translate retry scheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('schedules one retry per URL with 5s, 10s, 20s backoff and then stops', () => {
    const scheduler = createAutoTranslateRetryScheduler();
    const retry = vi.fn();

    expect(scheduler.schedule('page.png', retry)).toBe(true);
    expect(scheduler.schedule('page.png', retry)).toBe(false);
    vi.advanceTimersByTime(4_999);
    expect(retry).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(scheduler.hasPending('page.png')).toBe(false);

    expect(scheduler.schedule('page.png', retry)).toBe(true);
    vi.advanceTimersByTime(9_999);
    expect(retry).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(retry).toHaveBeenCalledTimes(2);

    expect(scheduler.schedule('page.png', retry)).toBe(true);
    vi.advanceTimersByTime(20_000);
    expect(retry).toHaveBeenCalledTimes(3);

    expect(scheduler.schedule('page.png', retry)).toBe(false);
  });

  it('restarts the backoff budget after a successful acknowledgement', () => {
    const scheduler = createAutoTranslateRetryScheduler();
    const retry = vi.fn();

    scheduler.schedule('page.png', retry);
    vi.advanceTimersByTime(5_000);
    scheduler.settle('page.png');

    expect(scheduler.schedule('page.png', retry)).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it('drops a pending retry when the effect is disposed', () => {
    const scheduler = createAutoTranslateRetryScheduler();
    const retry = vi.fn();

    scheduler.schedule('page.png', retry);
    scheduler.dispose();
    vi.advanceTimersByTime(60_000);

    expect(retry).not.toHaveBeenCalled();
    expect(scheduler.hasPending('page.png')).toBe(false);
    expect(scheduler.schedule('page.png', retry)).toBe(false);
  });

  it('tracks pending retries per URL independently', () => {
    const scheduler = createAutoTranslateRetryScheduler();
    const retryA = vi.fn();
    const retryB = vi.fn();

    expect(scheduler.schedule('a.png', retryA)).toBe(true);
    expect(scheduler.schedule('b.png', retryB)).toBe(true);
    expect(scheduler.hasPending('a.png')).toBe(true);
    expect(scheduler.hasPending('b.png')).toBe(true);

    vi.advanceTimersByTime(5_000);
    expect(retryA).toHaveBeenCalledTimes(1);
    expect(retryB).toHaveBeenCalledTimes(1);
    expect(scheduler.hasPending('a.png')).toBe(false);
    expect(scheduler.hasPending('b.png')).toBe(false);

    expect(scheduler.schedule('a.png', retryA)).toBe(true);
    expect(scheduler.schedule('b.png', retryB)).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(retryA).toHaveBeenCalledTimes(2);
    expect(retryB).toHaveBeenCalledTimes(2);
  });

  it('reports hasPending while a retry timer is waiting', () => {
    const scheduler = createAutoTranslateRetryScheduler();
    const retry = vi.fn();

    scheduler.schedule('page.png', retry);
    expect(scheduler.hasPending('page.png')).toBe(true);
    vi.advanceTimersByTime(4_999);
    expect(scheduler.hasPending('page.png')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(scheduler.hasPending('page.png')).toBe(false);
  });

  it('ignores settle for an unknown URL', () => {
    const scheduler = createAutoTranslateRetryScheduler();
    const retry = vi.fn();

    expect(() => scheduler.settle('unknown.png')).not.toThrow();
    expect(scheduler.schedule('page.png', retry)).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
