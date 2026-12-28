import { describe, expect, it } from 'vitest';
import { formatCropTranslationError, isQueueFullError } from './translationErrors';

describe('isQueueFullError', () => {
  it('matches the capacity reason emitted by the background', () => {
    expect(
      isQueueFullError('Translation queue is full. Please wait for current images to finish.')
    ).toBe(true);
    expect(isQueueFullError('Translation queue is at maximum capacity (3/3).')).toBe(true);
  });

  it('does not match unrelated pipeline errors', () => {
    expect(isQueueFullError('Offscreen document timed out')).toBe(false);
    expect(isQueueFullError(null)).toBe(false);
    expect(isQueueFullError(undefined)).toBe(false);
    expect(isQueueFullError('')).toBe(false);
  });

  it('matches the capacity reason case-insensitively', () => {
    expect(isQueueFullError('QUEUE IS FULL')).toBe(true);
    expect(isQueueFullError('Translation queue is at MAXIMUM CAPACITY')).toBe(true);
  });
});

describe('formatCropTranslationError', () => {
  it('tells the user to wait when the queue is full', () => {
    expect(
      formatCropTranslationError('Translation queue is full. Please wait for current images to finish.')
    ).toBe('Translation queue is full. Wait for current pages to finish, then retry.');
  });

  it.each([
    'Could not establish connection. Receiving end does not exist.',
    'Extension context invalidated.',
    'Failed to fetch',
    'NetworkError when attempting to fetch resource.',
    'Load failed',
  ])('asks for a page reload when the extension is unreachable: %s', (raw) => {
    expect(formatCropTranslationError(raw))
      .toBe('The extension is not reachable. Reload this page, then translate the area again.');
  });

  it('falls back to a retry hint instead of showing internals', () => {
    expect(formatCropTranslationError('PROCESS_JOB failed: ONNX session crashed'))
      .toBe('Translation failed. Click Translate area to retry.');
    expect(formatCropTranslationError(undefined))
      .toBe('Translation failed. Click Translate area to retry.');
    expect(formatCropTranslationError(null))
      .toBe('Translation failed. Click Translate area to retry.');
    expect(formatCropTranslationError(''))
      .toBe('Translation failed. Click Translate area to retry.');
  });

  it('prefers the queue-full message when a failure matches both patterns', () => {
    expect(formatCropTranslationError('Queue is full; failed to fetch'))
      .toBe('Translation queue is full. Wait for current pages to finish, then retry.');
  });
});
