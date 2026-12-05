import { describe, expect, it } from 'vitest';
import {
  AUTO_TRANSLATE_MAX_RETRIES,
  AUTO_TRANSLATE_RETRY_BASE_DELAY_MS,
  autoTranslateRetryDelay,
  isTargetAlreadyTranslated,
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
