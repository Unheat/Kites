import { describe, expect, it } from 'vitest';
import { STUDIO_PANEL_LAYOUT_STORAGE_KEY } from '../../shared/constants';
import {
  DEFAULT_STUDIO_PANEL_LAYOUT,
  STUDIO_PANEL_BOUNDS,
  STUDIO_PANEL_COLLAPSE_OVERSHOOT_RATIO,
  clampPanelWidth,
  collapseOvershootDistance,
  readStoredPanelLayout,
  writeStoredPanelLayout,
} from './panelLayout';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => Array.from(data.keys())[index] ?? null,
    removeItem: (key) => {
      data.delete(key);
    },
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe('Studio panel layout helpers', () => {
  it('documents the panel bounds and defaults', () => {
    expect(STUDIO_PANEL_BOUNDS.left).toEqual({ defaultWidth: 352, minWidth: 240, maxWidth: 560 });
    expect(STUDIO_PANEL_BOUNDS.right).toEqual({ defaultWidth: 256, minWidth: 200, maxWidth: 480 });
    expect(DEFAULT_STUDIO_PANEL_LAYOUT).toEqual({
      leftWidth: 352,
      leftCollapsed: false,
      rightWidth: 256,
      rightCollapsed: false,
    });
  });

  it.each([
    ['left', 0, 240],
    ['left', 239.6, 240],
    ['left', 240, 240],
    ['left', 400.4, 400],
    ['left', 560, 560],
    ['left', 9999, 560],
    ['left', Number.NaN, 352],
    ['right', 0, 200],
    ['right', 199.5, 200],
    ['right', 320, 320],
    ['right', 480, 480],
    ['right', 9999, 480],
    ['right', Number.POSITIVE_INFINITY, 256],
  ])('clamps %s width %s to %s', (side, width, expected) => {
    expect(clampPanelWidth(side as 'left' | 'right', width as number)).toBe(expected);
  });

  it('derives the collapse overshoot distance from each panel min width and the shared ratio', () => {
    expect(STUDIO_PANEL_COLLAPSE_OVERSHOOT_RATIO).toBe(0.35);
    expect(collapseOvershootDistance('left')).toBe(84);
    expect(collapseOvershootDistance('right')).toBe(70);
    expect(collapseOvershootDistance('left') / STUDIO_PANEL_BOUNDS.left.minWidth).toBeCloseTo(
      STUDIO_PANEL_COLLAPSE_OVERSHOOT_RATIO,
      10
    );
    expect(collapseOvershootDistance('right') / STUDIO_PANEL_BOUNDS.right.minWidth).toBeCloseTo(
      STUDIO_PANEL_COLLAPSE_OVERSHOOT_RATIO,
      10
    );
  });

  it('round-trips a layout through storage', () => {
    const storage = memoryStorage();
    const layout = { leftWidth: 420, leftCollapsed: true, rightWidth: 300, rightCollapsed: false };
    writeStoredPanelLayout(layout, storage);
    expect(storage.getItem(STUDIO_PANEL_LAYOUT_STORAGE_KEY)).toBe(JSON.stringify(layout));
    expect(readStoredPanelLayout(storage)).toEqual(layout);
  });

  it('returns null when nothing or corrupt data is stored', () => {
    expect(readStoredPanelLayout(memoryStorage())).toBeNull();
    expect(readStoredPanelLayout(memoryStorage({ [STUDIO_PANEL_LAYOUT_STORAGE_KEY]: '{not-json' }))).toBeNull();
    expect(readStoredPanelLayout(memoryStorage({ [STUDIO_PANEL_LAYOUT_STORAGE_KEY]: '[]' }))).toBeNull();
    expect(readStoredPanelLayout(undefined)).toBeNull();
  });

  it('clamps stored widths, coerces booleans strictly, and fills missing fields', () => {
    const storage = memoryStorage({
      [STUDIO_PANEL_LAYOUT_STORAGE_KEY]: JSON.stringify({
        leftWidth: 9999,
        leftCollapsed: 'yes',
        rightWidth: 10,
      }),
    });
    expect(readStoredPanelLayout(storage)).toEqual({
      leftWidth: 560,
      leftCollapsed: false,
      rightWidth: 200,
      rightCollapsed: false,
    });
  });

  it('ignores storage read and write failures', () => {
    const failing = memoryStorage();
    failing.getItem = () => {
      throw new Error('blocked');
    };
    failing.setItem = () => {
      throw new Error('quota');
    };
    expect(readStoredPanelLayout(failing)).toBeNull();
    expect(() => writeStoredPanelLayout(DEFAULT_STUDIO_PANEL_LAYOUT, failing)).not.toThrow();
  });
});
