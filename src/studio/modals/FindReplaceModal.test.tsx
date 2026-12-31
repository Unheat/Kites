import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FindReplaceModal } from './FindReplaceModal';
import { studioStore } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import type { TextObject } from '../types';

const layout = vi.hoisted(() => ({ apply: vi.fn() }));
vi.mock('../canvas/studioTypeset', () => ({ applyTextObjectUpdates: layout.apply }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  studioUndoStack.clear();
  layout.apply.mockReset();
  layout.apply.mockImplementation((object: TextObject, updates: Partial<TextObject>) =>
    updates.text === object.text ? object : { ...object, ...updates, lines: ['new measured layout'] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  studioStore.setState({ textObjects: [] });
});

/** Changes a controlled input through its native setter and input event. */
function fillInput(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Find and replace layout routing', () => {
  it('routes replacement through shared layout updates while preserving unchanged objects', () => {
    const base: TextObject = {
      id: 'first', x: 0, y: 0, width: 140, height: 80, text: 'hello friend',
      lines: ['hello', 'friend'], fontSize: 18, fontFamily: 'sans-serif', color: '#000', typesetMode: 'simple',
    };
    const unaffected = { ...base, id: 'second', text: 'untouched', lines: ['untouched'] };
    studioStore.setState({ textObjects: [base, unaffected], globalTypesetMode: 'simple' });
    act(() => root.render(<FindReplaceModal onClose={() => {}} />));
    const find = container.querySelector<HTMLInputElement>('input[placeholder="Search dialogue..."]')!;
    const replace = container.querySelector<HTMLInputElement>('input[placeholder="Replacement text..."]')!;
    act(() => fillInput(find, 'hello'));
    act(() => fillInput(replace, 'welcome'));
    const button = Array.from(container.querySelectorAll('button')).find(element => element.textContent?.includes('Replace All'))!;
    act(() => button.click());
    expect(layout.apply).toHaveBeenCalledWith(base, { text: 'welcome friend' }, 'simple');
    expect(studioStore.getState().textObjects[0].lines).toEqual(['new measured layout']);
    expect(studioStore.getState().textObjects[1]).toBe(unaffected);
  });

  const baseBox: TextObject = {
    id: 'box', x: 0, y: 0, width: 140, height: 80, text: 'hello friend',
    lines: ['hello', 'friend'], fontSize: 18, fontFamily: 'sans-serif', color: '#000', typesetMode: 'simple',
  };

  const renderModal = (onClose: () => void = () => {}) => {
    act(() => root.render(<FindReplaceModal onClose={onClose} />));
    return {
      find: container.querySelector<HTMLInputElement>('input[placeholder="Search dialogue..."]')!,
      replace: container.querySelector<HTMLInputElement>('input[placeholder="Replacement text..."]')!,
      replaceAll: () => Array.from(container.querySelectorAll('button')).find((element) => element.textContent?.includes('Replace All'))!,
      checkboxes: () => container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    };
  };

  it('respects matchCase when counting and replacing matches', () => {
    studioStore.setState({
      textObjects: [{ ...baseBox, id: 'a', text: 'Hello' }, { ...baseBox, id: 'b', text: 'hello' }],
      globalTypesetMode: 'simple',
    });
    const { find, replace, replaceAll, checkboxes } = renderModal();
    act(() => fillInput(find, 'hello'));
    expect(container.textContent).toContain('2 matches');

    act(() => checkboxes()[0].click());
    expect(container.textContent).toContain('1 match');

    act(() => fillInput(replace, 'hi'));
    act(() => replaceAll().click());
    expect(studioStore.getState().textObjects.map((t) => t.text)).toEqual(['Hello', 'hi']);
    expect(container.textContent).toContain('Replaced 1 occurrence.');
  });

  it('replaces only whole-word matches when wholeWord is enabled', () => {
    studioStore.setState({ textObjects: [{ ...baseBox, text: 'cat scattering cat' }], globalTypesetMode: 'simple' });
    const { find, replace, replaceAll, checkboxes } = renderModal();
    act(() => fillInput(find, 'cat'));
    act(() => checkboxes()[1].click());
    act(() => fillInput(replace, 'dog'));
    act(() => replaceAll().click());
    expect(studioStore.getState().textObjects[0].text).toBe('dog scattering dog');
  });

  it.each([
    ['a.b', 'a.b axb', 'X axb'],
    ['C++', 'C++ C', 'X C'],
    ['(x)', 'see (x) here', 'see X here'],
  ])('escapes regex-special search term %s', (term, text, expected) => {
    studioStore.setState({ textObjects: [{ ...baseBox, text }], globalTypesetMode: 'simple' });
    const { find, replace, replaceAll } = renderModal();
    act(() => fillInput(find, term));
    act(() => fillInput(replace, 'X'));
    act(() => replaceAll().click());
    expect(studioStore.getState().textObjects[0].text).toBe(expected);
  });

  it('disables Replace All for empty or unmatched searches and leaves text unchanged', () => {
    const box = { ...baseBox, text: 'hello' };
    studioStore.setState({ textObjects: [box], globalTypesetMode: 'simple' });
    const { find, replaceAll } = renderModal();
    expect(replaceAll().disabled).toBe(true);

    act(() => fillInput(find, 'missing'));
    expect(replaceAll().disabled).toBe(true);
    act(() => replaceAll().click());
    expect(studioStore.getState().textObjects[0]).toBe(box);
    expect(studioUndoStack.canUndo()).toBe(false);
  });

  it('counts occurrences rather than bubbles when one bubble repeats the term', () => {
    studioStore.setState({ textObjects: [{ ...baseBox, text: 'cat and cat' }], globalTypesetMode: 'simple' });
    const { find, replace, replaceAll } = renderModal();
    act(() => fillInput(find, 'cat'));
    expect(container.textContent).toContain('2 matches');
    expect(replaceAll().textContent).toContain('Replace All (2)');

    act(() => fillInput(replace, 'dog'));
    act(() => replaceAll().click());
    expect(studioStore.getState().textObjects[0].text).toBe('dog and dog');
    expect(container.textContent).toContain('Replaced 2 occurrences.');
  });

  it('shows the plural replaced count banner, pushes an undo entry, and clears the banner on edit', () => {
    studioStore.setState({
      textObjects: [{ ...baseBox, id: 'a', text: 'hello' }, { ...baseBox, id: 'b', text: 'hello' }],
      globalTypesetMode: 'simple',
    });
    const { find, replace, replaceAll } = renderModal();
    act(() => fillInput(find, 'hello'));
    act(() => fillInput(replace, 'welcome'));
    act(() => replaceAll().click());
    expect(container.textContent).toContain('Replaced 2 occurrences.');
    expect(studioUndoStack.canUndo()).toBe(true);

    act(() => {
      studioUndoStack.undo({ applyTextObjects: (objs) => studioStore.setState({ textObjects: objs }) });
    });
    expect(studioStore.getState().textObjects.map((t) => t.text)).toEqual(['hello', 'hello']);

    act(() => fillInput(find, 'hello!'));
    expect(container.textContent).not.toContain('Replaced 2 occurrences.');
  });

  it('calls onClose from the header close button and Cancel', () => {
    const onClose = vi.fn();
    renderModal(onClose);
    const buttons = container.querySelectorAll('button');
    act(() => buttons[0].click());
    expect(onClose).toHaveBeenCalledTimes(1);
    const cancel = Array.from(buttons).find((button) => button.textContent === 'Cancel')!;
    act(() => cancel.click());
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
