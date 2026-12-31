import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageLayerSettings } from './ImageLayerSettings';
import { studioStore } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import { createDefaultLayerTree } from '../layers/tree';
import type { ImageLayer } from '../types';

let container: HTMLDivElement;
let root: Root;

/**
 * Builds a File carrying a folder-relative path, matching `<input webkitdirectory>` output.
 * @param relativePath Path including the selected root folder.
 * @param type MIME type; defaults to PNG.
 * @returns File whose `webkitRelativePath` is set.
 */
function folderFile(relativePath: string, type = 'image/png'): File {
  const name = relativePath.split('/').pop() ?? relativePath;
  const file = new File([`pixels:${relativePath}`], name, { type });
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
  return file;
}

/**
 * Dispatches a file-input change event with the supplied files.
 * @param input File input element.
 * @param files Files exposed through the input's `files` property.
 * @returns Resolves after React processes the change handler.
 */
async function selectFiles(input: HTMLInputElement, files: File[]): Promise<void> {
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/**
 * Renders the settings panel with upload callbacks.
 * @param overrides Optional props overriding the defaults.
 * @returns The upload page and upload error spies.
 */
function renderSettings(overrides: {
  onUploadPage?: (files: File[]) => Promise<void>;
  onUploadError?: (message: string) => void;
  isUploadingPage?: boolean;
} = {}) {
  const onUploadPage = overrides.onUploadPage ?? vi.fn(async () => {});
  const onUploadError = overrides.onUploadError ?? vi.fn();
  act(() => {
    root.render(
      <ImageLayerSettings
        onUploadPage={onUploadPage}
        onUploadError={onUploadError}
        isUploadingPage={overrides.isUploadingPage ?? false}
      />
    );
  });
  return { onUploadPage, onUploadError };
}

beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  studioStore.setState({
    imageLayers: [],
    selectedImageLayerId: null,
    activeJobId: null,
    layerTree: createDefaultLayerTree(),
  });
  studioUndoStack.clear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

interface DeferredImageInstance {
  onload: (() => void) | null;
  onerror: ((error: unknown) => void) | null;
  naturalWidth: number;
  naturalHeight: number;
  src: string;
}

function stubDeferredImages(): DeferredImageInstance[] {
  const instances: DeferredImageInstance[] = [];
  class DeferredImage implements DeferredImageInstance {
    onload: (() => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    naturalWidth = 40;
    naturalHeight = 30;
    width = 40;
    height = 30;
    src = '';
    constructor() {
      instances.push(this);
    }
  }
  vi.stubGlobal('Image', DeferredImage);
  return instances;
}

function stubUploadUrls() {
  let counter = 0;
  const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:upload-${++counter}`);
  const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  return { createSpy, revokeSpy };
}

describe('ImageLayerSettings page upload', () => {
  it('keeps the multi-file page input and adds a folder input', () => {
    renderSettings();

    const pageInput = container.querySelector(
      'input[aria-label="Upload and translate pages"]'
    ) as HTMLInputElement | null;
    const folderInput = container.querySelector(
      'input[aria-label="Upload and translate folder"]'
    ) as HTMLInputElement | null;

    expect(pageInput).not.toBeNull();
    expect(pageInput?.multiple).toBe(true);
    expect(pageInput?.hasAttribute('webkitdirectory')).toBe(false);
    expect(folderInput).not.toBeNull();
    expect(folderInput?.hasAttribute('webkitdirectory')).toBe(true);
  });

  it('filters and naturally sorts folder files before calling onUploadPage', async () => {
    const { onUploadPage, onUploadError } = renderSettings();
    const folderInput = container.querySelector(
      'input[aria-label="Upload and translate folder"]'
    ) as HTMLInputElement;

    await selectFiles(folderInput, [
      folderFile('Chapter 2/page10.png'),
      folderFile('Chapter 2/notes.txt', 'text/plain'),
      folderFile('Chapter 2/page2.png'),
      folderFile('Chapter 2/page1.png'),
    ]);

    expect(onUploadError).not.toHaveBeenCalled();
    expect(onUploadPage).toHaveBeenCalledOnce();
    const uploaded = (onUploadPage as ReturnType<typeof vi.fn>).mock.calls[0][0] as File[];
    expect(uploaded.map((file) => file.webkitRelativePath)).toEqual([
      'Chapter 2/page1.png',
      'Chapter 2/page2.png',
      'Chapter 2/page10.png',
    ]);
  });

  it('reports an error when a folder contains no supported images', async () => {
    const { onUploadPage, onUploadError } = renderSettings();
    const folderInput = container.querySelector(
      'input[aria-label="Upload and translate folder"]'
    ) as HTMLInputElement;

    await selectFiles(folderInput, [
      folderFile('Chapter 1/readme.txt', 'text/plain'),
      folderFile('Chapter 1/cover.svg', 'image/svg+xml'),
    ]);

    expect(onUploadPage).not.toHaveBeenCalled();
    expect(onUploadError).toHaveBeenCalledWith('No supported images found in the selected folder.');
  });

  it('keeps multi-file selection order unchanged', async () => {
    const { onUploadPage } = renderSettings();
    const pageInput = container.querySelector(
      'input[aria-label="Upload and translate pages"]'
    ) as HTMLInputElement;

    await selectFiles(pageInput, [
      new File(['p'], 'page10.png', { type: 'image/png' }),
      new File(['p'], 'page2.png', { type: 'image/png' }),
    ]);

    expect(onUploadPage).toHaveBeenCalledOnce();
    const uploaded = (onUploadPage as ReturnType<typeof vi.fn>).mock.calls[0][0] as File[];
    expect(uploaded.map((file) => file.name)).toEqual(['page10.png', 'page2.png']);
  });

  it('disables both page inputs while an upload is in flight', () => {
    renderSettings({ isUploadingPage: true });

    const pageInput = container.querySelector(
      'input[aria-label="Upload and translate pages"]'
    ) as HTMLInputElement;
    const folderInput = container.querySelector(
      'input[aria-label="Upload and translate folder"]'
    ) as HTMLInputElement;

    expect(pageInput.disabled).toBe(true);
    expect(folderInput.disabled).toBe(true);
  });

  it('disables sticker controls while the selected layer is locked', () => {
    studioStore.setState({
      imageLayers: [
        {
          id: 'sticker-1',
          src: 'blob:sticker-1',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          rotation: 0,
          opacity: 1,
          flipH: false,
          flipV: false,
          isLocked: true,
        },
      ],
      selectedImageLayerId: 'sticker-1',
    });
    renderSettings();

    const deleteButton = container.querySelector(
      'button[title="Unlock the layer to delete it"]'
    ) as HTMLButtonElement | null;
    const opacityInput = container.querySelector('input[type="range"]') as HTMLInputElement | null;
    const flipButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Flip Horizontal')
    ) as HTMLButtonElement | undefined;

    expect(deleteButton?.disabled).toBe(true);
    expect(opacityInput?.disabled).toBe(true);
    expect(flipButton?.disabled).toBe(true);

    act(() => {
      deleteButton?.click();
      flipButton?.click();
    });
    expect(studioStore.getState().imageLayers).toHaveLength(1);
    expect(studioStore.getState().imageLayers[0].flipH).toBe(false);
  });

  it('hides the page and folder inputs when onUploadPage is undefined', () => {
    act(() => {
      root.render(<ImageLayerSettings />);
    });

    expect(container.querySelector('input[aria-label="Upload and translate pages"]')).toBeNull();
    expect(container.querySelector('input[aria-label="Upload and translate folder"]')).toBeNull();
  });

  it('shows the multi-file progress label, bar width, and current filename', () => {
    act(() => {
      root.render(
        <ImageLayerSettings
          onUploadPage={vi.fn(async () => {})}
          isUploadingPage={true}
          uploadProgress={{ current: 2, total: 5, currentFileName: 'page2.png' }}
        />
      );
    });

    expect(container.textContent).toContain('Queueing 2/5…');
    expect(container.textContent).toContain('page2.png');
    const bar = container.querySelector<HTMLElement>('div[style*="width"]');
    expect(bar?.style.width).toBe('40%');
  });

  it('reports an error when the folder selection is empty', async () => {
    const { onUploadPage, onUploadError } = renderSettings();
    const folderInput = container.querySelector(
      'input[aria-label="Upload and translate folder"]'
    ) as HTMLInputElement;

    await selectFiles(folderInput, []);

    expect(onUploadPage).not.toHaveBeenCalled();
    expect(onUploadError).toHaveBeenCalledWith('No supported images found in the selected folder.');
  });

  it('ignores folder selections while an upload is already in flight', async () => {
    const { onUploadPage, onUploadError } = renderSettings({ isUploadingPage: true });
    const folderInput = container.querySelector(
      'input[aria-label="Upload and translate folder"]'
    ) as HTMLInputElement;

    await selectFiles(folderInput, [folderFile('Chapter 1/page1.png')]);

    expect(onUploadPage).not.toHaveBeenCalled();
    expect(onUploadError).not.toHaveBeenCalled();
  });
});

describe('ImageLayerSettings sticker undo', () => {
  const layer: ImageLayer = {
    id: 'sticker-1', src: 'blob:sticker', x: 50, y: 50, width: 100, height: 80,
    rotation: 0, opacity: 1, flipH: false, flipV: false,
  };

  it('pushes an undo entry when updating the selected sticker', () => {
    studioStore.setState({ imageLayers: [layer], selectedImageLayerId: layer.id });
    renderSettings();

    const flipButton = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Flip Horizontal'))!;
    act(() => flipButton.click());
    expect(studioStore.getState().imageLayers[0].flipH).toBe(true);
    expect(studioUndoStack.canUndo()).toBe(true);

    act(() => {
      studioUndoStack.undo({ applyImageLayers: (layers) => studioStore.setState({ imageLayers: layers }) });
    });
    expect(studioStore.getState().imageLayers[0].flipH).toBe(false);
  });

  it('pushes an undo entry when deleting the selected sticker', () => {
    studioStore.setState({ imageLayers: [layer], selectedImageLayerId: layer.id });
    renderSettings();

    const deleteButton = container.querySelector<HTMLButtonElement>('button[title="Delete sticker"]')!;
    act(() => deleteButton.click());
    expect(studioStore.getState().imageLayers).toEqual([]);
    expect(studioStore.getState().selectedImageLayerId).toBeNull();
    expect(studioUndoStack.canUndo()).toBe(true);

    act(() => {
      studioUndoStack.undo({ applyImageLayers: (layers) => studioStore.setState({ imageLayers: layers }) });
    });
    expect(studioStore.getState().imageLayers).toEqual([layer]);
  });
});

describe('ImageLayerSettings sticker upload', () => {
  function stickerInput(): HTMLInputElement {
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error('Missing sticker input');
    return input;
  }

  it('appends stickers from live store state when two uploads resolve out of order', async () => {
    const images = stubDeferredImages();
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => ++now);
    stubUploadUrls();
    studioStore.setState({ activeJobId: 1, imageLayers: [], layerTree: createDefaultLayerTree() });
    renderSettings();

    await selectFiles(stickerInput(), [new File(['a'], 'alpha.png', { type: 'image/png' })]);
    await selectFiles(stickerInput(), [new File(['b'], 'beta.png', { type: 'image/png' })]);
    expect(images).toHaveLength(2);

    act(() => images[1].onload?.());
    act(() => images[0].onload?.());

    const layers = studioStore.getState().imageLayers;
    expect(layers.map((layer) => layer.name)).toEqual(['beta', 'alpha']);
    expect(studioStore.getState().layerTree.layers.filter((layer) => layer.kind === 'image')).toHaveLength(2);
  });

  it('aborts a sticker upload after a page switch and revokes its object URL', async () => {
    const images = stubDeferredImages();
    const { createSpy, revokeSpy } = stubUploadUrls();
    studioStore.setState({ activeJobId: 1, imageLayers: [], layerTree: createDefaultLayerTree() });
    renderSettings();

    await selectFiles(stickerInput(), [new File(['a'], 'alpha.png', { type: 'image/png' })]);
    const pageBSticker: ImageLayer = {
      id: 'b-sticker',
      name: 'Page B',
      src: 'blob:page-b',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      rotation: 0,
      opacity: 1,
      flipH: false,
      flipV: false,
    };
    studioStore.setState({
      activeJobId: 2,
      imageLayers: [pageBSticker],
      layerTree: createDefaultLayerTree({ imageLayers: [pageBSticker] }),
    });

    act(() => images[0].onload?.());

    expect(studioStore.getState().imageLayers.map((layer) => layer.id)).toEqual(['b-sticker']);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith('blob:upload-1');
  });

  it('revokes the uploaded object URL when sticker decoding fails', async () => {
    const images = stubDeferredImages();
    const { revokeSpy } = stubUploadUrls();
    studioStore.setState({ activeJobId: 1, imageLayers: [], layerTree: createDefaultLayerTree() });
    renderSettings();

    await selectFiles(stickerInput(), [new File(['a'], 'broken.png', { type: 'image/png' })]);
    act(() => images[0].onerror?.(new Error('decode failed')));

    expect(studioStore.getState().imageLayers).toEqual([]);
    expect(revokeSpy).toHaveBeenCalledWith('blob:upload-1');
  });

  it('revokes the deleted sticker object URL', () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const layer: ImageLayer = {
      id: 'sticker-1',
      src: 'blob:sticker-delete',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      rotation: 0,
      opacity: 1,
      flipH: false,
      flipV: false,
    };
    studioStore.setState({
      imageLayers: [layer],
      selectedImageLayerId: layer.id,
      layerTree: createDefaultLayerTree({ imageLayers: [layer] }),
    });
    renderSettings();

    const deleteButton = container.querySelector<HTMLButtonElement>('button[title="Delete sticker"]')!;
    act(() => deleteButton.click());

    expect(revokeSpy).toHaveBeenCalledWith('blob:sticker-delete');
  });
});
