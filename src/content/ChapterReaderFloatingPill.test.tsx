// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import ChapterReaderFloatingPill from './ChapterReaderFloatingPill';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('ChapterReaderFloatingPill UI', () => {
  let roots: Array<ReturnType<typeof createRoot>> = [];

  beforeEach(() => {
    document.body.innerHTML = '';
    roots.forEach((root) => {
      try {
        root.unmount();
      } catch {}
    });
    roots = [];
  });

  it('renders nothing when pageCount is less than 2', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => {
      root.render(
        <ChapterReaderFloatingPill
          pageCount={1}
          opacity={100}
          onOpen={vi.fn()}
          onDismiss={vi.fn()}
        />
      );
    });

    expect(container.innerHTML).toBe('');
  });

  it('renders floating pill when pageCount >= 2 and triggers onOpen and onDismiss', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const onOpen = vi.fn();
    const onDismiss = vi.fn();

    await act(async () => {
      root.render(
        <ChapterReaderFloatingPill
          pageCount={5}
          opacity={100}
          onOpen={onOpen}
          onDismiss={onDismiss}
        />
      );
    });

    expect(container.textContent).toContain('Open Reader');
    expect(container.textContent).toContain('5');

    const openBtn = container.querySelector('button[title="Open Distraction-Free Chapter Reader"]') as HTMLButtonElement;
    expect(openBtn).toBeDefined();

    await act(async () => {
      openBtn.click();
    });
    expect(onOpen).toHaveBeenCalled();

    const dismissBtn = container.querySelector('button[title="Dismiss for this page"]') as HTMLButtonElement;
    expect(dismissBtn).toBeDefined();

    await act(async () => {
      dismissBtn.click();
    });
    expect(onDismiss).toHaveBeenCalled();
  });

  it('applies the configured opacity to the pill wrapper', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => {
      root.render(
        <ChapterReaderFloatingPill
          pageCount={5}
          opacity={50}
          onOpen={vi.fn()}
          onDismiss={vi.fn()}
        />
      );
    });

    const pill = container.querySelector<HTMLElement>('.kites-reader-pill');
    expect(pill?.style.opacity).toBe('0.5');
    expect(pill?.style.pointerEvents).toBe('auto');
  });

  it('multiplies the configured opacity by the scroll dim factor while scrolling', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => {
      root.render(
        <ChapterReaderFloatingPill
          pageCount={5}
          opacity={50}
          onOpen={vi.fn()}
          onDismiss={vi.fn()}
        />
      );
    });

    await act(async () => {
      window.dispatchEvent(new Event('scroll'));
    });

    const pill = container.querySelector<HTMLElement>('.kites-reader-pill');
    expect(pill?.classList.contains('kites-scrolling')).toBe(true);
    expect(pill?.style.opacity).toBe('0.175');
  });

  it('renders a non-interactive pill at 0% opacity', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => {
      root.render(
        <ChapterReaderFloatingPill
          pageCount={5}
          opacity={0}
          onOpen={vi.fn()}
          onDismiss={vi.fn()}
        />
      );
    });

    const pill = container.querySelector<HTMLElement>('.kites-reader-pill');
    expect(pill?.style.opacity).toBe('0');
    expect(pill?.style.pointerEvents).toBe('none');
    expect(pill?.getAttribute('aria-hidden')).toBe('true');

    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      expect(button.tabIndex).toBe(-1);
    }
  });
});
