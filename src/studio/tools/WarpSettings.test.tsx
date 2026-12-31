// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WarpSettings } from './WarpSettings';
import { WarpMesh } from '../canvas/WarpMesh';
import { studioStore } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import type { TextObject } from '../types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Creates a selected warped text box fixture. */
function makeWarpedObject(): TextObject {
  return {
    id: 'first', x: 10, y: 20, width: 140, height: 80, text: 'Original dialogue',
    fontFamily: 'sans-serif', fontSize: 18, color: '#000000',
    warpPreset: 'arch', warpBend: 0.5,
    quadPoints: WarpMesh.generatePresetQuad(140, 80, 'arch', 0.5),
  };
}

let container: HTMLDivElement;
let root: Root;

/** Mounts the warp settings panel with the current store data. */
async function render(): Promise<void> {
  await act(async () => { root.render(<WarpSettings />); });
}

/** Dispatches a native input change, bypassing React's value tracker to imitate user input. */
async function change(element: HTMLInputElement, value: string): Promise<void> {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
  await act(async () => {
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** Returns the live undo entries recorded by the shared Studio undo stack. */
function undoEntries(): Array<Record<string, any>> {
  return studioUndoStack['undoEntries'] as Array<Record<string, any>>;
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  studioStore.setState({ textObjects: [makeWarpedObject()], selectedTextId: 'first' });
  studioUndoStack.clear();
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

describe('WarpSettings undo coalescing', () => {
  it('commits a bend slider drag as one undo entry', async () => {
    const original = studioStore.getState().textObjects[0];
    await render();
    const slider = container.querySelector('input[type="range"]') as HTMLInputElement;
    await act(async () => {
      slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    });
    await change(slider, '0.2');
    await change(slider, '0.8');
    expect(studioStore.getState().textObjects[0].warpBend).toBe(0.8);
    expect(undoEntries()).toHaveLength(0);
    await act(async () => {
      slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
    expect(undoEntries()).toHaveLength(1);
    expect(undoEntries()[0].description).toBe('Update Warp Preset');
    await act(async () => {
      studioUndoStack.undo({ applyTextObjects: (objects) => studioStore.setState({ textObjects: objects }) });
    });
    expect(studioStore.getState().textObjects[0]).toEqual(original);
  });

  it('pushes one undo entry per preset selection', async () => {
    await render();
    const waveButton = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Wave (Sine)'
    ) as HTMLButtonElement;
    await act(async () => { waveButton.click(); });
    expect(studioStore.getState().textObjects[0].warpPreset).toBe('wave');
    expect(undoEntries()).toHaveLength(1);
  });
});
