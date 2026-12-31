import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import {
  Undo2,
  Redo2,
  ZoomIn,
  ZoomOut,
  Search,
  FileText,
  FileCode,
  Type,
  Keyboard,
  Palette,
  Save,
  ChevronDown,
  ChevronLeft,
  Eye,
  EyeOff,
  Sparkles,
  Eraser,
  Brush,
  ScanText,
  Maximize2,
  Image as ImageIcon,
  RotateCcw,
  Loader,
  Info,
  Download,
  Copy,
  Check,
  PanelLeftClose,
} from 'lucide-react';
import { db, type TranslationJob } from '../db';
import { useI18n } from '../shared/i18n';
import { ensureFontsRegistered } from '../shared/fontLibrary';
import { invalidateJobThumbnail } from './canvas/thumbnailRenderer';
import { studioStore, useStudioStore } from './state/studioStore';
import { resolveStudioOperationOverrides } from './state/studioRouteSettings';
import { studioUndoStack } from './state/undoStack';
import {
  getPersistedUndoState,
  persistedJobFields,
  registerPersistedUndoState,
  restorePersistedPageState,
  type PersistedPageState,
  type PersistedUndoState,
} from './state/aiUndoPersistence';
import { requestStudioOcr, requestStudioColorize } from './bridge/offscreenStudioBridge';
import {
  renderFullCompositeCanvas,
  downloadCanvasAsFile,
  copyCanvasToClipboard,
} from './canvas/compositeExport';
import { StudioCanvas } from './canvas/StudioCanvas';
import { prepareInitialTextObject } from './canvas/studioTypeset';
import { EraseSettings } from './tools/EraseSettings';
import { PaintSettings } from './tools/PaintSettings';
import { InpaintSettings } from './tools/InpaintSettings';
import { OcrSettings } from './tools/OcrSettings';
import { ColorSettings } from './tools/ColorSettings';
import { TypographySettings } from './tools/TypographySettings';
import { WarpSettings } from './tools/WarpSettings';
import { ImageLayerSettings } from './tools/ImageLayerSettings';
import { PageInfoSettings } from './tools/PageInfoSettings';
import { PageRail } from './projects/PageRail';
import { FindReplaceModal } from './modals/FindReplaceModal';
import { ExportTranscriptModal } from './modals/ExportTranscriptModal';
import { ShortcutsModal } from './modals/ShortcutsModal';
import { FontManagerModal } from './modals/FontManagerModal';
import { AppearanceSettingsModal } from './modals/AppearanceSettingsModal';
import { LayersPanel } from './layers/LayersPanel';
import { StudioSidePanel } from './layout/StudioSidePanel';
import { applyLayerTreeToScene, reconcileLayerTree, resolveSelectedLayerId, syncLayerTreeFromScene } from './layers/scene';
import { createDefaultLayerTree, findLayer, normalizeLayerTree } from './layers/tree';
import { decodeImageLayerBitmaps, imageLayersFromTree, revokeImageLayerObjectUrl, textObjectToTextBlock } from './layers/persistence';
import type { PageLayerTree } from './layers/types';
import type { BoundedDirtyRectPatch, ImageLayer, StudioTool, TextObject, UndoAction } from './types';

export interface StudioProps {
  jobId?: number;
  originalImage: HTMLImageElement | null;
  cleanedImage: HTMLImageElement | null;
  initialTextObjects?: TextObject[];
  /** Persisted or migrated layer tree for the active page. */
  initialLayerTree?: PageLayerTree | null;
  jobTitle?: string;
  onSave?: (savedImageBlob: Blob, textObjects: TextObject[], layerTree?: PageLayerTree) => Promise<void>;
  /** Reports a raster blob persisted outside the Save button with its owning job. */
  onTranslatedImageBlobUpdated?: (jobId: number | undefined, blob: Blob) => void;
  onBack?: () => void;
  /** Queues one or more uploaded pages through App's persisted full translation pipeline. */
  onUploadPage?: (files: File[]) => Promise<void>;
  /** Reports an upload selection error that never reached the queue. */
  onUploadError?: (message: string) => void;
  isUploadingPage?: boolean;
  uploadProgress?: { current: number; total: number; currentFileName: string } | null;
  /** Active project folder context for multi-page workflow. */
  projectId?: number;
  projectName?: string;
  onBackToProjects?: () => void;
  onSelectPage?: (jobId: number) => void;
  onOpenAddFromLibrary?: () => void;
}

// Stable fallback prevents resetting editor state on unrelated renders without initial objects.
const EMPTY_TEXT_OBJECTS: TextObject[] = [];

/**
 * Encodes a canvas as a PNG blob.
 *
 * @param canvas - Canvas whose pixels should be encoded.
 * @returns PNG blob; rejects when the browser cannot encode the canvas.
 */
function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Canvas encode failed'));
    }, 'image/png');
  });
}

/**
 * Renders the delivered translated page composite from the working raster and current
 * layer tree, so history/ZIP serve the edited page rather than a pre-edit bake.
 *
 * @param width - Page width in pixels.
 * @param height - Page height in pixels.
 * @param workingCanvas - Clean-plate working canvas with current raster edits.
 * @param originalImage - Pristine original scan used by the background layer.
 * @param imageLayers - Current runtime sticker layers.
 * @param textObjects - Current runtime text objects.
 * @param layerTree - Reconciled page layer tree.
 * @returns Composited canvas, or null when rendering is unavailable.
 */
function renderBakedPageCanvas(
  width: number,
  height: number,
  workingCanvas: HTMLCanvasElement,
  originalImage: HTMLImageElement | null,
  imageLayers: ImageLayer[],
  textObjects: TextObject[],
  layerTree: PageLayerTree
): HTMLCanvasElement | null {
  try {
    return renderFullCompositeCanvas(
      width,
      height,
      workingCanvas,
      originalImage,
      'translated',
      imageLayers,
      textObjects,
      layerTree
    );
  } catch (err) {
    console.warn('[Studio] Failed to render baked page composite:', err);
    return null;
  }
}

/**
 * Encodes a baked page composite to PNG; returns null when rendering or encoding failed.
 *
 * @param canvas - Composited page canvas, if rendering succeeded.
 * @returns PNG blob, or null.
 */
async function encodeBakedPageBlob(canvas: HTMLCanvasElement | null): Promise<Blob | null> {
  if (!canvas) return null;
  try {
    return await canvasToPngBlob(canvas);
  } catch (err) {
    console.warn('[Studio] Failed to encode baked page composite:', err);
    return null;
  }
}

const TOOLS: { id: StudioTool; labelKey: string; icon: React.ComponentType<{ className?: string }>; shortcut: string }[] = [
  { id: 'text', labelKey: 'studio.shell.tools.text', icon: Type, shortcut: 'T' },
  { id: 'erase', labelKey: 'studio.shell.tools.erase', icon: Eraser, shortcut: 'Ctrl+1' },
  { id: 'paint', labelKey: 'studio.shell.tools.paint', icon: Brush, shortcut: 'Ctrl+2' },
  { id: 'inpaint', labelKey: 'studio.shell.tools.inpaint', icon: Sparkles, shortcut: 'Ctrl+3' },
  { id: 'ocr', labelKey: 'studio.shell.tools.ocr', icon: ScanText, shortcut: 'Ctrl+4' },
  { id: 'color', labelKey: 'studio.shell.tools.color', icon: Palette, shortcut: 'Ctrl+7' },
  { id: 'warp', labelKey: 'studio.shell.tools.warp', icon: Maximize2, shortcut: 'Ctrl+5' },
  { id: 'image', labelKey: 'studio.shell.tools.image', icon: ImageIcon, shortcut: 'Ctrl+6' },
];

export const Studio: React.FC<StudioProps> = ({
  jobId,
  originalImage,
  cleanedImage,
  initialTextObjects = EMPTY_TEXT_OBJECTS,
  initialLayerTree,
  jobTitle,
  onSave,
  onTranslatedImageBlobUpdated,
  onBack,
  onUploadPage,
  onUploadError,
  isUploadingPage = false,
  uploadProgress = null,
  projectId,
  projectName,
  onBackToProjects,
  onSelectPage,
  onOpenAddFromLibrary,
}) => {
  const { t } = useI18n();
  const resolvedJobTitle = jobTitle ?? t('studio.shell.defaultJobTitle');
  const activeTool = useStudioStore((s) => s.activeTool);
  const isInfoPanelOpen = useStudioStore((s) => s.isInfoPanelOpen);
  const zoom = useStudioStore((s) => s.zoom);
  const viewMode = useStudioStore((s) => s.viewMode ?? (s.isShowingOriginal ? 'original' : 'translated'));
  const hideBoxes = useStudioStore((s) => s.hideBoxes);
  const activeModal = useStudioStore((s) => s.activeModal);
  const globalEditMode = useStudioStore((s) => s.globalEditMode);
  const textObjects = useStudioStore((s) => s.textObjects);
  const imageLayers = useStudioStore((s) => s.imageLayers);
  const layerTree = useStudioStore((s) => s.layerTree);
  const selectedTextId = useStudioStore((s) => s.selectedTextId);
  const selectedImageLayerId = useStudioStore((s) => s.selectedImageLayerId);

  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [zoomDropdownOpen, setZoomDropdownOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRetranslating, setIsRetranslating] = useState(false);
  const [isColorizing, setIsColorizing] = useState(false);
  const [isPageColorized, setIsPageColorized] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [confirmRetranslate, setConfirmRetranslate] = useState(false);
  const [exportDropdownOpen, setExportDropdownOpen] = useState(false);
  const [copiedImageToast, setCopiedImageToast] = useState(false);
  const [pageRefreshToken, setPageRefreshToken] = useState(0);

  const exportDropdownRef = useRef<HTMLDivElement | null>(null);
  const zoomDropdownRef = useRef<HTMLDivElement | null>(null);

  // Close dropdowns on click outside or Escape key
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (exportDropdownRef.current && !exportDropdownRef.current.contains(target)) {
        setExportDropdownOpen(false);
      }
      if (zoomDropdownRef.current && !zoomDropdownRef.current.contains(target)) {
        setZoomDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExportDropdownOpen(false);
        setZoomDropdownOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const imageWidth = originalImage?.naturalWidth || cleanedImage?.naturalWidth || 800;
  const imageHeight = originalImage?.naturalHeight || cleanedImage?.naturalHeight || 1200;

  // Synchronize originalImage into studioStore
  useEffect(() => {
    studioStore.setState({ originalImage });
  }, [originalImage]);

  // Restore persisted sidebar widths and collapsed state before first paint.
  useLayoutEffect(() => {
    studioStore.hydratePanelLayout();
  }, []);

  // Initialize text objects and the page layer tree; hydrate persisted stickers per page.
  useEffect(() => {
    let cancelled = false;
    // An uploaded page starts without blocks; clear the previous page's text too.
    // Keep pipeline/persisted lines exact; only legacy objects missing layout need preparation.
    const prepared = initialTextObjects.map(prepareInitialTextObject);
    const baseTree = normalizeLayerTree(
      initialLayerTree ?? createDefaultLayerTree({ textObjects: prepared, imageLayers: [] })
    );
    const objectUrls: string[] = [];
    const createObjectUrl = (blob: Blob): string => {
      if (typeof URL.createObjectURL !== 'function') return '';
      const url = URL.createObjectURL(blob);
      objectUrls.push(url);
      return url;
    };
    // Build runtime sticker layers synchronously from persisted image nodes so the
    // tree and scene stay consistent while bitmaps decode asynchronously.
    const persistedLayers = imageLayersFromTree(baseTree, { createObjectUrl });
    const reconciled = reconcileLayerTree(baseTree, {
      textObjects: prepared,
      imageLayers: persistedLayers,
    });
    const scene = applyLayerTreeToScene(reconciled, {
      textObjects: prepared,
      imageLayers: persistedLayers,
    });
    studioStore.setState({
      activeJobId: jobId ?? null,
      textObjects: scene.textObjects,
      imageLayers: scene.imageLayers,
      layerTree: reconciled,
      selectedLayerId: null,
      selectedTextId: null,
      selectedImageLayerId: null,
      editingTextId: null,
    });

    if (scene.imageLayers.length > 0) {
      void decodeImageLayerBitmaps(scene.imageLayers)
        .then((decoded) => {
          if (cancelled) return;
          const decodedById = new Map(decoded.map((layer) => [layer.id, layer]));
          const state = studioStore.getState();
          let changed = false;
          const nextLayers = state.imageLayers.map((live) => {
            const decodedLayer = decodedById.get(live.id);
            if (!decodedLayer?.imageBitmap || live.imageBitmap || live.blob !== decodedLayer.blob) {
              return live;
            }
            changed = true;
            return { ...live, imageBitmap: decodedLayer.imageBitmap };
          });
          if (changed) studioStore.setState({ imageLayers: nextLayers });
        })
        .catch((err) => {
          console.warn('[Studio] Failed to hydrate persisted sticker layers:', err);
        });
    }

    return () => {
      cancelled = true;
      objectUrls.forEach((url) => revokeImageLayerObjectUrl(url));
      const previousLayers = studioStore.getState().imageLayers;
      previousLayers.forEach((layer) => {
        if (!objectUrls.includes(layer.src)) revokeImageLayerObjectUrl(layer.src);
      });
    };
  }, [initialTextObjects, initialLayerTree, jobId]);

  // Keep the Layers panel selection in sync with canvas text/image selection.
  useEffect(() => {
    const state = studioStore.getState();
    const tree = reconcileLayerTree(state.layerTree, {
      textObjects: state.textObjects,
      imageLayers: state.imageLayers,
    });
    const nextSelected = resolveSelectedLayerId(tree, {
      selectedTextId: state.selectedTextId,
      selectedImageLayerId: state.selectedImageLayerId,
    });
    if (nextSelected) {
      if (state.selectedLayerId !== nextSelected) studioStore.setState({ selectedLayerId: nextSelected });
      return;
    }
    if (state.selectedLayerId) {
      const selectedNode = findLayer(tree, state.selectedLayerId);
      if (selectedNode && (selectedNode.kind === 'text' || selectedNode.kind === 'image')) {
        studioStore.setState({ selectedLayerId: null });
      }
    }
  }, [selectedTextId, selectedImageLayerId, layerTree, textObjects, imageLayers]);

  // Subscribe to undo stack updates
  useEffect(() => {
    return studioUndoStack.subscribe((u: boolean, r: boolean) => {
      setCanUndo(u);
      setCanRedo(r);
    });
  }, []);

  // Register persisted font-library faces so the live overlay paints with the
  // same bytes the bake uses (imports and catalog downloads).
  useEffect(() => {
    void ensureFontsRegistered().catch((err) => {
      console.warn('[Studio] Font library registration failed:', err);
    });
  }, []);

  // Follow popup edits and background normalization while the editor stays open.
  useEffect(() => studioStore.subscribeToGlobalState(), []);

  // Reset undo history when switching manga pages or unmounting
  useEffect(() => {
    studioUndoStack.clear();
    return () => {
      studioUndoStack.clear();
    };
  }, [jobId]);

  // Latest page identity, readable inside async handlers after await points.
  // Multi-second AI operations must re-check this before touching the canvas,
  // the store, or the database so a page switch discards the stale result.
  const jobIdRef = useRef<number | undefined>(jobId);
  useLayoutEffect(() => {
    jobIdRef.current = jobId;
  }, [jobId]);

  /**
   * Drops the cached preview for one page and asks the rail to re-read.
   *
   * Studio edits rewrite the composited preview (saved raster, re-typeset blocks) but are
   * not project-library writes, so the shared library revision never moves for them.
   *
   * @param targetJobId - Page whose thumbnail changed, when known.
   * @returns Nothing.
   */
  const refreshPagePreview = (targetJobId?: number): void => {
    if (targetJobId) invalidateJobThumbnail(targetJobId);
    setPageRefreshToken((token) => token + 1);
  };

  // Pages queued from the reader finish in the background while the editor is open. Those
  // writes are not library writes either, so refresh the rail when a job reaches a terminal
  // state instead of leaving a stale status icon and preview until the project is reopened.
  // The tab-scoped TRANSLATE_* messages never reach this extension page. The background relays
  // the offscreen pipeline's completion into one JOB_STATUS_CHANGED per job, and emits the same
  // event for the terminal rows it writes itself.
  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;
    const handleTerminalJobMessage = (message: { type?: string; payload?: { jobId?: number } }) => {
      if (message?.type !== 'JOB_STATUS_CHANGED') return;
      refreshPagePreview(message.payload?.jobId);
    };
    chrome.runtime.onMessage.addListener(handleTerminalJobMessage);
    return () => chrome.runtime.onMessage.removeListener(handleTerminalJobMessage);
  }, []);

  // Hydrate initial colorized status from database record
  useEffect(() => {
    if (!jobId) {
      setIsPageColorized(false);
      return;
    }
    db.translationJobs.get(jobId).then((job) => {
      setIsPageColorized(Boolean(job?.colorTier && job.colorTier !== 'none'));
    }).catch(() => {
      setIsPageColorized(false);
    });
  }, [jobId]);

  // Studio Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target as HTMLElement)?.isContentEditable
      ) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if (
        ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'z') ||
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y')
      ) {
        e.preventDefault();
        handleRedo();
      } else if (e.key.toLowerCase() === 'v' || e.key.toLowerCase() === 't') {
        studioStore.setState({ activeTool: 'text', isInfoPanelOpen: false });
      } else if (e.key.toLowerCase() === 'i' && !e.ctrlKey && !e.metaKey) {
        studioStore.setState((s) => ({ isInfoPanelOpen: !s.isInfoPanelOpen }));
      } else if ((e.ctrlKey || e.metaKey) && e.key === '1') {
        e.preventDefault();
        studioStore.setState({ activeTool: 'erase', isInfoPanelOpen: false });
      } else if ((e.ctrlKey || e.metaKey) && e.key === '2') {
        e.preventDefault();
        studioStore.setState({ activeTool: 'paint', isInfoPanelOpen: false });
      } else if ((e.ctrlKey || e.metaKey) && e.key === '3') {
        e.preventDefault();
        studioStore.setState({ activeTool: 'inpaint', isInfoPanelOpen: false });
      } else if ((e.ctrlKey || e.metaKey) && e.key === '4') {
        e.preventDefault();
        studioStore.setState({ activeTool: 'ocr', isInfoPanelOpen: false });
      } else if ((e.ctrlKey || e.metaKey) && e.key === '5') {
        e.preventDefault();
        studioStore.setState({ activeTool: 'warp', isInfoPanelOpen: false });
      } else if ((e.ctrlKey || e.metaKey) && e.key === '6') {
        e.preventDefault();
        studioStore.setState({ activeTool: 'image', isInfoPanelOpen: false });
      } else if ((e.ctrlKey || e.metaKey) && e.key === '7') {
        e.preventDefault();
        studioStore.setState({ activeTool: 'color', isInfoPanelOpen: false });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const getWorkingCanvas = (): HTMLCanvasElement | null => {
    return (
      document.querySelector('canvas[data-studio-working-background="true"]') ||
      document.querySelector('#studio-working-background') ||
      document.querySelectorAll('canvas')[1] ||
      document.querySelector('canvas')
    );
  };

  const applySceneFromUndo = (patch: { textObjects?: TextObject[]; imageLayers?: ImageLayer[] }) => {
    const state = studioStore.getState();
    const nextTextObjects = patch.textObjects ?? state.textObjects;
    const nextImageLayers = patch.imageLayers ?? state.imageLayers;
    const restoredScene = { textObjects: nextTextObjects, imageLayers: nextImageLayers };
    const nextTree = reconcileLayerTree(syncLayerTreeFromScene(state.layerTree, restoredScene), restoredScene);
    const scene = applyLayerTreeToScene(nextTree, restoredScene);
    const selectedId = state.selectedTextId;
    const stillExists = scene.textObjects.some((t) => t.id === selectedId);
    const selectedImageId = state.selectedImageLayerId;
    const imageStillExists = scene.imageLayers.some((l) => l.id === selectedImageId);
    studioStore.setState({
      textObjects: scene.textObjects,
      imageLayers: scene.imageLayers,
      layerTree: nextTree,
      selectedTextId: stillExists ? selectedId : null,
      selectedImageLayerId: imageStillExists ? selectedImageId : null,
    });
  };

  const applyLayerTreeFromUndo = (tree: PageLayerTree) => {
    const state = studioStore.getState();
    const scene = applyLayerTreeToScene(tree, {
      textObjects: state.textObjects,
      imageLayers: state.imageLayers,
    });
    studioStore.setState({
      layerTree: tree,
      textObjects: scene.textObjects,
      imageLayers: scene.imageLayers,
    });
  };

  // Retranslate and Colorize persist immediately, so undoing or redoing them must rewrite the
  // stored raster, text blocks, layer tree and job metadata too; otherwise navigating away or
  // reloading restores the undone operation.
  const applyPersistedUndoState = (action: UndoAction | null, side: 'before' | 'after') => {
    if (!action) return;
    const targetJobId = jobIdRef.current;
    if (targetJobId === undefined) return;
    const persistedState = getPersistedUndoState(action, side);
    if (!persistedState) return;
    void restorePersistedPageState(targetJobId, persistedState)
      .then(() => {
        const restoredBlob = persistedState.image?.translatedImageBlob;
        if (restoredBlob) onTranslatedImageBlobUpdated?.(targetJobId, restoredBlob);
        refreshPagePreview(targetJobId);
      })
      .catch((err) => {
        console.error('[Studio] Failed to persist undo state:', err);
        if (jobIdRef.current === targetJobId) {
          setToastMessage(t('studio.shell.toast.saveFailed'));
        }
      });
  };

  const handleUndo = () => {
    const action = studioUndoStack.undo({
      applyRasterPatch: (patch: BoundedDirtyRectPatch) => {
        const canvas = getWorkingCanvas();
        const ctx = canvas?.getContext('2d');
        if (ctx) ctx.putImageData(patch.patchImageData, patch.x, patch.y);
      },
      applyTextObjects: (objs: TextObject[]) => applySceneFromUndo({ textObjects: objs }),
      applyImageLayers: (layers: ImageLayer[]) => applySceneFromUndo({ imageLayers: layers }),
      applyLayerTree: applyLayerTreeFromUndo,
      applyColorState: (isColorized: boolean) => {
        setIsPageColorized(isColorized);
      },
    });
    applyPersistedUndoState(action, 'before');
  };

  const handleRedo = () => {
    const action = studioUndoStack.redo({
      applyRasterPatch: (patch: BoundedDirtyRectPatch) => {
        const canvas = getWorkingCanvas();
        const ctx = canvas?.getContext('2d');
        if (ctx) ctx.putImageData(patch.patchImageData, patch.x, patch.y);
      },
      applyTextObjects: (objs: TextObject[]) => applySceneFromUndo({ textObjects: objs }),
      applyImageLayers: (layers: ImageLayer[]) => applySceneFromUndo({ imageLayers: layers }),
      applyLayerTree: applyLayerTreeFromUndo,
      applyColorState: (isColorized: boolean) => {
        setIsPageColorized(isColorized);
      },
    });
    applyPersistedUndoState(action, 'after');
  };

  const handleZoomPreset = (preset: '100%' | 'fitWidth' | 'fitHeight' | 'fitWindow') => {
    setZoomDropdownOpen(false);
    const container = document.querySelector('[data-studio-canvas-container]') as HTMLElement | null;
    const containerW = container ? container.clientWidth : (window.innerWidth - 380);
    const containerH = container ? container.clientHeight : (window.innerHeight - 80);

    // Padding in StudioCanvas is p-4 (16px left + 16px right = 32px) + safe margin (8px) = 40px
    const safePad = 40;
    const availW = Math.max(100, containerW - safePad);
    const availH = Math.max(100, containerH - safePad);

    if (preset === '100%') {
      studioStore.setState({ zoom: 1.0 });
    } else if (preset === 'fitWidth') {
      const scale = availW / imageWidth;
      studioStore.setState({ zoom: Math.max(0.05, Math.min(8.0, scale)) });
    } else if (preset === 'fitHeight') {
      const scale = availH / imageHeight;
      studioStore.setState({ zoom: Math.max(0.05, Math.min(8.0, scale)) });
    } else if (preset === 'fitWindow') {
      const scale = Math.min(availW / imageWidth, availH / imageHeight);
      studioStore.setState({ zoom: Math.max(0.05, Math.min(8.0, scale)) });
    }
  };

  const getCleanBaseFilename = (): string => {
    let name = jobTitle || 'manga-page';
    name = name.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_');
    return name.slice(0, 40) || 'manga-page';
  };

  const handleExportImage = async (format: 'png' | 'jpeg' = 'png') => {
    try {
      const bgCanvas = getWorkingCanvas();
      const compositeCanvas = renderFullCompositeCanvas(
        imageWidth,
        imageHeight,
        bgCanvas,
        originalImage,
        viewMode,
        imageLayers,
        textObjects,
        layerTree
      );
      const filename = `kites-${getCleanBaseFilename()}-translated.${format === 'jpeg' ? 'jpg' : 'png'}`;
      await downloadCanvasAsFile(compositeCanvas, filename, format);
      setToastMessage(t('studio.shell.toast.exportedImage', { format: format.toUpperCase() }));
      setTimeout(() => setToastMessage(null), 3000);
    } catch (err) {
      console.error('[Studio] Image export failed:', err);
      setToastMessage(err instanceof Error ? err.message : t('studio.shell.toast.exportImageFailed'));
    }
  };

  const handleExportPsd = async () => {
    setExportDropdownOpen(false);
    try {
      setToastMessage(t('studio.shell.toast.generatingPsd'));
      const [{ exportCanvasToPsdBlob }, { triggerBrowserDownload }] = await Promise.all([
        import('./export/psdExport'),
        import('../shared/utils/download'),
      ]);

      const bgCanvas = getWorkingCanvas();
      const psdBlob = exportCanvasToPsdBlob(
        originalImage,
        bgCanvas,
        textObjects,
        imageLayers,
        imageWidth,
        imageHeight,
        layerTree
      );

      const filename = `kites-${getCleanBaseFilename()}-layers.psd`;
      triggerBrowserDownload(psdBlob, filename);
      setToastMessage(t('studio.shell.toast.exportedPsd'));
      setTimeout(() => setToastMessage(null), 3000);
    } catch (err) {
      console.error('[Studio] PSD export failed:', err);
      setToastMessage(err instanceof Error ? err.message : t('studio.shell.toast.exportPsdFailed'));
    }
  };

  const handleCopyCompositeToClipboard = async () => {
    const bgCanvas = getWorkingCanvas();
    const compositeCanvas = renderFullCompositeCanvas(
      imageWidth,
      imageHeight,
      bgCanvas,
      originalImage,
      viewMode,
      imageLayers,
      textObjects,
      layerTree
    );
    const success = await copyCanvasToClipboard(compositeCanvas);
    if (success) {
      setToastMessage(t('studio.shell.toast.copiedImage'));
      setCopiedImageToast(true);
      setTimeout(() => setCopiedImageToast(false), 2000);
    } else {
      setToastMessage(t('studio.shell.toast.copyImageFailed'));
      return;
    }
    setTimeout(() => setToastMessage(null), 3000);
  };

  const handleSaveImage = async () => {
    if (!onSave) return;
    setIsSaving(true);
    try {
      let bgCanvas = getWorkingCanvas();
      if (!bgCanvas) {
        const fallback = document.createElement('canvas');
        fallback.width = imageWidth;
        fallback.height = imageHeight;
        const ctx = fallback.getContext('2d');
        if (ctx) {
          if (cleanedImage && cleanedImage.complete) {
            ctx.drawImage(cleanedImage, 0, 0);
          } else if (originalImage && originalImage.complete) {
            ctx.drawImage(originalImage, 0, 0);
          }
        }
        bgCanvas = fallback;
      }

      const state = studioStore.getState();
      const liveTextObjects = state.textObjects;
      const savedTree = reconcileLayerTree(state.layerTree, {
        textObjects: liveTextObjects,
        imageLayers: state.imageLayers,
      });
      studioStore.setState({ layerTree: savedTree });

      // ADR-005 Clean Plate: Save the clean raster artwork without baked typography.
      // Text objects are persisted separately as structured records in db.textBlocks.
      // The delivered page composite is refreshed alongside it so history and ZIP exports
      // never serve a pre-edit bake from the pipeline.
      const bakedCanvas = renderBakedPageCanvas(
        imageWidth,
        imageHeight,
        bgCanvas,
        originalImage,
        state.imageLayers,
        liveTextObjects,
        savedTree
      );
      const blob = await canvasToPngBlob(bgCanvas);
      if (jobIdRef.current !== jobId) {
        console.log('[Studio] Page switched during save; discarding stale save.');
        return;
      }
      await onSave(blob, liveTextObjects, savedTree);
      if (jobId) {
        try {
          const bakedBlob = bakedCanvas ? await encodeBakedPageBlob(bakedCanvas) : null;
          const currentColorTier = isPageColorized
            ? (studioStore.getState().selectedColorEngineId || 'manga-colorization-v2')
            : 'none';
          if (bakedBlob) {
            await db.transaction('rw', db.translationJobs, db.images, async () => {
              const imageRecord = await db.images.where({ jobId }).first();
              if (imageRecord?.id) {
                await db.images.update(imageRecord.id, { bakedImageBlob: bakedBlob });
              }
              await db.translationJobs.update(jobId, { colorTier: currentColorTier });
            });
          } else {
            await db.translationJobs.update(jobId, { colorTier: currentColorTier });
          }
        } catch (err) {
          console.warn('[Studio] Failed to update colorTier or baked page on save:', err);
        }
      }
      // The saved raster is what the rail and dashboard preview composite from.
      refreshPagePreview(jobId);
      if (jobIdRef.current !== jobId) {
        console.log('[Studio] Page switched during save; discarding stale save feedback.');
        return;
      }
      setToastMessage(t('studio.shell.toast.savedChanges'));
      setTimeout(() => setToastMessage(null), 3000);
    } catch (err) {
      console.error('[Studio] Save failed:', err);
      if (jobIdRef.current === jobId) {
        setToastMessage(t('studio.shell.toast.saveFailed'));
        setTimeout(() => setToastMessage(null), 3000);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleColorizePage = async () => {
    if (isColorizing) return;
    const bgCanvas = getWorkingCanvas();
    if (!bgCanvas) {
      setToastMessage(t('studio.shell.toast.workingCanvasNotFound'));
      return;
    }

    const ctx = bgCanvas.getContext('2d');
    if (!ctx) return;

    // Recolorizing an already-colorized page must restore the colorized state on undo, not
    // force black & white and a `colorTier: 'none'` save over a colorized raster.
    const wasColorized = isPageColorized;

    setIsColorizing(true);
    setToastMessage(t('studio.shell.toast.colorizing'));

    try {
      const prevImageData = ctx.getImageData(0, 0, imageWidth, imageHeight);
      const selectedColorId = studioStore.getState().selectedColorEngineId || 'manga-colorization-v2';

      // Draw working background onto canvas patch for colorization
      const patchCanvas = document.createElement('canvas');
      patchCanvas.width = imageWidth;
      patchCanvas.height = imageHeight;
      const pCtx = patchCanvas.getContext('2d');
      if (pCtx) {
        pCtx.drawImage(bgCanvas, 0, 0, imageWidth, imageHeight);
      }

      const colorizedImage = await requestStudioColorize(patchCanvas, selectedColorId);
      // Staleness guard: the user may have switched pages while inference ran.
      // Painting would draw the previous page's result onto the new page's canvas.
      if (jobIdRef.current !== jobId) {
        console.log('[Studio] Page switched during colorization; discarding stale result.');
        return;
      }
      ctx.drawImage(colorizedImage, 0, 0, imageWidth, imageHeight);
      const nextImageData = ctx.getImageData(0, 0, imageWidth, imageHeight);
      const colorizeState = studioStore.getState();
      const colorizeTree = reconcileLayerTree(colorizeState.layerTree, {
        textObjects: colorizeState.textObjects,
        imageLayers: colorizeState.imageLayers,
      });
      const bakedCanvas = renderBakedPageCanvas(
        imageWidth,
        imageHeight,
        bgCanvas,
        originalImage,
        colorizeState.imageLayers,
        colorizeState.textObjects,
        colorizeTree
      );

      // Record in undo stack for instant Ctrl+Z / Ctrl+Shift+Z recovery
      const colorizeAction: UndoAction = {
        id: `colorize-${Date.now()}`,
        timestamp: Date.now(),
        description: t('studio.undo.colorizeMangaPage'),
        rasterPatch: {
          before: {
            x: 0,
            y: 0,
            width: imageWidth,
            height: imageHeight,
            patchImageData: prevImageData,
          },
          after: {
            x: 0,
            y: 0,
            width: imageWidth,
            height: imageHeight,
            patchImageData: nextImageData,
          },
        },
        colorState: {
          before: wasColorized,
          after: true,
        },
      };
      studioUndoStack.push(colorizeAction);

      setIsPageColorized(true);

      // Persist the colorized raster and color tier together so reload never reports
      // a colorized page whose stored raster is still the old uncolorized image.
      if (jobId) {
        const colorizedBlob = await canvasToPngBlob(bgCanvas);
        if (jobIdRef.current !== jobId) {
          console.log('[Studio] Page switched during colorization; discarding stale raster.');
          return;
        }
        const colorizedBakedBlob = bakedCanvas ? await encodeBakedPageBlob(bakedCanvas) : null;
        const persistedState = await db.transaction(
          'rw',
          db.translationJobs,
          db.images,
          async (): Promise<PersistedUndoState> => {
            const imageRecord = await db.images.where({ jobId }).first();
            if (!imageRecord?.id) throw new Error('Page image record not found');
            const previousJob = await db.translationJobs.get(jobId);
            const before: PersistedPageState = {
              image: {
                translatedImageBlob: imageRecord.translatedImageBlob,
                bakedImageBlob: imageRecord.bakedImageBlob,
              },
              jobFields: persistedJobFields(previousJob),
            };
            await db.images.update(imageRecord.id, {
              translatedImageBlob: colorizedBlob,
              ...(colorizedBakedBlob ? { bakedImageBlob: colorizedBakedBlob } : {}),
            });
            await db.translationJobs.update(jobId, { colorTier: selectedColorId });
            const after: PersistedPageState = {
              image: {
                translatedImageBlob: colorizedBlob,
                bakedImageBlob: colorizedBakedBlob ?? imageRecord.bakedImageBlob,
              },
              jobFields: persistedJobFields({ ...previousJob, colorTier: selectedColorId }),
            };
            return { before, after };
          }
        );
        registerPersistedUndoState(colorizeAction, persistedState);
        if (jobIdRef.current !== jobId) {
          console.log('[Studio] Page switched during colorization; refreshing stale page preview.');
          refreshPagePreview(jobId);
          return;
        }
        onTranslatedImageBlobUpdated?.(jobId, colorizedBlob);
      }

      // The persisted raster is what the rail and dashboard preview composite from.
      refreshPagePreview(jobId);

      const colorizedToast = t('studio.shell.toast.colorized');
      setToastMessage(colorizedToast);
      setTimeout(() => {
        setToastMessage((curr) => (curr === colorizedToast ? null : curr));
      }, 4500);
    } catch (err: any) {
      console.error('[Studio] Colorization failed:', err);
      if (jobIdRef.current === jobId) {
        setToastMessage(t('studio.shell.toast.colorizeFailed', {
          message: err?.message || t('studio.shell.toast.inferenceError'),
        }));
      }
    } finally {
      setIsColorizing(false);
    }
  };

  const handleRetranslatePage = async () => {
    if (!originalImage || isRetranslating) return;
    const retranslateStart = performance.now();
    const prevIsPageColorized = isPageColorized;
    setIsRetranslating(true);
    setToastMessage(t('studio.shell.toast.retranslating'));

    try {
      const bgCanvas = getWorkingCanvas();
      const ctx = bgCanvas?.getContext('2d');
      const prevImageData = ctx?.getImageData(0, 0, imageWidth, imageHeight);
      const prevTextObjects = [...studioStore.getState().textObjects];

      // Draw original image onto an offscreen canvas for OCR recognition
      const patchCanvas = document.createElement('canvas');
      patchCanvas.width = imageWidth;
      patchCanvas.height = imageHeight;
      const pCtx = patchCanvas.getContext('2d');
      if (pCtx) {
        pCtx.drawImage(originalImage, 0, 0, imageWidth, imageHeight);
      }

      const operationOverrides = resolveStudioOperationOverrides(studioStore.getState());
      const result = await requestStudioOcr(
        patchCanvas,
        { x: 0, y: 0, width: imageWidth, height: imageHeight },
        { ...operationOverrides, translate: true, inpaint: true, projectId, jobId }
      );

      // Staleness guard: never apply another page's retranslation to this page's
      // canvas, undo stack, store, or database records.
      if (jobIdRef.current !== jobId) {
        console.log('[Studio] Page switched during retranslation; discarding stale result.');
        return;
      }

      const replacesPlate = Boolean(ctx && result.inpaintedImage);
      if (ctx && result.inpaintedImage) {
        ctx.drawImage(result.inpaintedImage, 0, 0, imageWidth, imageHeight);
      }
      const nextImageData = ctx?.getImageData(0, 0, imageWidth, imageHeight);

      // Push to undo stack for seamless Ctrl+Z recovery
      let retranslateAction: UndoAction | null = null;
      if (prevImageData && nextImageData) {
        retranslateAction = {
          id: `retranslate-${Date.now()}`,
          timestamp: Date.now(),
          description: t('studio.undo.retranslateFullPage'),
          rasterPatch: {
            before: {
              x: 0,
              y: 0,
              width: imageWidth,
              height: imageHeight,
              patchImageData: prevImageData,
            },
            after: {
              x: 0,
              y: 0,
              width: imageWidth,
              height: imageHeight,
              patchImageData: nextImageData,
            },
          },
          textObjects: {
            before: prevTextObjects,
            after: result.textObjects,
          },
          colorState: {
            before: prevIsPageColorized,
            after: replacesPlate ? false : prevIsPageColorized,
          },
        };
        studioUndoStack.push(retranslateAction);
      }

      // Update studio state and reconcile the page layer tree with the new text blocks.
      const retranslateState = studioStore.getState();
      const retranslateTree = reconcileLayerTree(retranslateState.layerTree, {
        textObjects: result.textObjects,
        imageLayers: retranslateState.imageLayers,
      });
      studioStore.setState({
        textObjects: result.textObjects,
        layerTree: retranslateTree,
      });
      if (replacesPlate) setIsPageColorized(false);
      const bakedCanvas = bgCanvas
        ? renderBakedPageCanvas(
            imageWidth,
            imageHeight,
            bgCanvas,
            originalImage,
            retranslateState.imageLayers,
            result.textObjects,
            retranslateTree
          )
        : null;

      // Synchronize retranslation metadata, raster, and updated text blocks directly into IndexedDB
      if (jobId) {
        const retranslateDuration = Math.round(performance.now() - retranslateStart);
        const retranslatedBlob =
          bgCanvas && result.inpaintedImage ? await canvasToPngBlob(bgCanvas) : null;
        if (jobIdRef.current !== jobId) {
          console.log('[Studio] Page switched during retranslation; discarding stale raster.');
          return;
        }
        const retranslatedBakedBlob =
          retranslatedBlob && bakedCanvas ? await encodeBakedPageBlob(bakedCanvas) : null;
        const jobUpdates: Partial<TranslationJob> = {
          status: 'completed',
          completedAt: Date.now(),
          durationMs: retranslateDuration,
          ocrEngineId: operationOverrides.ocrEngineId,
          inpaintTier: operationOverrides.inpaintEngineId,
          translationEngineId: operationOverrides.translationEngineId,
          ...(replacesPlate ? { colorTier: 'none' } : {}),
        };

        const persistedState = await db.transaction(
          'rw',
          db.translationJobs,
          db.images,
          db.textBlocks,
          db.pageLayers,
          async (): Promise<PersistedUndoState> => {
            const imageRecord = await db.images.where({ jobId }).first();
            if (!imageRecord?.id) throw new Error('Page image record not found');
            const previousJob = await db.translationJobs.get(jobId);
            const previousBlocks = await db.textBlocks.where({ imageId: imageRecord.id }).toArray();
            const previousLayer = await db.pageLayers.get(imageRecord.id);
            const before: PersistedPageState = {
              ...(retranslatedBlob
                ? {
                    image: {
                      translatedImageBlob: imageRecord.translatedImageBlob,
                      bakedImageBlob: imageRecord.bakedImageBlob,
                    },
                  }
                : {}),
              textBlocks: previousBlocks,
              layerTree: previousLayer?.tree ?? null,
              jobFields: persistedJobFields(previousJob),
            };
            await db.translationJobs.update(jobId, jobUpdates);
            if (retranslatedBlob) {
              await db.images.update(imageRecord.id, {
                translatedImageBlob: retranslatedBlob,
                ...(retranslatedBakedBlob ? { bakedImageBlob: retranslatedBakedBlob } : {}),
              });
            }
            await db.textBlocks.where({ imageId: imageRecord.id }).delete();
            const blocksToSave = result.textObjects.map((obj) =>
              textObjectToTextBlock(imageRecord.id!, obj)
            );
            if (blocksToSave.length > 0) await db.textBlocks.bulkAdd(blocksToSave);
            await db.pageLayers.put({
              imageId: imageRecord.id,
              tree: retranslateTree,
              updatedAt: Date.now(),
            });
            const after: PersistedPageState = {
              ...(retranslatedBlob
                ? {
                    image: {
                      translatedImageBlob: retranslatedBlob,
                      bakedImageBlob: retranslatedBakedBlob ?? imageRecord.bakedImageBlob,
                    },
                  }
                : {}),
              textBlocks: blocksToSave,
              layerTree: retranslateTree,
              jobFields: persistedJobFields({ ...previousJob, ...jobUpdates }),
            };
            return { before, after };
          }
        );
        if (retranslateAction) registerPersistedUndoState(retranslateAction, persistedState);
        if (jobIdRef.current !== jobId) {
          console.log('[Studio] Page switched during retranslation; refreshing stale page preview.');
          refreshPagePreview(jobId);
          return;
        }
        if (retranslatedBlob) onTranslatedImageBlobUpdated?.(jobId, retranslatedBlob);
      }

      // Re-typeset blocks are persisted above, so the cached preview is stale.
      refreshPagePreview(jobId);

      const retranslatedToast = t('studio.shell.toast.retranslated');
      setToastMessage(retranslatedToast);
      setTimeout(() => {
        setToastMessage((curr) => (curr === retranslatedToast ? null : curr));
      }, 4500);
    } catch (err: any) {
      console.error('[Studio] Retranslate failed:', err);
      if (jobIdRef.current === jobId) {
        setToastMessage(t('studio.shell.toast.retranslateFailed', {
          message: err?.message || t('studio.shell.toast.pipelineError'),
        }));
        setTimeout(() => setToastMessage(null), 4500);
      }
    } finally {
      setIsRetranslating(false);
    }
  };

  return (
    <div className="dark flex flex-row gap-3 p-3 w-full h-dvh overflow-hidden bg-[#090a0f] text-slate-100">
      {/* 0. MULTI-PAGE CHAPTER RAIL (When viewing within an active Project) */}
      {projectId && onSelectPage && (
        <PageRail
          projectId={projectId}
          activeJobId={jobId}
          refreshToken={pageRefreshToken}
          onSelectPage={onSelectPage}
          onOpenAddFromLibrary={onOpenAddFromLibrary || (() => {})}
        />
      )}

      {/* ======================================================== */}
      {/* 1. LEFT SIDE PANEL: DUAL CARD TOOL ARCHITECTURE          */}
      {/* ======================================================== */}
      <StudioSidePanel
        side="left"
        ariaLabel={t('studio.shell.toolsHeading')}
        className="flex flex-col h-full gap-3 max-w-[calc(100%-1.5rem)] z-30 select-none"
      >
        {/* CARD 1: Tool Selector & Tool Settings */}
        <div className="relative flex-1 min-h-0 bg-[#12141c] border border-[#262a3b] rounded-xl shadow-2xl p-3.5 flex flex-col overflow-hidden">
          {/* Top Bar of Card 1: Title & Utilities */}
          <div className="flex items-center justify-between pb-2.5 mb-2.5 border-b border-[#262a3b]">
            <span className="text-[11px] uppercase font-bold text-slate-400 tracking-wider">{t('studio.shell.toolsHeading')}</span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => studioStore.setState({ isInfoPanelOpen: !isInfoPanelOpen })}
                title={isInfoPanelOpen ? t('studio.shell.infoOpenTitle') : t('studio.shell.infoClosedTitle')}
                className={`p-1 rounded-md transition cursor-pointer ${
                  isInfoPanelOpen
                    ? 'bg-[#d23360] text-white shadow-md shadow-[rgba(210, 51, 96,0.35)]'
                    : 'text-slate-400 hover:text-white hover:bg-[#1c1f2e]'
                }`}
              >
                <Info className="w-4 h-4" />
              </button>
              <button
                onClick={() => studioStore.setState({ activeModal: 'fontManager' })}
                title={t('studio.shell.manageFonts')}
                className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition"
              >
                <Type className="w-4 h-4" />
              </button>
              <button
                onClick={() => studioStore.setState({ activeModal: 'appearance' })}
                title={t('studio.shell.editorAppearance')}
                className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition"
              >
                <Palette className="w-4 h-4" />
              </button>
              <button
                onClick={() => studioStore.setState({ activeModal: 'shortcuts' })}
                title={t('studio.shell.keyboardShortcuts')}
                className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition"
              >
                <Keyboard className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => studioStore.setPanelCollapsed('left', true)}
                title={t('studio.layout.collapseLeft')}
                aria-label={t('studio.layout.collapseLeft')}
                className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e85c82]"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Tools Grid (8 tool buttons in 1 row) */}
          <div className="grid grid-cols-8 gap-1 p-1 bg-[#090a0f] border border-[#262a3b] rounded-lg shrink-0">
            {TOOLS.map((tool) => (
              <button
                key={tool.id}
                onClick={() => studioStore.setState({ activeTool: tool.id, isInfoPanelOpen: false })}
                title={`${t(tool.labelKey)} (${tool.shortcut})`}
                className={`flex items-center justify-center aspect-square rounded-md transition ${
                  activeTool === tool.id && !isInfoPanelOpen
                    ? 'bg-[#d23360] text-white shadow-md shadow-[rgba(210, 51, 96,0.35)]'
                    : 'text-slate-400 hover:text-white hover:bg-[#1c1f2e]'
                }`}
              >
                <tool.icon className="w-[18px] h-[18px]" />
              </button>
            ))}
          </div>

          {/* Active Tool Settings or Page Info: Scrollable directly underneath the tools in Card 1 */}
          <div className="flex-1 overflow-y-auto mt-3 pr-1">
            {isInfoPanelOpen ? (
              <PageInfoSettings jobId={jobId} onBack={() => studioStore.setState({ isInfoPanelOpen: false })} />
            ) : (
              <>
                {activeTool === 'erase' && <EraseSettings />}
                {activeTool === 'paint' && <PaintSettings />}
                {activeTool === 'inpaint' && <InpaintSettings />}
                {activeTool === 'ocr' && <OcrSettings />}
                {activeTool === 'color' && (
                  <ColorSettings
                    onColorize={handleColorizePage}
                    isColorizing={isColorizing}
                    isPageColorized={isPageColorized}
                  />
                )}
                {(activeTool === 'text' || (activeTool as any) === 'select') && <TypographySettings />}
                {activeTool === 'warp' && <WarpSettings />}
                {activeTool === 'image' && (
                  <ImageLayerSettings
                    onUploadPage={onUploadPage}
                    onUploadError={onUploadError}
                    isUploadingPage={isUploadingPage}
                    uploadProgress={uploadProgress}
                  />
                )}
              </>
            )}
          </div>

          {/* Bottom of Card 1: Global Editing Pill Toggle */}
          <div className="pt-3 mt-auto border-t border-[#262a3b] shrink-0">
            <button
              onClick={() => studioStore.setState({ globalEditMode: !globalEditMode })}
              className={`w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg border text-xs font-semibold uppercase tracking-wider transition ${
                globalEditMode
                  ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82] shadow-md shadow-[rgba(210, 51, 96,0.2)]'
                  : 'border-[#262a3b] bg-[#090a0f] text-slate-400 hover:text-white hover:bg-[#1c1f2e]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              {t(globalEditMode ? 'studio.shell.globalEditingOn' : 'studio.shell.globalEditingOff')}
            </button>
          </div>
        </div>

        {/* CARD 2: Actions Grid */}
        <div className="bg-[#12141c] border border-[#262a3b] rounded-xl shadow-2xl p-3 shrink-0 flex flex-col gap-2">
          <div className="text-[11px] uppercase font-bold text-slate-400 tracking-wider">{t('studio.shell.actions')}</div>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={handleUndo}
              disabled={!canUndo}
              className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border border-[#262a3b] bg-[#090a0f] text-xs font-medium text-slate-300 hover:bg-[#1c1f2e] disabled:opacity-30 disabled:pointer-events-none transition"
            >
              <Undo2 className="w-3.5 h-3.5" /> {t('studio.shell.undo')}
            </button>
            <button
              onClick={handleRedo}
              disabled={!canRedo}
              className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border border-[#262a3b] bg-[#090a0f] text-xs font-medium text-slate-300 hover:bg-[#1c1f2e] disabled:opacity-30 disabled:pointer-events-none transition"
            >
              <Redo2 className="w-3.5 h-3.5" /> {t('studio.shell.redo')}
            </button>
            <button
              onClick={() => studioStore.setState({ activeModal: 'exportTranscript' })}
              className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border border-[#262a3b] bg-[#090a0f] text-xs font-medium text-slate-300 hover:bg-[#1c1f2e] transition"
            >
              <FileText className="w-3.5 h-3.5" /> {t('studio.shell.exportTexts')}
            </button>
            <button
              onClick={() => studioStore.setState({ activeModal: 'findReplace' })}
              className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border border-[#262a3b] bg-[#090a0f] text-xs font-medium text-slate-300 hover:bg-[#1c1f2e] transition"
            >
              <Search className="w-3.5 h-3.5" /> {t('studio.shell.findReplace')}
            </button>
            <button
              onClick={handleSaveImage}
              disabled={isSaving}
              title={t('studio.shell.saveToLibraryTitle')}
              className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg bg-[#d23360] hover:bg-[#bb2952] text-white text-xs font-semibold shadow-md shadow-[rgba(210, 51, 96,0.35)] transition disabled:opacity-50 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> {isSaving ? t('studio.common.savingDots') : t('studio.shell.saveToDb')}
            </button>
            <button
              onClick={() => {
                if (studioStore.getState().textObjects.length > 0) {
                  setConfirmRetranslate(true);
                  return;
                }
                void handleRetranslatePage();
              }}
              disabled={isRetranslating || !originalImage}
              title={t('studio.shell.retranslateTitle')}
              className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border border-[#262a3b] bg-[#090a0f] text-xs font-medium text-slate-300 hover:bg-[#1c1f2e] hover:text-[#e85c82] hover:border-[#e85c82]/40 disabled:opacity-30 disabled:pointer-events-none transition cursor-pointer"
            >
              {isRetranslating ? (
                <>
                  <Loader className="w-3.5 h-3.5 animate-spin text-[#e85c82]" /> {t('studio.common.retranslating')}
                </>
              ) : (
                <>
                  <RotateCcw className="w-3.5 h-3.5" /> {t('studio.common.retranslate')}
                </>
              )}
            </button>
            {onBack && (
              <button
                onClick={onBack}
                className="col-span-2 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border border-[#262a3b] bg-[#090a0f] text-xs font-medium text-slate-300 hover:bg-[#1c1f2e] transition"
              >
                {t('studio.shell.library')}
              </button>
            )}
          </div>
        </div>
      </StudioSidePanel>

      {/* ======================================================== */}
      {/* 2. RIGHT CANVAS WORKSPACE: TOP BAR + CENTERED CANVAS     */}
      {/* ======================================================== */}
      <main className="flex-1 min-w-0 flex flex-col h-full bg-[#12141c] border border-[#262a3b] rounded-xl shadow-2xl overflow-hidden">
        {/* Canvas Top Bar */}
        <div className="w-full h-9 bg-[#141724] border-b border-[#262a3b] px-3 flex items-center justify-between text-xs text-slate-300 shrink-0 select-none z-30">
          <div className="flex items-center gap-2 min-w-0 overflow-hidden">
            {/* Breadcrumb back to Projects Dashboard */}
            {onBackToProjects && (
              <button
                type="button"
                onClick={onBackToProjects}
                className="shrink-0 flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#090a0f] border border-[#262a3b] text-slate-300 hover:text-white hover:bg-[#1c1f2e] text-xs font-semibold transition cursor-pointer"
                title={t('studio.shell.backToProjectsTitle')}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>{t('studio.shell.projects')}</span>
              </button>
            )}
            {projectName && (
              <span className="hidden xl:inline text-xs font-semibold text-slate-400 truncate max-w-[120px]" title={projectName}>
                / {projectName}
              </span>
            )}

            {/* 3-Way Presentation View Mode Segmented Control */}
            <div className="flex items-center p-0.5 rounded-lg bg-[#090a0f] border border-[#262a3b] shrink-0 [&_span]:whitespace-nowrap">
              <button
                type="button"
                onClick={() => studioStore.setViewMode('original')}
                title={t('studio.shell.viewOriginalTitle')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                  viewMode === 'original'
                    ? 'bg-[#d23360] text-white shadow-xs'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-[#1c1f2e]/50'
                }`}
              >
                <span>{t('studio.common.original')}</span>
              </button>
              <button
                type="button"
                onClick={() => studioStore.setViewMode('inpainted')}
                title={t('studio.shell.viewInpaintedTitle')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                  viewMode === 'inpainted'
                    ? 'bg-[#d23360] text-white shadow-xs'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-[#1c1f2e]/50'
                }`}
              >
                <span>{t('studio.common.inpaintedBg')}</span>
              </button>
              <button
                type="button"
                onClick={() => studioStore.setViewMode('translated')}
                title={t('studio.shell.viewTranslatedTitle')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition cursor-pointer ${
                  viewMode === 'translated'
                    ? 'bg-[#d23360] text-white shadow-xs'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-[#1c1f2e]/50'
                }`}
              >
                <span>{t('studio.common.translated')}</span>
              </button>
            </div>

            <button
              onClick={() => studioStore.setState({ hideBoxes: !hideBoxes })}
              title={t('studio.shell.hideBoxesTitle')}
              disabled={viewMode !== 'translated'}
              className={`shrink-0 flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium transition whitespace-nowrap ${
                viewMode !== 'translated'
                  ? 'opacity-40 cursor-not-allowed border-[#262a3b] bg-[#090a0f] text-[var(--color-studio-muted)]'
                  : hideBoxes
                  ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82] cursor-pointer'
                  : 'border-[#262a3b] bg-[#090a0f] text-slate-300 hover:bg-[#1c1f2e] cursor-pointer'
              }`}
            >
              {hideBoxes ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              <span className="hidden 2xl:inline">{t(hideBoxes ? 'studio.shell.showBoxes' : 'studio.shell.hideBoxes')}</span>
            </button>
          </div>

          <span className="flex-1 min-w-0 px-2 font-medium text-slate-400 truncate text-center">{resolvedJobTitle}</span>

          <div className="flex items-center gap-2 shrink-0">
            <span className="font-mono text-[var(--color-studio-muted)] text-[11px] hidden 2xl:inline">
              {t('studio.shell.canvasSize', { width: imageWidth, height: imageHeight })}
            </span>

            <div className="flex items-center gap-1">
              {/* One best-fit shortcut only. Fit Width and Fit Height stay in the
                  zoom percentage menu, so three unlabelled glyphs that all read as
                  "fit" never compete for the same space. */}
              <button
                type="button"
                onClick={() => handleZoomPreset('fitWindow')}
                title={t('studio.shell.fitWindowTitle')}
                aria-label={t('studio.shell.fitWindowAria')}
                className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>

              <button
                onClick={() => studioStore.setClampedZoom(zoom * 0.85)}
                title={t('studio.shell.zoomOut')}
                className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>

              <div ref={zoomDropdownRef} className="relative">
                <button
                  onClick={() => setZoomDropdownOpen((prev) => !prev)}
                  className="flex items-center gap-1 px-2 py-0.5 rounded border border-[#262a3b] bg-[#090a0f] font-mono text-[11px] text-slate-200 hover:border-slate-500 transition"
                >
                  <span>{Math.round(zoom * 100)}%</span>
                  <ChevronDown className="w-3 h-3 text-slate-400" />
                </button>

                {zoomDropdownOpen && (
                  <div className="absolute top-full mt-1.5 right-0 w-28 rounded-xl border border-[#262a3b] bg-[#12141c] p-1 shadow-2xl text-xs z-50">
                    <button
                      onClick={() => handleZoomPreset('100%')}
                      className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-[#1c1f2e] text-slate-200"
                    >
                      {t('studio.shell.zoomActual')}
                    </button>
                    <button
                      onClick={() => handleZoomPreset('fitWidth')}
                      className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-[#1c1f2e] text-slate-200"
                    >
                      {t('studio.shell.fitWidth')}
                    </button>
                    <button
                      onClick={() => handleZoomPreset('fitHeight')}
                      className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-[#1c1f2e] text-slate-200"
                    >
                      {t('studio.shell.fitHeight')}
                    </button>
                    <button
                      onClick={() => handleZoomPreset('fitWindow')}
                      className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-[#1c1f2e] text-slate-200"
                    >
                      {t('studio.shell.fitWindow')}
                    </button>
                  </div>
                )}
              </div>

              <button
                onClick={() => studioStore.setClampedZoom(zoom * 1.15)}
                title={t('studio.shell.zoomIn')}
                className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Export Image Dropdown */}
            <div ref={exportDropdownRef} className="relative">
              <button
                type="button"
                onClick={() => setExportDropdownOpen((prev) => !prev)}
                className="flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#d23360] hover:bg-[#bb2952] text-white text-xs font-semibold shadow-xs transition cursor-pointer"
                title={t('studio.shell.exportTitle')}
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t('studio.common.export')}</span>
                <ChevronDown className="w-3 h-3 text-white/80" />
              </button>

              {exportDropdownOpen && (
                <div
                  className="absolute top-full mt-1.5 right-0 w-48 rounded-xl border border-[#262a3b] bg-[#12141c]/95 backdrop-blur-md p-1.5 shadow-2xl text-xs z-50 space-y-0.5"
                  onClick={() => setExportDropdownOpen(false)}
                >
                  <button
                    type="button"
                    onClick={() => handleExportImage('png')}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#1c1f2e] text-slate-200 text-left transition cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-[#e85c82]" />
                    <span>{t('studio.shell.downloadPng')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportImage('jpeg')}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#1c1f2e] text-slate-200 text-left transition cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5 text-amber-400" />
                    <span>{t('studio.shell.downloadJpeg')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportPsd}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#1c1f2e] text-slate-200 text-left transition cursor-pointer"
                  >
                    <FileCode className="w-3.5 h-3.5 text-[#e85c82]" />
                    <span>{t('studio.shell.downloadPsd')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyCompositeToClipboard}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#1c1f2e] text-slate-200 text-left transition cursor-pointer"
                  >
                    {copiedImageToast ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-[#e85c82]" />
                    )}
                    <span>{t('studio.shell.copyFullImage')}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Canvas Body Container */}
        <div className="relative flex flex-1 min-h-0 w-full h-full overflow-hidden select-none">
          <StudioCanvas originalImage={originalImage} cleanedImage={cleanedImage} jobId={jobId} />
        </div>
      </main>

      {/* ======================================================== */}
      {/* 2b. RIGHT LAYERS PANEL                                   */}
      {/* ======================================================== */}
      <StudioSidePanel
        side="right"
        ariaLabel={t('studio.shell.layers')}
        className="bg-[#12141c] border border-[#262a3b] rounded-xl shadow-2xl p-3 flex flex-col min-h-0 z-30 select-none"
      >
        <LayersPanel onCollapse={() => studioStore.setPanelCollapsed('right', true)} />
      </StudioSidePanel>

      {/* ======================================================== */}
      {/* 3. MODALS                                                */}
      {/* ======================================================== */}
      {activeModal === 'findReplace' && (
        <FindReplaceModal onClose={() => studioStore.setState({ activeModal: null })} />
      )}
      {activeModal === 'exportTranscript' && (
        <ExportTranscriptModal onClose={() => studioStore.setState({ activeModal: null })} />
      )}
      {activeModal === 'shortcuts' && (
        <ShortcutsModal onClose={() => studioStore.setState({ activeModal: null })} />
      )}
      {activeModal === 'fontManager' && (
        <FontManagerModal onClose={() => studioStore.setState({ activeModal: null })} />
      )}
      {activeModal === 'appearance' && (
        <AppearanceSettingsModal onClose={() => studioStore.setState({ activeModal: null })} />
      )}

      {/* Retranslate rewrites every text block, so confirm only when one exists. */}
      {confirmRetranslate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setConfirmRetranslate(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="retranslate-confirm-title"
            className="w-full max-w-sm rounded-xl bg-[#161924] border border-[#262a3b] p-5 shadow-2xl flex flex-col gap-4"
          >
            <h3 id="retranslate-confirm-title" className="text-sm font-semibold text-slate-100">
              {t('studio.shell.retranslateConfirmTitle')}
            </h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              {t('studio.shell.retranslateConfirmBody')}
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                autoFocus
                onClick={() => setConfirmRetranslate(false)}
                className="px-3 py-1.5 text-xs text-slate-400 hover:text-white rounded-lg transition cursor-pointer"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmRetranslate(false);
                  void handleRetranslatePage();
                }}
                className="px-4 py-1.5 text-xs font-semibold bg-[#d23360] hover:bg-[#bb2952] text-white rounded-lg transition cursor-pointer"
              >
                {t('studio.common.retranslate')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Toast Feedback for Retranslate / Actions */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 py-2 px-4 rounded-lg bg-[#141724] border border-[#e85c82]/40 shadow-xl shadow-black/60 text-xs font-medium text-slate-200 flex items-center gap-2 animate-fadeIn select-text"
        >
          <Sparkles className="w-4 h-4 text-[#e85c82] shrink-0" />
          <span>{toastMessage}</span>
          <button
            type="button"
            aria-label={t('studio.shell.dismissMessage')}
            onClick={() => setToastMessage(null)}
            className="ml-1 p-0.5 rounded text-slate-400 hover:text-white cursor-pointer"
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      )}
    </div>
  );
};
