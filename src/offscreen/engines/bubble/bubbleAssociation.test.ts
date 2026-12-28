import { describe, expect, it } from 'vitest';
import { matchBoxToBubbleIndex } from './bubbleAssociation';
import type { BoxRect } from '../../utils/bubbleExpansion';

const balloon = (x: number, y: number, w = 100, h = 100): BoxRect => ({ x, y, w, h });

describe('matchBoxToBubbleIndex', () => {
  it.each([
    ['matches a box that sits fully inside a balloon', balloon(10, 10, 40, 40), 0],
    ['rejects a box whose center is outside the balloon', balloon(90, 10, 40, 40), -1],
    ['rejects a box covered less than the minimum share', balloon(-100, 0, 300, 100), -1],
  ])('%s', (_label, box, expected) => {
    expect(matchBoxToBubbleIndex(box, [balloon(0, 0)])).toBe(expected);
  });

  it('picks the best covering balloon when several enclose the box', () => {
    expect(matchBoxToBubbleIndex(balloon(20, 20, 30, 30), [balloon(0, 0, 60, 60), balloon(0, 0)])).toBe(0);
  });

  it('is the rule ownership now applies per raw line', () => {
    // Measured page: the dialogue column sits inside its balloon, the misread stroke column does
    // not, so per-line ownership separates them before merge instead of welding them.
    const balloonBox = balloon(1184, 1338, 95, 415);
    expect(matchBoxToBubbleIndex(balloon(1188, 1371, 92, 288), [balloonBox])).toBe(0);
    expect(matchBoxToBubbleIndex(balloon(1089, 1374, 112, 179), [balloonBox])).toBe(-1);
  });

  it('honors a custom minCoverage', () => {
    const half = balloon(75, 0, 50, 100);
    expect(matchBoxToBubbleIndex(half, [balloon(0, 0)], 0.5)).toBe(0);
    expect(matchBoxToBubbleIndex(half, [balloon(0, 0)], 0.6)).toBe(-1);
    const third = balloon(-100, 0, 300, 100);
    expect(matchBoxToBubbleIndex(third, [balloon(0, 0)], 0.4)).toBe(-1);
    expect(matchBoxToBubbleIndex(third, [balloon(0, 0)], 0.3)).toBe(0);
  });

  it('returns -1 for empty candidates', () => {
    expect(matchBoxToBubbleIndex(balloon(10, 10, 40, 40), [])).toBe(-1);
  });

  it('returns -1 for a zero-area box', () => {
    expect(matchBoxToBubbleIndex(balloon(50, 50, 0, 0), [balloon(0, 0)])).toBe(-1);
  });

  it('accepts a center exactly on the balloon edge', () => {
    expect(matchBoxToBubbleIndex(balloon(0, 0, 100, 100), [balloon(50, 0, 50, 100)])).toBe(0);
  });

  it('keeps the first balloon on equal coverage', () => {
    expect(matchBoxToBubbleIndex(balloon(0, 0, 100, 100), [balloon(0, 0), balloon(0, 0)])).toBe(0);
  });
});
