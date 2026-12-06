import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AUTO_TRANSLATE_MAX_RETRIES,
  AUTO_TRANSLATE_RETRY_BASE_DELAY_MS,
  autoTranslateRetryDelay,
  createAutoTranslateRetryScheduler,
  isTargetAlreadyTranslated,
  shouldQueueAutoTranslateTarget,
} from './autoTranslateState';
import { isQueueFullError } from '../shared/translationErrors';

describe('isTargetAlreadyTranslated', () => {
  it('skips an image the page already replaced with a translation', () => {
    const img = document.createElement('img');
    img.setAttribute('data-kites-translated', 'true');

    expect(
      isTargetAlreadyTranslated({ sourceElement: img, surfaceElement: img, imgElement: img })
    ).toBe(true);
  });

  it('detects the translated marker on a wrapped backing surface', () => {
    const img = document.createElement('img');
    const surface = document.createElement('div');
    surface.setAttribute('data-kites-translated', 'true');

    expect(
      isTargetAlreadyTranslated({ sourceElement: img, surfaceElement: surface, imgElement: img })
    ).toBe(true);
  });

  it('does not skip an untouched original image', () => {
    const img = document.createElement('img');

    expect(
      isTargetAlreadyTranslated({ sourceElement: img, surfaceElement: img, imgElement: img })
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

  it('keeps the base delay at five seconds for queue-capacity rejections', () => {
    expect(AUTO_TRANSLATE_RETRY_BASE_DELAY_MS).toBe(5_000);
  });
});

describe('isQueueFullError', () => {
  it('recognizes the capacity rejection and ignores transport failures', () => {
    expect(
      isQueueFullError('Translation queue is full. Please wait for current images to finish.')
    ).toBe(true);
    expect(isQueueFullError('Receiving end does not exist.')).toBe(false);
    expect(isQueueFullError(undefined)).toBe(false);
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

  it('skips targets already translated, queued, or waiting on a retry', () => {
    const translated = makeTarget();
    translated.img.setAttribute('data-kites-translated', 'true');
    expect(shouldQueueAutoTranslateTarget(translated.target, translated.state)).toBe(false);

    const tracked = makeTarget();
    tracked.state.translatedElements.add(tracked.img);
    expect(shouldQueueAutoTranslateTarget(tracked.target, tracked.state)).toBe(false);

    const queued = makeTarget();
    queued.state.queuedUrls.add(queued.target.srcUrl);
    expect(shouldQueueAutoTranslateTarget(queued.target, queued.state)).toBe(false);

    const retrying = makeTarget();
    retrying.state.retryPending = true;
    expect(shouldQueueAutoTranslateTarget(retrying.target, retrying.state)).toBe(false);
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
});
