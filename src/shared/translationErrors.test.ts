import { describe, expect, it } from 'vitest';
import { formatCropTranslationError } from './translationErrors';

describe('formatCropTranslationError', () => {
  it('turns the queue-capacity rejection into actionable retry copy', () => {
    const message = formatCropTranslationError(
      'Translation queue is full. Please wait for current images to finish.'
    );

    expect(message).toContain('queue is full');
    expect(message).toContain('retry');
    expect(message).not.toContain('Please wait for current images');
  });

  it('explains how to recover when the extension is unreachable', () => {
    const message = formatCropTranslationError(
      'Could not establish connection. Receiving end does not exist.'
    );

    expect(message).toMatch(/reload this page/i);
    expect(message).not.toContain('Receiving end');
  });

  it('hides raw pipeline internals behind a retry hint', () => {
    const message = formatCropTranslationError(
      'Error: ONNX session failed at /src/offscreen/model.ts:42'
    );

    expect(message).toBe('Translation failed. Click Translate area to retry.');
    expect(message).not.toContain('ONNX');
  });

  it('falls back to the retry hint when no message exists', () => {
    expect(formatCropTranslationError(undefined)).toContain('retry');
  });
});
