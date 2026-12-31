import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ExportTranscriptModal } from './ExportTranscriptModal';
import { studioStore } from '../state/studioStore';
import type { TextObject } from '../types';

let container: HTMLDivElement;
let root: Root;

const bubble: TextObject = {
  id: 't-1',
  x: 0,
  y: 0,
  width: 100,
  height: 40,
  text: 'Hello',
  originalText: 'こんにちは',
  fontSize: 16,
  fontFamily: 'sans-serif',
  color: '#000000',
};

/** Clicks the format button whose visible label matches. */
function clickFormat(label: string): void {
  const button = Array.from(container.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === label
  );
  if (!button) throw new Error(`Missing format button ${label}`);
  act(() => button.click());
}

/** Reads the generated transcript from the read-only preview textarea. */
function transcriptValue(): string {
  return container.querySelector<HTMLTextAreaElement>('textarea')!.value;
}

/** Toggles the "Include bubble numbers" checkbox. */
function setIncludeNumbers(checked: boolean): void {
  const checkbox = Array.from(container.querySelectorAll('label'))
    .find((label) => label.textContent?.includes('Include bubble numbers'))
    ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!checkbox) throw new Error('Missing include bubble numbers checkbox');
  if (checkbox.checked !== checked) act(() => checkbox.click());
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  studioStore.setState({ textObjects: [bubble] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  studioStore.setState({ textObjects: [] });
});

describe('ExportTranscriptModal format labels', () => {
  it('labels the combined format without repeating itself', () => {
    act(() => root.render(<ExportTranscriptModal onClose={() => {}} />));
    const labels = Array.from(container.querySelectorAll('button'))
      .map((button) => button.textContent?.trim())
      .filter((label): label is string => Boolean(label));
    expect(labels).toEqual(
      expect.arrayContaining(['Combined', 'Translated Only', 'Original Only', 'Separate Sections'])
    );
    expect(container.textContent).not.toContain('Combined (Both)');
  });
});

describe('ExportTranscriptModal bubble numbers', () => {
  it.each([
    ['Combined', '[Bubble 1]', 'Hello'],
    ['Translated Only', '[#1] Hello', 'Hello'],
    ['Original Only', '[#1] こんにちは', 'こんにちは'],
    ['Separate Sections', '[#1] Hello', 'Hello'],
  ])('honors Include bubble numbers for %s', (formatLabel, numberedMarker, visibleText) => {
    act(() => root.render(<ExportTranscriptModal onClose={() => {}} />));
    clickFormat(formatLabel);

    expect(transcriptValue()).toContain(numberedMarker);

    setIncludeNumbers(false);
    const unnumbered = transcriptValue();
    expect(unnumbered).toContain(visibleText);
    expect(unnumbered).not.toContain('[#1]');
    expect(unnumbered).not.toContain('[Bubble 1]');

    setIncludeNumbers(true);
    expect(transcriptValue()).toContain(numberedMarker);
  });
});
