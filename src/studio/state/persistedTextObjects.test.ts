import { describe, expect, it } from 'vitest';
import type { TextBlock } from '../../db';
import { restoreTextObject } from './persistedTextObjects';

const block: TextBlock = {
  imageId: 1, originalText: '原文', translatedText: '**translated**',
  posX: 10, posY: 20, width: 160, height: 90,
  fontSize: 18, fontFamily: 'sans-serif', color: '#000',
};

describe('persisted renderer layout restoration', () => {
  it('restores exact measured text rather than raw translation decorators', () => {
    const restored = restoreTextObject({ ...block, lines: ['translated'] });
    expect(restored.text).toBe('translated');
    expect(restored.lines).toEqual(['translated']);
  });

  it('preserves final geometry, horizontal CJK lines, spacing and rotation', () => {
    const restored = restoreTextObject({
      ...block, translatedText: '这里不热吗我们走吧', lines: ['这里不热吗', '我们走吧'],
      direction: 'h', lineSpacing: 1.15, angle: 0,
    });
    expect(restored).toMatchObject({
      x: 10, y: 20, width: 160, height: 90, fontSize: 18,
      text: '这里不热吗\n我们走吧', isVertical: false, lineSpacing: 1.15, rotation: 0,
    });
  });

  it('restores editing preference without changing persisted layout', () => {
    const lines = ['exact', 'layout'];
    const restored = restoreTextObject({ ...block, lines, typesetMode: 'simple' });
    expect(restored.typesetMode).toBe('simple');
    expect(restored.lines).toBe(lines);
    expect(restored.fontSize).toBe(block.fontSize);
  });

  it('initializes legacy missing lines through auto balloon, regardless of saved edit preference', () => {
    const restored = restoreTextObject({ ...block, typesetMode: 'simple' });
    expect(restored.lines?.length).toBeGreaterThan(0);
    expect(restored.typesetMode).toBe('simple');
  });

  it('retains old records without renderer lines and explicit vertical editing', () => {
    expect(restoreTextObject(block).text).toBe(block.translatedText);
    expect(restoreTextObject({ ...block, translatedText: '原文', direction: 'v' }).isVertical).toBe(true);
  });

  it('un-hyphenates soft line-break syllables into clean words for future resizing while keeping initial lines intact', () => {
    const hyphenatedBlock: TextBlock = {
      imageId: 1, originalText: '夏',
      translatedText: 'Summer at the community pool with my sisters',
      lines: ['Summer at the', 'com-', 'munity pool with my', 'sisters'],
      posX: 10, posY: 20, width: 140, height: 160,
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    };
    const restored = restoreTextObject(hyphenatedBlock);
    // Initial lines preserve the exact pre-rendered hyphenation
    expect(restored.lines).toEqual(['Summer at the', 'com-', 'munity pool with my', 'sisters']);
    // Semantic text has rejoined "community" without line-break hyphen
    expect(restored.text).toContain('community');
    expect(restored.text).not.toContain('com-');
  });

  it('heals WRAP_HYPHEN_MARKER Word Joiner marker splits and uppercase lettering without touching lines', () => {
    const markerBlock: TextBlock = {
      imageId: 1, originalText: '皆',
      translatedText: 'Everyone else is also in a state of being unable to fight.',
      lines: ['Every-\u2060', 'one else is also', 'in a state', 'of being', 'unable to', 'fight.'],
      posX: 10, posY: 20, width: 140, height: 220,
      fontSize: 16, fontFamily: 'sans-serif', color: '#000',
    };
    const restored = restoreTextObject(markerBlock);
    // Persisted layout lines stay byte-identical (markers included) for exact display
    expect(restored.lines).toEqual(markerBlock.lines);
    // Editable text is healed so a later resize re-wraps from the clean word
    expect(restored.text).toContain('Everyone else is also');
    expect(restored.text).not.toContain('\u2060');
    expect(restored.text).not.toContain('Every-');
  });

  it('restores Koharu scanline placements so first open paints the exact baked layout', () => {
    const positionedBlock: TextBlock = {
      ...block,
      lines: ['OTHER PEOPLE', 'ARE ALSO HERE'],
      positionedLines: [
        { text: 'OTHER PEOPLE', x: 4, y: 6, width: 92, height: 18 },
        { text: 'ARE ALSO HERE', x: 8, y: 30, width: 84, height: 18 },
      ],
    };
    const restored = restoreTextObject(positionedBlock);
    expect(restored.positionedLines).toEqual(positionedBlock.positionedLines);
    expect(restored.lines).toEqual(positionedBlock.lines);
  });

  it('heals uppercase plain-hyphen splits from legacy pre-marker rows', () => {
    const upperBlock: TextBlock = {
      ...block, translatedText: 'EVERYONE ELSE IS HERE', lines: ['EVERY-', 'ONE ELSE IS HERE'],
    };
    expect(restoreTextObject(upperBlock).text).toBe('EVERYONE ELSE IS HERE');
  });

  it('threads the active job target language into the restored object', () => {
    const restored = restoreTextObject({ ...block, lines: ['Hallo Welt'] }, 'de');
    expect(restored.targetLang).toBe('de');
    // Omitted language stays undefined so the typesetter's documented 'en' default applies.
    expect(restoreTextObject({ ...block, lines: ['Hello world'] }).targetLang).toBeUndefined();
  });

  it('distinguishes generated pipeline lines from authored translation text', () => {
    // Persisted renderer lines are generated layout: a later resize may heal soft breaks.
    expect(restoreTextObject({ ...block, translatedText: 'Hello there', lines: ['Hello', 'there'] }).textFromGeneratedLines)
      .toBe(true);
    // Legacy translation without measured lines is authored: explicit newlines must survive.
    const authored = restoreTextObject({ ...block, translatedText: 'Line one\nLine two' });
    expect(authored.textFromGeneratedLines).toBe(false);
    expect(authored.text).toBe('Line one\nLine two');
  });

  it('keeps persisted lines for vertical CJK blocks', () => {
    const lines = ['原', '文'];
    const restored = restoreTextObject({ ...block, translatedText: '原文', lines, direction: 'v' });
    expect(restored.isVertical).toBe(true);
    expect(restored.lines).toBe(lines);
  });

  it('restores non-zero rotation from the persisted angle', () => {
    expect(restoreTextObject({ ...block, lines: ['Tilted'], angle: 15 }).rotation).toBe(15);
  });

  it('preserves positioned line baselines', () => {
    const positionedLines = [{ text: 'A', x: 0, y: 0, width: 10, height: 10, baseline: 8 }] as any;
    const restored = restoreTextObject({ ...block, lines: ['A'], positionedLines });
    expect(restored.positionedLines?.[0].baseline).toBe(8);
  });

  it('restores skipped and artwork flags with false defaults', () => {
    const flagged = restoreTextObject({ ...block, lines: ['A'], isSkipped: true, isArtwork: true });
    expect(flagged.isSkipped).toBe(true);
    expect(flagged.isArtwork).toBe(true);
    const plain = restoreTextObject({ ...block, lines: ['A'] });
    expect(plain.isSkipped).toBe(false);
    expect(plain.isArtwork).toBe(false);
  });

  it('restores typography overrides with defaults', () => {
    const styled = restoreTextObject({
      ...block, lines: ['A'], bold: true, italic: true, align: 'left', strokeColor: '#123456',
    });
    expect(styled).toMatchObject({ bold: true, italic: true, align: 'left', strokeColor: '#123456' });
    const plain = restoreTextObject({ ...block, lines: ['A'] });
    expect(plain).toMatchObject({ bold: false, italic: false, align: 'center', strokeColor: '#ffffff' });
  });

  it('restores persisted gradient, shadow, stroke, casing, spacing, background and warp styles', () => {
    const charStyles = [{ bold: true }, null, { italic: true, color: '#123456' }];
    const quadPoints = [
      { x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 }, { x: 7, y: 8 },
    ] as NonNullable<TextBlock['quadPoints']>;
    const restored = restoreTextObject({
      ...block,
      lines: ['A'],
      color2: '#ff0000',
      isGradient: true,
      gradientAngle: 45,
      strokeColor2: '#00ff00',
      isStrokeGradient: true,
      strokeWidth: 0,
      strokeBlur: 3,
      shadowDistance: 8,
      shadowAngle: 30,
      shadowBlur: 5,
      shadowColor: '#112233',
      uppercase: true,
      lowercase: false,
      letterSpacing: 2,
      backgroundFill: '#ffffff',
      backgroundPadding: 6,
      backgroundBorderRadius: 4,
      charStyles,
      warpPreset: 'arch',
      warpBend: 0.7,
      quadPoints,
    });
    expect(restored).toMatchObject({
      color2: '#ff0000',
      isGradient: true,
      gradientAngle: 45,
      strokeColor2: '#00ff00',
      isStrokeGradient: true,
      strokeWidth: 0,
      strokeBlur: 3,
      shadowDistance: 8,
      shadowAngle: 30,
      shadowBlur: 5,
      shadowColor: '#112233',
      uppercase: true,
      lowercase: false,
      letterSpacing: 2,
      backgroundFill: '#ffffff',
      backgroundPadding: 6,
      backgroundBorderRadius: 4,
      charStyles,
      warpPreset: 'arch',
      warpBend: 0.7,
      quadPoints,
    });
  });

  it('defaults legacy rows without a persisted stroke width to 2', () => {
    expect(restoreTextObject({ ...block, lines: ['A'] }).strokeWidth).toBe(2);
    expect(restoreTextObject({ ...block, lines: ['A'], strokeWidth: 0 }).strokeWidth).toBe(0);
  });

  it('restores vertical orientation for non-CJK text from the persisted direction', () => {
    const restored = restoreTextObject({
      ...block, translatedText: 'Vertical Latin', lines: ['Vertical Latin'], direction: 'v',
    });
    expect(restored.isVertical).toBe(true);
  });

  it('derives contour typesetting from contour points and maps legacy ellipse mode', () => {
    const contourPoints = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }];
    const derived = restoreTextObject({ ...block, lines: ['A'], contourPoints });
    expect(derived.typesetMode).toBe('contour');
    expect(derived.contourPoints).toEqual(contourPoints);
    expect(derived.originalContourPoints).toEqual(contourPoints);
    expect(derived.detectedWidth).toBe(block.width);
    expect(derived.detectedHeight).toBe(block.height);
    const legacy = restoreTextObject({ ...block, lines: ['A'], typesetMode: 'ellipse' as any });
    expect(legacy.typesetMode).toBe('contour');
  });

  it('restores borderRadius and isRounded', () => {
    const restored = restoreTextObject({ ...block, lines: ['A'], borderRadius: 12, isRounded: true });
    expect(restored.borderRadius).toBe(12);
    expect(restored.isRounded).toBe(true);
  });

  it('treats an empty lines array as missing layout', () => {
    const restored = restoreTextObject({ ...block, translatedText: 'Hello there', lines: [] });
    expect(restored.text).toBe('Hello there');
    expect(restored.textFromGeneratedLines).toBe(false);
    expect(restored.lines?.length).toBeGreaterThan(0);
  });

  it('restores empty translated text with no lines', () => {
    const restored = restoreTextObject({ ...block, translatedText: '' });
    expect(restored.text).toBe('');
    expect(restored.lines).toEqual([]);
  });

  it.each([
    { name: 'zero', fontSize: 0 },
    { name: 'missing', fontSize: undefined },
  ])('defaults a $name fontSize to 16', ({ fontSize }) => {
    const restored = restoreTextObject({ ...block, lines: ['A'], fontSize: fontSize as any });
    expect(restored.fontSize).toBe(16);
  });

  it('defaults a missing fontFamily to the bundled stack', () => {
    const restored = restoreTextObject({ ...block, lines: ['A'], fontFamily: '' });
    expect(restored.fontFamily).toBe('WildWords, CCWildWords, sans-serif');
  });

  it('passes an empty targetLang through unchanged', () => {
    expect(restoreTextObject({ ...block, lines: ['Hello'] }, '').targetLang).toBe('');
  });

  it('prefers the persisted stable text object id over the row id', () => {
    const restored = restoreTextObject({
      ...block,
      id: 7,
      textObjectId: 'ocr-1700000000000-0',
      lines: ['translated'],
    });
    expect(restored.id).toBe('ocr-1700000000000-0');
    expect(restoreTextObject({ ...block, id: 7, lines: ['translated'] }).id).toBe('7');
  });
});
