import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TextObject } from '../types';
import {
  isLayoutStillPending,
  layoutFingerprint,
  recordGeneratedLayout,
  resetLayoutRecordsForTests,
  snapshotLayoutRecords,
  subscribeGeneratedLayouts,
} from './layoutGenerations';

const baseObject = (overrides: Partial<TextObject> = {}): TextObject => ({
  id: 'bubble-1',
  x: 10,
  y: 20,
  width: 200,
  height: 120,
  text: 'Hello world from Studio',
  lines: ['Hello world', 'from Studio'],
  fontSize: 16,
  fontFamily: 'sans-serif',
  color: '#000000',
  ...overrides,
});

describe('Studio layout generation tracking', () => {
  beforeEach(() => resetLayoutRecordsForTests());

  it.each([
    { name: 'excludes position', override: { x: 500, y: -40 }, same: true },
    { name: 'excludes paint and visibility', override: { color: '#ff0000', isVisible: false }, same: true },
    { name: 'includes text', override: { text: 'Changed' }, same: false },
    { name: 'includes fontSize', override: { fontSize: 24 }, same: false },
    { name: 'includes width', override: { width: 260 }, same: false },
    { name: 'includes height', override: { height: 140 }, same: false },
    { name: 'includes targetLang', override: { targetLang: 'de' }, same: false },
    { name: 'includes fontFamily', override: { fontFamily: 'serif' }, same: false },
    { name: 'includes bold', override: { bold: true }, same: false },
    { name: 'includes italic', override: { italic: true }, same: false },
    { name: 'includes uppercase', override: { uppercase: true }, same: false },
    { name: 'includes lowercase', override: { lowercase: true }, same: false },
    { name: 'includes letterSpacing', override: { letterSpacing: 2 }, same: false },
    { name: 'includes lineSpacing', override: { lineSpacing: 1.5 }, same: false },
    { name: 'includes isVertical', override: { isVertical: true }, same: false },
    { name: 'includes direction', override: { direction: 'rtl' as const }, same: false },
    { name: 'includes borderRadius', override: { borderRadius: 12 }, same: false },
    {
      name: 'includes contourPoints',
      override: { contourPoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
      same: false,
    },
    { name: 'includes typesetMode', override: { typesetMode: 'contour' as const }, same: false },
    { name: 'includes roundFit', override: { roundFit: { width: 200, fontSize: 16, fittedWidth: 200, fittedFontSize: 16 } }, same: false },
    { name: 'includes charStyles bold', override: { charStyles: [{ bold: true }] }, same: false },
    { name: 'includes charStyles fontSize', override: { charStyles: [{ fontSize: 24 }] }, same: false },
    { name: 'includes charStyles italic', override: { charStyles: [null, { italic: true }] }, same: false },
  ])('layoutFingerprint $name', ({ override, same }) => {
    const obj = baseObject();
    const changed = layoutFingerprint({ ...obj, ...override });
    if (same) {
      expect(changed).toBe(layoutFingerprint(obj));
    } else {
      expect(changed).not.toBe(layoutFingerprint(obj));
    }
  });

  it('keeps a moved object pending so readiness can retry it without losing the move', () => {
    const generated = baseObject();
    recordGeneratedLayout(generated);
    const snapshot = snapshotLayoutRecords([generated]);

    const moved = { ...generated, x: 999, y: 111 };
    expect(isLayoutStillPending(moved, snapshot.get(moved.id))).toBe(true);
  });

  it.each([
    {
      name: 'a manually resized object',
      mutate: (generated: TextObject): TextObject => ({ ...generated, width: 420 }),
    },
    {
      name: 'undo/restore that swaps in older lines with identical layout inputs',
      mutate: (generated: TextObject): TextObject => ({ ...generated, lines: ['Hello world from', 'Studio'] }),
    },
    {
      name: 'objects re-flowed a second time',
      mutate: (generated: TextObject): TextObject => {
        const reflowed = { ...generated, lines: ['Hello', 'world from', 'Studio'] };
        recordGeneratedLayout(reflowed);
        return reflowed;
      },
    },
  ] as Array<{ name: string; mutate: (generated: TextObject) => TextObject }>)('rejects $name after the snapshot', ({ mutate }) => {
    const generated = baseObject();
    recordGeneratedLayout(generated);
    const snapshot = snapshotLayoutRecords([generated]);

    const changed = mutate(generated);
    expect(isLayoutStillPending(changed, snapshot.get(changed.id))).toBe(false);
  });

  it('ignores persisted/pipeline objects that have no generation record', () => {
    const persisted = baseObject();
    const snapshot = snapshotLayoutRecords([persisted]);
    expect(snapshot.size).toBe(0);
    expect(isLayoutStillPending(persisted, snapshot.get(persisted.id))).toBe(false);
  });

  it('does not confuse restored persisted lines with a generated layout sharing the same id', () => {
    const generated = baseObject();
    recordGeneratedLayout(generated);
    const persisted = { ...generated, lines: [...generated.lines!] };
    expect(snapshotLayoutRecords([persisted]).size).toBe(0);
  });

  it('does nothing when recording an object without lines', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeGeneratedLayouts(listener);
    const object = baseObject({ lines: undefined });
    recordGeneratedLayout(object);
    expect(listener).not.toHaveBeenCalled();
    expect(snapshotLayoutRecords([object]).size).toBe(0);
    unsubscribe();
  });

  it('notifies subscribers of generated layouts until unsubscribed', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeGeneratedLayouts(listener);
    const first = baseObject();
    recordGeneratedLayout(first);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(first, expect.objectContaining({
      lines: first.lines,
      width: first.width,
      height: first.height,
      positionedLines: first.positionedLines,
      fingerprint: expect.any(String),
    }));
    expect(listener.mock.calls[0][1].fingerprint.length).toBeGreaterThan(0);
    unsubscribe();
    recordGeneratedLayout(baseObject({ id: 'bubble-2', lines: ['Other'] }));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('overwrites the record for the same object id', () => {
    const first = baseObject();
    recordGeneratedLayout(first);
    const second = { ...first, lines: ['Hello', 'world', 'from Studio'] };
    recordGeneratedLayout(second);

    const snapshot = snapshotLayoutRecords([first, second]);
    expect(snapshot.get(first.id)?.lines).toBe(second.lines);
    expect(isLayoutStillPending(second, snapshot.get(second.id))).toBe(true);
    expect(isLayoutStillPending(first, snapshot.get(first.id))).toBe(false);
  });

  it('snapshots multiple objects as an independent copy', () => {
    const first = baseObject();
    const second = baseObject({ id: 'bubble-2', lines: ['Second bubble'] });
    recordGeneratedLayout(first);
    recordGeneratedLayout(second);

    const snapshot = snapshotLayoutRecords([first, second]);
    expect(snapshot.size).toBe(2);
    expect(snapshot.get('bubble-1')?.lines).toBe(first.lines);
    expect(snapshot.get('bubble-2')?.lines).toBe(second.lines);
    snapshot.clear();
    expect(snapshotLayoutRecords([first, second]).size).toBe(2);
  });
});
