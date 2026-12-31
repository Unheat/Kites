import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OcrManager, isValuableChar, isValuableText, isRightToLeftReadingOrder } from './OcrManager';
import { PaddleOcrEngine } from '../engines/ocr/PaddleOcrEngine';

vi.mock('../engines/ocr/PaddleOcrEngine', () => {
  return {
    PaddleOcrEngine: vi.fn().mockImplementation(function (preset) {
      return {
        preset,
        init: vi.fn().mockResolvedValue(undefined),
        recognize: vi.fn().mockResolvedValue({
          texts: ['Sample text'],
          polygons: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]],
          scores: [0.95],
          detectionScores: [0.98],
          boxes: [{ x: 0, y: 0, w: 100, h: 50 }]
        }),
        destroy: vi.fn().mockResolvedValue(undefined)
      };
    })
  };
});

describe('OcrManager', () => {
  let ocrManager: OcrManager;

  beforeEach(() => {
    vi.clearAllMocks();
    ocrManager = new OcrManager();
  });

  describe('isValuableChar & isValuableText', () => {
    it.each([
      { kind: 'char', input: 'A', expected: true },
      { kind: 'char', input: 'あ', expected: true },
      { kind: 'char', input: '字', expected: true },
      { kind: 'char', input: ' ', expected: false },
      { kind: 'char', input: '1', expected: false },
      { kind: 'char', input: '.', expected: false },
      { kind: 'char', input: '!', expected: false },
      { kind: 'char', input: '\n', expected: false },
      { kind: 'char', input: '\u0000', expected: false },
      { kind: 'char', input: '。', expected: false },
      { kind: 'char', input: '！', expected: false },
      { kind: 'char', input: '', expected: false },
      { kind: 'text', input: 'Hello world', expected: true },
      { kind: 'text', input: '日本語', expected: true },
      { kind: 'text', input: '...', expected: false },
      { kind: 'text', input: '12345', expected: false },
      { kind: 'text', input: '', expected: false },
      { kind: 'text', input: '。。。', expected: false },
    ])('classifies $kind $input as valuable=$expected', ({ kind, input, expected }) => {
      const check = kind === 'char' ? isValuableChar : isValuableText;
      expect(check(input)).toBe(expected);
    });
  });

  describe('furigana parent eligibility', () => {
    /**
     * Runs the real merge/filter path with deterministic recognized text and polygons.
     * @param texts - OCR strings for the supplied quadrilaterals.
     * @param polygons - Source-image quadrilaterals in matching order.
     * @returns Filtered OCR result, including the surviving inpaint masks.
     */
    const processLines = async (texts: string[], polygons: { x: number; y: number }[][]) => {
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts, polygons, scores: texts.map(() => 0.99),
            detectionScores: texts.map(() => 0.95), boxes: [],
          }),
          destroy: vi.fn().mockResolvedValue(undefined),
        };
      });
      return ocrManager.processImage(new ArrayBuffer(1), 'v6-small');
    };

    it.each([0.5, 1, 2, 3])('preserves dialogue beside a tilted sound effect at scale %s', async (scale) => {
      // Measured native detections: dialogue was read correctly, then erased as ruby of "Lキ".
      const polygons = [
        [{ x: 184, y: 1090 }, { x: 216, y: 1090 }, { x: 216, y: 1344 }, { x: 184, y: 1344 }],
        [{ x: 243, y: 1014 }, { x: 314, y: 978 }, { x: 381, y: 1112 }, { x: 310, y: 1147 }],
      ].map((polygon) => polygon.map(({ x, y }) => ({ x: x * scale, y: y * scale })));
      const result = await processLines(['それじゃこっちおいで', 'Lキ'], polygons);
      expect(result.texts.join('')).toContain('それじゃこっちおいで');
      expect(result.rawPolygons).toContainEqual(polygons[0]);
    });

    it.each(['vertical', 'horizontal'] as const)('still removes genuine %s ruby beside Kanji', async (direction) => {
      const polygons = direction === 'vertical' ? [
        [{ x: 145, y: 100 }, { x: 157, y: 100 }, { x: 157, y: 200 }, { x: 145, y: 200 }],
        [{ x: 100, y: 100 }, { x: 140, y: 100 }, { x: 140, y: 300 }, { x: 100, y: 300 }],
      ] : [
        [{ x: 100, y: 85 }, { x: 200, y: 85 }, { x: 200, y: 97 }, { x: 100, y: 97 }],
        [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 140 }, { x: 100, y: 140 }],
      ];
      const result = await processLines(['にホン', '日本語'], polygons);
      expect(result.texts).toEqual(['日本語']);
      expect(result.rawPolygons).not.toContainEqual(polygons[0]);
      expect(result.rawPolygons).toContainEqual(polygons[1]);
    });

    it.each(['left', 'below', 'overhanging'] as const)('keeps existing removal of %s ruby beside Kanji', async (placement) => {
      const polygons = placement === 'below' ? [
        [{ x: 100, y: 145 }, { x: 200, y: 145 }, { x: 200, y: 157 }, { x: 100, y: 157 }],
        [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 140 }, { x: 100, y: 140 }],
      ] : [
        placement === 'left'
          ? [{ x: 85, y: 100 }, { x: 97, y: 100 }, { x: 97, y: 200 }, { x: 85, y: 200 }]
          : [{ x: 145, y: 80 }, { x: 157, y: 80 }, { x: 157, y: 340 }, { x: 145, y: 340 }],
        [{ x: 100, y: 100 }, { x: 140, y: 100 }, { x: 140, y: 300 }, { x: 100, y: 300 }],
      ];
      const result = await processLines(['にホン', '日本語'], polygons);
      expect(result.texts).toEqual(['日本語']);
      expect(result.rawPolygons).not.toContainEqual(polygons[0]);
    });

    it.each(['かなだけ', 'ABC', ''])('does not use a non-Kanji parent "%s" to erase kana', async (parent) => {
      const polygons = [
        [{ x: 145, y: 100 }, { x: 157, y: 100 }, { x: 157, y: 200 }, { x: 145, y: 200 }],
        [{ x: 100, y: 100 }, { x: 140, y: 100 }, { x: 140, y: 300 }, { x: 100, y: 300 }],
      ];
      const result = await processLines(['こっちおいで', parent], polygons);
      expect(result.texts.join('')).toContain('こっちおいで');
      expect(result.rawPolygons).toContainEqual(polygons[0]);
    });
  });

  describe('orphan punctuation erase mask', () => {
    const dialoguePolygon = [
      { x: 100, y: 100 }, { x: 140, y: 100 }, { x: 140, y: 300 }, { x: 100, y: 300 },
    ];
    const punctuationPolygon = [
      { x: 150, y: 100 }, { x: 170, y: 100 }, { x: 170, y: 130 }, { x: 150, y: 130 },
    ];

    /**
     * Runs two raw OCR lines through the real merge/filter path.
     *
     * @param texts - Recognized line texts.
     * @param polygons - Axis-aligned line polygons in matching order.
     * @returns OCR result with erase masks and artwork marks.
     */
    const processPair = async (
      texts: string[],
      polygons: { x: number; y: number }[][],
    ) => {
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts,
            polygons,
            scores: texts.map(() => 0.95),
            detectionScores: texts.map(() => 0.95),
            boxes: polygons.map((p) => ({ x: p[0].x, y: p[0].y, w: p[1].x - p[0].x, h: p[2].y - p[0].y })),
          }),
          destroy: vi.fn().mockResolvedValue(undefined),
          isProviderCurrent: vi.fn().mockResolvedValue(true),
        };
      });
      return ocrManager.processImage(new ArrayBuffer(1), 'v6-small', {
        pageWidth: 800, pageHeight: 1200, sourceLang: 'ja',
      });
    };

    it('includes claimed orphan punctuation in rawPolygons alongside its owner line', async () => {
      const result = await processPair(['こんにちは', '！'], [dialoguePolygon, punctuationPolygon]);

      expect(result.texts).toEqual(['こんにちは！']);
      expect(result.rawPolygons).toHaveLength(2);
      expect(result.rawPolygons).toContainEqual(dialoguePolygon);
      expect(result.rawPolygons).toContainEqual(punctuationPolygon);
    });

    it('excludes both the preserved owner and its claimed punctuation from rawPolygons', async () => {
      const sfxPolygon = [
        { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 300 }, { x: 100, y: 300 },
      ];
      const markPolygon = [
        { x: 210, y: 100 }, { x: 230, y: 100 }, { x: 230, y: 130 }, { x: 210, y: 130 },
      ];
      const result = await processPair(['ドドドド', '！'], [sfxPolygon, markPolygon]);

      expect(result.artwork).toEqual([{ index: 0, kind: 'sound-effect' }]);
      expect(result.rawPolygons).toEqual([]);
    });
  });

  describe('line ownership gating before merge', () => {
    /**
     * Builds a recognizer result with two adjacent vertical columns that the Cotrans merge graph
     * would normally weld into one region.
     *
     * @returns Two-line recognition result with page geometry active.
     */
    const twoColumnResult = () => ({
      texts: ['最初の列', '二列目'],
      polygons: [
        [{ x: 100, y: 100 }, { x: 140, y: 100 }, { x: 140, y: 300 }, { x: 100, y: 300 }],
        [{ x: 150, y: 100 }, { x: 190, y: 100 }, { x: 190, y: 300 }, { x: 150, y: 300 }],
      ],
      scores: [0.95, 0.95],
      detectionScores: [0.95, 0.95],
      boxes: [{ x: 100, y: 100, w: 40, h: 200 }, { x: 150, y: 100, w: 40, h: 200 }],
    });

    /**
     * Installs the two-column recognizer as the next engine instance.
     */
    const installTwoColumnEngine = () => {
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue(twoColumnResult()),
          destroy: vi.fn().mockResolvedValue(undefined),
          isProviderCurrent: vi.fn().mockResolvedValue(true),
        };
      });
    };

    /**
     * Installs a recognizer returning the supplied lines for the next engine instance.
     *
     * @param texts - Recognized line texts.
     * @param polygons - Axis-aligned line polygons in matching order.
     */
    const installEngine = (texts: string[], polygons: { x: number; y: number }[][]) => {
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts,
            polygons,
            scores: texts.map(() => 0.95),
            detectionScores: texts.map(() => 0.95),
            boxes: polygons.map((p) => ({ x: p[0].x, y: p[0].y, w: p[1].x - p[0].x, h: p[2].y - p[0].y })),
          }),
          destroy: vi.fn().mockResolvedValue(undefined),
          isProviderCurrent: vi.fn().mockResolvedValue(true),
        };
      });
    };

    it.each([
      {
        name: 'merges the columns when no ownership partitioner is supplied',
        texts: ['最初の列', '二列目'],
        polygons: twoColumnResult().polygons,
        partitionLines: undefined,
        expectedGroupLineIndices: [[1, 0]],
      },
      {
        name: 'keeps a multi-column utterance together when most of it shares one owner',
        // Three adjacent columns of one sentence: two sit inside the balloon, one column's centre
        // falls outside it. Splitting them would translate the sentence twice.
        texts: ['一列目', '二列目', '三列目'],
        polygons: [100, 150, 200].map((x) => [
          { x, y: 100 }, { x: x + 40, y: 100 }, { x: x + 40, y: 300 }, { x, y: 300 },
        ]),
        partitionLines: [0, 0, 1],
        expectedContains: '三列目',
      },
      {
        name: 'merges staggered side-by-side columns of one balloon despite size and stagger',
        // Measured page: one sentence written across columns of very different glyph size and
        // vertical stagger. The donor rule requires aligned column edges, so it used to arrive as
        // two regions.
        texts: ['害我们白费这么多功夫…', '拜你所赐让老师跑掉了啊'],
        polygons: [
          [{ x: 300, y: 100 }, { x: 360, y: 100 }, { x: 360, y: 500 }, { x: 300, y: 500 }],
          [{ x: 180, y: 90 }, { x: 290, y: 90 }, { x: 290, y: 560 }, { x: 180, y: 560 }],
        ],
        partitionLines: [0, 0],
        expectedContains: '拜你所赐',
      },
      {
        name: 'keeps three staggered columns of one sentence together inside one balloon',
        // The columns drift vertically and the first ends with terminal punctuation, which used to
        // satisfy the absolute lobe rule. Their shift is a small fraction of the column height, so
        // they are columns of one sentence, not lobes.
        texts: ['一列目！', '二列目', '三列目'],
        polygons: [
          [{ x: 300, y: 100 }, { x: 360, y: 100 }, { x: 360, y: 400 }, { x: 300, y: 400 }],
          [{ x: 250, y: 130 }, { x: 310, y: 130 }, { x: 310, y: 450 }, { x: 250, y: 450 }],
          [{ x: 200, y: 90 }, { x: 260, y: 90 }, { x: 260, y: 400 }, { x: 200, y: 400 }],
        ],
        partitionLines: [0, 0, 0],
      },
    ])('$name', async ({ texts, polygons, partitionLines, expectedGroupLineIndices, expectedContains }) => {
      installEngine(texts, polygons);
      const result = await ocrManager.processImage(
        new ArrayBuffer(1),
        'v6-small',
        { pageWidth: 800, pageHeight: 1200 },
        undefined,
        partitionLines ? { partitionLines: vi.fn().mockResolvedValue(partitionLines) } : undefined,
      );

      expect(result.texts).toHaveLength(1);
      if (expectedGroupLineIndices) expect(result.groupLineIndices).toEqual(expectedGroupLineIndices);
      if (expectedContains) expect(result.texts[0]).toContain(expectedContains);
    });

    it('refuses to merge lines that the partitioner puts in different buckets', async () => {
      installTwoColumnEngine();
      const partitionLines = vi.fn().mockResolvedValue([0, 1]);
      const result = await ocrManager.processImage(new ArrayBuffer(1), 'v6-small', {
        pageWidth: 800, pageHeight: 1200,
      }, undefined, { partitionLines });
      expect(partitionLines).toHaveBeenCalledTimes(1);
      expect(result.texts).toHaveLength(2);
      expect(result.groupLineIndices).toEqual([[1], [0]]);
    });

    it.each([
      {
        name: 'keeps a balloon line split from free lines even when free text holds the proximity majority',
        // Two free stroke columns (-1) adjacent to one balloon-owned line: free text must
        // never win a component, or the dialogue is welded onto unowned free text and
        // typesets outside its balloon.
        texts: ['一列目', '二列目', '三列目'],
        xs: [100, 150, 200],
        partition: [-1, -1, 0],
        balloonText: '三列目',
        excluded: ['一列目', '二列目'],
      },
      {
        name: 'does not weld a free sound effect that sits outside the winning balloon',
        // Two balloon lines form a 2/3 majority; the free SFX is proximity-connected but lies
        // completely outside the balloon's box. Welding it in widens the region and pushes the
        // translated dialogue outside the bubble.
        texts: ['一列目', '二列目', 'ギニニニ'],
        xs: [100, 150, 220],
        partition: [0, 0, -1],
        balloonText: '一列目',
        excluded: ['ギニニニ'],
      },
    ])('$name', async ({ texts, xs, partition, balloonText, excluded }) => {
      installEngine(texts, xs.map((x) => [
        { x, y: 100 }, { x: x + 40, y: 100 }, { x: x + 40, y: 300 }, { x, y: 300 },
      ]));
      const result = await ocrManager.processImage(new ArrayBuffer(1), 'v6-small', {
        pageWidth: 800, pageHeight: 1200,
      }, undefined, { partitionLines: vi.fn().mockResolvedValue(partition) });

      expect(result.texts).toHaveLength(2);
      const balloonRegion = result.texts.find((text) => text.includes(balloonText));
      expect(balloonRegion).toBeDefined();
      for (const text of excluded) expect(balloonRegion).not.toContain(text);
    });

    it('keeps stepped free-text caption panels separate instead of welding them into one region', async () => {
      // Two conjoined stepped caption panels: the right panel starts higher and the left panel
      // starts lower, with a gutter wider than most of the narrower panel. They are separate
      // captions, not two columns of one sentence, so the relaxed column rule must not merge them.
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: ['天老人半部長态', '这样下去的话…'],
            polygons: [
              [{ x: 124, y: 6 }, { x: 234, y: 6 }, { x: 234, y: 237 }, { x: 124, y: 237 }],
              [{ x: 33, y: 73 }, { x: 78, y: 73 }, { x: 78, y: 257 }, { x: 33, y: 257 }],
            ],
            scores: [0.9, 0.9],
            detectionScores: [0.9, 0.9],
            boxes: [{ x: 124, y: 6, w: 110, h: 231 }, { x: 33, y: 73, w: 45, h: 184 }],
          }),
          destroy: vi.fn().mockResolvedValue(undefined),
          isProviderCurrent: vi.fn().mockResolvedValue(true),
        };
      });
      const result = await ocrManager.processImage(new ArrayBuffer(1), 'v6-small', {
        pageWidth: 800, pageHeight: 1200,
      }, undefined, { partitionLines: vi.fn().mockResolvedValue([-1, -1]) });
      expect(result.texts).toHaveLength(2);
      expect(result.texts.some((text) => text.includes('天老人半部長态'))).toBe(true);
      expect(result.texts.some((text) => text.includes('这样下去的话'))).toBe(true);
    });

    it('splits two stacked utterances of one figure-8 balloon into separate regions', async () => {
      // Measured on page 1 of the reported gallery: the two utterances overlap vertically inside
      // one tall balloon, so the proximity graph connects them; they are separate lobes, not two
      // columns of one sentence. Ownership alone (one bucket) must not suppress the lobe splitter.
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: ['……我知道了！', '但是千万不要勉强自己！'],
            polygons: [
              [{ x: 361, y: 875 }, { x: 405, y: 875 }, { x: 405, y: 1051 }, { x: 361, y: 1051 }],
              [{ x: 308, y: 918 }, { x: 359, y: 918 }, { x: 359, y: 1219 }, { x: 308, y: 1219 }],
            ],
            scores: [0.97, 1.0],
            detectionScores: [0.97, 1.0],
            boxes: [{ x: 361, y: 875, w: 44, h: 176 }, { x: 308, y: 918, w: 51, h: 301 }],
          }),
          destroy: vi.fn().mockResolvedValue(undefined),
          isProviderCurrent: vi.fn().mockResolvedValue(true),
        };
      });
      const result = await ocrManager.processImage(new ArrayBuffer(1), 'v6-small', {
        pageWidth: 1280, pageHeight: 1808,
      }, undefined, { partitionLines: vi.fn().mockResolvedValue([0, 0]) });
      expect(result.texts).toHaveLength(2);
      expect(result.texts.some((text) => text.includes('我知道了'))).toBe(true);
      expect(result.texts.some((text) => text.includes('勉强自己'))).toBe(true);
    });

    it('keeps two separate speeches in one balloon apart when they are stacked', async () => {
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: ['上の台詞です', '下の台詞です'],
            polygons: [
              [{ x: 300, y: 100 }, { x: 360, y: 100 }, { x: 360, y: 300 }, { x: 300, y: 300 }],
              [{ x: 180, y: 420 }, { x: 240, y: 420 }, { x: 240, y: 620 }, { x: 180, y: 620 }],
            ],
            scores: [0.9, 0.9],
            detectionScores: [0.9, 0.9],
            boxes: [{ x: 300, y: 100, w: 60, h: 200 }, { x: 180, y: 420, w: 60, h: 200 }],
          }),
          destroy: vi.fn().mockResolvedValue(undefined),
          isProviderCurrent: vi.fn().mockResolvedValue(true),
        };
      });
      const result = await ocrManager.processImage(new ArrayBuffer(1), 'v6-small', {
        pageWidth: 800, pageHeight: 1200,
      }, undefined, { partitionLines: vi.fn().mockResolvedValue([0, 0]) });
      expect(result.texts).toHaveLength(2);
    });

    it('keeps a merged dialogue bubble translatable when a stray glyph forms an embedded lexicon hit', async () => {
      // Measured page: んぐっ (113x276) and a stray が (113x110) from the neighbouring narration
      // bubble land in one ownership bucket and merge to "がんぐっ" (lines=2, inBubble=true). The
      // merged text must stay dialogue: its only lexicon hit is the embedded がん inside speech.
      installEngine(['んぐっ', 'が'], [
        [{ x: 100, y: 100 }, { x: 213, y: 100 }, { x: 213, y: 376 }, { x: 100, y: 376 }],
        [{ x: 230, y: 100 }, { x: 343, y: 100 }, { x: 343, y: 210 }, { x: 230, y: 210 }],
      ]);
      const result = await ocrManager.processImage(
        new ArrayBuffer(1), 'v6-small',
        { pageWidth: 1280, pageHeight: 1808, sourceLang: 'ja' },
        undefined,
        { partitionLines: vi.fn().mockResolvedValue([0, 0]) },
      );

      expect(result.texts).toEqual(['がんぐっ']);
      expect(result.artwork ?? []).toEqual([]);
      expect(result.rawPolygons).toHaveLength(2);
    });

    it('fails fast when ownership does not cover every prepared line', async () => {
      installTwoColumnEngine();
      await expect(ocrManager.processImage(new ArrayBuffer(1), 'v6-small', {
        pageWidth: 800, pageHeight: 1200,
      }, undefined, { partitionLines: vi.fn().mockResolvedValue([0]) }))
        .rejects.toThrow(/partitionLines returned 1 buckets for 2 lines/);
    });
  });

  describe('engine lifecycle through processImage', () => {
    it('initializes the default v6-small tier once and reuses it', async () => {
      await ocrManager.processImage(new ArrayBuffer(1));
      await ocrManager.processImage(new ArrayBuffer(1));
      expect(PaddleOcrEngine).toHaveBeenCalledTimes(1);
      expect(PaddleOcrEngine).toHaveBeenCalledWith('v6-small');
    });

    it('canonicalizes the legacy paddle-dbnet alias', async () => {
      await ocrManager.processImage(new ArrayBuffer(1), 'paddle-dbnet');
      expect(PaddleOcrEngine).toHaveBeenCalledWith('v6-small');
    });

    it('deduplicates deferred successful initialization for concurrent operations', async () => {
      let resolveInit!: () => void;
      const init = vi.fn(() => new Promise<void>(resolve => { resolveInit = resolve; }));
      (PaddleOcrEngine as any).mockImplementation(function () {
        return {
          init,
          recognize: vi.fn().mockResolvedValue({ texts: [], polygons: [], scores: [], detectionScores: [], boxes: [] }),
          destroy: vi.fn().mockResolvedValue(undefined),
        };
      });

      const first = ocrManager.processImage(new ArrayBuffer(1), 'v6-tiny');
      const concurrent = ocrManager.processImage(new ArrayBuffer(1), 'v6-tiny');
      await vi.waitFor(() => expect(init).toHaveBeenCalledTimes(1));
      resolveInit();
      await Promise.all([first, concurrent]);
      expect(PaddleOcrEngine).toHaveBeenCalledTimes(1);
    });

    it('releases its lease when recognition rejects', async () => {
      const destroy = vi.fn().mockResolvedValue(undefined);
      (PaddleOcrEngine as any).mockImplementation(function (preset: string) {
        return {
          preset,
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockRejectedValue(new Error('recognition failed')),
          destroy,
        };
      });
      await expect(ocrManager.processImage(new ArrayBuffer(1), 'v6-tiny')).rejects.toThrow('recognition failed');
      await ocrManager.cleanup();
      expect(destroy).toHaveBeenCalledTimes(1);
    });

    it('recreates engine when isProviderCurrent reports false', async () => {
      const destroy = vi.fn().mockResolvedValue(undefined);
      let isCurrent = true;
      (PaddleOcrEngine as any).mockImplementation(function (preset: string) {
        return {
          preset,
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({ texts: ['sample'], polygons: [], scores: [], detectionScores: [], boxes: [] }),
          destroy,
          isProviderCurrent: vi.fn().mockImplementation(async () => isCurrent),
        };
      });

      await ocrManager.processImage(new ArrayBuffer(1), 'v6-small');
      expect(PaddleOcrEngine).toHaveBeenCalledTimes(1);

      // Provider changes (e.g. user toggled WebGPU off)
      isCurrent = false;

      await ocrManager.processImage(new ArrayBuffer(1), 'v6-small');
      expect(PaddleOcrEngine).toHaveBeenCalledTimes(2);
      expect(destroy).toHaveBeenCalledOnce();
    });
  });

  describe('low-confidence suppression (XianScan builder.rs:278, neighborhood-gated)', () => {
    function mockEngineWithLines(lines: { texts: string[]; polygons: { x: number; y: number }[][]; scores: number[] }): void {
      (PaddleOcrEngine as any).mockImplementation(function () {
        return {
          preset: 'v6-small',
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: lines.texts,
            polygons: lines.polygons,
            scores: lines.scores,
            detectionScores: lines.scores.map(() => 0.98),
            boxes: lines.polygons.map(p => ({ x: p[0].x, y: p[0].y, w: p[1].x - p[0].x, h: p[2].y - p[0].y }))
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        };
      });
    }

    beforeEach(() => {
      // Fresh manager per test so the engine cache does not reuse a previous mock
      ocrManager = new OcrManager();
    });

    afterEach(() => {
      // Restore the module-level default engine mock so later describes are unaffected
      (PaddleOcrEngine as any).mockImplementation(function (preset: string) {
        return {
          preset,
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: ['Sample text'],
            polygons: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]],
            scores: [0.95],
            detectionScores: [0.98],
            boxes: [{ x: 0, y: 0, w: 100, h: 50 }]
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        };
      });
    });

    it('drops a low-confidence line that can merge with a high-confidence neighbor', async () => {
      mockEngineWithLines({
        texts: ['こんにちは', 'あ'],
        polygons: [
          [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 0, y: 40 }],
          [{ x: 0, y: 45 }, { x: 100, y: 45 }, { x: 100, y: 80 }, { x: 0, y: 80 }]
        ],
        scores: [0.95, 0.50]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16));
      expect(result.texts).toHaveLength(1);
      expect(result.texts[0]).toContain('こんにちは');
    });

    it('keeps a faint line when no high-confidence line can merge with it (whisper bubble)', async () => {
      mockEngineWithLines({
        texts: ['こんにちは', 'ひそひそ'],
        polygons: [
          [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 0, y: 40 }],
          // Far below on the page: never mergeable with the strong line above
          [{ x: 600, y: 1200 }, { x: 700, y: 1200 }, { x: 700, y: 1260 }, { x: 600, y: 1260 }]
        ],
        scores: [0.95, 0.55]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16));
      expect(result.texts).toHaveLength(2);
    });
  });

  describe('Latin-noise prune in non-Latin sources (XianScan builder.rs:189)', () => {
    function mockLatinPruneEngine(lines: { texts: string[]; polygons: { x: number; y: number }[][]; scores: number[] }): void {
      (PaddleOcrEngine as any).mockImplementation(function () {
        return {
          preset: 'v6-small',
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: lines.texts,
            polygons: lines.polygons,
            scores: lines.scores,
            detectionScores: lines.scores.map(() => 0.98),
            boxes: lines.polygons.map(p => ({ x: p[0].x, y: p[0].y, w: p[1].x - p[0].x, h: p[2].y - p[0].y }))
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        };
      });
    }

    const nativeAndLatin = {
      texts: ['こんにちは', 'HOSPITAL'],
      polygons: [
        [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 0, y: 40 }],
        [{ x: 200, y: 500 }, { x: 300, y: 500 }, { x: 300, y: 530 }, { x: 200, y: 530 }]
      ],
      scores: [0.95, 0.80]
    };

    afterEach(() => {
      (PaddleOcrEngine as any).mockImplementation(function (preset: string) {
        return {
          preset,
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: ['Sample text'],
            polygons: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]],
            scores: [0.95],
            detectionScores: [0.98],
            boxes: [{ x: 0, y: 0, w: 100, h: 50 }]
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        };
      });
    });

    it('prunes pure-Latin noise when a native line exists and source is ja', async () => {
      mockLatinPruneEngine(nativeAndLatin);
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'ja' });
      expect(result.texts).toHaveLength(1);
      expect(result.texts[0]).toContain('こんにちは');
    });

    it('keeps Latin line when no source context (filter inactive)', async () => {
      mockLatinPruneEngine(nativeAndLatin);
      const result = await ocrManager.processImage(new ArrayBuffer(16));
      expect(result.texts).toHaveLength(2);
    });

    it('exempts SFX and dialogue punctuation from the Latin prune', async () => {
      mockLatinPruneEngine({
        texts: ['こんにちは', 'ゴゴゴ', 'OK!'],
        polygons: [
          [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 0, y: 40 }],
          [{ x: 200, y: 300 }, { x: 260, y: 300 }, { x: 260, y: 360 }, { x: 200, y: 360 }],
          [{ x: 400, y: 600 }, { x: 460, y: 600 }, { x: 460, y: 630 }, { x: 400, y: 630 }]
        ],
        scores: [0.95, 0.85, 0.85]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'ja' });
      expect(result.texts).toHaveLength(3);
    });
  });

  describe('line pre-filter battery (XianScan fusion.rs:72)', () => {
    function mockBatteryEngine(lines: { texts: string[]; polygons: { x: number; y: number }[][]; scores: number[] }): void {
      (PaddleOcrEngine as any).mockImplementation(function () {
        return {
          preset: 'v6-small',
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: lines.texts,
            polygons: lines.polygons,
            scores: lines.scores,
            detectionScores: lines.scores.map(() => 0.98),
            boxes: lines.polygons.map(p => ({ x: p[0].x, y: p[0].y, w: p[1].x - p[0].x, h: p[2].y - p[0].y }))
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        };
      });
    }

    afterEach(() => {
      (PaddleOcrEngine as any).mockImplementation(function (preset: string) {
        return {
          preset,
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: ['Sample text'],
            polygons: [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]],
            scores: [0.95],
            detectionScores: [0.98],
            boxes: [{ x: 0, y: 0, w: 100, h: 50 }]
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        };
      });
    });

    it('drops giant low-confidence hallucinations when page dims are provided', async () => {
      mockBatteryEngine({
        texts: ['今日はいい天気', 'hallucinated artwork'],
        polygons: [
          [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 90 }, { x: 50, y: 90 }],
          // Giant: w=640 >= 0.6*1000, h=200 >= 120, score 0.60 < 0.75
          [{ x: 100, y: 300 }, { x: 740, y: 300 }, { x: 740, y: 500 }, { x: 100, y: 500 }]
        ],
        scores: [0.95, 0.60]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'ja', pageWidth: 1000, pageHeight: 1400 });
      expect(result.texts).toHaveLength(1);
      expect(result.texts[0]).toContain('今日はいい天気');
    });

    it('is inactive without page dims', async () => {
      mockBatteryEngine({
        texts: ['今日はいい天気', 'hallucinated artwork'],
        polygons: [
          [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 90 }, { x: 50, y: 90 }],
          [{ x: 100, y: 300 }, { x: 740, y: 300 }, { x: 740, y: 500 }, { x: 100, y: 500 }]
        ],
        scores: [0.95, 0.60]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'ja' });
      // No dims -> battery inactive; giant survives, but Latin prune (ja context) still applies
      expect(result.texts).toHaveLength(1);
      expect(result.texts[0]).toContain('今日はいい天気');
    });

    it('keeps high-confidence giants (rule is score-gated)', async () => {
      mockBatteryEngine({
        texts: ['今日はいい天気', '大きな看板の文字です'],
        polygons: [
          [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 90 }, { x: 50, y: 90 }],
          [{ x: 100, y: 300 }, { x: 740, y: 300 }, { x: 740, y: 500 }, { x: 100, y: 500 }]
        ],
        scores: [0.95, 0.90]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'ja', pageWidth: 1000, pageHeight: 1400 });
      expect(result.texts).toHaveLength(2);
    });

    it('keeps an edge-flush vertical CJK column with marginal recognition score', async () => {
      // Reported regression: 请老师相信我! sits flush at the page's left edge; marginal
      // recognition (< 0.75) must not trigger the margin-flush noise rule for it.
      mockBatteryEngine({
        texts: ['老信我！', 'other dialogue'],
        polygons: [
          [{ x: 0, y: 565 }, { x: 99, y: 565 }, { x: 99, y: 747 }, { x: 0, y: 747 }],
          [{ x: 300, y: 500 }, { x: 500, y: 500 }, { x: 500, y: 560 }, { x: 300, y: 560 }]
        ],
        scores: [0.70, 0.95]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'zh', pageWidth: 1280, pageHeight: 1808 });
      expect(result.texts.some((text) => text.includes('老信我'))).toBe(true);
    });

    it.each([0.35, 0.45])('keeps a skewed native dialogue column at score %s that a level-reading filter would drop', async (score) => {
      // Reported regression: a vertical Chinese bubble column carries ~15deg tilt because the scan
      // is not level, and the recognizer is unsure. It is still dialogue and must reach translation;
      // the old filter dropped every line past 12deg under 0.60. A second line is required because
      // the battery only runs on multi-line pages.
      mockBatteryEngine({
        texts: ['这下可有的玩了w～', '今日はいい天気'],
        polygons: [
          [{ x: 100, y: 100 }, { x: 138.6, y: 110.4 }, { x: 61.0, y: 400.2 }, { x: 22.4, y: 389.8 }],
          [{ x: 400, y: 100 }, { x: 600, y: 100 }, { x: 600, y: 140 }, { x: 400, y: 140 }]
        ],
        scores: [score, 0.95]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'zh', pageWidth: 1280, pageHeight: 1808 });
      expect(result.texts.some((text) => text.includes('这下可有的玩了'))).toBe(true);
      expect(result.texts.some((text) => text.includes('今日はいい天気'))).toBe(true);
    });

    it('drops a column whose recognition decoded to debris, and names the stage that dropped it', async () => {
      // The reported bubble: a tilted Chinese column decodes to "Wn" (score 0.38), so it carries no
      // native script and is dropped as non-native debris. Keeping it would erase the art and print
      // "Wn" over it, so the honest fix is a recognition retry, not a looser filter. This test pins
      // the current decision and proves the audit table attributes it.
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      mockBatteryEngine({
        texts: ['Wn', '今日はいい天気'],
        polygons: [
          [{ x: 100, y: 100 }, { x: 138.6, y: 110.4 }, { x: 61.0, y: 400.2 }, { x: 22.4, y: 389.8 }],
          [{ x: 400, y: 100 }, { x: 600, y: 100 }, { x: 600, y: 140 }, { x: 400, y: 140 }]
        ],
        scores: [0.38, 0.95]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'zh', pageWidth: 1280, pageHeight: 1808 });
      expect(result.texts.some((text) => text.includes('Wn'))).toBe(false);

      const logged = log.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('[OcrAudit]');
      // The donor reports a vertical column's tilt as level, so the debris line survives the tilt
      // rules and is only removed by the page-level Latin prune on a native page.
      expect(logged).toMatch(/40x300 0\.0deg "Wn" -> (slanted-non-native|noise-or-language-filter)/);
      expect(logged).toMatch(/"今日はいい天気" -> kept/);
    });

    it('still drops a tilted wide line whose recognition decoded to debris', async () => {
      // "2-141" from the same report: landscape shape, so the column exemption must not apply.
      mockBatteryEngine({
        texts: ['2-141', '今日はいい天気'],
        polygons: [
          [{ x: 100, y: 100 }, { x: 293.2, y: 148.3 }, { x: 273.4, y: 241.7 }, { x: 80.2, y: 193.4 }],
          [{ x: 400, y: 500 }, { x: 600, y: 500 }, { x: 600, y: 540 }, { x: 400, y: 540 }]
        ],
        scores: [0.50, 0.95]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'zh', pageWidth: 1280, pageHeight: 1808 });
      expect(result.texts.some((text) => text.includes('2-141'))).toBe(false);
      expect(result.texts.some((text) => text.includes('今日はいい天気'))).toBe(true);
    });

    it('still drops a portrait sliver past the exemption angle', async () => {
      // "あ包" from the report: 69.5deg is artwork, so the column exemption is capped.
      mockBatteryEngine({
        texts: ['あ包', '今日はいい天気'],
        polygons: [
          [{ x: 100, y: 100 }, { x: 114.3, y: 138.2 }, { x: -166.2, y: 243.6 }, { x: -180.5, y: 205.4 }],
          [{ x: 400, y: 500 }, { x: 600, y: 500 }, { x: 600, y: 540 }, { x: 400, y: 540 }]
        ],
        scores: [0.15, 0.95]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'ja', pageWidth: 1280, pageHeight: 1808 });
      expect(result.texts.some((text) => text.includes('あ包'))).toBe(false);
    });

    it('still drops margin-flush landscape latin noise with low score', async () => {
      mockBatteryEngine({
        texts: ['今日はいい天気', 'mwmw mwmw'],
        polygons: [
          [{ x: 50, y: 50 }, { x: 150, y: 50 }, { x: 150, y: 90 }, { x: 50, y: 90 }],
          [{ x: 0, y: 900 }, { x: 260, y: 900 }, { x: 260, y: 940 }, { x: 0, y: 940 }]
        ],
        scores: [0.95, 0.50]
      });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'zh', pageWidth: 1280, pageHeight: 1400 });
      expect(result.texts).toHaveLength(1);
      expect(result.texts[0]).toContain('今日はいい天気');
    });
  });

  describe('single-line artwork classification', () => {
    const linePolygon = [
      { x: 10, y: 20 }, { x: 110, y: 20 }, { x: 110, y: 70 }, { x: 10, y: 70 },
    ];

    /**
     * Runs one raw OCR line through the real processImage path.
     *
     * @param text - Recognized text for the only line.
     * @param sfxPolicy - Optional sound-effect policy override.
     * @returns OCR result with artwork marks and erase masks.
     */
    const processSingleLine = async (text: string, sfxPolicy?: 'preserve' | 'translate-plainly') => {
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: [text],
            polygons: [linePolygon],
            scores: [0.95],
            detectionScores: [0.98],
            boxes: [{ x: 10, y: 20, w: 100, h: 50 }],
          }),
          destroy: vi.fn().mockResolvedValue(undefined),
        };
      });
      return ocrManager.processImage(new ArrayBuffer(16), 'v6-small', sfxPolicy ? { sfxPolicy } : undefined);
    };

    it('keeps a one-line sound effect out of the erase mask under preserve', async () => {
      const result = await processSingleLine('ピクン');
      expect(result.artwork).toEqual([{ index: 0, kind: 'sound-effect' }]);
      expect(result.rawPolygons).toEqual([]);
      expect(result.texts).toEqual(['ピクン']);
    });

    it('always preserves a one-line fragment, even under translate-plainly', async () => {
      const result = await processSingleLine('茶', 'translate-plainly');
      expect(result.artwork).toEqual([{ index: 0, kind: 'fragment' }]);
      expect(result.rawPolygons).toEqual([]);
    });

    it('keeps the erase mask for a one-line sound effect under translate-plainly', async () => {
      const result = await processSingleLine('ピクン', 'translate-plainly');
      expect(result.artwork).toEqual([{ index: 0, kind: 'sound-effect' }]);
      expect(result.rawPolygons).toEqual([linePolygon]);
    });

    it('leaves one-line dialogue as text with its mask intact', async () => {
      const result = await processSingleLine('こんにちは、元気ですか');
      expect(result.artwork ?? []).toEqual([]);
      expect(result.rawPolygons).toEqual([linePolygon]);
      expect(result.texts).toEqual(['こんにちは、元気ですか']);
    });
  });

  describe('glyph-ratio baseline unit', () => {
    /**
     * Installs a recognizer result and runs the real merge/classification path.
     *
     * @param texts - Recognized line texts.
     * @param polygons - Line polygons in matching order.
     * @returns Classified OCR result.
     */
    const processLines = async (texts: string[], polygons: { x: number; y: number }[][]) => {
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts,
            polygons,
            scores: texts.map(() => 0.95),
            detectionScores: texts.map(() => 0.98),
            boxes: polygons.map((polygon) => ({ x: polygon[0].x, y: polygon[0].y, w: 1, h: 1 })),
          }),
          destroy: vi.fn().mockResolvedValue(undefined),
        };
      });
      return ocrManager.processImage(new ArrayBuffer(16), 'v6-small');
    };

    /**
     * Builds one two-column vertical pair that merges into a 2-line block: box 90px wide, 40px glyphs.
     *
     * @param y - Top edge of both columns.
     * @returns The two column polygons.
     */
    const mergedPair = (y: number) => [
      [{ x: 100, y }, { x: 140, y }, { x: 140, y: y + 200 }, { x: 100, y: y + 200 }],
      [{ x: 150, y }, { x: 190, y }, { x: 190, y: y + 200 }, { x: 150, y: y + 200 }],
    ];

    it('measures display lettering against glyph sizes, not inflated merged boxes', async () => {
      // Three merged 2-line dialogue blocks: box short side 90px, glyph size 40px.
      // Old baseline (box short sides) = 90; new baseline (glyph sizes) = 40.
      // The oversized single line has 120px glyphs: old ratio 1.33 (missed), new ratio 3.0
      // (display lettering at the measured 2.5 cut).
      const polygons = [
        ...mergedPair(100),
        ...mergedPair(600),
        ...mergedPair(1100),
        [{ x: 600, y: 100 }, { x: 1020, y: 100 }, { x: 1020, y: 220 }, { x: 600, y: 220 }],
      ];
      const texts = ['最初の列', '二列目', '最初の列', '二列目', '最初の列', '二列目', '对小穴同时进攻'];
      const result = await processLines(texts, polygons);
      const oversized = result.texts.findIndex((text) => text.includes('对小穴同时进攻'));
      expect(oversized).toBeGreaterThanOrEqual(0);
      expect(result.artwork).toContainEqual({ index: oversized, kind: 'display-lettering' });
    });

    it('keeps the measured 2.45x dialogue line as dialogue under the 2.5 cut', async () => {
      // Measured image6 (v6-small): body glyphs 29px, dialogue `老信我！` 71px = 2.45x.
      const polygons = [
        [{ x: 100, y: 100 }, { x: 129, y: 100 }, { x: 129, y: 221 }, { x: 100, y: 221 }],
        [{ x: 100, y: 500 }, { x: 129, y: 500 }, { x: 129, y: 621 }, { x: 100, y: 621 }],
        [{ x: 100, y: 900 }, { x: 129, y: 900 }, { x: 129, y: 1021 }, { x: 100, y: 1021 }],
        [{ x: 600, y: 100 }, { x: 671, y: 100 }, { x: 671, y: 222 }, { x: 600, y: 222 }],
      ];
      const result = await processLines(
        ['今日はいい天気', '今日はいい天気', '今日はいい天気', '老信我！'],
        polygons,
      );
      expect(result.texts.join('')).toContain('老信我！');
      expect(result.artwork ?? []).toEqual([]);
    });

    it('disables size rules when fewer than three blocks have a measurable glyph size', async () => {
      const polygons = [
        [{ x: 100, y: 100 }, { x: 140, y: 100 }, { x: 140, y: 300 }, { x: 100, y: 300 }],
        [{ x: 600, y: 100 }, { x: 1020, y: 100 }, { x: 1020, y: 220 }, { x: 600, y: 220 }],
      ];
      const result = await processLines(['今日はいい天気', '对小穴同时进攻'], polygons);
      expect(result.artwork ?? []).toEqual([]);
    });
  });

  describe('processImage & cleanup', () => {
    it('returns an empty result when the engine recognizes no text', async () => {
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({ texts: [], polygons: [], scores: [], detectionScores: [], boxes: [] }),
          destroy: vi.fn().mockResolvedValue(undefined),
        };
      });

      const result = await ocrManager.processImage(new ArrayBuffer(1), 'v6-small');

      expect(result.texts).toEqual([]);
      expect(result.rawPolygons).toEqual([]);
    });

    it('cleans up and destroys the active engine', async () => {
      await ocrManager.processImage(new ArrayBuffer(1), 'v6-small');
      const engine = vi.mocked(PaddleOcrEngine).mock.results.at(-1)?.value;
      await ocrManager.cleanup();
      expect(engine.destroy).toHaveBeenCalled();
    });

    it('deleteModel unloads the active engine before removing files', async () => {
      await ocrManager.processImage(new ArrayBuffer(1), 'v6-small');
      const engine = vi.mocked(PaddleOcrEngine).mock.results.at(-1)?.value;
      const order: string[] = [];
      engine.destroy.mockImplementation(async () => { order.push('destroy'); });
      const removeFiles = vi.fn(async () => { order.push('remove'); return 3; });

      await expect(ocrManager.deleteModel(removeFiles)).resolves.toBe(3);

      expect(order).toEqual(['destroy', 'remove']);
    });

    it('destroy is an alias for cleanup', async () => {
      await ocrManager.processImage(new ArrayBuffer(1), 'v6-small');
      const engine = vi.mocked(PaddleOcrEngine).mock.results.at(-1)?.value;

      await ocrManager.destroy();

      expect(engine.destroy).toHaveBeenCalledTimes(1);
    });

    it('cleans up a failed engine initialization and retries on the next request', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const destroy = vi.fn().mockResolvedValue(undefined);
      (PaddleOcrEngine as any).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockRejectedValue(new Error('init failed')),
          recognize: vi.fn(),
          destroy,
        };
      });

      await expect(ocrManager.processImage(new ArrayBuffer(1), 'v6-tiny')).rejects.toThrow('init failed');
      expect(destroy).toHaveBeenCalledTimes(1);

      await expect(ocrManager.processImage(new ArrayBuffer(1), 'v6-tiny')).resolves.toBeDefined();
      expect(PaddleOcrEngine).toHaveBeenCalledTimes(2);
      errorSpy.mockRestore();
    });
  });

  describe('isRightToLeftReadingOrder', () => {
    it('returns true for Japanese source language', () => {
      expect(isRightToLeftReadingOrder('ja')).toBe(true);
      expect(isRightToLeftReadingOrder('JA')).toBe(true);
      expect(isRightToLeftReadingOrder('jpn')).toBe(true);
    });

    it('returns true for explicit RTL languages', () => {
      expect(isRightToLeftReadingOrder('ar')).toBe(true);
      expect(isRightToLeftReadingOrder('he')).toBe(true);
      expect(isRightToLeftReadingOrder('fa')).toBe(true);
      expect(isRightToLeftReadingOrder('ur')).toBe(true);
    });

    it('returns false for Western/Latin and other LTR languages', () => {
      expect(isRightToLeftReadingOrder('en')).toBe(false);
      expect(isRightToLeftReadingOrder('vi')).toBe(false);
      expect(isRightToLeftReadingOrder('ko')).toBe(false);
      expect(isRightToLeftReadingOrder('fr')).toBe(false);
      expect(isRightToLeftReadingOrder('es')).toBe(false);
    });

    it('handles Chinese reading order based on text orientation', () => {
      // Pure vertical manhua (traditional / Taiwanese / Hong Kong) -> RTL
      expect(isRightToLeftReadingOrder('zh', ['v', 'v'])).toBe(true);
      expect(isRightToLeftReadingOrder('zh-TW', ['v', 'v'])).toBe(true);
      expect(isRightToLeftReadingOrder('zh-HK', ['v', 'v'])).toBe(true);
      expect(isRightToLeftReadingOrder('zh-CN', ['v', 'v'])).toBe(true);

      // Pure horizontal webtoon / modern digital manhua -> LTR
      expect(isRightToLeftReadingOrder('zh', ['h', 'h'])).toBe(false);
      expect(isRightToLeftReadingOrder('zh-TW', ['h', 'h'])).toBe(false);

      // Horizontal webtoon with a single vertical SFX -> stays LTR
      expect(isRightToLeftReadingOrder('zh', ['h', 'h', 'h', 'v'])).toBe(false);

      // Mixed tie directions -> RTL
      expect(isRightToLeftReadingOrder('zh', ['v', 'h'])).toBe(true);
      expect(isRightToLeftReadingOrder('zh', ['v', 'h', 'h'])).toBe(false);

      // Default when no directions are available -> LTR
      expect(isRightToLeftReadingOrder('zh')).toBe(false);
      expect(isRightToLeftReadingOrder('zh', [])).toBe(false);
    });

    it('infers RTL when sourceLang is undefined and vertical text or kana is predominant', () => {
      expect(isRightToLeftReadingOrder(undefined, ['v', 'h'], ['Hello', 'World'])).toBe(true);
      expect(isRightToLeftReadingOrder(undefined, ['v', 'v'], ['Hello', 'World'])).toBe(true);
      expect(isRightToLeftReadingOrder(undefined, ['h'], ['こんにちは'])).toBe(true);
    });

    it('infers LTR when sourceLang is undefined and horizontal text is predominant', () => {
      expect(isRightToLeftReadingOrder(undefined, ['h', 'h'], ['Hello', 'World'])).toBe(false);
      // Horizontal webtoon with one vertical SFX stays LTR
      expect(isRightToLeftReadingOrder(undefined, ['h', 'h', 'h', 'v'], ['Web', 'Toon', 'Story', 'BOOM'])).toBe(false);
      expect(isRightToLeftReadingOrder(undefined, [], [])).toBe(false);
    });

    it('treats auto as unspecified and infers from kana or vertical text', () => {
      expect(isRightToLeftReadingOrder('auto', ['v', 'v'], ['Hello', 'World'])).toBe(true);
      expect(isRightToLeftReadingOrder('auto', ['h'], ['こんにちは'])).toBe(true);
      expect(isRightToLeftReadingOrder('auto', ['h', 'h'], ['Hello', 'World'])).toBe(false);
    });
  });

  describe('speech bubble reading order (Cotrans sort_regions)', () => {
    function mockSideBySideBubbles(engineResult: { leftText: string; rightText: string }) {
      (PaddleOcrEngine as any).mockImplementation(function () {
        return {
          preset: 'v6-small',
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: [engineResult.leftText, engineResult.rightText],
            polygons: [
              // Bubble 1 on Left (horizontal): x=50, y=100, w=100, h=50 -> centerX=100, centerY=125
              [{ x: 50, y: 100 }, { x: 150, y: 100 }, { x: 150, y: 150 }, { x: 50, y: 150 }],
              // Bubble 2 on Right (horizontal): x=400, y=100, w=100, h=50 -> centerX=450, centerY=125
              [{ x: 400, y: 100 }, { x: 500, y: 100 }, { x: 500, y: 150 }, { x: 400, y: 150 }]
            ],
            scores: [0.95, 0.95],
            detectionScores: [0.98, 0.98],
            boxes: [
              { x: 50, y: 100, w: 100, h: 50 },
              { x: 400, y: 100, w: 100, h: 50 }
            ]
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        };
      });
    }

    function mockSideBySideVerticalBubbles(engineResult: { leftText: string; rightText: string }) {
      (PaddleOcrEngine as any).mockImplementation(function () {
        return {
          preset: 'v6-small',
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: [engineResult.leftText, engineResult.rightText],
            polygons: [
              // Vertical Bubble 1 on Left: x=50, y=100, w=40, h=150 -> centerX=70, centerY=175
              [{ x: 50, y: 100 }, { x: 90, y: 100 }, { x: 90, y: 250 }, { x: 50, y: 250 }],
              // Vertical Bubble 2 on Right: x=400, y=100, w=40, h=150 -> centerX=420, centerY=175
              [{ x: 400, y: 100 }, { x: 440, y: 100 }, { x: 440, y: 250 }, { x: 400, y: 250 }]
            ],
            scores: [0.95, 0.95],
            detectionScores: [0.98, 0.98],
            boxes: [
              { x: 50, y: 100, w: 40, h: 150 },
              { x: 400, y: 100, w: 40, h: 150 }
            ]
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        };
      });
    }

    it('orders side-by-side vertical bubbles Right-to-Left for traditional Chinese manhua', async () => {
      mockSideBySideVerticalBubbles({ leftText: '左邊對白', rightText: '右邊對白' });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'zh-TW' });
      expect(result.texts).toHaveLength(2);
      // In vertical Chinese manhua, Right bubble comes first (RTL)!
      expect(result.texts[0]).toBe('右邊對白');
      expect(result.texts[1]).toBe('左邊對白');
    });

    it.each([
      { sourceLang: 'ja', leftText: '左のセリフ', rightText: '右のセリフ', expected: ['右のセリフ', '左のセリフ'] },
      { sourceLang: 'zh', leftText: '左边对白', rightText: '右边对白', expected: ['左边对白', '右边对白'] },
      { sourceLang: 'en', leftText: 'Left bubble text', rightText: 'Right bubble text', expected: ['Left bubble text', 'Right bubble text'] },
      { sourceLang: 'vi', leftText: 'Bong bóng bên trái', rightText: 'Bong bóng bên phải', expected: ['Bong bóng bên trái', 'Bong bóng bên phải'] },
    ])('orders side-by-side bubbles for sourceLang $sourceLang', async ({ sourceLang, leftText, rightText, expected }) => {
      mockSideBySideBubbles({ leftText, rightText });
      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang });
      expect(result.texts).toEqual(expected);
    });
  });

  describe('speedline noise stroke filtering', () => {
    it('filters out standalone speedline strokes and excludes their polygons from rawPolygons', async () => {
      vi.mocked(PaddleOcrEngine).mockImplementationOnce(function () {
        return {
          preset: 'v6-small',
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: ['こんにちは', '一', '丨', '一人で走る'],
            polygons: [
              [{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 40 }, { x: 10, y: 40 }],
              [{ x: 150, y: 50 }, { x: 250, y: 50 }, { x: 250, y: 55 }, { x: 150, y: 55 }], // speedline "一"
              [{ x: 300, y: 100 }, { x: 305, y: 100 }, { x: 305, y: 200 }, { x: 300, y: 200 }], // vertical slash "丨"
              [{ x: 50, y: 100 }, { x: 150, y: 100 }, { x: 150, y: 140 }, { x: 50, y: 140 }], // legitimate dialogue "一人で走る"
            ],
            scores: [0.95, 0.92, 0.88, 0.94],
            detectionScores: [0.98, 0.95, 0.90, 0.97],
            boxes: [
              { x: 10, y: 10, w: 90, h: 30 },
              { x: 150, y: 50, w: 100, h: 5 },
              { x: 300, y: 100, w: 5, h: 100 },
              { x: 50, y: 100, w: 100, h: 40 }
            ]
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        } as any;
      });

      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'ja' });

      // Only real dialogue survives
      expect(result.texts).toContain('こんにちは');
      expect(result.texts).toContain('一人で走る');
      expect(result.texts).not.toContain('一');
      expect(result.texts).not.toContain('丨');
      expect(result.texts).toHaveLength(2);

      // Speedline polygons must NOT be in rawPolygons (so inpainter never erases them)
      expect(result.rawPolygons).toBeDefined();
      expect(result.rawPolygons!).toHaveLength(2);
      const hasSpeedlinePoly = result.rawPolygons!.some(p => p[0].x === 150 && p[0].y === 50);
      const hasSlashPoly = result.rawPolygons!.some(p => p[0].x === 300 && p[0].y === 100);
      expect(hasSpeedlinePoly).toBe(false);
      expect(hasSlashPoly).toBe(false);
    });

    it('returns empty result when image only contains speedline strokes', async () => {
      vi.mocked(PaddleOcrEngine).mockImplementationOnce(function () {
        return {
          preset: 'v6-small',
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            texts: ['一', '───'],
            polygons: [
              [{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 15 }, { x: 10, y: 15 }],
              [{ x: 150, y: 50 }, { x: 250, y: 50 }, { x: 250, y: 55 }, { x: 150, y: 55 }]
            ],
            scores: [0.92, 0.90],
            detectionScores: [0.95, 0.93],
            boxes: [
              { x: 10, y: 10, w: 90, h: 5 },
              { x: 150, y: 50, w: 100, h: 5 }
            ]
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        } as any;
      });

      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'ja' });
      expect(result.texts).toHaveLength(0);
      expect(result.rawPolygons).toHaveLength(0);
    });

    it('excludes low-confidence suppressed lines from rawPolygons so inpainter leaves them untouched', async () => {
      vi.mocked(PaddleOcrEngine).mockImplementationOnce(function () {
        return {
          preset: 'v6-small',
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            // Strong dialogue line + weak whisper line adjacent to it
            texts: ['こんにちは', 'あ'],
            polygons: [
              [{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 40 }, { x: 10, y: 40 }],
              [{ x: 105, y: 12 }, { x: 125, y: 12 }, { x: 125, y: 38 }, { x: 105, y: 38 }],
            ],
            scores: [0.95, 0.50], // 0.50 triggers low-confidence suppression near 0.95
            detectionScores: [0.98, 0.52],
            boxes: [
              { x: 10, y: 10, w: 90, h: 30 },
              { x: 105, y: 12, w: 20, h: 26 },
            ]
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        } as any;
      });

      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'ja' });
      expect(result.texts).toHaveLength(1);
      expect(result.texts[0]).toBe('こんにちは');

      // The suppressed line "あ" must NOT be in rawPolygons, so inpainting never erases it
      expect(result.rawPolygons).toBeDefined();
      expect(result.rawPolygons).toHaveLength(1);
      expect(result.rawPolygons![0][0].x).toBe(10);
      expect(result.rawPolygons![0][0].y).toBe(10);
    });

    it('does not suppress multi-character native dialogue lines with scores >= 0.20 near dominant lines', async () => {
      vi.mocked(PaddleOcrEngine).mockImplementationOnce(function () {
        return {
          preset: 'v6-small',
          init: vi.fn().mockResolvedValue(undefined),
          recognize: vi.fn().mockResolvedValue({
            // Strong vertical dialogue column + adjacent vertical dialogue column with score 0.58
            texts: ['私の名前です', '助けてください'],
            polygons: [
              [{ x: 100, y: 10 }, { x: 140, y: 10 }, { x: 140, y: 200 }, { x: 100, y: 200 }],
              [{ x: 50, y: 10 }, { x: 90, y: 10 }, { x: 90, y: 200 }, { x: 50, y: 200 }],
            ],
            scores: [0.95, 0.58], // 0.58 is below 0.60, but is multi-char native Japanese text
            detectionScores: [0.98, 0.96],
            boxes: [
              { x: 100, y: 10, w: 40, h: 190 },
              { x: 50, y: 10, w: 40, h: 190 },
            ]
          }),
          destroy: vi.fn().mockResolvedValue(undefined)
        } as any;
      });

      const result = await ocrManager.processImage(new ArrayBuffer(16), 'v6-small', { sourceLang: 'ja' });
      // Both columns survive and merge into the same dialogue bubble
      expect(result.texts).toHaveLength(1);
      expect(result.texts[0]).toContain('私の名前です');
      expect(result.texts[0]).toContain('助けてください');

      // Both column quads must be retained in rawPolygons for inpainting
      expect(result.rawPolygons).toBeDefined();
      expect(result.rawPolygons).toHaveLength(2);
    });
  });
});

