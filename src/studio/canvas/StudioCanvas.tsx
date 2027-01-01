import React, { useRef, useEffect, useState, useCallback } from 'react';
import {
  Copy,
  ClipboardPaste,
  CopyPlus,
  Trash2,
  Layers,
  Sparkles,
  Edit3,
  Check,
  Languages,
  Plus,
  Bold,
  Italic,
  Download,
} from 'lucide-react';
import { studioStore, useStudioStore, MIN_ZOOM_LEVEL, MAX_ZOOM_LEVEL } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import {
  renderFullCompositeCanvas,
  downloadCanvasAsFile,
  copyCanvasToClipboard,
} from './compositeExport';
import {
  clientToImage,
  imageToClient,
} from './CanvasViewport';
import { BrushEngine, type StrokeOptions } from './BrushEngine';
import { CanvasFurniture } from './CanvasFurniture';
import { paintTextObject, renderLayers, resolveLayerRenderPlan } from '../layers/renderLayers';
import { reconcileLayerTree } from '../layers/scene';
import { findLayer, setLayerOpacity, textLayerId } from '../layers/tree';
import { createStudioOcrCrops } from './studioOcrCrop';
import { StudioSourceSampler } from './StudioSourceSampler';
import { ToolViewModePolicy } from './tools/ToolViewModePolicy';
import { requestStudioInpaint, requestStudioOcr } from '../bridge/offscreenStudioBridge';
import { resolveStudioOperationOverrides } from '../state/studioRouteSettings';
import { computeRotatedBounds, getHandleCursor } from './transformMath';
import { applyTextObjectUpdates, prepareInitialTextObject, CJK_CHARACTER_REGEX, FONT_SIZE_SLIDER_MAX, getTypesetMeasureContext, resetContourFitMemo } from './studioTypeset';
import { unwrapSoftLines } from '../../offscreen/utils/typography';
import {
  canUseContourEditorGeometry, charIndexFromPoint, computeContourEditorGeometry,
  type ContourEditorGeometry,
} from './contourInlineEditing';
import { ContourSelectionOverlay } from './ContourSelectionOverlay';
import { extractTypographyStyle } from '../state/studioStore';
import { ensureFontsRegistered, preloadFontFamilies } from '../../shared/fontLibrary';
import { useI18n } from '../../shared/i18n';
import type {
  BoundingBox,
  Point,
  TextObject,
  TransformHandle,
} from '../types';

/**
 * Minimum interval between contour re-fits during a live resize gesture, in milliseconds.
 * The contour solver runs a binary search over font sizes with a contour DP pass per candidate,
 * so solving on every animation frame (60-240 Hz) stutters on long dialogue. Sampling at ~16 Hz
 * keeps the text visibly growing with the drag while the pointer itself still updates per frame;
 * pointer release always fits the exact final frame. Measure before changing: this is a UX/perf
 * trade-off, not a correctness knob.
 */
export const LIVE_REFIT_INTERVAL_MS = 60;

/** Extra capture margin around rasterized text for anti-aliasing and warp mesh edges, in pixels. */
const RASTERIZE_BOUNDS_MARGIN_PX = 2;

/**
 * Computes the image-space bounding box a text object can paint into, covering its box
 * expanded by background padding, stroke width, drop-shadow offset/blur, rotation and warp
 * quad corners. Used so rasterize undo patches restore every pixel the paint touched.
 *
 * @param obj - Text object about to be painted or rasterized.
 * @returns Bounding box in image pixels (unclamped; patch capture clamps to the canvas).
 */
export function getTextObjectPaintBounds(obj: TextObject): BoundingBox {
  const hasBackgroundBox = Boolean(obj.backgroundFill && obj.backgroundFill !== 'transparent');
  const backgroundPad = hasBackgroundBox ? (obj.backgroundPadding ?? 4) : 0;
  const strokeWidth = obj.strokeWidth && obj.strokeWidth > 0 ? obj.strokeWidth : 0;
  const shadowDistance = strokeWidth > 0 ? (obj.shadowDistance ?? 0) : 0;
  const shadowBlur = shadowDistance > 0 ? (obj.shadowBlur ?? 2) : 0;
  // Canvas shadowBlur is a Gaussian kernel reach; pad for the full falloff.
  const overflow = backgroundPad + strokeWidth + shadowDistance + shadowBlur * 2;
  const centerX = obj.x + obj.width / 2;
  const centerY = obj.y + obj.height / 2;
  const rad = ((obj.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotatePoint = (localX: number, localY: number): Point => {
    const dx = localX - obj.width / 2;
    const dy = localY - obj.height / 2;
    return { x: centerX + dx * cos - dy * sin, y: centerY + dx * sin + dy * cos };
  };
  const isWarped = Boolean(obj.warpPreset && obj.warpPreset !== 'none' && obj.quadPoints);
  const points: Point[] = isWarped && obj.quadPoints
    // The warp scratch canvas clips content to the box, so the quad corners bound the paint.
    ? obj.quadPoints.map((point) => rotatePoint(point.x, point.y))
    : [
        rotatePoint(-overflow, -overflow),
        rotatePoint(obj.width + overflow, -overflow),
        rotatePoint(obj.width + overflow, obj.height + overflow),
        rotatePoint(-overflow, obj.height + overflow),
      ];
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const minX = Math.floor(Math.min(...xs)) - RASTERIZE_BOUNDS_MARGIN_PX;
  const minY = Math.floor(Math.min(...ys)) - RASTERIZE_BOUNDS_MARGIN_PX;
  const maxX = Math.ceil(Math.max(...xs)) + RASTERIZE_BOUNDS_MARGIN_PX;
  const maxY = Math.ceil(Math.max(...ys)) + RASTERIZE_BOUNDS_MARGIN_PX;
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

/**
 * Coherent gesture record tracking an active text box transform or stationary click.
 */
interface ActiveTextGesture {
  pointerId: number;
  targetId: string;
  handle: TransformHandle;
  initialTransform: TextObject;
  startClientPoint: Point; // in CSS screen pixels for deadzone
  startImagePoint: Point;  // in image coordinates for geometry
  latestDeltaX: number;
  latestDeltaY: number;
  latestShiftKey: boolean;
  hasMoved: boolean;
}

export interface StudioCanvasProps {
  originalImage: HTMLImageElement | null;
  cleanedImage: HTMLImageElement | null;
  jobId?: number;
}

export const StudioCanvas: React.FC<StudioCanvasProps> = ({
  originalImage,
  cleanedImage,
  jobId,
}) => {
  const { t } = useI18n();
  const jobIdRef = useRef<number | undefined>(jobId);
  useEffect(() => {
    jobIdRef.current = jobId;
  }, [jobId]);
  const containerRef = useRef<HTMLDivElement>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  const originalCanvasRef = useRef<HTMLCanvasElement>(null);
  const bgCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);

  const activeTool = useStudioStore((s) => s.activeTool);
  const zoom = useStudioStore((s) => s.zoom);
  const viewMode = useStudioStore((s) => s.viewMode ?? (s.isShowingOriginal ? 'original' : 'translated'));
  const hideBoxes = useStudioStore((s) => s.hideBoxes);
  const textObjects = useStudioStore((s) => s.textObjects);
  const selectedTextId = useStudioStore((s) => s.selectedTextId);
  const editingTextId = useStudioStore((s) => s.editingTextId);
  const clipboardStyle = useStudioStore((s) => s.clipboardStyle);
  const eraseSettings = useStudioStore((s) => s.eraseSettings);
  const paintSettings = useStudioStore((s) => s.paintSettings);
  const inpaintSettings = useStudioStore((s) => s.inpaintSettings);
  const ocrSettings = useStudioStore((s) => s.ocrSettings);
  const selectedInpaintEngineId = useStudioStore((s) => s.selectedInpaintEngineId);
  const imageLayers = useStudioStore((s) => s.imageLayers);
  const selectedImageLayerId = useStudioStore((s) => s.selectedImageLayerId);
  const layerTree = useStudioStore((s) => s.layerTree);
  const appearance = useStudioStore((s) => s.appearance);

  const brushEngineRef = useRef<BrushEngine>(new BrushEngine());
  const strokeOwnerRef = useRef<'erase' | 'paint' | 'inpaint' | 'ocr' | null>(null);
  const patternImageRef = useRef<HTMLImageElement | null>(null);
  const inlineTextareaRef = useRef<HTMLTextAreaElement>(null);
  const inlineInitialTextRef = useRef<TextObject[] | null>(null);
  const lastClickRef = useRef<{ time: number; id: string | null }>({ time: 0, id: null });
  const activeGestureRef = useRef<ActiveTextGesture | null>(null);
  const rafIdRef = useRef<number | null>(null);
  /** Timestamp of the last live resize refit; throttles solver runs to LIVE_REFIT_INTERVAL_MS. */
  const lastLiveRefitAtRef = useRef<number>(0);
  /** Layout produced by the last live refit, carried over between sampling ticks. */
  const lastLiveLayoutRef = useRef<TextObject | null>(null);
  const warpScratchCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [copiedOrigPill, setCopiedOrigPill] = useState(false);
  const [isPointerDown, setIsPointerDown] = useState(false);
  const [isSpacePanning, setIsSpacePanning] = useState(false);
  const [isAiProcessing, setIsAiProcessing] = useState(false);
  const aiProcessingRef = useRef(false);
  const [ocrFeedback, setOcrFeedback] = useState<string | null>(null);
  const [activeHandle, setActiveHandle] = useState<TransformHandle | null>(null);
  const [canvasCursor, setCanvasCursor] = useState<string>('default');
  const [inlineSelection, setInlineSelection] = useState<{ start: number; end: number } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    imageX: number;
    imageY: number;
    targetObj: TextObject | null;
  } | null>(null);

  const imageWidth = originalImage?.naturalWidth || cleanedImage?.naturalWidth || 800;
  const imageHeight = originalImage?.naturalHeight || cleanedImage?.naturalHeight || 1200;

  // Initialize and redraw background canvases
  useEffect(() => {
    const origCanvas = originalCanvasRef.current;
    if (origCanvas && originalImage && originalImage.complete && imageWidth > 0 && imageHeight > 0) {
      origCanvas.width = imageWidth;
      origCanvas.height = imageHeight;
      const oCtx = origCanvas.getContext('2d');
      if (oCtx) {
        oCtx.clearRect(0, 0, imageWidth, imageHeight);
        oCtx.drawImage(originalImage, 0, 0);
      }
    }

    const bgCanvas = bgCanvasRef.current;
    if (!bgCanvas || imageWidth <= 0 || imageHeight <= 0) return;

    bgCanvas.width = imageWidth;
    bgCanvas.height = imageHeight;
    const ctx = bgCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.clearRect(0, 0, imageWidth, imageHeight);
    if (cleanedImage && cleanedImage.complete) {
      ctx.drawImage(cleanedImage, 0, 0);
    } else if (originalImage && originalImage.complete) {
      ctx.drawImage(originalImage, 0, 0);
    }

    brushEngineRef.current.init(imageWidth, imageHeight);
  }, [cleanedImage, originalImage, imageWidth, imageHeight]);

  // Decode the uploaded paint pattern once per URL so BrushEngine can repeat it.
  useEffect(() => {
    const url = paintSettings.patternUrl;
    if (!url) {
      patternImageRef.current = null;
      return;
    }
    const img = new Image();
    let cancelled = false;
    img.onload = () => {
      if (!cancelled) patternImageRef.current = img;
    };
    img.onerror = () => {
      if (!cancelled) patternImageRef.current = null;
    };
    img.src = url;
    return () => {
      cancelled = true;
      if (patternImageRef.current === img) patternImageRef.current = null;
    };
  }, [paintSettings.patternUrl]);

  // Main redraw loop for overlay canvas (text objects, stickers, selection furniture)
  const redrawOverlay = useCallback(() => {
    const overlay = overlayCanvasRef.current;
    if (!overlay) return;

    // Avoid reallocating GPU texture backing store unless dimensions changed
    if (overlay.width !== imageWidth) overlay.width = imageWidth;
    if (overlay.height !== imageHeight) overlay.height = imageHeight;
    const ctx = overlay.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, imageWidth, imageHeight);

    // Only render stickers, text objects, and transform furniture in 'translated' presentation mode
    if (viewMode !== 'translated') {
      return;
    }

    // 1. Render overlay layers (stickers + text) in page layer-tree order via the shared renderer.
    const plan = resolveLayerRenderPlan(
      layerTree,
      { imageLayers, textObjects },
      { viewMode: 'translated', overlayOnly: true }
    );
    renderLayers(ctx, plan, { scratchCanvas: warpScratchCanvasRef.current });

    if (!hideBoxes && selectedImageLayerId) {
      const selectedLayer = imageLayers.find((layer) => layer.id === selectedImageLayerId);
      if (selectedLayer && selectedLayer.isVisible !== false) {
        ctx.save();
        ctx.strokeStyle = appearance.selectedBoxBorderColor;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(selectedLayer.x, selectedLayer.y, selectedLayer.width, selectedLayer.height);
        ctx.restore();
      }
    }

    // 2. Render transform furniture if not in hideBoxes mode
    if (!hideBoxes) {
      // Draw subtle dashed grey outline for unselected skipped dialogue boxes
      for (const obj of textObjects) {
        if (obj.isSkipped && obj.id !== selectedTextId && obj.isVisible !== false) {
          ctx.save();
          ctx.translate(obj.x, obj.y);
          if (obj.rotation) {
            const cx = obj.width / 2;
            const cy = obj.height / 2;
            ctx.translate(cx, cy);
            ctx.rotate((obj.rotation * Math.PI) / 180);
            ctx.translate(-cx, -cy);
          }
          ctx.strokeStyle = '#94a3b8';
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.strokeRect(0, 0, obj.width, obj.height);
          ctx.restore();
        }
      }

      const selectedObj = textObjects.find((t) => t.id === selectedTextId);
      if (selectedObj && selectedObj.isVisible !== false) {
        CanvasFurniture.drawSelectionFurniture(ctx, selectedObj, appearance.selectedBoxBorderColor, t);
      }
    }
  }, [imageWidth, imageHeight, textObjects, imageLayers, layerTree, selectedTextId, selectedImageLayerId, appearance, hideBoxes, viewMode, t]);

  useEffect(() => {
    redrawOverlay();
  }, [redrawOverlay]);

  // Canvas fillText never triggers webfont loads. CSS @font-face presets (Kites Comic,
  // CC Wild Words, Patrick Hand SC) stay unloaded until DOM text requests them, and
  // library faces register asynchronously after the first overlay paint. Without an
  // explicit load plus repaint, the first paint keeps fallback glyphs until selecting
  // a box renders DOM text in that family. Requested per text-object change so refonted
  // boxes repaint with their newly selected face.
  useEffect(() => {
    let cancelled = false;
    const stacks = textObjects.map((obj) => obj.fontFamily ?? '');
    void ensureFontsRegistered()
      .catch(() => {})
      .then(() => preloadFontFamilies(stacks))
      .then(() => {
        if (!cancelled) redrawOverlay();
      })
      .catch((err) => {
        console.warn('[StudioCanvas] Font preload repaint failed:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [textObjects, redrawOverlay]);

  /**
   * Commits the pending inline text edit as one undo entry and clears its baseline.
   * @param afterTexts Scene snapshot that represents the finished edit; defaults to live state.
   */
  const commitInlineEdit = useCallback((afterTexts?: TextObject[]) => {
    const baseline = inlineInitialTextRef.current;
    inlineInitialTextRef.current = null;
    if (!baseline) return;
    const current = afterTexts ?? studioStore.getState().textObjects;
    if (JSON.stringify(baseline) === JSON.stringify(current)) return;
    studioUndoStack.push({
      id: `inline-text-edit-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.editDialogueText'),
      textObjects: { before: baseline, after: current },
    });
  }, [t]);

  // Any store transition away from the edited object (sidebar Deselect/Add, layer panel,
  // toolbar, pointer selection, delete) must commit the pending inline edit synchronously
  // before the transition's own undo entry is pushed.
  useEffect(() => {
    let lastState = studioStore.getState();
    return studioStore.subscribe(() => {
      const nextState = studioStore.getState();
      const previousState = lastState;
      lastState = nextState;
      if (previousState.editingTextId && previousState.editingTextId !== nextState.editingTextId) {
        commitInlineEdit(previousState.textObjects);
      }
    });
  }, [commitInlineEdit]);

  /**
   * Ends inline editing, committing any pending text change; focus moving to sidebar or
   * toolbar formatting controls keeps the editor open.
   */
  const handleFinishInlineEdit = useCallback((e?: React.FocusEvent) => {
    if (e?.relatedTarget) {
      const target = e.relatedTarget as HTMLElement;
      if (target.closest('[data-studio-sidebar]') || target.closest('[data-studio-toolbar]')) {
        return;
      }
    }
    setInlineSelection(null);
    commitInlineEdit();
    studioStore.setState({ editingTextId: null });
  }, [commitInlineEdit]);

  /** Resolves whether a text object is locked in either the runtime scene or the layer tree. */
  const isTextObjectLocked = useCallback((id: string): boolean => {
    const state = studioStore.getState();
    const textObj = state.textObjects.find((item) => item.id === id);
    if (!textObj) return false;
    if (textObj.isLocked) return true;
    return findLayer(state.layerTree, textLayerId(id))?.locked === true;
  }, []);

  /** Builds brush options from live paint settings plus the decoded pattern image. */
  const buildPaintStrokeOptions = (): StrokeOptions => {
    const settings = studioStore.getState().paintSettings;
    return {
      shape: settings.shape,
      size: settings.size,
      feather: settings.feather,
      color: settings.color,
      paintMode: settings.mode,
      blurRadius: settings.blurRadius,
      patternImage: patternImageRef.current,
      patternScale: settings.patternScale,
    };
  };

  // Interactive dialogue box actions (reading live store to prevent stale closures)
  const handleDuplicateSelectedText = useCallback(() => {
    if (studioStore.getState().editingTextId) handleFinishInlineEdit();
    const liveTexts = studioStore.getState().textObjects;
    const selected = liveTexts.find((t) => t.id === selectedTextId);
    if (!selected) return;
    const cloned: TextObject = {
      ...selected,
      id: `bubble-${Date.now()}`,
      x: selected.x + 20,
      y: selected.y + 20,
    };
    const prev = [...liveTexts];
    const next = [...liveTexts, cloned];
    studioStore.setState({ textObjects: next, selectedTextId: cloned.id });
    studioUndoStack.push({
      id: `duplicate-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.duplicateTextBox'),
      textObjects: { before: prev, after: next },
    });
  }, [selectedTextId, t, handleFinishInlineEdit]);

  const handleDeleteSelectedText = useCallback(() => {
    if (!selectedTextId || isTextObjectLocked(selectedTextId)) return;
    if (studioStore.getState().editingTextId) handleFinishInlineEdit();
    const liveTexts = studioStore.getState().textObjects;
    const prev = [...liveTexts];
    const next = liveTexts.filter((t) => t.id !== selectedTextId);
    studioStore.setState({ textObjects: next, selectedTextId: null, editingTextId: null });
    studioUndoStack.push({
      id: `delete-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.deleteTextBox'),
      textObjects: { before: prev, after: next },
    });
  }, [selectedTextId, t, isTextObjectLocked, handleFinishInlineEdit]);

  const handleRasterizeText = useCallback(() => {
    if (!selectedTextId || isTextObjectLocked(selectedTextId)) return;
    if (studioStore.getState().editingTextId) handleFinishInlineEdit();
    const liveTexts = studioStore.getState().textObjects;
    const selected = liveTexts.find((t) => t.id === selectedTextId);
    if (!selected || selected.isArtwork || selected.isSkipped || selected.isVisible === false) return;
    const bgCanvas = bgCanvasRef.current;
    const bgCtx = bgCanvas?.getContext('2d', { willReadFrequently: true });
    if (!bgCanvas || !bgCtx) return;

    const bbox = getTextObjectPaintBounds(selected);
    const prePatch = BrushEngine.captureBoundingPatch(bgCtx, bbox);

    paintTextObject(bgCtx, selected, { scratchCanvas: warpScratchCanvasRef.current });
    const postPatch = BrushEngine.captureBoundingPatch(bgCtx, bbox);

    const prevTexts = [...liveTexts];
    const nextTexts = liveTexts.filter((t) => t.id !== selected.id);

    studioStore.setState({ textObjects: nextTexts, selectedTextId: null, editingTextId: null });
    studioUndoStack.push({
      id: `rasterize-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.rasterizeText'),
      rasterPatch: { before: prePatch, after: postPatch },
      textObjects: { before: prevTexts, after: nextTexts },
    });
  }, [selectedTextId, t, isTextObjectLocked, handleFinishInlineEdit]);

  const handleCopyStyle = useCallback(() => {
    const liveTexts = studioStore.getState().textObjects;
    const selected = liveTexts.find((t) => t.id === selectedTextId);
    if (!selected) return;
    const style = extractTypographyStyle(selected);
    studioStore.setState({ clipboardStyle: style });
  }, [selectedTextId]);

  const handlePasteStyle = useCallback(() => {
    const { clipboardStyle, textObjects: liveTexts } = studioStore.getState();
    if (!clipboardStyle || !selectedTextId) return;
    const target = liveTexts.find((t) => t.id === selectedTextId);
    if (!target) return;
    const prev = [...liveTexts];
    // Pasted styling must not replace the target's chosen editing engine.
    const { typesetMode: _clipboardMode, ...style } = clipboardStyle;
    const updated = applyTextObjectUpdates(target, style, studioStore.getState().globalTypesetMode);

    const next = liveTexts.map((t) => (t.id === selectedTextId ? updated : t));
    const state = studioStore.getState();
    let nextTree = state.layerTree;
    if (style.opacity !== undefined) {
      nextTree = setLayerOpacity(
        reconcileLayerTree(state.layerTree, { textObjects: next, imageLayers: state.imageLayers }),
        textLayerId(selectedTextId),
        style.opacity
      );
    }
    studioStore.setState({ textObjects: next, layerTree: nextTree });
    studioUndoStack.push({
      id: `paste-style-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.pasteStyle'),
      textObjects: { before: prev, after: next },
    });
  }, [selectedTextId, t]);

  const handleToggleBold = useCallback(() => {
    const liveTexts = studioStore.getState().textObjects;
    const selected = liveTexts.find((t) => t.id === selectedTextId);
    if (!selected) return;

    if (inlineSelection && inlineSelection.start !== inlineSelection.end) {
      const charStyles = [...(selected.charStyles || new Array(selected.text.length).fill(null))];
      const currentStartBold = charStyles[inlineSelection.start]?.bold ?? selected.bold;
      const nextBold = !currentStartBold;
      for (let i = inlineSelection.start; i < inlineSelection.end; i++) {
        charStyles[i] = { ...(charStyles[i] || {}), bold: nextBold };
      }
      const updated = applyTextObjectUpdates(selected, { charStyles }, studioStore.getState().globalTypesetMode);
      const prev = [...liveTexts];
      const next = liveTexts.map((t) => (t.id === selected.id ? updated : t));
      studioStore.setState({ textObjects: next });
      studioUndoStack.push({
        id: `format-bold-${Date.now()}`,
        timestamp: Date.now(),
        description: t('studio.undo.formatWordBold'),
        textObjects: { before: prev, after: next },
      });
    } else {
      const updated = applyTextObjectUpdates(selected, { bold: !selected.bold }, studioStore.getState().globalTypesetMode);
      const prev = [...liveTexts];
      const next = liveTexts.map((t) => (t.id === selected.id ? updated : t));
      studioStore.setState({ textObjects: next });
      studioUndoStack.push({
        id: `format-bold-${Date.now()}`,
        timestamp: Date.now(),
        description: t('studio.undo.toggleBoxBold'),
        textObjects: { before: prev, after: next },
      });
    }
  }, [selectedTextId, inlineSelection, t]);

  const handleToggleItalic = useCallback(() => {
    const liveTexts = studioStore.getState().textObjects;
    const selected = liveTexts.find((t) => t.id === selectedTextId);
    if (!selected) return;

    if (inlineSelection && inlineSelection.start !== inlineSelection.end) {
      const charStyles = [...(selected.charStyles || new Array(selected.text.length).fill(null))];
      const currentStartItalic = charStyles[inlineSelection.start]?.italic ?? selected.italic;
      const nextItalic = !currentStartItalic;
      for (let i = inlineSelection.start; i < inlineSelection.end; i++) {
        charStyles[i] = { ...(charStyles[i] || {}), italic: nextItalic };
      }
      const updated = applyTextObjectUpdates(selected, { charStyles }, studioStore.getState().globalTypesetMode);
      const prev = [...liveTexts];
      const next = liveTexts.map((t) => (t.id === selected.id ? updated : t));
      studioStore.setState({ textObjects: next });
      studioUndoStack.push({
        id: `format-italic-${Date.now()}`,
        timestamp: Date.now(),
        description: t('studio.undo.formatWordItalic'),
        textObjects: { before: prev, after: next },
      });
    } else {
      const updated = applyTextObjectUpdates(selected, { italic: !selected.italic }, studioStore.getState().globalTypesetMode);
      const prev = [...liveTexts];
      const next = liveTexts.map((t) => (t.id === selected.id ? updated : t));
      studioStore.setState({ textObjects: next });
      studioUndoStack.push({
        id: `format-italic-${Date.now()}`,
        timestamp: Date.now(),
        description: t('studio.undo.toggleBoxItalic'),
        textObjects: { before: prev, after: next },
      });
    }
  }, [selectedTextId, inlineSelection, t]);

  // Spacebar pan gesture & keyboard shortcut listeners
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        const target = e.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
        // Held Space fires repeat keydowns; cancel the browser scroll on every one.
        e.preventDefault();
        if (!e.repeat) setIsSpacePanning(true);
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedTextId) {
        const target = e.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
        e.preventDefault();
        handleDeleteSelectedText();
      }
      if (e.key === 'Enter' && selectedTextId && !editingTextId) {
        const target = e.target as HTMLElement;
        if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA' && !target.isContentEditable) {
          e.preventDefault();
          studioStore.setState({ editingTextId: selectedTextId });
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && selectedTextId) {
        e.preventDefault();
        handleDuplicateSelectedText();
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'b' && selectedTextId) {
        e.preventDefault();
        handleToggleBold();
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'i' && selectedTextId) {
        e.preventDefault();
        handleToggleItalic();
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'c' && selectedTextId) {
        e.preventDefault();
        handleCopyStyle();
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'v' && selectedTextId) {
        e.preventDefault();
        handlePasteStyle();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setIsSpacePanning(false);
      }
    };

    // Keyup is missed when the window loses focus or the tab hides mid-pan.
    const resetSpacePanning = () => setIsSpacePanning(false);

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', resetSpacePanning);
    document.addEventListener('visibilitychange', resetSpacePanning);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', resetSpacePanning);
      document.removeEventListener('visibilitychange', resetSpacePanning);
    };
  }, [selectedTextId, editingTextId, handleDeleteSelectedText, handleDuplicateSelectedText, handleCopyStyle, handlePasteStyle, handleToggleBold, handleToggleItalic]);

  // Global click & escape listener to close custom context menu
  useEffect(() => {
    const handleGlobalClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-studio-context-menu]')) {
        setContextMenu(null);
      }
    };
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', handleGlobalClick);
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('click', handleGlobalClick);
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, []);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const pt = getPointerImageCoords(e);
    const liveTexts = studioStore.getState().textObjects;
    let clicked: TextObject | null = null;
    for (let i = liveTexts.length - 1; i >= 0; i--) {
      if (liveTexts[i].isVisible === false) continue;
      if (CanvasFurniture.hitTestBody(pt, liveTexts[i])) {
        clicked = liveTexts[i];
        break;
      }
    }

    if (clicked) {
      studioStore.setState({ selectedTextId: clicked.id });
    }

    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      imageX: pt.x,
      imageY: pt.y,
      targetObj: clicked,
    });
  };

  const handleContextDownload = async (format: 'png' | 'jpeg' = 'png') => {
    const bgCanvas = bgCanvasRef.current;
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
    await downloadCanvasAsFile(compositeCanvas, `kites-translated.${format === 'jpeg' ? 'jpg' : 'png'}`, format);
    setContextMenu(null);
  };

  const handleContextCopyImage = async () => {
    const bgCanvas = bgCanvasRef.current;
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
    const ok = await copyCanvasToClipboard(compositeCanvas);
    setContextMenu(null);
    if (ok) {
      setOcrFeedback(t('studio.canvas.copiedImage'));
      setTimeout(() => setOcrFeedback(null), 2500);
    }
  };

  const handleContextAddBoxHere = () => {
    if (!contextMenu) return;
    if (studioStore.getState().editingTextId) handleFinishInlineEdit();
    const liveTexts = studioStore.getState().textObjects;
    const id = `bubble-${Date.now()}`;
    const newObj = prepareInitialTextObject({
      id,
      x: Math.round(contextMenu.imageX - 70),
      y: Math.round(contextMenu.imageY - 25),
      width: 140,
      height: 50,
      text: t('studio.common.newDialogue'),
      fontSize: 18,
      fontFamily: 'WildWords, CCWildWords, sans-serif',
      color: '#000000',
      strokeColor: '#ffffff',
      strokeWidth: 2,
      align: 'center',
      isVertical: false,
    });
    const prev = [...liveTexts];
    const next = [...liveTexts, newObj];
    studioStore.setState({ textObjects: next, selectedTextId: id, editingTextId: id });
    studioUndoStack.push({
      id: `add-box-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.addTextBox'),
      textObjects: { before: prev, after: next },
    });
    setContextMenu(null);
  };

  // Mouse wheel listener: natural scrolling vs cursor-centered zoom. Attached natively with
  // { passive: false } because React 19 registers wheel as a passive root listener, where
  // preventDefault() cannot cancel browser page zoom or Shift+wheel scrolling.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const containerRect = container.getBoundingClientRect();
        const mouseX = e.clientX - containerRect.left + container.scrollLeft;
        const mouseY = e.clientY - containerRect.top + container.scrollTop;
        const currentZoom = studioStore.getState().zoom;
        if (currentZoom <= 0) return;

        const factor = e.deltaY < 0 ? 1.15 : 0.85;
        const newZoom = Math.max(MIN_ZOOM_LEVEL, Math.min(MAX_ZOOM_LEVEL, currentZoom * factor));
        const ratio = newZoom / currentZoom;

        studioStore.setState({ zoom: newZoom });

        requestAnimationFrame(() => {
          if (containerRef.current) {
            containerRef.current.scrollLeft = mouseX * ratio - (e.clientX - containerRect.left);
            containerRef.current.scrollTop = mouseY * ratio - (e.clientY - containerRect.top);
          }
        });
      } else if (e.shiftKey) {
        e.preventDefault();
        container.scrollLeft += e.deltaY * 0.6;
      }
    };
    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, []);

  const getPointerImageCoords = (e: { clientX: number; clientY: number }): Point => {
    const overlay = overlayCanvasRef.current;
    if (!overlay) return { x: 0, y: 0 };
    return clientToImage(
      e.clientX,
      e.clientY,
      overlay.getBoundingClientRect(),
      imageWidth,
      imageHeight
    );
  };

  // Ensure any scheduled RAF is cancelled on component unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  /**
   * Computes the updated TextObject geometry and typeset reflow for an active gesture.
   * @param gesture - Initial object, transform handle, and current pointer deltas.
   * @param live - True for intermediate animation frames (sampled contour refit), false for the
   *               committed frame on pointer release (exact refit).
   * @returns Updated geometry, reflowed only when measured inputs changed.
   */
  const computeUpdatedTextObject = (gesture: ActiveTextGesture, live: boolean = false): TextObject => {    const { initialTransform, handle, latestDeltaX, latestDeltaY, latestShiftKey } = gesture;
    const updated = { ...initialTransform };

    if (handle === 'rot') {
      const centerX = initialTransform.x + initialTransform.width / 2;
      const centerY = initialTransform.y + initialTransform.height / 2;
      const initialMouseAngle = Math.atan2(gesture.startImagePoint.y - centerY, gesture.startImagePoint.x - centerX);
      const currentPtX = gesture.startImagePoint.x + latestDeltaX;
      const currentPtY = gesture.startImagePoint.y + latestDeltaY;
      const currentMouseAngle = Math.atan2(currentPtY - centerY, currentPtX - centerX);
      const deltaAngleDeg = ((currentMouseAngle - initialMouseAngle) * 180) / Math.PI;

      let deg = Math.round((initialTransform.rotation || 0) + deltaAngleDeg);
      deg = ((((deg % 360) + 540) % 360) - 180);

      if (latestShiftKey) {
        deg = Math.round(deg / 15) * 15;
        if (deg === 180 || deg === -180) deg = 180;
      } else {
        if (Math.abs(deg) <= 5) deg = 0;
        else if (Math.abs(deg - 90) <= 5) deg = 90;
        else if (Math.abs(deg + 90) <= 5) deg = -90;
        else if (Math.abs(Math.abs(deg) - 180) <= 5) deg = 180;
      }
      updated.rotation = deg;
    } else if (handle === 'font-size') {
      const rad = ((initialTransform.rotation || 0) * Math.PI) / 180;
      const localDeltaX = latestDeltaX * Math.cos(rad) + latestDeltaY * Math.sin(rad);
      const localDeltaY = -latestDeltaX * Math.sin(rad) + latestDeltaY * Math.cos(rad);
      const scaleStep = Math.round((localDeltaX - localDeltaY) * 0.25);
      const newFontSize = Math.max(6, Math.min(FONT_SIZE_SLIDER_MAX, Math.round(initialTransform.fontSize + scaleStep)));
      updated.fontSize = newFontSize;
    } else {
      const newBounds = computeRotatedBounds(initialTransform, handle, latestDeltaX, latestDeltaY);
      updated.x = newBounds.x;
      updated.y = newBounds.y;
      updated.width = newBounds.width;
      updated.height = newBounds.height;

      // Koharu 2D contour affine transform (crates/koharu-desktop/src/lib.rs:283-297):
      // The polygon contour scales with the bounding box, so the dashed outline stays locked to
      // the drag handles and the contour solver's chords grow/shrink with the new box. The text is
      // then re-fitted inside that new contour every sampling tick (see LIVE_REFIT_INTERVAL_MS),
      // which is what makes the glyphs grow into the enlarged balloon. Scaling is recomputed from
      // the gesture-start baseline each frame, so it never ratchets across a drag.
      const baseContour = initialTransform.originalContourPoints ?? initialTransform.contourPoints;
      const baseW = initialTransform.detectedWidth ?? initialTransform.width;
      const baseH = initialTransform.detectedHeight ?? initialTransform.height;
      if (baseContour && baseContour.length >= 3 && baseW > 0 && baseH > 0) {
        const scaleX = newBounds.width / baseW;
        const scaleY = newBounds.height / baseH;
        updated.contourPoints = baseContour.map((p) => ({
          x: Math.round(p.x * scaleX),
          y: Math.round(p.y * scaleY),
        }));
        updated.originalContourPoints = baseContour;
        updated.detectedWidth = baseW;
        updated.detectedHeight = baseH;
      }
      // Warp quads live in the box's local coordinates, so a resize scales them from the
      // gesture-start baseline to keep the warped text locked to the new box.
      const baseQuad = initialTransform.quadPoints;
      if (baseQuad && initialTransform.width > 0 && initialTransform.height > 0) {
        const quadScaleX = newBounds.width / initialTransform.width;
        const quadScaleY = newBounds.height / initialTransform.height;
        updated.quadPoints = baseQuad.map((p) => ({
          x: p.x * quadScaleX,
          y: p.y * quadScaleY,
        })) as TextObject['quadPoints'];
      }
    }

    // Live gestures re-fit at a fixed sample rate instead of once per animation frame. The
    // solver is a binary search over font sizes with a contour DP pass per candidate, so 60
    // solves/second stutters on long dialogue. Between samples the frame and contour keep
    // following the pointer while the previous measured layout is carried over; release always
    // fits the exact final frame.
    const isResizeHandle = handle !== 'move' && handle !== 'rot' && handle !== 'font-size';
    const sampled = live && isResizeHandle && lastLiveLayoutRef.current !== null
      && performance.now() - lastLiveRefitAtRef.current < LIVE_REFIT_INTERVAL_MS;
    if (sampled) {
      const carried = lastLiveLayoutRef.current!;
      return {
        ...updated,
        lines: carried.lines,
        fontSize: carried.fontSize,
        positionedLines: carried.positionedLines,
        roundFit: carried.roundFit,
      };
    }
    if (live) lastLiveRefitAtRef.current = performance.now();

    const result = applyTextObjectUpdates(
      initialTransform, updated, studioStore.getState().globalTypesetMode
    );
    if (live) lastLiveLayoutRef.current = result;
    return result;
  };

  /**
   * Applies the latest transformed TextObject into the Zustand store on animation frames.
   */
  const applyTransformFrame = useCallback(() => {
    const gesture = activeGestureRef.current;
    if (!gesture || !gesture.hasMoved) return;
    const updated = computeUpdatedTextObject(gesture, true);
    studioStore.setState((state) => ({
      textObjects: state.textObjects.map((t) => (t.id === updated.id ? updated : t)),
    }));
  }, []);

  // Pointer Down
  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || aiProcessingRef.current || isAiProcessing) return;
    if (!ToolViewModePolicy.isToolAllowed(activeTool, viewMode)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = getPointerImageCoords(e);
    setIsPointerDown(true);

    if (isSpacePanning) {
      return;
    }

    if (studioStore.getState().editingTextId) {
      handleFinishInlineEdit();
    }

    const bgCanvas = bgCanvasRef.current;
    const bgCtx = bgCanvas?.getContext('2d', { willReadFrequently: true });

    // Erase / Restore Brush
    if (activeTool === 'erase' && bgCtx) {
      brushEngineRef.current.saveSnapshot(bgCtx);
      brushEngineRef.current.beginStroke(pt, {
        shape: eraseSettings.shape,
        size: eraseSettings.size,
        feather: eraseSettings.feather,
      });
      strokeOwnerRef.current = 'erase';

      const sourceImage: CanvasImageSource =
        eraseSettings.source === 'original' && originalImage
          ? originalImage
          : ((cleanedImage || bgCanvas) as CanvasImageSource);
      if (sourceImage) {
        brushEngineRef.current.applyEraseRestore(bgCtx, sourceImage, eraseSettings.feather);
      }
      return;
    }

    // Paint Brush
    if (activeTool === 'paint' && bgCtx) {
      brushEngineRef.current.saveSnapshot(bgCtx);
      const paintOptions = buildPaintStrokeOptions();
      brushEngineRef.current.beginStroke(pt, paintOptions);
      strokeOwnerRef.current = 'paint';
      brushEngineRef.current.applyPaint(bgCtx, paintOptions);
      return;
    }

    // Inpaint / OCR Mask Brush
    if (activeTool === 'inpaint' || activeTool === 'ocr') {
      const brushSize = activeTool === 'inpaint' ? inpaintSettings.size : ocrSettings.size;
      const brushShape = activeTool === 'inpaint' ? inpaintSettings.shape : ocrSettings.shape;
      brushEngineRef.current.beginStroke(pt, {
        shape: brushShape,
        size: brushSize,
        feather: 0,
      });
      strokeOwnerRef.current = activeTool;

      const overlay = overlayCanvasRef.current;
      const ctx = overlay?.getContext('2d');
      if (ctx) {
        ctx.fillStyle = activeTool === 'inpaint' ? 'rgba(239, 68, 68, 0.4)' : 'rgba(244, 63, 94, 0.4)';
        if (brushShape === 'square') {
          ctx.fillRect(pt.x - brushSize / 2, pt.y - brushSize / 2, brushSize, brushSize);
        } else {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, brushSize / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      return;
    }

    // Select & Transform Tool
    if (activeTool === 'select' || activeTool === 'text') {
      const liveTexts = studioStore.getState().textObjects;
      const selectedObj = liveTexts.find((t) => t.id === selectedTextId);

      if (selectedObj && !hideBoxes && !isTextObjectLocked(selectedObj.id)) {
        const handle = CanvasFurniture.hitTestHandles(pt, selectedObj);
        if (handle) {
          // A new drag owns its own layout sampling; never serve a previous gesture memo.
          resetContourFitMemo();
          lastLiveLayoutRef.current = null;
          lastLiveRefitAtRef.current = 0;
          activeGestureRef.current = {
            pointerId: e.pointerId,
            targetId: selectedObj.id,
            handle,
            initialTransform: { ...selectedObj },
            startClientPoint: { x: e.clientX, y: e.clientY },
            startImagePoint: pt,
            latestDeltaX: 0,
            latestDeltaY: 0,
            latestShiftKey: e.shiftKey,
            hasMoved: false,
          };
          setActiveHandle(handle);
          return;
        }
      }

      let clickedObj: TextObject | null = null;
      for (let i = liveTexts.length - 1; i >= 0; i--) {
        if (liveTexts[i].isVisible === false) continue;
        if (CanvasFurniture.hitTestBody(pt, liveTexts[i])) {
          clickedObj = liveTexts[i];
          break;
        }
      }

      if (clickedObj) {
        // If clicking another object while editing, dismiss previous edit
        if (editingTextId && editingTextId !== clickedObj.id) {
          studioStore.setState({ editingTextId: null, selectedTextId: clickedObj.id });
        } else if (selectedTextId !== clickedObj.id) {
          studioStore.setState({ selectedTextId: clickedObj.id });
        }

        // Locked text objects can be selected, but cannot be moved or transformed
        if (isTextObjectLocked(clickedObj.id)) {
          activeGestureRef.current = null;
          setActiveHandle(null);
          return;
        }

        // Arm 'move' handle for dragging. Double-click to edit is deferred to pointerup
        // when no movement occurs, so immediate or fast 2nd-click dragging never freezes!
        activeGestureRef.current = {
          pointerId: e.pointerId,
          targetId: clickedObj.id,
          handle: 'move',
          initialTransform: { ...clickedObj },
          startClientPoint: { x: e.clientX, y: e.clientY },
          startImagePoint: pt,
          latestDeltaX: 0,
          latestDeltaY: 0,
          latestShiftKey: e.shiftKey,
          hasMoved: false,
        };
        setActiveHandle('move');
        return;
      }

      // Clicked outside text objects
      activeGestureRef.current = null;
      setActiveHandle(null);
      lastClickRef.current = { time: 0, id: null };

      if (editingTextId) {
        studioStore.setState({ editingTextId: null, inlineSelection: null });
        setInlineSelection(null);
      }

      // If a text bubble is currently selected, clicking empty space deselects it
      if (selectedTextId) {
        studioStore.setState({ selectedTextId: null, inlineSelection: null });
        setInlineSelection(null);
        return;
      }

      return;
    }
  };

  // Pointer Move
  const handlePointerMove = (e: React.PointerEvent) => {
    const pt = getPointerImageCoords(e);

    if (isPointerDown && isSpacePanning) {
      if (containerRef.current) {
        containerRef.current.scrollLeft -= e.movementX;
        containerRef.current.scrollTop -= e.movementY;
      }
      return;
    }

    if (!isPointerDown) {
      if (activeTool === 'select' || activeTool === 'text') {
        const liveTexts = studioStore.getState().textObjects;
        const selectedObj = liveTexts.find((t) => t.id === selectedTextId);
        if (selectedObj && !hideBoxes) {
          const handle = CanvasFurniture.hitTestHandles(pt, selectedObj);
          if (handle) {
            setCanvasCursor(getHandleCursor(handle, selectedObj.rotation));
            return;
          }
        }
        for (let i = liveTexts.length - 1; i >= 0; i--) {
          if (liveTexts[i].isVisible === false) continue;
          if (CanvasFurniture.hitTestBody(pt, liveTexts[i])) {
            setCanvasCursor('move');
            return;
          }
        }
        setCanvasCursor('default');
      }
      return;
    }

    const bgCanvas = bgCanvasRef.current;
    const bgCtx = bgCanvas?.getContext('2d', { willReadFrequently: true });

    // Erase / Restore Brush Drag
    if (activeTool === 'erase' && bgCtx && strokeOwnerRef.current === 'erase') {
      brushEngineRef.current.extendStroke(pt, {
        shape: eraseSettings.shape,
        size: eraseSettings.size,
        feather: eraseSettings.feather,
      });

      const sourceImage: CanvasImageSource =
        eraseSettings.source === 'original' && originalImage
          ? originalImage
          : ((cleanedImage || bgCanvas) as CanvasImageSource);
      if (sourceImage) {
        brushEngineRef.current.applyEraseRestore(bgCtx, sourceImage, eraseSettings.feather);
      }
      return;
    }

    // Paint Brush Drag
    if (activeTool === 'paint' && bgCtx && strokeOwnerRef.current === 'paint') {
      const paintOptions = buildPaintStrokeOptions();
      brushEngineRef.current.extendStroke(pt, paintOptions);
      brushEngineRef.current.applyPaint(bgCtx, paintOptions);
      return;
    }

    // Inpaint / OCR Brush Drag (draws preview mask on overlay)
    if ((activeTool === 'inpaint' || activeTool === 'ocr') && strokeOwnerRef.current === activeTool) {
      const brushSize = activeTool === 'inpaint' ? inpaintSettings.size : ocrSettings.size;
      const brushShape = activeTool === 'inpaint' ? inpaintSettings.shape : ocrSettings.shape;
      brushEngineRef.current.extendStroke(pt, {
        shape: brushShape,
        size: brushSize,
        feather: 0,
      });

      const overlay = overlayCanvasRef.current;
      const ctx = overlay?.getContext('2d');
      if (ctx) {
        ctx.fillStyle = activeTool === 'inpaint' ? 'rgba(239, 68, 68, 0.4)' : 'rgba(244, 63, 94, 0.4)';
        if (brushShape === 'square') {
          ctx.fillRect(pt.x - brushSize / 2, pt.y - brushSize / 2, brushSize, brushSize);
        } else {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, brushSize / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      return;
    }

    // Transform Selected Text Object
    const gesture = activeGestureRef.current;
    if ((activeTool === 'select' || activeTool === 'text') && gesture && gesture.pointerId === e.pointerId) {
      const clientDx = e.clientX - gesture.startClientPoint.x;
      const clientDy = e.clientY - gesture.startClientPoint.y;

      // 3px deadzone threshold in CSS screen pixels
      if (!gesture.hasMoved) {
        if (Math.hypot(clientDx, clientDy) < 3) {
          return;
        }
        gesture.hasMoved = true;
      }

      gesture.latestDeltaX = pt.x - gesture.startImagePoint.x;
      gesture.latestDeltaY = pt.y - gesture.startImagePoint.y;
      gesture.latestShiftKey = e.shiftKey;

      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(() => {
          rafIdRef.current = null;
          applyTransformFrame();
        });
      }
      return;
    }
  };

  // Pointer Up
  const handlePointerUp = async () => {
    if (!isPointerDown || aiProcessingRef.current) return;
    setIsPointerDown(false);

    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

    const bgCanvas = bgCanvasRef.current;
    const bgCtx = bgCanvas?.getContext('2d', { willReadFrequently: true });
    const strokeOwner = strokeOwnerRef.current;
    strokeOwnerRef.current = null;

    // Erase or Paint stroke undo patch
    if (strokeOwner === 'erase' || strokeOwner === 'paint') {
      if (bgCtx) {
        const feather = strokeOwner === 'erase' ? eraseSettings.feather : paintSettings.feather;
        const blurRadius =
          strokeOwner === 'paint' && paintSettings.mode === 'blur' ? paintSettings.blurRadius : 0;
        const bbox = brushEngineRef.current.endStroke(feather, blurRadius);
        const snapshotCanvas = brushEngineRef.current.getSnapshotCanvas();
        const snapshotCtx = snapshotCanvas?.getContext('2d');

        if (snapshotCtx && bbox.width > 0 && bbox.height > 0) {
          const beforePatch = BrushEngine.captureBoundingPatch(snapshotCtx, bbox);
          const postStrokePatch = BrushEngine.captureBoundingPatch(bgCtx, bbox);

          studioUndoStack.push({
            id: `stroke-${Date.now()}`,
            timestamp: Date.now(),
            description: t(strokeOwner === 'erase' ? 'studio.undo.eraseRestoreStroke' : 'studio.undo.paintStroke'),
            rasterPatch: {
              before: beforePatch,
              after: postStrokePatch,
            },
          });
        }
      }
      return;
    }

    // Finalize Live AI Inpaint
    if (strokeOwner === 'inpaint' && bgCanvas && bgCtx) {
      const bbox = brushEngineRef.current.endStroke(0);
      if (bbox.width <= 5 || bbox.height <= 5) return;

      // 1. Immediately redraw overlay so the user-drawn live red brush preview is cleared
      // and not accidentally baked into the inpaint source crop.
      redrawOverlay();

      // 2. Ensure sufficient surrounding context for inpainting models (minimum 128px patch)
      const minContextSize = 128;
      const targetW = Math.max(minContextSize, bbox.width + 48);
      const targetH = Math.max(minContextSize, bbox.height + 48);
      const centerX = bbox.x + bbox.width / 2;
      const centerY = bbox.y + bbox.height / 2;
      const cropX = Math.max(0, Math.min(imageWidth - targetW, Math.floor(centerX - targetW / 2)));
      const cropY = Math.max(0, Math.min(imageHeight - targetH, Math.floor(centerY - targetH / 2)));
      const cropW = Math.min(imageWidth - cropX, targetW);
      const cropH = Math.min(imageHeight - cropY, targetH);
      const paddedBbox: BoundingBox = { x: cropX, y: cropY, width: cropW, height: cropH };

      // 3. Extract source crop AFTER overlay is cleanly redrawn
      const patchCanvas = StudioSourceSampler.extractCrop(
        inpaintSettings.source,
        paddedBbox,
        {
          originalImage,
          backgroundCanvas: bgCanvas,
          overlayCanvas: overlayCanvasRef.current,
          textObjects,
          imageLayers,
          layerTree,
          isOverlayRendered: viewMode === 'translated',
        }
      );

      const dabCanvas = brushEngineRef.current.getDabCanvas();
      const maskCanvas = document.createElement('canvas');
      maskCanvas.width = cropW;
      maskCanvas.height = cropH;
      const maskCtx = maskCanvas.getContext('2d');
      if (maskCtx && dabCanvas) {
        maskCtx.drawImage(dabCanvas, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);
      } else {
        maskCtx?.fillRect(0, 0, cropW, cropH);
      }

      const preInpaintPatch = BrushEngine.captureBoundingPatch(bgCtx, paddedBbox);

      setIsAiProcessing(true);
      try {
        const inpaintedImg = await requestStudioInpaint(
          patchCanvas,
          maskCanvas,
          paddedBbox,
          selectedInpaintEngineId
        );
        if (jobIdRef.current !== jobId) {
          console.log('[StudioCanvas] Page switched during inpaint; discarding stale result.');
          return;
        }

        // Option B (donor-parity): Composite inpainted result through the user's stroke mask.
        // Only pixels directly underneath the circle or square brush strokes are updated on bgCtx,
        // leaving the surrounding context pixels untouched.
        const blendCanvas = document.createElement('canvas');
        blendCanvas.width = cropW;
        blendCanvas.height = cropH;
        const blendCtx = blendCanvas.getContext('2d');
        if (blendCtx) {
          blendCtx.drawImage(inpaintedImg, 0, 0, cropW, cropH);
          blendCtx.globalCompositeOperation = 'destination-in';
          blendCtx.drawImage(maskCanvas, 0, 0);
          bgCtx.drawImage(blendCanvas, cropX, cropY);
        } else {
          bgCtx.drawImage(inpaintedImg, cropX, cropY, cropW, cropH);
        }
        const postInpaintPatch = BrushEngine.captureBoundingPatch(bgCtx, paddedBbox);

        studioUndoStack.push({
          id: `inpaint-${Date.now()}`,
          timestamp: Date.now(),
          description: t('studio.undo.liveAiInpaint'),
          rasterPatch: {
            before: preInpaintPatch,
            after: postInpaintPatch,
          },
        });
      } catch (err) {
        console.error('[Studio] Inpaint request failed:', err);
      } finally {
        setIsAiProcessing(false);
      }
      return;
    }

    // Finalize Live AI Re-OCR Area
    if (strokeOwner === 'ocr' && bgCanvas && bgCtx) {
      const bbox = brushEngineRef.current.endStroke(0);
      if (bbox.width <= 8 || bbox.height <= 8) return;

      redrawOverlay();
      setOcrFeedback(null);
      aiProcessingRef.current = true;
      setIsAiProcessing(true);
      try {
        const crops = createStudioOcrCrops(
          originalImage,
          bgCanvas,
          overlayCanvasRef.current,
          bbox,
          ocrSettings.scanSource,
          {
            textObjects,
            imageLayers,
            layerTree,
            isOverlayRendered: viewMode === 'translated',
          }
        );
        const paddedBbox = crops.bounds;
        const preOcrPatch = ocrSettings.inpaint
          ? BrushEngine.captureBoundingPatch(bgCtx, paddedBbox) : undefined;
        const result = await requestStudioOcr(crops.recognition, paddedBbox, {
          ...resolveStudioOperationOverrides(studioStore.getState()),
          translate: ocrSettings.translate,
          inpaint: ocrSettings.inpaint,
          backgroundPatchBase64: ocrSettings.inpaint ? crops.background.toDataURL('image/png') : undefined,
          jobId,
        });
        if (jobIdRef.current !== jobId) {
          console.log('[StudioCanvas] Page switched during OCR; discarding stale result.');
          return;
        }
        if (result.textObjects.length === 0) {
          setOcrFeedback(t('studio.canvas.noTextFound'));
          return;
        }
        if (ocrSettings.inpaint) {
          bgCtx.drawImage(result.inpaintedImage, paddedBbox.x, paddedBbox.y, paddedBbox.width, paddedBbox.height);
        }
        const postOcrPatch = ocrSettings.inpaint
          ? BrushEngine.captureBoundingPatch(bgCtx, paddedBbox) : undefined;

        const prevTexts = [...studioStore.getState().textObjects];
        const nextTexts = [...prevTexts, ...result.textObjects];
        studioStore.setState({
          textObjects: nextTexts,
          selectedTextId: result.textObjects[0].id,
        });
        setOcrFeedback(t('studio.canvas.recognizedBoxes', { count: result.textObjects.length }));
        studioUndoStack.push({
          id: `ocr-${Date.now()}`,
          timestamp: Date.now(),
          description: t('studio.undo.liveAiReOcr'),
          ...(preOcrPatch && postOcrPatch ? { rasterPatch: { before: preOcrPatch, after: postOcrPatch } } : {}),
          textObjects: { before: prevTexts, after: nextTexts },
        });
      } catch (err) {
        console.error('[Studio] OCR request failed:', err);
        setOcrFeedback(err instanceof Error ? err.message : t('studio.canvas.ocrFailed'));
      } finally {
        aiProcessingRef.current = false;
        setIsAiProcessing(false);
      }
      return;
    }

    // Transform Text Box / Click / Double Click resolution
    const gesture = activeGestureRef.current;
    if ((activeTool === 'select' || activeTool === 'text') && gesture) {
      if (gesture.hasMoved) {
        // Synchronously commit the exact final frame (no sampling window, no memo).
        const finalUpdated = computeUpdatedTextObject(gesture, false);
        resetContourFitMemo();
        lastLiveLayoutRef.current = null;
        const currentList = studioStore.getState().textObjects;
        const nextList = currentList.map((t) => (t.id === finalUpdated.id ? finalUpdated : t));
        studioStore.setState({ textObjects: nextList });

        // Dragging invalidates double-click timer
        lastClickRef.current = { time: 0, id: null };

        if (JSON.stringify(finalUpdated) !== JSON.stringify(gesture.initialTransform)) {
          const prev = nextList.map((t) => (t.id === gesture.initialTransform.id ? gesture.initialTransform : t));
          const actionDesc = t(
            gesture.handle === 'move'
              ? 'studio.undo.moveTextBox'
              : gesture.handle === 'rot'
              ? 'studio.undo.rotateTextBox'
              : gesture.handle === 'font-size'
              ? 'studio.undo.scaleFontSize'
              : gesture.handle === 'wrap'
              ? 'studio.undo.wrapTextLines'
              : 'studio.undo.resizeReflowTextBox'
          );

          studioUndoStack.push({
            id: `transform-${Date.now()}`,
            timestamp: Date.now(),
            description: actionDesc,
            textObjects: { before: prev, after: nextList },
          });
        }
      } else {
        // Pointer did NOT move beyond 3px deadzone: it was a stationary click!
        const now = Date.now();
        const isDoubleClick =
          lastClickRef.current.id === gesture.targetId && now - lastClickRef.current.time < 350;

        if (isDoubleClick) {
          lastClickRef.current = { time: 0, id: null };
          studioStore.setState({
            selectedTextId: gesture.targetId,
            editingTextId: gesture.targetId,
          });
        } else {
          lastClickRef.current = { time: now, id: gesture.targetId };
          studioStore.setState({
            selectedTextId: gesture.targetId,
          });
        }
      }

      activeGestureRef.current = null;
      setActiveHandle(null);
      return;
    }

    activeGestureRef.current = null;
    setActiveHandle(null);
  };

  /**
   * Cancels any active gesture, rolls back transform if moved, and resets pointer state.
   */
  const handlePointerCancel = () => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    const strokeOwner = strokeOwnerRef.current;
    strokeOwnerRef.current = null;
    if (strokeOwner === 'erase' || strokeOwner === 'paint') {
      const bgCanvas = bgCanvasRef.current;
      const bgCtx = bgCanvas?.getContext('2d', { willReadFrequently: true });
      const snapshotCanvas = brushEngineRef.current.getSnapshotCanvas();
      if (bgCtx && snapshotCanvas) {
        bgCtx.drawImage(snapshotCanvas, 0, 0);
      }
      brushEngineRef.current.cancelStroke();
    } else if (strokeOwner === 'inpaint' || strokeOwner === 'ocr') {
      brushEngineRef.current.cancelStroke();
      redrawOverlay();
    }
    const gesture = activeGestureRef.current;
    if (gesture && gesture.hasMoved) {
      // Roll back store to initialTransform
      studioStore.setState((state) => ({
        textObjects: state.textObjects.map((t) =>
          t.id === gesture.initialTransform.id ? gesture.initialTransform : t
        ),
      }));
    }
    activeGestureRef.current = null;
    // The cancelled gesture's carried layout must not leak into the next interaction.
    resetContourFitMemo();
    lastLiveLayoutRef.current = null;
    lastLiveRefitAtRef.current = 0;
    setIsPointerDown(false);
    setActiveHandle(null);
  };

  /**
   * Double-click handler to prevent default browser behavior.
   * Double-click detection is safely handled in handlePointerUp when no drag movement occurred.
   */
  const handleDoubleClick = (e: React.MouseEvent) => {
    e.preventDefault();
  };

  // Focus inline textarea and place caret at end when inline editing mode activates
  useEffect(() => {
    if (editingTextId && inlineTextareaRef.current) {
      const textarea = inlineTextareaRef.current;
      textarea.focus();
      const len = textarea.value.length;
      textarea.setSelectionRange(len, len);
    }
  }, [editingTextId]);

  /**
   * Reflows an actual inline text edit using the object's mode or global editing default.
   * @param newText - Changed textarea text; unchanged display text is ignored.
   * @returns Nothing; updates the live text list and captures its undo baseline.
   */
  const handleInlineTextChange = (newText: string) => {
    if (!editingTextId) return;
    const { textObjects: liveTexts, globalTypesetMode } = studioStore.getState();
    const currentObj = liveTexts.find((t) => t.id === editingTextId);
    if (!currentObj) return;
    const displayedText = !currentObj.text.includes('\n') && currentObj.lines && currentObj.lines.length > 1
      ? currentObj.lines.join('\n') : currentObj.text;
    if (newText === displayedText) return;
    if (!inlineInitialTextRef.current) {
      inlineInitialTextRef.current = [...liveTexts];
    }
    const updated = applyTextObjectUpdates(currentObj, { text: newText }, globalTypesetMode);
    const next = liveTexts.map((t) => t.id === editingTextId ? updated : t);
    studioStore.setState({ textObjects: next });
  };

  const handleAddNewEmptyTextBox = () => {
    if (studioStore.getState().editingTextId) handleFinishInlineEdit();
    const liveTexts = studioStore.getState().textObjects;
    const id = `bubble-${Date.now()}`;
    const selected = liveTexts.find((t) => t.id === selectedTextId);
    const newObj = prepareInitialTextObject({
      id,
      x: selected ? Math.round(selected.x + 30) : Math.round(imageWidth / 2 - 70),
      y: selected ? Math.round(selected.y + 30) : Math.round(imageHeight / 2 - 25),
      width: 140,
      height: 50,
      text: t('studio.common.newDialogue'),
      originalText: undefined,
      fontSize: 18,
      fontFamily: 'WildWords, CCWildWords, sans-serif',
      color: '#000000',
      strokeColor: '#ffffff',
      strokeWidth: 2,
      align: 'center',
      isVertical: false,
    });
    const prev = [...liveTexts];
    const next = [...liveTexts, newObj];
    studioStore.setState({ textObjects: next, selectedTextId: id, editingTextId: null });
    studioUndoStack.push({
      id: `add-empty-box-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.addEmptyTextBox'),
      textObjects: { before: prev, after: next },
    });
  };

  // Compute screen coordinates for floating action pill (accounting for rotation)
  const selectedObj = textObjects.find((t) => t.id === selectedTextId);
  const editingObj = textObjects.find((t) => t.id === editingTextId);

  let pillPos: Point | null = null;
  let pillBottomPos: Point | null = null;

  if (selectedObj && overlayCanvasRef.current) {
    const cx = selectedObj.x + selectedObj.width / 2;
    const cy = selectedObj.y + selectedObj.height / 2;
    const w = selectedObj.width;
    const h = selectedObj.height;
    const rad = ((selectedObj.rotation || 0) * Math.PI) / 180;

    // 4 corners + rotation nub in local space relative to center
    const localPts = [
      { x: -w / 2, y: -h / 2 },
      { x: w / 2, y: -h / 2 },
      { x: w / 2, y: h / 2 },
      { x: -w / 2, y: h / 2 },
      { x: 0, y: -h / 2 - 28 }, // rotation handle nub
    ];

    let minY = Infinity;
    let maxY = -Infinity;
    for (const pt of localPts) {
      const worldY = cy + pt.x * Math.sin(rad) + pt.y * Math.cos(rad);
      if (worldY < minY) minY = worldY;
      if (worldY > maxY) maxY = worldY;
    }

    const rect = overlayCanvasRef.current.getBoundingClientRect();
    pillPos = imageToClient(cx, minY, rect, imageWidth, imageHeight);
    pillBottomPos = imageToClient(cx, maxY, rect, imageWidth, imageHeight);
  }

  const isSelectedLocked = Boolean(
    selectedObj && (selectedObj.isLocked || findLayer(layerTree, textLayerId(selectedObj.id))?.locked)
  );
  const isSelectedNonRenderable = Boolean(
    selectedObj && (selectedObj.isArtwork || selectedObj.isSkipped || selectedObj.isVisible === false)
  );
  const isRasterizeDisabled = isSelectedLocked || isSelectedNonRenderable;
  const contextTargetLocked = Boolean(
    contextMenu?.targetObj &&
      (contextMenu.targetObj.isLocked ||
        findLayer(layerTree, textLayerId(contextMenu.targetObj.id))?.locked)
  );

  return (
    <div
      ref={containerRef}
      data-studio-canvas-container="true"
      className={`relative flex flex-1 min-h-0 overflow-auto p-4 w-full h-full bg-[#0a0c12] select-none ${
        isSpacePanning ? 'cursor-grab active:cursor-grabbing' : ''
      }`}
    >
      {/* Centered Canvas Spacer: m-auto architecture */}
      <div
        ref={spacerRef}
        style={{
          width: `${imageWidth * zoom}px`,
          height: `${imageHeight * zoom}px`,
        }}
        className="relative block shrink-0 m-auto select-none"
      >
        {/* Pristine original image canvas (visible when viewMode is 'original') */}
        <canvas
          ref={originalCanvasRef}
          onContextMenu={handleContextMenu}
          style={{
            width: `${imageWidth * zoom}px`,
            height: `${imageHeight * zoom}px`,
            display: viewMode === 'original' ? 'block' : 'none',
          }}
          className="block absolute top-0 left-0 shadow-2xl rounded-sm"
        />

        {/* Working background raster canvas (cleaned/painted artwork; visible in 'inpainted' and 'translated' modes) */}
        <canvas
          ref={bgCanvasRef}
          onContextMenu={handleContextMenu}
          data-studio-working-background="true"
          id="studio-working-background"
          style={{
            width: `${imageWidth * zoom}px`,
            height: `${imageHeight * zoom}px`,
            display: viewMode !== 'original' ? 'block' : 'none',
          }}
          className="block absolute top-0 left-0 shadow-2xl rounded-sm"
        />

        {/* Live overlay canvas for text, stickers, furniture, and brush feedback (always active for pointer events and brush previews) */}
        <canvas
          ref={overlayCanvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onDoubleClick={handleDoubleClick}
          onContextMenu={handleContextMenu}
          style={{
            width: `${imageWidth * zoom}px`,
            height: `${imageHeight * zoom}px`,
            display: 'block',
            cursor: isPointerDown && activeHandle === 'rot' ? 'grabbing' : canvasCursor,
          }}
          className="block absolute top-0 left-0"
        />

        {/* Layer 4: Direct In-Place Text Editor Overlay */}
        {editingTextId && editingObj && viewMode === 'translated' && (() => {
          const scaledFontSize = editingObj.fontSize * zoom;
          const lineSpacing = editingObj.lineSpacing ?? 1.2;
          const scaledLineHeight = scaledFontSize * lineSpacing;
          const lineCount = Math.max(
            1,
            editingObj.lines && editingObj.lines.length > 0
              ? editingObj.lines.length
              : editingObj.text.split('\n').length
          );
          const contentHeight = lineCount * scaledLineHeight;
          const totalBoxHeight = editingObj.height * zoom;
          const verticalPadding = Math.max(0, Math.floor((totalBoxHeight - contentHeight) / 2));
          const horizontalPadding = Math.round(4 * zoom);

          // Check single-column vertical CJK layout
          const hasCjk = CJK_CHARACTER_REGEX.test(editingObj.text);
          const isVerticalMode = Boolean(editingObj.isVertical && hasCjk);

          // Contour geometry: derive exact per-char cells from the solver placements so the
          // selection highlight, caret, and pointer mapping agree with the painted text
          // instead of the textarea's uniform layout. Falls back to native editing when the
          // editor value's lines no longer match the placements (e.g. healed hyphens).
          const rawEditorValue =
            (!isVerticalMode && !editingObj.text.includes('\n') && editingObj.lines && editingObj.lines.length > 1)
              ? unwrapSoftLines(editingObj.lines.join('\n'))
              : editingObj.text;
          const measureCtx = getTypesetMeasureContext();
          let contourGeometry: ContourEditorGeometry | null = null;
          if (measureCtx && canUseContourEditorGeometry(editingObj)) {
            const previousLetterSpacing = measureCtx.letterSpacing;
            measureCtx.letterSpacing = `${editingObj.letterSpacing ?? 0}px`;
            try {
              const candidate = computeContourEditorGeometry(editingObj, zoom, (font, char) => {
                measureCtx.font = font;
                return measureCtx.measureText(char).width;
              });
              // Offsets must address exactly the text the textarea edits.
              if (candidate && candidate.value === rawEditorValue) contourGeometry = candidate;
            } finally {
              measureCtx.letterSpacing = previousLetterSpacing;
            }
          }
          // The local inlineSelection is editing-session scoped (reset with the editor).
          const selection = inlineSelection;
          const selectionStart = selection ? Math.min(selection.start, selection.end) : null;
          const selectionEnd = selection ? Math.max(selection.start, selection.end) : null;

          const syncInlineSelection = (start: number, end: number) => {
            setInlineSelection({ start, end });
            studioStore.setState({
              inlineSelection: { textId: editingObj.id, start, end },
            });
          };
          const indexAtPointer = (e: React.PointerEvent | React.MouseEvent): number => {
            if (!contourGeometry) return 0;
            const hostRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            return charIndexFromPoint(
              contourGeometry,
              e.clientX - hostRect.left,
              e.clientY - hostRect.top,
            );
          };

          return (
            <div
              style={{
                position: 'absolute',
                left: `${editingObj.x * zoom}px`,
                top: `${editingObj.y * zoom}px`,
                width: `${editingObj.width * zoom}px`,
                height: `${editingObj.height * zoom}px`,
                transform: editingObj.rotation ? `rotate(${editingObj.rotation}deg)` : undefined,
                transformOrigin: 'center center',
                zIndex: 35,
                backgroundColor:
                  editingObj.backgroundFill && editingObj.backgroundFill !== 'transparent'
                    ? editingObj.backgroundFill
                    : 'transparent',
                borderRadius: editingObj.backgroundBorderRadius
                  ? `${editingObj.backgroundBorderRadius * zoom}px`
                  : undefined,
                boxSizing: 'border-box',
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onPointerMove={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
            >
              <textarea
                ref={inlineTextareaRef}
                value={
                  (!isVerticalMode && !editingObj.text.includes('\n') && editingObj.lines && editingObj.lines.length > 1)
                    // Heal typesetter hyphen markers so finishing the edit never bakes
                    // line-wrap syllable breaks into the canonical text.
                    ? unwrapSoftLines(editingObj.lines.join('\n'))
                    : editingObj.text
                }
                onChange={(e) => handleInlineTextChange(e.target.value)}
                onBlur={handleFinishInlineEdit}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'b') {
                    e.preventDefault();
                    handleToggleBold();
                  } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'i') {
                    e.preventDefault();
                    handleToggleItalic();
                  } else if (e.key === 'Escape') {
                    handleFinishInlineEdit();
                  } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    handleFinishInlineEdit();
                  }
                  e.stopPropagation();
                }}
                onSelect={(e) => {
                  const el = e.target as HTMLTextAreaElement;
                  const sel = { start: el.selectionStart, end: el.selectionEnd };
                  setInlineSelection(sel);
                  studioStore.setState({
                    inlineSelection: { textId: editingObj.id, start: el.selectionStart, end: el.selectionEnd },
                  });
                }}
                onKeyUp={(e) => {
                  const el = e.target as HTMLTextAreaElement;
                  const sel = { start: el.selectionStart, end: el.selectionEnd };
                  setInlineSelection(sel);
                  studioStore.setState({
                    inlineSelection: { textId: editingObj.id, start: el.selectionStart, end: el.selectionEnd },
                  });
                }}
                onMouseUp={(e) => {
                  const el = e.target as HTMLTextAreaElement;
                  const sel = { start: el.selectionStart, end: el.selectionEnd };
                  setInlineSelection(sel);
                  studioStore.setState({
                    inlineSelection: { textId: editingObj.id, start: el.selectionStart, end: el.selectionEnd },
                  });
                }}
                style={{
                  width: '100%',
                  height: '100%',
                  paddingTop: isVerticalMode ? `${horizontalPadding}px` : `${verticalPadding}px`,
                  paddingBottom: isVerticalMode ? `${horizontalPadding}px` : `${verticalPadding}px`,
                  paddingLeft: `${horizontalPadding}px`,
                  paddingRight: `${horizontalPadding}px`,
                  fontSize: `${scaledFontSize}px`,
                  fontFamily: editingObj.fontFamily || 'sans-serif',
                  fontWeight: editingObj.bold ? 'bold' : 'normal',
                  fontStyle: editingObj.italic ? 'italic' : 'normal',
                  color: 'transparent',
                  textAlign: editingObj.align || 'center',
                  lineHeight: lineSpacing,
                  writingMode: isVerticalMode ? 'vertical-rl' : undefined,
                  backgroundColor: 'transparent',
                  border: 'none',
                  outline: 'none',
                  resize: 'none',
                  boxSizing: 'border-box',
                  overflow: 'hidden',
                  // With exact contour geometry the overlay paints highlight and caret, so
                  // the textarea's uniform-layout selection and caret stay invisible.
                  caretColor: contourGeometry ? 'transparent' : '#e85c82',
                  pointerEvents: contourGeometry ? 'none' : undefined,
                }}
                autoFocus
              />
              {contourGeometry && (
                <ContourSelectionOverlay
                  geometry={contourGeometry}
                  selectionStart={selectionStart}
                  selectionEnd={selectionEnd}
                  onIndexAtPointer={indexAtPointer}
                  onSelectionChange={syncInlineSelection}
                  onFocusEditor={() => inlineTextareaRef.current?.focus()}
                />
              )}
            </div>
          );
        })()}
      </div>

      {/* Floating Action Pill Toolbar */}
      {pillPos && selectedObj && viewMode === 'translated' && !isSpacePanning && !hideBoxes && (() => {
        const clearanceAbove = Math.max(48, Math.round((24 + 8) * zoom) + 16);
        const calculatedTop = pillPos.y - clearanceAbove - 36;
        const placeAbove = calculatedTop >= (selectedObj.originalText ? 80 : 36);

        const toolbarY = placeAbove
          ? calculatedTop
          : (pillBottomPos?.y ?? (pillPos.y + selectedObj.height * zoom)) + 16;
        const ocrBarY = placeAbove
          ? calculatedTop - 38
          : toolbarY + 44;

        const isSelActive = Boolean(
          inlineSelection &&
          inlineSelection.start !== inlineSelection.end
        );
        const activeSelStart = inlineSelection ? Math.min(inlineSelection.start, inlineSelection.end) : 0;
        const selOverride = isSelActive && selectedObj.charStyles ? selectedObj.charStyles[activeSelStart] : null;
        const isBoldActive = selOverride?.bold !== undefined ? selOverride.bold : Boolean(selectedObj.bold);
        const isItalicActive = selOverride?.italic !== undefined ? selOverride.italic : Boolean(selectedObj.italic);

        return (
          <>
            {/* Floating Original Text Bar (Mapped from selected bubble) */}
            {selectedObj.originalText && (
              <div
                data-studio-toolbar="true"
                style={{
                  left: `${pillPos.x}px`,
                  top: `${ocrBarY}px`,
                  transform: 'translateX(-50%)',
                }}
                className="fixed z-40 flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#282d3f] bg-[#12141c]/95 backdrop-blur-md shadow-2xl text-slate-200 max-w-sm pointer-events-auto"
              >
                <span className="text-[10px] uppercase font-bold text-[#e85c82] tracking-wider shrink-0 flex items-center gap-1">
                  <Languages className="w-3 h-3" />
                  {t('studio.canvas.ocrLabel')}
                </span>
                <span
                  className="text-xs text-slate-300 truncate max-w-[200px] font-sans"
                  title={selectedObj.originalText}
                >
                  {selectedObj.originalText}
                </span>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    navigator.clipboard.writeText(selectedObj.originalText!);
                    setCopiedOrigPill(true);
                    setTimeout(() => setCopiedOrigPill(false), 1500);
                  }}
                  title={t('studio.canvas.copyOriginalOcrTitle')}
                  className="p-1 rounded text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition shrink-0 cursor-pointer"
                >
                  {copiedOrigPill ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                </button>
              </div>
            )}

            <div
              data-studio-toolbar="true"
              style={{
                left: `${pillPos.x}px`,
                top: `${toolbarY}px`,
                transform: 'translateX(-50%)',
              }}
              className="fixed z-40 flex items-center gap-0.5 p-1 rounded-xl border border-[#282d3f] bg-[#12141c]/95 backdrop-blur-md shadow-2xl text-slate-200"
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (editingTextId === selectedObj.id) {
                    handleFinishInlineEdit();
                  } else {
                    studioStore.setState({ editingTextId: selectedObj.id });
                  }
                }}
                title={t('studio.canvas.editDialogueTitle')}
                className="p-1.5 rounded-lg hover:bg-[#1c1f2e] text-[#e85c82] hover:text-[#bb2952] transition cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleToggleBold}
                title={t(isSelActive ? 'studio.canvas.boldSelectedTitle' : 'studio.canvas.boldBoxTitle')}
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  isBoldActive ? 'bg-[#d23360]/20 text-[#e85c82]' : 'text-slate-300 hover:text-white hover:bg-[#1c1f2e]'
                }`}
              >
                <Bold className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleToggleItalic}
                title={t(isSelActive ? 'studio.canvas.italicSelectedTitle' : 'studio.canvas.italicBoxTitle')}
                className={`p-1.5 rounded-lg transition cursor-pointer ${
                  isItalicActive ? 'bg-[#d23360]/20 text-[#e85c82]' : 'text-slate-300 hover:text-white hover:bg-[#1c1f2e]'
                }`}
              >
                <Italic className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleAddNewEmptyTextBox}
                title={t('studio.canvas.addNewTextBoxTitle')}
                className="p-1.5 rounded-lg hover:bg-[#1c1f2e] text-slate-300 hover:text-white transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleCopyStyle}
                title={t('studio.canvas.copyStyleTitle')}
                className="p-1.5 rounded-lg hover:bg-[#1c1f2e] text-slate-300 hover:text-white transition cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              {clipboardStyle && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handlePasteStyle}
                  title={t('studio.canvas.pasteStyleTitle')}
                  className="p-1.5 rounded-lg hover:bg-[#1c1f2e] text-[#e85c82] hover:text-[#bb2952] transition cursor-pointer"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleDuplicateSelectedText}
                title={t('studio.canvas.duplicateBubbleTitle')}
                className="p-1.5 rounded-lg hover:bg-[#1c1f2e] text-slate-300 hover:text-white transition cursor-pointer"
              >
                <CopyPlus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleRasterizeText}
                disabled={isRasterizeDisabled}
                title={t(isSelectedLocked ? 'studio.layers.unlockTitle' : 'studio.canvas.rasterizeTitle')}
                className={`p-1.5 rounded-lg text-slate-300 transition ${
                  isRasterizeDisabled ? 'opacity-40 cursor-not-allowed' : 'hover:bg-[#1c1f2e] hover:text-white cursor-pointer'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleDeleteSelectedText}
                disabled={isSelectedLocked}
                title={t(isSelectedLocked ? 'studio.layers.unlockToDelete' : 'studio.canvas.deleteBubbleTitle')}
                className={`p-1.5 rounded-lg bg-[#d23360]/15 text-[#e85c82] transition ${
                  isSelectedLocked ? 'opacity-40 cursor-not-allowed' : 'hover:text-[#bb2952] cursor-pointer'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </>
        );
      })()}

      {activeTool === 'ocr' && ocrFeedback && !isAiProcessing && (
        <div role="status" className="fixed bottom-6 right-6 z-50 max-w-sm rounded-xl border border-[#282d3f] bg-[#12141c] px-4 py-3 text-xs text-slate-200 shadow-xl">
          <div className="flex items-start gap-3">
            <span>{ocrFeedback}</span>
            <button type="button" aria-label={t('studio.canvas.dismissOcrMessage')} onClick={() => setOcrFeedback(null)} className="text-slate-400 hover:text-white">×</button>
          </div>
        </div>
      )}

      {/* Local AI WebGPU Processing Spinner */}
      {isAiProcessing && (
        <div className="fixed top-16 right-6 z-50 flex items-center gap-2 px-3 py-1.5 rounded-xl border border-[#e85c82]/40 bg-[#12141c]/90 backdrop-blur-md text-xs text-[#e85c82] shadow-xl">
          <Sparkles className="w-4 h-4 animate-spin text-[#e85c82]" />
          <span>{t('studio.canvas.localInference')}</span>
        </div>
      )}

      {/* Custom Full-Composite Canvas Context Menu (Prevents transparent overlay right-click save bug) */}
      {contextMenu && (
        <div
          data-studio-context-menu="true"
          style={{
            left: `${Math.min(contextMenu.x, window.innerWidth - 220)}px`,
            top: `${Math.min(contextMenu.y, window.innerHeight - 260)}px`,
          }}
          className="fixed z-50 w-52 rounded-xl border border-[#282d3f] bg-[#12141c]/95 backdrop-blur-md p-1.5 shadow-2xl text-xs text-slate-200 select-none animate-in fade-in duration-100"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[10px] uppercase font-bold text-[var(--color-studio-muted)] tracking-wider">
            {t('studio.canvas.imageExport')}
          </div>
          <button
            type="button"
            onClick={() => handleContextDownload('png')}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#1c1f2e] hover:text-white transition cursor-pointer text-left"
          >
            <Download className="w-3.5 h-3.5 text-[#e85c82]" />
            <span>{t('studio.canvas.saveImageAsPng')}</span>
          </button>
          <button
            type="button"
            onClick={handleContextCopyImage}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#1c1f2e] hover:text-white transition cursor-pointer text-left"
          >
            <Copy className="w-3.5 h-3.5 text-[#e85c82]" />
            <span>{t('studio.canvas.copyFullImage')}</span>
          </button>

          <div className="my-1 border-t border-[#262a3b]" />

          {contextMenu.targetObj ? (
            <>
              <div className="px-2 py-1 text-[10px] uppercase font-bold text-[var(--color-studio-muted)] tracking-wider">
                {t('studio.canvas.dialogueBubble')}
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(contextMenu.targetObj!.text);
                  setOcrFeedback(t('studio.canvas.copiedDialogue'));
                  setTimeout(() => setOcrFeedback(null), 2000);
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#1c1f2e] hover:text-white transition cursor-pointer text-left"
              >
                <Copy className="w-3.5 h-3.5 text-slate-400" />
                <span>{t('studio.canvas.copyDialogueText')}</span>
              </button>
              {contextMenu.targetObj.originalText && (
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(contextMenu.targetObj!.originalText!);
                    setOcrFeedback(t('studio.canvas.copiedOriginalOcr'));
                    setTimeout(() => setOcrFeedback(null), 2000);
                    setContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#1c1f2e] hover:text-white transition cursor-pointer text-left"
                >
                  <Languages className="w-3.5 h-3.5 text-[#e85c82]" />
                  <span>{t('studio.canvas.copyOriginalOcr')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  handleDuplicateSelectedText();
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#1c1f2e] hover:text-white transition cursor-pointer text-left"
              >
                <CopyPlus className="w-3.5 h-3.5 text-slate-400" />
                <span>{t('studio.canvas.duplicateBubble')}</span>
              </button>
              <button
                type="button"
                disabled={contextTargetLocked}
                title={contextTargetLocked ? t('studio.layers.unlockToDelete') : undefined}
                onClick={() => {
                  handleDeleteSelectedText();
                  setContextMenu(null);
                }}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#d23360]/15 text-[#e85c82] transition text-left ${
                  contextTargetLocked ? 'opacity-40 cursor-not-allowed' : 'hover:text-[#bb2952] cursor-pointer'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('studio.canvas.deleteBubble')}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={handleContextAddBoxHere}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#1c1f2e] hover:text-white transition cursor-pointer text-left"
            >
              <Plus className="w-3.5 h-3.5 text-[#e85c82]" />
              <span>{t('studio.canvas.addTextBoxHere')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
