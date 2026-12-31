// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TypographySettings } from './TypographySettings';
import { extractTypographyStyle, studioStore } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import { createDefaultLayerTree, findLayer, textLayerId } from '../layers/tree';
import { measureDefaultLayout } from '../../offscreen/utils/cotransDefaultRenderer';
import type { TextObject } from '../types';

vi.mock('../../offscreen/utils/cotransDefaultRenderer', () => ({
  measureDefaultLayout: vi.fn((_context, text: string) => ({ size: 31, lines: [`balloon: ${text}`] })),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Creates a canonical pipeline box; supplied fields customize only this test's input. */
function makeObject(id: string, partial: Partial<TextObject> = {}): TextObject {
  return {
    id, x: 10, y: 20, width: 140, height: 80, text: 'Original dialogue',
    originalText: 'Original OCR', fontFamily: 'sans-serif', fontSize: 18,
    color: '#000000', lines: ['Original', 'dialogue'],
    // Pipeline dialogue inside a detected balloon carries the chamber polygon that makes
    // Bubble Contour available; omit it for caption/narration fixtures.
    contourPoints: [{ x: 0, y: 0 }, { x: 140, y: 0 }, { x: 140, y: 80 }, { x: 0, y: 80 }],
    ...partial,
  };
}

let container: HTMLDivElement;
let root: Root;

/** Clicks a named control inside React's update boundary and returns after rendering. */
async function click(label: string): Promise<void> {
  const button = Array.from(container.querySelectorAll('button')).find((element) =>
    element.title === label || element.textContent?.trim() === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(async () => { button.click(); });
}

/** Dispatches a native input change, bypassing React's value tracker to imitate user input. */
async function change(target: string | Element, value: string): Promise<void> {
  const element = (typeof target === 'string' ? container.querySelector(target) : target) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  if (!element) throw new Error(`Missing input: ${String(target)}`);
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
    : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  await act(async () => {
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/**
 * Drives a slider through a full pointer gesture: pointerdown, one change frame, pointerup.
 * @param selector - Slider selector. @param value - Final native value.
 */
async function dragSlider(selector: string, value: string): Promise<void> {
  const element = container.querySelector(selector) as HTMLInputElement;
  if (!element) throw new Error(`Missing slider: ${selector}`);
  await act(async () => { element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
  await change(selector, value);
  await act(async () => { element.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); });
}

/** Mounts current store data without triggering any layout initialization from the sidebar. */
async function render(): Promise<void> {
  await act(async () => { root.render(<TypographySettings />); });
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  studioStore.setState({
    textObjects: [makeObject('first'), makeObject('second')], selectedTextId: 'first',
    globalEditMode: false, globalTypesetMode: 'balloon', inlineSelection: null,
    originalImage: null, clipboardStyle: null,
  });
  studioUndoStack.clear();
  vi.clearAllMocks();
  // Match the native overload set, whose final signature may be WebGPU in TypeScript's DOM types.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
    font: '', measureText: (text: string) => ({ width: text.length * 10 }),
  })) as unknown as HTMLCanvasElement['getContext']);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  vi.restoreAllMocks();
});

describe('TypographySettings editing intent and reflow', () => {
  it('preserves pipeline lines on mount and selection changes under global Caption Box', async () => {
    studioStore.setState({ globalTypesetMode: 'simple' });
    const original = studioStore.getState().textObjects;
    await render();
    await act(async () => { studioStore.setState({ selectedTextId: 'second' }); });
    expect(studioStore.getState().textObjects).toBe(original);
    expect(measureDefaultLayout).not.toHaveBeenCalled();
    const simple = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Caption Box');
    expect(simple?.className).toContain('text-[#e85c82]');
  });

  it.each([
    ['Bubble Contour', 'contour', false],
    ['Caption Box', 'simple', true],
  ])('switches mode to %s without immediate reflow until edit', async (label, mode, reflowOnEdit) => {
    const original = studioStore.getState().textObjects;
    await render();
    await click(label);
    const toggled = studioStore.getState().textObjects;
    expect(toggled[0].typesetMode).toBe(mode);
    expect(toggled[0].lines).toBe(original[0].lines);
    expect(toggled[0].fontSize).toBe(18);
    expect(toggled[1]).toBe(original[1]);
    expect(measureDefaultLayout).not.toHaveBeenCalled();
    if (reflowOnEdit) {
      await change('input[type="range"]', '26');
      expect(studioStore.getState().textObjects[0].fontSize).toBe(26);
      expect(studioStore.getState().textObjects[0].lines).not.toBe(original[0].lines);
      expect(studioStore.getState().textObjects[1]).toBe(original[1]);
    }
  });

  it('sets global editing default and box modes without reflow', async () => {
    studioStore.setState({ globalEditMode: true });
    const original = studioStore.getState().textObjects;
    await render();
    await click('Caption Box');
    expect(studioStore.getState().globalTypesetMode).toBe('simple');
    studioStore.getState().textObjects.forEach((object, index) => {
      expect(object.typesetMode).toBe('simple');
      expect(object.lines).toBe(original[index].lines);
      expect(object.fontSize).toBe(original[index].fontSize);
    });
    expect(measureDefaultLayout).not.toHaveBeenCalled();
  });

  it('uses each box mode for global edits, clearing conflicting character font overrides', async () => {
    studioStore.setState({ globalEditMode: true, textObjects: [
      makeObject('first', { typesetMode: 'simple', charStyles: [{ bold: true, color: '#ff0000' }] }),
      makeObject('second', { typesetMode: 'balloon', charStyles: [{ bold: true }] }),
    ] });
    await render();
    await click('Bold');
    const [simple, balloon] = studioStore.getState().textObjects;
    expect(simple.bold).toBe(true);
    // Caption Box now grows its glyphs to fill the box while keeping the word-to-line split.
    expect(simple.fontSize).toBeGreaterThan(18);
    expect(simple.lines).toEqual(['Original', 'dialogue']);
    expect(simple.charStyles?.[0]).toEqual({ color: '#ff0000' });
    expect(balloon.lines).toEqual(['balloon: Original dialogue']);
    expect(balloon.charStyles).toBeUndefined();
    expect(measureDefaultLayout).toHaveBeenCalledTimes(1);
  });

  it.each(['Bold', 'Italic', 'Uppercase'])('reflows actual %s edits through Balanced Fit', async (label) => {
    await render();
    await click(label);
    expect(measureDefaultLayout).toHaveBeenCalledTimes(1);
    expect(studioStore.getState().textObjects[0].fontSize).toBe(31);
    expect(studioStore.getState().textObjects[1].lines).toEqual(['Original', 'dialogue']);
  });

  it('reflows font family and line spacing edits', async () => {
    await render();
    // Font family changes route through the shared picker's preset rows.
    const trigger = container.querySelector('button[aria-label="Font Family"]') as HTMLButtonElement;
    await act(async () => { trigger.click(); });
    const wildWordsRow = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.trim().startsWith('Wild Words'));
    await act(async () => { wildWordsRow?.click(); });
    expect(measureDefaultLayout).toHaveBeenCalledTimes(1);
    await change('input[type="range"][step="0.1"]', '1.8');
    expect(measureDefaultLayout).toHaveBeenCalledTimes(2);
    expect(studioStore.getState().textObjects[0].lineSpacing).toBe(1.8);
  });

  it('reflows selected font overrides without changing box-wide font', async () => {
    studioStore.setState({ inlineSelection: { textId: 'first', start: 0, end: 3 } });
    await render();
    await click('Bold');
    const edited = studioStore.getState().textObjects[0];
    expect(edited.bold).toBeUndefined();
    expect(edited.charStyles?.slice(0, 3)).toEqual([{ bold: true }, { bold: true }, { bold: true }]);
    expect(edited.lines).toEqual(['balloon: Original dialogue']);
  });

  it('keeps layout for object paint, selection paint, and rotation edits', async () => {
    const lines = studioStore.getState().textObjects[0].lines;
    await render();
    await change('input[type="color"]', '#ff0000');
    await click('Rotate +90°');
    await act(async () => { studioStore.setState({ inlineSelection: { textId: 'first', start: 0, end: 3 } }); });
    await change('input[type="color"]', '#00ff00');
    expect(studioStore.getState().textObjects[0].lines).toBe(lines);
    expect(studioStore.getState().textObjects[0].charStyles?.[0]?.color).toBe('#00ff00');
    expect(measureDefaultLayout).not.toHaveBeenCalled();
  });

  it('edits dialogue, reverts original, and clears through chosen engine', async () => {
    studioStore.setState({ globalTypesetMode: 'simple' });
    await render();
    await change('textarea[placeholder="Type translation dialogue here..."]', 'Edited words go here');
    expect(studioStore.getState().textObjects[0].text).toBe('Edited words go here');
    expect(studioStore.getState().textObjects[0].lines).not.toEqual(['Original', 'dialogue']);
    await click('Revert');
    expect(studioStore.getState().textObjects[0].lines).toEqual(['Original OCR']);
    await click('Clear');
    expect(studioStore.getState().textObjects[0].lines).toEqual([]);
    expect(measureDefaultLayout).not.toHaveBeenCalled();
  });

  it('pastes appearance using target mode, not copied engine', async () => {
    studioStore.setState({ textObjects: [makeObject('first', { typesetMode: 'simple' })],
      clipboardStyle: { fontSize: 27, bold: true, typesetMode: 'balloon' } });
    const originalLines = studioStore.getState().textObjects[0].lines;
    await render();
    await click('Paste Style');
    const pasted = studioStore.getState().textObjects[0];
    expect(pasted.typesetMode).toBe('simple');
    expect(pasted.fontSize).toBe(27);
    expect(pasted.lines).not.toBe(originalLines);
    expect(measureDefaultLayout).not.toHaveBeenCalled();
  });

  it('copies the selected box typography style into clipboardStyle', async () => {
    const selected = makeObject('first', { bold: true, color: '#123456' });
    studioStore.setState({ textObjects: [selected], selectedTextId: 'first' });
    await render();
    await click('Copy Style');
    expect(studioStore.getState().clipboardStyle).toEqual(extractTypographyStyle(selected));
    expect(container.textContent).toContain('Copied!');
  });

  it('disables Paste Style without a clipboard and leaves the box unchanged', async () => {
    const original = studioStore.getState().textObjects;
    await render();
    const pasteButton = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Paste Style'))!;
    expect(pasteButton.disabled).toBe(true);
    await act(async () => { pasteButton.click(); });
    expect(studioStore.getState().textObjects).toBe(original);
    expect(studioUndoStack.canUndo()).toBe(false);
  });

  it('does not render Paste Style without a selected box', async () => {
    studioStore.setState({ selectedTextId: null, clipboardStyle: { fontSize: 27 } });
    await render();
    expect(Array.from(container.querySelectorAll('button')).some((button) => button.textContent?.includes('Paste Style'))).toBe(false);
  });

  it('pushes an undo entry when pasting a style', async () => {
    const original = makeObject('first', { typesetMode: 'simple' });
    studioStore.setState({ textObjects: [original], clipboardStyle: { fontSize: 27, bold: true } });
    await render();
    await click('Paste Style');
    expect(studioStore.getState().textObjects[0].fontSize).toBe(27);
    expect(studioUndoStack.canUndo()).toBe(true);
    await act(async () => {
      studioUndoStack.undo({ applyTextObjects: (objects) => studioStore.setState({ textObjects: objects }) });
    });
    expect(studioStore.getState().textObjects[0]).toEqual(original);
  });

  it('mirrors pasted opacity onto the text layer node', async () => {
    const first = makeObject('first');
    studioStore.setState({
      textObjects: [first],
      selectedTextId: 'first',
      layerTree: createDefaultLayerTree({ textObjects: [first] }),
      clipboardStyle: { opacity: 0.4 },
    });
    await render();
    await click('Paste Style');
    expect(studioStore.getState().textObjects[0].opacity).toBe(0.4);
    expect(findLayer(studioStore.getState().layerTree, textLayerId('first'))?.opacity).toBe(0.4);
  });

  it('commits a text-edit undo entry on blur', async () => {
    studioStore.setState({ globalTypesetMode: 'simple' });
    await render();
    const textarea = container.querySelector('textarea[placeholder="Type translation dialogue here..."]') as HTMLTextAreaElement;
    await change(textarea, 'Edited words go here');
    expect(studioUndoStack.canUndo()).toBe(false);
    await act(async () => {
      textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(studioUndoStack.canUndo()).toBe(true);
    await act(async () => {
      studioUndoStack.undo({ applyTextObjects: (objects) => studioStore.setState({ textObjects: objects }) });
    });
    expect(studioStore.getState().textObjects[0].text).toBe('Original dialogue');
  });

  it('removes a selection override when toggling back to the box value', async () => {
    studioStore.setState({
      textObjects: [makeObject('first', { bold: false, charStyles: [{ bold: true }] })],
      selectedTextId: 'first',
      inlineSelection: { textId: 'first', start: 0, end: 1 },
    });
    await render();
    await click('Bold');
    const edited = studioStore.getState().textObjects[0];
    expect(edited.bold).toBe(false);
    expect(edited.charStyles).toBeUndefined();
  });

  it('clears matching char overrides on box-wide color, stroke color, and stroke width edits', async () => {
    studioStore.setState({
      textObjects: [makeObject('first', {
        charStyles: [{ bold: true, color: '#ff0000', strokeColor: '#00ff00', strokeWidth: 3 }],
      })],
      selectedTextId: 'first',
    });
    await render();
    const colorInputs = container.querySelectorAll<HTMLInputElement>('input[type="color"]');
    await change(colorInputs[0], '#0000ff');
    expect(studioStore.getState().textObjects[0].charStyles?.[0]).toEqual({ bold: true, strokeColor: '#00ff00', strokeWidth: 3 });
    await change(colorInputs[1], '#123456');
    expect(studioStore.getState().textObjects[0].charStyles?.[0]).toEqual({ bold: true, strokeWidth: 3 });
    await change('input[type="range"][max="20"]', '5');
    expect(studioStore.getState().textObjects[0].charStyles?.[0]).toEqual({ bold: true });
  });

  it('clears the fontSize char override on a box-wide size edit', async () => {
    studioStore.setState({
      textObjects: [makeObject('first', { charStyles: [{ fontSize: 12, bold: true }] })],
      selectedTextId: 'first',
    });
    await render();
    await change('input[type="range"]', '26');
    expect(studioStore.getState().textObjects[0].charStyles?.[0]).toEqual({ bold: true });
  });

  it('clears the fontFamily char override on a box-wide font edit', async () => {
    studioStore.setState({
      textObjects: [makeObject('first', { charStyles: [{ fontFamily: 'Arial', bold: true }] })],
      selectedTextId: 'first',
    });
    await render();
    const trigger = container.querySelector('button[aria-label="Font Family"]') as HTMLButtonElement;
    await act(async () => { trigger.click(); });
    const wildWordsRow = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.trim().startsWith('Wild Words'));
    await act(async () => { wildWordsRow?.click(); });
    expect(studioStore.getState().textObjects[0].charStyles?.[0]).toEqual({ bold: true });
  });

  it('applies a reversed inline selection across the normalized range', async () => {
    studioStore.setState({ inlineSelection: { textId: 'first', start: 5, end: 2 } });
    await render();
    await click('Bold');
    const charStyles = studioStore.getState().textObjects[0].charStyles!;
    expect(charStyles.slice(2, 5)).toEqual([{ bold: true }, { bold: true }, { bold: true }]);
    expect(charStyles[0]).toBeNull();
    expect(charStyles[1]).toBeNull();
    expect(charStyles[5]).toBeNull();
  });

  it('treats an empty inline selection as a box-wide edit', async () => {
    studioStore.setState({ inlineSelection: { textId: 'first', start: 3, end: 3 } });
    await render();
    await click('Bold');
    const edited = studioStore.getState().textObjects[0];
    expect(edited.bold).toBe(true);
    expect(edited.charStyles).toBeUndefined();
  });

  it('pads charStyles to the text length when applying a selection override', async () => {
    studioStore.setState({
      textObjects: [makeObject('first', { charStyles: [{ bold: true }] })],
      selectedTextId: 'first',
      inlineSelection: { textId: 'first', start: 0, end: 3 },
    });
    await render();
    await click('Italic');
    const charStyles = studioStore.getState().textObjects[0].charStyles!;
    expect(charStyles).toHaveLength('Original dialogue'.length);
    expect(charStyles[0]).toEqual({ bold: true, italic: true });
    expect(charStyles[1]).toEqual({ italic: true });
    expect(charStyles[2]).toEqual({ italic: true });
    expect(charStyles[3]).toBeNull();
    expect(charStyles.at(-1)).toBeNull();
  });

  it('falls back to Balanced Fit for a contourless box edited under global Bubble Contour', async () => {
    studioStore.setState({
      globalEditMode: true,
      textObjects: [makeObject('caption', { contourPoints: undefined, typesetMode: 'simple' })],
      selectedTextId: 'caption',
    });
    await render();
    await click('Bubble Contour');
    await click('Bold');
    expect(measureDefaultLayout).toHaveBeenCalledTimes(1);
    expect(studioStore.getState().textObjects[0].lines).toEqual(['balloon: Original dialogue']);
  });

  it('adopts fitted font size as well as lines when pasting into Auto Balloon', async () => {
    studioStore.setState({ clipboardStyle: { fontSize: 27, italic: true, typesetMode: 'simple' } });
    await render();
    await click('Paste Style');
    const pasted = studioStore.getState().textObjects[0];
    expect(pasted.typesetMode).toBeUndefined();
    expect(pasted.fontSize).toBe(31);
    expect(pasted.lines).toEqual(['balloon: Original dialogue']);
    expect(measureDefaultLayout).toHaveBeenCalledTimes(1);
  });

  it('keeps global mode meaningful before any boxes exist', async () => {
    studioStore.setState({ textObjects: [], selectedTextId: null, globalEditMode: true });
    await render();
    await click('Caption Box');
    expect(studioStore.getState().globalTypesetMode).toBe('simple');
    expect(studioStore.getState().textObjects).toEqual([]);
    await click('Add Text Box');
    expect(studioStore.getState().textObjects[0].lines).toEqual(['balloon: New Dialogue']);
    expect(studioStore.getState().textObjects[0].typesetMode).toBeUndefined();
  });

  it('preserves layout when font size input reports its unchanged value', async () => {
    const lines = studioStore.getState().textObjects[0].lines;
    await render();
    await change('input[type="range"]', '18');
    expect(studioStore.getState().textObjects[0].lines).toBe(lines);
    expect(measureDefaultLayout).not.toHaveBeenCalled();
  });

  it('commits a whole slider drag as one undo entry instead of one per frame', async () => {
    await render();
    await dragSlider('input[type="range"]', '26');
    await dragSlider('input[type="range"]', '30');
    // The mocked fitter returns a fixed 31px for every probe.
    expect(studioStore.getState().textObjects[0].fontSize).toBe(31);
    const undoActions = studioUndoStack['undoEntries'] as unknown[];
    // Second drag produced an identical scene (mock size), so only the first gesture commits.
    expect(undoActions).toHaveLength(1);
    await act(async () => {
      studioUndoStack.undo({ applyTextObjects: (objects) => studioStore.setState({ textObjects: objects }) });
    });
    expect(studioStore.getState().textObjects[0].fontSize).toBe(18);
  });

  it('commits keyboard slider steps on key release and skips empty gestures', async () => {
    await render();
    const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
    await act(async () => { slider.focus(); });
    await change('input[type="range"]', '24');
    await act(async () => {
      slider.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }));
    });
    expect(studioStore.getState().textObjects[0].fontSize).toBe(31);
    expect((studioUndoStack['undoEntries'] as unknown[]).length).toBe(1);
    // Releasing a key without any change since the last commit records nothing.
    const entriesBefore = (studioUndoStack['undoEntries'] as unknown[]).length;
    await act(async () => {
      slider.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }));
    });
    expect((studioUndoStack['undoEntries'] as unknown[]).length).toBe(entriesBefore);
  });

  it('disables Line Space for contour objects with an explanation', async () => {
    studioStore.setState({
      textObjects: [makeObject('first', { typesetMode: 'contour' })], selectedTextId: 'first',
    });
    await render();
    const lineSpaceSlider = container.querySelector('input[type="range"][step="0.1"]') as HTMLInputElement;
    expect(lineSpaceSlider.disabled).toBe(true);
    expect(lineSpaceSlider.title).toContain('Contour');
    expect(container.textContent).toContain('Line spacing is fixed while Contour typesetting');
  });

  it('keeps Line Space enabled for vertical CJK contour columns that consume spacing', async () => {
    studioStore.setState({
      textObjects: [makeObject('first', { typesetMode: 'contour', isVertical: true, text: '注释对话' })],
      selectedTextId: 'first',
    });
    await render();
    const lineSpaceSlider = container.querySelector('input[type="range"][step="0.1"]') as HTMLInputElement;
    expect(lineSpaceSlider.disabled).toBe(false);
  });

  it('initializes manual dialogue with Balanced Fit despite Caption Box editing default', async () => {
    studioStore.setState({ globalTypesetMode: 'simple' });
    await render();
    await click('Add Text Box');
    const created = studioStore.getState().textObjects.at(-1)!;
    expect(created.lines).toEqual(['balloon: New Dialogue']);
    expect(created.fontSize).toBe(31);
    expect(created.typesetMode).toBeUndefined();
    expect(studioStore.getState().selectedTextId).toBe(created.id);
  });
});

describe('typeset engine availability by bubble contour', () => {
  /** @param label - Button label. @returns The switcher button, if rendered. */
  function engineButton(label: string): HTMLButtonElement {
    const button = Array.from(container.querySelectorAll('button')).find(
      (element) => element.textContent?.trim() === label
    );
    if (!button) throw new Error(`Missing engine button: ${label}`);
    return button as HTMLButtonElement;
  }

  it('disables Bubble Contour for text that has no detected contour', async () => {
    studioStore.setState({
      textObjects: [makeObject('caption', { contourPoints: undefined, typesetMode: 'simple' })],
      selectedTextId: 'caption',
    });
    await render();
    const contourButton = engineButton('Bubble Contour');
    expect(contourButton.disabled).toBe(true);
    expect(contourButton.title).toContain('needs a detected bubble outline');
    // The two contour-free engines stay available.
    expect(engineButton('Balanced Fit').disabled).toBe(false);
    expect(engineButton('Caption Box').disabled).toBe(false);
  });

  it('refuses to switch a contourless box to Bubble Contour', async () => {
    studioStore.setState({
      textObjects: [makeObject('caption', { contourPoints: undefined, typesetMode: 'simple' })],
      selectedTextId: 'caption',
    });
    await render();
    await click('Bubble Contour');
    expect(studioStore.getState().textObjects[0].typesetMode).toBe('simple');
  });

  it('keeps Bubble Contour available after a bubble switches to another engine', async () => {
    await render();
    await click('Caption Box');
    expect(studioStore.getState().textObjects[0].typesetMode).toBe('simple');
    // The detected contour polygon survives the switch, so contour stays reachable again.
    expect(engineButton('Bubble Contour').disabled).toBe(false);
    await click('Bubble Contour');
    expect(studioStore.getState().textObjects[0].typesetMode).toBe('contour');
    expect(studioStore.getState().textObjects[0].contourPoints).toHaveLength(4);
  });

  it('treats a restored detection baseline as bubble evidence', async () => {
    studioStore.setState({
      textObjects: [makeObject('restored', {
        contourPoints: undefined,
        originalContourPoints: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 70 }],
      })],
      selectedTextId: 'restored',
    });
    await render();
    expect(engineButton('Bubble Contour').disabled).toBe(false);
  });
});

/** Returns the live undo entries recorded by the shared Studio undo stack. */
function undoEntries(): Array<Record<string, any>> {
  return studioUndoStack['undoEntries'] as Array<Record<string, any>>;
}

describe('TypographySettings continuous input undo coalescing', () => {
  it('groups original OCR transcription typing into one undo entry committed on blur', async () => {
    await render();
    await click('Edit original OCR transcription');
    const textarea = container.querySelector(
      'textarea[placeholder^="Edit original raw text"]'
    ) as HTMLTextAreaElement;
    await change(textarea, 'Original OCR A');
    await change(textarea, 'Original OCR AB');
    await change(textarea, 'Original OCR ABC');
    expect(studioStore.getState().textObjects[0].originalText).toBe('Original OCR ABC');
    expect(undoEntries()).toHaveLength(0);
    await act(async () => {
      textarea.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(undoEntries()).toHaveLength(1);
    expect(undoEntries()[0].description).toBe('Update Original OCR Text');
    await act(async () => {
      studioUndoStack.undo({ applyTextObjects: (objects) => studioStore.setState({ textObjects: objects }) });
    });
    expect(studioStore.getState().textObjects[0].originalText).toBe('Original OCR');
  });

  it('groups color hex typing into one undo entry committed on blur', async () => {
    await render();
    const hex = container.querySelector('input[type="text"]') as HTMLInputElement;
    await change(hex, '#ff0000');
    await change(hex, '#00ff00');
    expect(studioStore.getState().textObjects[0].color).toBe('#00ff00');
    expect(undoEntries()).toHaveLength(0);
    await act(async () => {
      hex.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(undoEntries()).toHaveLength(1);
    expect(undoEntries()[0].description).toBe('Update Typography');
    await act(async () => {
      studioUndoStack.undo({ applyTextObjects: (objects) => studioStore.setState({ textObjects: objects }) });
    });
    expect(studioStore.getState().textObjects[0].color).toBe('#000000');
  });

  it.each([
    ['stroke width', 'input[type="range"][max="20"]', '5'],
    ['shadow offset', 'input[type="range"][max="25"]', '6'],
    ['shadow angle', 'input[type="range"][max="360"]', '90'],
    ['background padding', 'input[type="range"][max="30"]', '8'],
    ['background radius', 'input[type="range"][max="50"]', '12'],
  ])('commits a %s slider drag as one undo entry', async (_label, selector, value) => {
    const original = makeObject('first', { backgroundFill: '#ffffff' });
    studioStore.setState({ textObjects: [original], selectedTextId: 'first' });
    await render();
    const slider = container.querySelector(selector) as HTMLInputElement;
    await act(async () => {
      slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    await change(slider, '1');
    await change(slider, value);
    await act(async () => {
      slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
    expect(undoEntries()).toHaveLength(1);
    expect(undoEntries()[0].description).toBe('Update Typography');
    expect(undoEntries()[0].textObjects?.before[0]).toEqual(original);
  });

  it('rescales warp quad points when resetting the bubble frame', async () => {
    const warped = makeObject('first', {
      width: 200,
      height: 100,
      detectedWidth: 100,
      detectedHeight: 50,
      originalContourPoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
      contourPoints: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }],
      warpPreset: 'arch',
      warpBend: 0.5,
      quadPoints: [{ x: 0, y: 20 }, { x: 200, y: 20 }, { x: 200, y: 100 }, { x: 0, y: 100 }],
    });
    studioStore.setState({ textObjects: [warped], selectedTextId: 'first' });
    await render();
    await click('Reset to Bubble Frame');
    const reset = studioStore.getState().textObjects[0];
    expect(reset.width).toBe(100);
    expect(reset.height).toBe(50);
    expect(reset.quadPoints).toEqual([
      { x: 0, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 50 }, { x: 0, y: 50 },
    ]);
  });
});
