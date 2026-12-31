import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaintSettings } from './PaintSettings';
import { studioStore } from '../state/studioStore';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

/** Selects the given file on the pattern upload input. */
async function uploadPattern(input: HTMLInputElement, file: File): Promise<void> {
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  studioStore.setState({
    paintSettings: {
      mode: 'pattern', color: '#ffffff', patternUrl: null, patternScale: 1, blurRadius: 6,
      transparencyAlpha: 1, shape: 'circle', size: 30, feather: 0,
    },
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe('PaintSettings pattern upload', () => {
  it('revokes the previous pattern object URL when a new pattern replaces it', async () => {
    const createSpy = vi.spyOn(URL, 'createObjectURL')
      .mockReturnValueOnce('blob:pattern-first')
      .mockReturnValueOnce('blob:pattern-second');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    act(() => { root.render(<PaintSettings />); });

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await uploadPattern(input, new File(['first'], 'first.png', { type: 'image/png' }));
    expect(studioStore.getState().paintSettings.patternUrl).toBe('blob:pattern-first');
    expect(revokeSpy).not.toHaveBeenCalled();

    await uploadPattern(input, new File(['second'], 'second.png', { type: 'image/png' }));
    expect(studioStore.getState().paintSettings.patternUrl).toBe('blob:pattern-second');
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(revokeSpy).toHaveBeenCalledWith('blob:pattern-first');
  });
});
