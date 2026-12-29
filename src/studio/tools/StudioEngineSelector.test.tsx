import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StudioEngineSelector } from './StudioEngineSelector';
import { studioStore } from '../state/studioStore';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  studioStore.setState({
    syncWithGlobal: false,
    selectedOcrEngineId: 'v6-small',
    downloadedModelIds: ['v6-small', 'v5-mobile', 'v3-mobile'],
    modelDownloads: {},
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('StudioEngineSelector OCR ordering', () => {
  it('lists OCR tiers newest-first in catalog order even when older tiers are downloaded', () => {
    act(() => {
      root.render(<StudioEngineSelector category="ocr" />);
    });

    const trigger = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('PaddleOCR v6 Small')
    )!;
    expect(trigger).toBeDefined();
    act(() => {
      trigger.click();
    });

    const dropdown = container.querySelector('.absolute.top-full');
    expect(dropdown).not.toBeNull();
    const optionNames = Array.from(dropdown!.querySelectorAll('span[title]')).map((span) =>
      span.getAttribute('title')
    );

    expect(optionNames).toEqual([
      'PaddleOCR v6 Small',
      'PaddleOCR v6 Medium',
      'PaddleOCR v6 Tiny',
      'PaddleOCR v5 Mobile',
      'PaddleOCR v5 Server',
      'PaddleOCR v5 English Mobile',
      'PaddleOCR v4 Mobile',
      'PaddleOCR v4 Server',
      'PaddleOCR v3 Mobile',
      'PaddleOCR v3 Japanese Mobile',
    ]);
    // Downloaded state stays visible without reordering.
    expect(dropdown!.textContent).toContain('Ready');
    expect(dropdown!.textContent).toContain('~139 MB');
  });
});
