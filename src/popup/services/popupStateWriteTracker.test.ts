import { describe, expect, it } from 'vitest';
import {
  PopupStateWriteTracker,
  serializePopupStateSnapshot,
} from './popupStateWriteTracker';

describe('serializePopupStateSnapshot', () => {
  it('produces the same string for objects with different key order and undefined properties', () => {
    const written = { opacity: 45, show: true, nested: { b: 2, a: 1 }, optional: undefined };
    const echoed = { nested: { a: 1, b: 2 }, show: true, opacity: 45 };
    expect(serializePopupStateSnapshot(written)).toBe(serializePopupStateSnapshot(echoed));
  });

  it('keeps array order and distinguishes different values', () => {
    expect(serializePopupStateSnapshot([1, 2])).not.toBe(serializePopupStateSnapshot([2, 1]));
    expect(serializePopupStateSnapshot({ opacity: 45 })).not.toBe(
      serializePopupStateSnapshot({ opacity: 50 })
    );
  });

  it('matches JSON storage semantics for undefined array entries', () => {
    expect(serializePopupStateSnapshot([1, undefined])).toBe(
      serializePopupStateSnapshot([1, null])
    );
  });
});

describe('PopupStateWriteTracker', () => {
  it('consumes each recorded self-write once and rejects external snapshots', () => {
    const tracker = new PopupStateWriteTracker();
    const first = { translateButtonOpacity: 90, showTranslateButton: true };
    const second = { translateButtonOpacity: 85, showTranslateButton: true };
    tracker.record(first);
    tracker.record(second);

    expect(tracker.consumeSelfWrite({ ...first })).toBe(true);
    expect(tracker.consumeSelfWrite({ ...second })).toBe(true);
    expect(tracker.consumeSelfWrite({ ...first })).toBe(false);
    expect(tracker.consumeSelfWrite({ translateButtonOpacity: 60, showTranslateButton: true })).toBe(false);
  });

  it('matches duplicate snapshots one echo at a time', () => {
    const tracker = new PopupStateWriteTracker();
    const snapshot = { translateButtonOpacity: 50, showTranslateButton: true };
    tracker.record(snapshot);
    tracker.record(snapshot);

    expect(tracker.consumeSelfWrite(snapshot)).toBe(true);
    expect(tracker.consumeSelfWrite(snapshot)).toBe(true);
    expect(tracker.consumeSelfWrite(snapshot)).toBe(false);
  });

  it('forgets a failed write so a later matching external change is applied', () => {
    const tracker = new PopupStateWriteTracker();
    const snapshot = { translateButtonOpacity: 50, showTranslateButton: true };
    tracker.record(snapshot);
    tracker.forget(snapshot);

    expect(tracker.consumeSelfWrite(snapshot)).toBe(false);
  });

  it('evicts the oldest pending snapshot beyond its bound', () => {
    const tracker = new PopupStateWriteTracker(2);
    const oldest = { translateButtonOpacity: 95 };
    const middle = { translateButtonOpacity: 90 };
    const newest = { translateButtonOpacity: 85 };
    tracker.record(oldest);
    tracker.record(middle);
    tracker.record(newest);

    expect(tracker.consumeSelfWrite(oldest)).toBe(false);
    expect(tracker.consumeSelfWrite(middle)).toBe(true);
    expect(tracker.consumeSelfWrite(newest)).toBe(true);
  });
});
