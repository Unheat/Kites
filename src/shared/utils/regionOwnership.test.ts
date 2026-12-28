import { describe, expect, it } from 'vitest';
import { findBogusContainerIndices, type RegionCandidate } from './regionOwnership';

/** Builds a region with a box in page pixels. */
function region(text: string, x: number, y: number, width: number, height: number): RegionCandidate {
  return { text, box: { x, y, width, height } };
}

describe('findBogusContainerIndices', () => {
  it('drops a whole-balloon read that disagrees with the two columns inside it', () => {
    // Measured on a reported page: one 90x260 box read 身体要来边1 while two columns inside it
    // read the actual dialogue, producing three stacked translations in one balloon.
    const regions = [
      region('喂一莲实酱，', 100, 100, 39, 155),
      region('一额一额的呢', 100, 120, 48, 153),
      region('身体 要 来边1', 96, 95, 90, 260),
    ];
    expect(findBogusContainerIndices(regions)).toEqual([2]);
  });

  it('keeps a merged utterance whose text comes from the lines it covers', () => {
    const regions = [
      region('喂一莲实酱', 100, 100, 39, 155),
      region('一额一额的呢', 100, 120, 48, 153),
      region('喂一莲实酱一额一额的呢', 96, 95, 90, 260),
    ];
    expect(findBogusContainerIndices(regions)).toEqual([]);
  });

  it('ignores a container with only one column inside', () => {
    const regions = [
      region('一额一额的呢', 100, 120, 48, 153),
      region('身体 要 来边1', 96, 95, 90, 260),
    ];
    expect(findBogusContainerIndices(regions)).toEqual([]);
  });

  it('keeps a container longer than the text it swallows', () => {
    const regions = [
      region('はい', 10, 10, 30, 60),
      region('そう', 10, 20, 30, 60),
      region('はいそうですねえええええ', 5, 5, 80, 200),
    ];
    expect(findBogusContainerIndices(regions)).toEqual([]);
  });

  it('keeps two adjacent columns that merely touch', () => {
    const regions = [
      region('明明只是个学生', 10, 10, 40, 200),
      region('竟然生得这样', 60, 10, 40, 200),
    ];
    expect(findBogusContainerIndices(regions)).toEqual([]);
  });

  it('ignores empty readings and empty input', () => {
    expect(findBogusContainerIndices([])).toEqual([]);
    expect(findBogusContainerIndices([region('', 0, 0, 10, 10), region('  ', 0, 0, 10, 10)])).toEqual([]);
  });

  it('includes a column at exactly 60% containment and excludes 59%', () => {
    const atBoundary = [
      region('身体要来边1', 0, 0, 60, 100),
      region('喂一莲实酱', 0, 0, 100, 50),
      region('一额一额的呢', 0, 0, 100, 50),
    ];
    expect(findBogusContainerIndices(atBoundary)).toEqual([0]);

    const belowBoundary = [
      region('身体要来边1', 0, 0, 59, 100),
      region('喂一莲实酱', 0, 0, 100, 50),
      region('一额一额的呢', 0, 0, 100, 50),
    ];
    expect(findBogusContainerIndices(belowBoundary)).toEqual([]);
  });

  it('ignores inner boxes whose area is not smaller than the container', () => {
    const regions = [
      region('身体要来边1', 0, 0, 100, 100),
      region('喂一莲实酱', 0, 0, 100, 100),
      region('一额一额的呢', 0, 0, 100, 100),
    ];
    expect(findBogusContainerIndices(regions)).toEqual([]);
  });

  it('requires a three-glyph shared run to keep a container', () => {
    const twoGlyphShare = [
      region('身体要来边1', 0, 0, 100, 100),
      region('身体', 0, 0, 50, 50),
      region('一额一额的呢', 0, 0, 50, 50),
    ];
    expect(findBogusContainerIndices(twoGlyphShare)).toEqual([0]);

    const threeGlyphShare = [
      region('身体要来边1', 0, 0, 100, 100),
      region('身体要', 0, 0, 50, 50),
      region('一额一额的呢', 0, 0, 50, 50),
    ];
    expect(findBogusContainerIndices(threeGlyphShare)).toEqual([]);
  });

  it('drops a container shorter than three glyphs when it swallows two columns', () => {
    const regions = [
      region('身体', 0, 0, 100, 100),
      region('喂一莲实酱', 0, 0, 50, 50),
      region('一额一额的呢', 0, 0, 50, 50),
    ];
    expect(findBogusContainerIndices(regions)).toEqual([0]);
  });

  it('keeps a container only when it is longer than the text it swallows', () => {
    const equalLength = [
      region('身体要来边', 0, 0, 100, 100),
      region('喂一', 0, 0, 50, 50),
      region('莲实酱', 0, 0, 50, 50),
    ];
    expect(findBogusContainerIndices(equalLength)).toEqual([0]);

    const longerContainer = [
      region('身体要来边', 0, 0, 100, 100),
      region('喂一', 0, 0, 50, 50),
      region('莲实', 0, 0, 50, 50),
    ];
    expect(findBogusContainerIndices(longerContainer)).toEqual([]);
  });

  it('drops a container swallowing three columns', () => {
    const regions = [
      region('身体要来边1', 0, 0, 100, 100),
      region('喂一莲实酱', 0, 0, 50, 50),
      region('一额一额的呢', 0, 0, 50, 50),
      region('哈哈W～这下', 0, 0, 50, 50),
    ];
    expect(findBogusContainerIndices(regions)).toEqual([0]);
  });

  it('returns nested bogus containers in ascending index order', () => {
    const regions = [
      region('身体要来边1', 0, 0, 200, 200),
      region('喂一莲实酱', 0, 0, 100, 100),
      region('一额一额的呢', 0, 0, 50, 50),
      region('哈哈W～这下', 0, 0, 50, 50),
    ];
    expect(findBogusContainerIndices(regions)).toEqual([0, 1]);
  });

  it('skips punctuation-only inner readings and drops punctuation-only containers', () => {
    const skippedInner = [
      region('身体要来边1', 0, 0, 100, 100),
      region('……', 0, 0, 50, 50),
      region('一额一额的呢', 0, 0, 50, 50),
    ];
    expect(findBogusContainerIndices(skippedInner)).toEqual([]);

    const punctuationContainer = [
      region('……', 0, 0, 100, 100),
      region('喂一莲实酱', 0, 0, 50, 50),
      region('一额一额的呢', 0, 0, 50, 50),
    ];
    expect(findBogusContainerIndices(punctuationContainer)).toEqual([0]);
  });
});
