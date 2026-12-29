import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ExportTranscriptModal } from './ExportTranscriptModal';
import { studioStore } from '../state/studioStore';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  studioStore.setState({ textObjects: [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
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
