import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ColorSettings } from './ColorSettings';
import { studioStore } from '../state/studioStore';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  studioStore.setState({
    selectedColorEngineId: 'manga-colorization-v2',
    downloadedModelIds: ['manga-colorization-v2', 'none'],
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('ColorSettings Component', () => {
  it.each([
    [false, 'Black & White Scan', 'Colorize Manga Page'],
    [true, 'Page is Colorized', 'Re-colorize Page'],
  ])('renders the status banner and action label when isPageColorized is %s', (isPageColorized, banner, label) => {
    act(() => {
      root.render(
        <ColorSettings
          onColorize={vi.fn()}
          isColorizing={false}
          isPageColorized={isPageColorized}
        />
      );
    });

    expect(container.textContent).toContain('Manga Page Colorization');
    expect(container.textContent).toContain(banner);
    expect(container.textContent).toContain(label);
    if (isPageColorized) expect(container.textContent).toContain('Ctrl+Z to undo');
  });

  it('renders loading state and disables button when isColorizing is true', () => {
    act(() => {
      root.render(
        <ColorSettings
          onColorize={vi.fn()}
          isColorizing={true}
          isPageColorized={false}
        />
      );
    });

    expect(container.textContent).toContain('Colorizing Page…');
    const button = container.querySelector('button[disabled]');
    expect(button).not.toBeNull();
  });

  it('disables colorization when the disabled tier is selected', () => {
    studioStore.setState({ selectedColorEngineId: 'none' });
    act(() => {
      root.render(
        <ColorSettings
          onColorize={vi.fn()}
          isColorizing={false}
          isPageColorized={false}
        />
      );
    });

    const colorizeBtn = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Colorize Manga Page'));
    expect(colorizeBtn?.hasAttribute('disabled')).toBe(true);
  });

  it('triggers onColorize when clicked', () => {
    const handleColorize = vi.fn();
    act(() => {
      root.render(
        <ColorSettings
          onColorize={handleColorize}
          isColorizing={false}
          isPageColorized={false}
        />
      );
    });

    // Find the main action button
    const buttons = Array.from(container.querySelectorAll('button'));
    const colorizeBtn = buttons.find((b) => b.textContent?.includes('Colorize Manga Page'));
    expect(colorizeBtn).toBeDefined();

    act(() => {
      colorizeBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(handleColorize).toHaveBeenCalledTimes(1);
  });

  it('disables colorization when the selected model is not downloaded and ignores clicks', () => {
    studioStore.setState({ selectedColorEngineId: 'manga-colorization-v2', downloadedModelIds: ['none'] });
    const handleColorize = vi.fn();
    act(() => {
      root.render(
        <ColorSettings
          onColorize={handleColorize}
          isColorizing={false}
          isPageColorized={false}
        />
      );
    });

    const colorizeBtn = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Colorize Manga Page'))!;
    expect(colorizeBtn.hasAttribute('disabled')).toBe(true);
    act(() => {
      colorizeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(handleColorize).not.toHaveBeenCalled();
  });

  it('renders an enabled button and tolerates clicks when onColorize is undefined', () => {
    act(() => {
      root.render(<ColorSettings isColorizing={false} isPageColorized={false} />);
    });

    const colorizeBtn = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Colorize Manga Page'))!;
    expect(colorizeBtn.hasAttribute('disabled')).toBe(false);
    expect(() => {
      act(() => {
        colorizeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
    }).not.toThrow();
  });
});
