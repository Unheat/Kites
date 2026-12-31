import React, { useState, useEffect, useRef } from 'react';
import {
  Bold,
  Italic,
  AlignLeft,
  AlignCenter,
  AlignRight,
  CaseUpper,
  Copy,
  Check,
  RotateCcw,
  RotateCw,
  Edit3,
  Languages,
  Type,
  Image as ImageIcon,
  Plus,
  ClipboardPaste,
  Sparkles,
  CircleDot,
} from 'lucide-react';
import { Trans } from 'react-i18next';
import { useI18n } from '../../shared/i18n';
import type { TypesetMode } from '../../shared/constants';
import { RENDER_FONT_PRESETS } from '../../shared/renderFontPresets';
import { FontPickerDropdown } from '../../shared/ui/FontPickerDropdown';

/** @param stack - CSS font-family stack. @returns First family token, de-quoted, for display/selection. */
function displayFontFamily(stack: string): string {
  const first = stack.split(',')[0]?.trim() ?? stack;
  return first.replace(/^['"]|['"]$/g, '') || stack;
}
import { studioStore, useStudioStore, extractTypographyStyle } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import { applyTextObjectUpdates, CJK_CHARACTER_REGEX, FONT_SIZE_SLIDER_MAX, prepareInitialTextObject } from '../canvas/studioTypeset';
import { hasBubbleContour, isTypesetModeAvailable, resolveTypesetMode } from '../canvas/typesetModes';
import { reconcileLayerTree } from '../layers/scene';
import { setLayerOpacity, textLayerId } from '../layers/tree';
import type { TextObject, CharStyleOverride } from '../types';

const SELECTION_ELIGIBLE_KEYS: (keyof CharStyleOverride)[] = [
  'bold',
  'italic',
  'fontFamily',
  'fontSize',
  'color',
  'strokeColor',
  'strokeWidth',
];

/**
 * Applies box-wide typography fields, removing conflicting character overrides.
 * @param object Existing text box and its per-character styling.
 * @param partial Typography fields changed by the user.
 * @param globalMode Editing default used when the box has no local mode.
 * @returns Updated box, reflowed only when its layout-affecting values change.
 */
function applyBoxTypographyUpdate(
  object: TextObject,
  partial: Partial<TextObject>,
  globalMode: TypesetMode,
): TextObject {
  // Object-wide update: if changing a property box-wide, clear overrides for that property in charStyles
  let updatedCharStyles = object.charStyles ? [...object.charStyles] : undefined;
  if (updatedCharStyles?.some(Boolean)) {
    updatedCharStyles = updatedCharStyles.map((style) => {
      if (!style) return null;
      const copy = { ...style };
      for (const key of SELECTION_ELIGIBLE_KEYS) {
        if (key in partial) delete copy[key];
      }
      return Object.keys(copy).length > 0 ? copy : null;
    });
    if (!updatedCharStyles.some(Boolean)) updatedCharStyles = undefined;
  }
  return applyTextObjectUpdates(object, { ...partial, charStyles: updatedCharStyles }, globalMode);
}

/** Renders typography controls; user edits reflow text, while mode choices only set editing intent. */
export const TypographySettings: React.FC = () => {
  const { t } = useI18n();
  const textObjects = useStudioStore((s) => s.textObjects);
  const selectedTextId = useStudioStore((s) => s.selectedTextId);
  const globalEditMode = useStudioStore((s) => s.globalEditMode);
  const globalTypesetMode = useStudioStore((s) => s.globalTypesetMode);
  const originalImage = useStudioStore((s) => s.originalImage);
  const inlineSelection = useStudioStore((s) => s.inlineSelection);

  const selectedObj = textObjects.find((item) => item.id === selectedTextId);
  // Engine availability comes from detected bubble evidence, not from the current mode: a bubble
  // switched to Caption Box keeps its contour polygon and must stay eligible for Bubble Contour.
  const selectedHasBubbleContour = hasBubbleContour(selectedObj);
  /** Global mode is a stored default for future edits, so it is shown as-is while it is in scope. */
  const effectiveTypesetMode = globalEditMode || !selectedObj
    ? globalTypesetMode
    : resolveTypesetMode(selectedObj, selectedObj.typesetMode ?? globalTypesetMode);
  /** Bubble Contour is offered for whole-page global defaults and for objects owning a contour. */
  const contourModeSelectable = globalEditMode || selectedHasBubbleContour;
  // Contour fitting owns baseline pitch, except vertical CJK columns still consume lineSpacing
  // (recalculateBlockTypeset routes isVertical CJK through the vertical branch before mode).
  const isVerticalCjk = Boolean(selectedObj?.isVertical && CJK_CHARACTER_REGEX.test(selectedObj.text));
  const lineSpacingEffective = effectiveTypesetMode !== 'contour' || isVerticalCjk;

  const clipboardStyle = useStudioStore((s) => s.clipboardStyle);
  const [copiedOriginal, setCopiedOriginal] = useState(false);
  const [copiedStyle, setCopiedStyle] = useState(false);
  const [isEditingOriginal, setIsEditingOriginal] = useState(false);
  const [showCropPreview, setShowCropPreview] = useState(true);

  const cropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const initialTextObjectsRef = useRef<TextObject[] | null>(null);
  /** Open continuous edit gesture snapshot; one drag, keyboard hold or typing burst commits a single undo entry. */
  const editGestureRef = useRef<{ before: TextObject[] } | null>(null);

  const isSelectionActive = Boolean(
    !globalEditMode &&
    selectedObj &&
    inlineSelection &&
    inlineSelection.textId === selectedObj.id &&
    inlineSelection.start !== inlineSelection.end
  );

  const selStart = inlineSelection ? Math.min(inlineSelection.start, inlineSelection.end) : 0;
  const selEnd = inlineSelection ? Math.max(inlineSelection.start, inlineSelection.end) : 0;
  const currentSelOverride = (isSelectionActive && selectedObj?.charStyles)
    ? selectedObj.charStyles[selStart]
    : null;

  const effectiveBold = currentSelOverride?.bold !== undefined ? currentSelOverride.bold : Boolean(selectedObj?.bold);
  const effectiveItalic = currentSelOverride?.italic !== undefined ? currentSelOverride.italic : Boolean(selectedObj?.italic);
  const effectiveFontFamily = currentSelOverride?.fontFamily || selectedObj?.fontFamily || 'WildWords, CCWildWords, sans-serif';
  const effectiveFontSize = currentSelOverride?.fontSize || selectedObj?.fontSize || 16;
  const effectiveColor = currentSelOverride?.color || selectedObj?.color || '#000000';
  const effectiveStrokeColor = currentSelOverride?.strokeColor || selectedObj?.strokeColor || '#ffffff';
  const effectiveStrokeWidth = currentSelOverride?.strokeWidth !== undefined ? currentSelOverride.strokeWidth : (selectedObj?.strokeWidth || 0);

  const handleCopyStyle = () => {
    if (!selectedObj) return;
    const style = extractTypographyStyle(selectedObj);
    studioStore.setState({ clipboardStyle: style });
    setCopiedStyle(true);
    setTimeout(() => setCopiedStyle(false), 2000);
  };

  /** Pastes clipboard appearance onto selected box using its editing mode; records one undo step. */
  const handlePasteStyle = () => {
    if (!clipboardStyle || !selectedObj) return;
    const prev = [...textObjects];
    // A copied appearance must not replace the destination's chosen editing engine.
    const { typesetMode: _copiedMode, ...style } = clipboardStyle;
    const updated = applyBoxTypographyUpdate(selectedObj, style, globalTypesetMode);

    const next = textObjects.map((item) => (item.id === selectedObj.id ? updated : item));
    const state = studioStore.getState();
    let nextTree = state.layerTree;
    if (style.opacity !== undefined) {
      nextTree = setLayerOpacity(
        reconcileLayerTree(state.layerTree, { textObjects: next, imageLayers: state.imageLayers }),
        textLayerId(selectedObj.id),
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
  };

  // Render crop preview of original manga panel containing the selected text bubble
  useEffect(() => {
    if (!cropCanvasRef.current || !originalImage || !selectedObj || !showCropPreview) return;
    const canvas = cropCanvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const padX = Math.max(16, Math.round(selectedObj.width * 0.15));
    const padY = Math.max(16, Math.round(selectedObj.height * 0.15));
    const sx = Math.max(0, Math.round(selectedObj.x - padX));
    const sy = Math.max(0, Math.round(selectedObj.y - padY));
    const sw = Math.min(originalImage.naturalWidth - sx, Math.round(selectedObj.width + padX * 2));
    const sh = Math.min(originalImage.naturalHeight - sy, Math.round(selectedObj.height + padY * 2));

    if (sw <= 0 || sh <= 0) return;

    canvas.width = sw;
    canvas.height = sh;
    ctx.clearRect(0, 0, sw, sh);
    ctx.drawImage(originalImage, sx, sy, sw, sh, 0, 0, sw, sh);

    // Outline the speech bubble bounds in signature rose
    ctx.strokeStyle = '#e85c82';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(selectedObj.x - sx, selectedObj.y - sy, selectedObj.width, selectedObj.height);
  }, [originalImage, selectedObj, showCropPreview]);

  /**
   * Updates current selection or all boxes, reflowing only layout-affecting changes.
   * @param partial Changed typography or paint fields.
   * @param options Transient updates (drag frames) defer the undo entry to gesture commit.
   * @returns Nothing; updates store and records one undo entry unless transient.
   */
  const updateSelected = (partial: Partial<TextObject>, options: { transient?: boolean } = {}) => {
    const prev = [...textObjects];
    let next: TextObject[];

    if (globalEditMode) {
      next = textObjects.map((obj) => applyBoxTypographyUpdate(obj, partial, globalTypesetMode));
    } else if (selectedObj) {
      const liveSelection = studioStore.getState().inlineSelection;
      const hasActiveSel =
        liveSelection &&
        liveSelection.textId === selectedObj.id &&
        liveSelection.start !== liveSelection.end;

      const hasSelectionEligibleProp = Object.keys(partial).some((k) =>
        SELECTION_ELIGIBLE_KEYS.includes(k as keyof CharStyleOverride)
      );

      if (hasActiveSel && hasSelectionEligibleProp) {
        const start = Math.min(liveSelection.start, liveSelection.end);
        const end = Math.max(liveSelection.start, liveSelection.end);
        const textLen = selectedObj.text.length;
        const charStyles: (CharStyleOverride | null)[] = selectedObj.charStyles
          ? [...selectedObj.charStyles]
          : new Array(textLen).fill(null);
        while (charStyles.length < textLen) charStyles.push(null);

        for (let i = start; i < end && i < textLen; i++) {
          const existing: CharStyleOverride = charStyles[i] ? { ...charStyles[i] } : {};
          for (const key of SELECTION_ELIGIBLE_KEYS) {
            if (key in partial) {
              const val = (partial as any)[key];
              if (val === (selectedObj as any)[key]) {
                delete (existing as any)[key];
              } else {
                (existing as any)[key] = val;
              }
            }
          }
          charStyles[i] = Object.keys(existing).length > 0 ? existing : null;
        }

        const nonSelectionPartial: Partial<TextObject> = {};
        for (const key of Object.keys(partial) as (keyof TextObject)[]) {
          if (!SELECTION_ELIGIBLE_KEYS.includes(key as any)) {
            (nonSelectionPartial as any)[key] = partial[key];
          }
        }

        const updated = applyTextObjectUpdates(selectedObj, {
          ...nonSelectionPartial,
          charStyles: charStyles.some(Boolean) ? charStyles : undefined,
        }, globalTypesetMode);
        next = textObjects.map((obj) => (obj.id === selectedObj.id ? updated : obj));
      } else {
        const updated = applyBoxTypographyUpdate(selectedObj, partial, globalTypesetMode);
        next = textObjects.map((obj) => (obj.id === selectedObj.id ? updated : obj));
      }
    } else {
      return;
    }

    studioStore.setState({ textObjects: next });
    if (options.transient) return;
    studioUndoStack.push({
      id: `text-edit-${Date.now()}`,
      timestamp: Date.now(),
      description: isSelectionActive ? t('studio.undo.formatSelectedText') : t('studio.undo.updateTypography'),
      textObjects: { before: prev, after: next },
    });
  };

  /**
   * Opens a continuous edit gesture: snapshots the scene once before the first drag frame,
   * keystroke or held arrow key so the whole gesture becomes a single undo entry, matching
   * the canvas drag handles' commit-on-release behavior.
   * @returns Nothing.
   */
  const beginEditGesture = () => {
    if (!editGestureRef.current) {
      editGestureRef.current = { before: [...studioStore.getState().textObjects] };
    }
  };

  /**
   * Commits the open edit gesture as one undo entry when the scene actually changed.
   * @param descriptionKey - Translation key describing the committed edit.
   * @returns Nothing.
   */
  const commitEditGesture = (descriptionKey: string = 'studio.undo.updateTypography') => {
    const gesture = editGestureRef.current;
    editGestureRef.current = null;
    if (!gesture) return;
    const current = studioStore.getState().textObjects;
    if (JSON.stringify(gesture.before) === JSON.stringify(current)) return;
    studioUndoStack.push({
      id: `edit-gesture-${Date.now()}`,
      timestamp: Date.now(),
      description: t(descriptionKey),
      textObjects: { before: gesture.before, after: current },
    });
  };

  /**
   * Builds the shared handlers that coalesce a range slider drag or held arrow key into one
   * undo entry while streaming transient updates.
   * @param partial - Maps the slider value to the typography fields it edits.
   * @returns Pointer, change, blur and key handlers to spread onto a range input.
   */
  const sliderGestureProps = (partial: (value: number) => Partial<TextObject>) => ({
    onPointerDown: beginEditGesture,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      beginEditGesture();
      updateSelected(partial(Number(e.target.value)), { transient: true });
    },
    onPointerUp: () => commitEditGesture(),
    onPointerCancel: () => commitEditGesture(),
    onBlur: () => commitEditGesture(),
    onKeyUp: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (!e.repeat) commitEditGesture();
    },
  });

  /**
   * Edits dialogue live with dynamic typeset and line reflow in its chosen mode.
   * @param newText Replacement dialogue; the initial snapshot groups keystrokes for undo.
   * @returns Nothing; writes updated dialogue layout to the store.
   */
  const handleTextChange = (newText: string) => {
    if (!initialTextObjectsRef.current) {
      initialTextObjectsRef.current = [...textObjects];
    }
    const next = textObjects.map((item) =>
      item.id === obj.id ? applyTextObjectUpdates(item, { text: newText }, globalTypesetMode) : item
    );
    studioStore.setState({ textObjects: next });
  };

  const handleTextBlur = () => {
    if (initialTextObjectsRef.current) {
      const prev = initialTextObjectsRef.current;
      const current = studioStore.getState().textObjects;
      initialTextObjectsRef.current = null;
      if (JSON.stringify(prev) !== JSON.stringify(current)) {
        studioUndoStack.push({
          id: `text-edit-${Date.now()}`,
          timestamp: Date.now(),
          description: t('studio.undo.editDialogueText'),
          textObjects: { before: prev, after: current },
        });
      }
    }
  };

  /**
   * Changes editing intent without recomputing any current layout.
   * @param newMode Engine for subsequent edits in the active scope.
   * @returns Nothing; global default is session-only and not part of document undo.
   */
  const handleToggleTypesetMode = (newMode: TypesetMode) => {
    const prev = [...textObjects];
    let next: TextObject[];

    if (globalEditMode) {
      // Global editing: set every box's future editing mode, preserving its current pipeline layout.
      // Boxes without a bubble contour cannot fit contour typesetting, so they resolve to their own
      // allowed engine instead of inheriting an engine they can never use (see typesetModes.ts).
      next = textObjects.map((item) => applyTextObjectUpdates(item, { typesetMode: newMode }, globalTypesetMode));
    } else if (selectedObj) {
      // Local editing: set ONLY the selected box's future editing mode without fitting it now.
      if (!isTypesetModeAvailable(selectedObj, newMode)) return;
      next = textObjects.map((item) => item.id === selectedObj.id
        ? applyTextObjectUpdates(item, { typesetMode: newMode }, globalTypesetMode)
        : item);
    } else {
      return;
    }

    studioStore.setState({
      textObjects: next,
      ...(globalEditMode ? { globalTypesetMode: newMode } : {}),
    });
    const modeKeys: Record<TypesetMode, string> = {
      contour: 'studio.tools.typography.contour',
      balloon: 'studio.tools.typography.balancedFit',
      simple: 'studio.tools.typography.captionBox',
    };
    studioUndoStack.push({
      id: `typeset-mode-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.switchTypesettingMode', { mode: t(modeKeys[newMode]) }),
      textObjects: { before: prev, after: next },
    });
  };

  const handleCopyOriginal = () => {
    if (!obj.originalText) return;
    navigator.clipboard.writeText(obj.originalText);
    setCopiedOriginal(true);
    setTimeout(() => setCopiedOriginal(false), 1500);
  };

  /**
   * Edits the original OCR transcription live; keystrokes group into one undo entry
   * committed on blur or when editing ends.
   * @param newOriginal - Replacement source OCR text.
   * @returns Nothing; writes the updated source text to the store.
   */
  const handleUpdateOriginalText = (newOriginal: string) => {
    beginEditGesture();
    const liveTexts = studioStore.getState().textObjects;
    const next = liveTexts.map((item) =>
      item.id === obj.id ? { ...item, originalText: newOriginal } : item
    );
    studioStore.setState({ textObjects: next });
  };

  /**
   * Commits the pending original-OCR text edit as one undo entry when it changed.
   * @returns Nothing.
   */
  const commitOriginalTextEdit = () => {
    commitEditGesture('studio.undo.updateOriginalOcrText');
  };

  /** Restores original OCR dialogue using current editing mode and records the resulting layout for undo. */
  const handleRevertToOriginal = () => {
    if (!obj.originalText) return;
    const prev = [...textObjects];
    const next = textObjects.map((item) =>
      item.id === obj.id ? applyTextObjectUpdates(item, { text: obj.originalText! }, globalTypesetMode) : item
    );
    studioStore.setState({ textObjects: next });
    studioUndoStack.push({
      id: `revert-dialogue-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.revertToOriginalText'),
      textObjects: { before: prev, after: next },
    });
  };

  /** Clears dialogue and its measured lines together, preserving the editing engine preference. */
  const handleClearText = () => {
    const prev = [...textObjects];
    const next = textObjects.map((item) =>
      item.id === obj.id ? applyTextObjectUpdates(item, { text: '' }, globalTypesetMode) : item
    );
    studioStore.setState({ textObjects: next });
    studioUndoStack.push({
      id: `clear-dialogue-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.clearDialogueText'),
      textObjects: { before: prev, after: next },
    });
  };

  /** Adds manual dialogue with initial Auto Balloon layout; later edits inherit the session default. */
  const handleAddNewEmptyTextBox = () => {
    const id = `bubble-${Date.now()}`;
    const imgW = studioStore.getState().originalImage?.naturalWidth || 800;
    const imgH = studioStore.getState().originalImage?.naturalHeight || 1200;
    const newObj = prepareInitialTextObject({
      id,
      x: Math.round(imgW / 2 - 70),
      y: Math.round(imgH / 2 - 25),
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
    const prev = [...textObjects];
    const next = [...textObjects, newObj];
    studioStore.setState({
      textObjects: next,
      selectedTextId: id,
      editingTextId: null, // Keep canvas transparent directly
      activeTool: 'text',
    });
    studioUndoStack.push({
      id: `add-empty-box-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.addEmptyTextBox'),
      textObjects: { before: prev, after: next },
    });
  };

  const obj = selectedObj || textObjects[0] || ({} as Partial<TextObject>);

  return (
    <div className="space-y-3.5 text-xs text-slate-200" data-studio-sidebar="true">
      {/* ======================================================== */}
      {/* 0. PERMANENT TOP ACTION BAR: ALWAYS VISIBLE             */}
      {/* ======================================================== */}
      <div className="flex items-center gap-2">
        <button
          onClick={handleAddNewEmptyTextBox}
          className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#d23360] hover:bg-[#bb2952] text-white text-xs font-semibold shadow-md shadow-[rgba(210, 51, 96,0.3)] transition cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          {t('studio.tools.typography.addTextBox')}
        </button>
        {selectedObj && (
          <button
            onClick={() => studioStore.setState({ selectedTextId: null, editingTextId: null, inlineSelection: null })}
            title={t('studio.tools.typography.deselectAria')}
            className="py-2 px-2.5 rounded-lg border border-[#282d3f] bg-[#090a0f] text-slate-400 hover:text-white hover:bg-[#1c1f2e] text-xs font-medium transition cursor-pointer"
          >
            {t('studio.tools.typography.deselect')}
          </button>
        )}
      </div>

      {!selectedObj && !globalEditMode ? (
        <div className="p-4 text-center text-xs text-slate-400 space-y-2.5 rounded-xl border border-[#262a3b] bg-[#090a0f]/50">
          <p className="font-medium text-slate-300">{t('studio.tools.typography.noSelection')}</p>
          <p className="text-[11px] text-[var(--color-studio-muted)] leading-relaxed">
            <Trans i18nKey="studio.tools.typography.noSelectionHint" components={{ strong: <strong /> }} />
          </p>
          <button
            onClick={() => studioStore.setState({ globalEditMode: true })}
            className="w-full py-1.5 px-3 rounded-lg border border-[#282d3f] bg-[#1c1f2e] text-[#e85c82] hover:bg-[#282d3f] transition font-medium"
          >
            {t('studio.tools.typography.enableGlobalEdit')}
          </button>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between pb-2">
            <h3 className="font-semibold text-sm text-slate-100">{t('studio.tools.typography.title')}</h3>
            <label className="flex items-center gap-1.5 text-[11px] text-[#e85c82] font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={globalEditMode}
                onChange={(e) => studioStore.setState({ globalEditMode: e.target.checked })}
                className="rounded border-[#282d3f] bg-[#090a0f] text-[#e85c82] focus:ring-0 accent-[#e85c82]"
              />
              {t('studio.tools.typography.allBubbles')}
            </label>
          </div>

          {/* Quick Style Clipboard & Skipped Status */}
          {selectedObj && !globalEditMode && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-1.5 p-1.5 rounded-lg bg-[#090a0f] border border-[#262a3b]">
                <button
                  type="button"
                  onClick={handleCopyStyle}
                  title={t('studio.tools.typography.copyStyleTitle')}
                  className="flex-1 py-1 px-2 rounded text-[11px] font-medium bg-[#1c1f2e] text-slate-200 hover:text-white hover:bg-[#282d3f] border border-[#282d3f] transition flex items-center justify-center gap-1"
                >
                  {copiedStyle ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3 text-[#e85c82]" />}
                  <span>{t(copiedStyle ? 'studio.common.copiedBang' : 'studio.tools.typography.copyStyle')}</span>
                </button>
                <button
                  type="button"
                  onClick={handlePasteStyle}
                  disabled={!clipboardStyle}
                  title={t(clipboardStyle ? 'studio.tools.typography.pasteStyleTitle' : 'studio.tools.typography.copyStyleFirst')}
                  className="flex-1 py-1 px-2 rounded text-[11px] font-medium bg-[#1c1f2e] text-slate-200 hover:text-white hover:bg-[#282d3f] border border-[#282d3f] disabled:opacity-40 disabled:cursor-not-allowed transition flex items-center justify-center gap-1"
                >
                  <ClipboardPaste className="w-3 h-3 text-[#e85c82]" />
                  <span>{t('studio.tools.typography.pasteStyle')}</span>
                </button>
              </div>

              {selectedObj.isSkipped && (
                <div className="flex items-center justify-between p-2 rounded-lg bg-amber-950/30 border border-amber-800/40 text-amber-300 text-xs">
                  <span className="text-[11px]">{t('studio.tools.typography.filteredOut')}</span>
                  <button
                    type="button"
                    onClick={() => {
                      studioStore.setState({
                        textObjects: textObjects.map((item) => (item.id === selectedObj.id ? { ...item, isSkipped: false } : item)),
                      });
                    }}
                    className="px-2 py-0.5 rounded bg-amber-600/30 hover:bg-amber-600/50 text-amber-200 text-[10px] font-medium transition"
                  >
                    {t('studio.tools.typography.includeBubble')}
                  </button>
                </div>
              )}
            </div>
          )}

      {/* ======================================================== */}
      {/* 1. ORIGINAL OCR SOURCE TEXT SECTION                      */}
      {/* ======================================================== */}
      <div className="space-y-1.5 p-2.5 rounded-xl bg-[#090a0f] border border-[#262a3b]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-slate-300 font-semibold text-xs">
            <Languages className="w-3.5 h-3.5 text-[#e85c82]" />
            <span>{t('studio.tools.typography.originalSource')}</span>
          </div>
          <div className="flex items-center gap-1">
            {originalImage && (
              <button
                onClick={() => setShowCropPreview(!showCropPreview)}
                title={t(showCropPreview ? 'studio.tools.typography.hideCropTitle' : 'studio.tools.typography.peekCropTitle')}
                className={`p-1 rounded text-[10px] transition ${
                  showCropPreview ? 'bg-[#1c1f2e] text-[#e85c82]' : 'text-slate-400 hover:text-white'
                }`}
              >
                <ImageIcon className="w-3 h-3" />
              </button>
            )}
            {obj.originalText && (
              <button
                onClick={handleCopyOriginal}
                title={t('studio.tools.typography.copyOriginalOcrTitle')}
                className="px-2 py-0.5 rounded text-[10px] font-medium bg-[#1c1f2e] text-slate-300 hover:text-white hover:bg-[#282d3f] transition flex items-center gap-1"
              >
                {copiedOriginal ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                {t(copiedOriginal ? 'studio.common.copied' : 'studio.common.copy')}
              </button>
            )}
            <button
              onClick={() => {
                if (isEditingOriginal) commitOriginalTextEdit();
                setIsEditingOriginal(!isEditingOriginal);
              }}
              title={t(isEditingOriginal ? 'studio.tools.typography.doneEditingOriginalTitle' : 'studio.tools.typography.editOriginalTitle')}
              className={`p-1 rounded text-[10px] transition ${
                isEditingOriginal
                  ? 'bg-[#d23360]/20 text-[#e85c82]'
                  : 'text-slate-400 hover:text-white hover:bg-[#1c1f2e]'
              }`}
            >
              <Edit3 className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Visual crop preview from original raw manga page */}
        {originalImage && obj.originalText && showCropPreview && (
          <div className="relative rounded-lg overflow-hidden border border-[#262a3b] bg-black/50 my-1.5 flex items-center justify-center">
            <canvas ref={cropCanvasRef} className="max-w-full max-h-24 object-contain" />
          </div>
        )}

        {/* Original text content */}
        {isEditingOriginal ? (
          <textarea
            value={obj.originalText ?? ''}
            onChange={(e) => handleUpdateOriginalText(e.target.value)}
            onBlur={commitOriginalTextEdit}
            placeholder={t('studio.tools.typography.editOriginalPlaceholder')}
            rows={2}
            className="w-full rounded-lg border border-[#e85c82]/60 bg-[#12141c] p-2 text-xs text-slate-200 resize-none font-sans"
          />
        ) : (
          <div className="p-2 rounded-lg bg-[#12141c]/70 border border-[#262a3b]/60 text-xs text-slate-300 max-h-24 overflow-y-auto select-text leading-relaxed font-sans">
            {obj.originalText ? (
              obj.originalText
            ) : (
              <div className="flex items-center justify-between text-slate-400 text-[11px]">
                <span className="italic">{t('studio.tools.typography.noneManual')}</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#1c1f2e] text-[var(--color-studio-muted)] font-mono">
                  {t('studio.tools.typography.noSourceOcr')}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ======================================================== */}
      {/* 2. TRANSLATION / DIALOGUE EDITOR TEXTAREA                */}
      {/* ======================================================== */}
      <div className="space-y-1.5 p-2.5 rounded-xl bg-[#090a0f] border border-[#262a3b]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-slate-300 font-semibold text-xs">
            <Type className="w-3.5 h-3.5 text-[#e85c82]" />
            <span>{t('studio.tools.typography.dialogueText')}</span>
          </div>
          <div className="flex items-center gap-1">
            {obj.originalText && (
              <button
                onClick={handleRevertToOriginal}
                title={t('studio.tools.typography.revertTitle')}
                className="px-2 py-0.5 rounded text-[10px] font-medium bg-[#1c1f2e] text-slate-400 hover:text-white hover:bg-[#282d3f] transition flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                {t('studio.tools.typography.revert')}
              </button>
            )}
            <button
              onClick={handleClearText}
              title={t('studio.tools.typography.clearTitle')}
              className="px-1.5 py-0.5 rounded text-[10px] text-slate-400 hover:text-[#e85c82] hover:bg-[#1c1f2e] transition"
            >
              {t('common.clear')}
            </button>
          </div>
        </div>

        <textarea
          value={obj.text ?? ''}
          onChange={(e) => handleTextChange(e.target.value)}
          onBlur={handleTextBlur}
          onSelect={(e) => {
            const el = e.target as HTMLTextAreaElement;
            studioStore.setState({
              inlineSelection: {
                textId: obj.id,
                start: el.selectionStart,
                end: el.selectionEnd,
              },
            });
          }}
          onKeyUp={(e) => {
            const el = e.target as HTMLTextAreaElement;
            studioStore.setState({
              inlineSelection: {
                textId: obj.id,
                start: el.selectionStart,
                end: el.selectionEnd,
              },
            });
          }}
          onMouseUp={(e) => {
            const el = e.target as HTMLTextAreaElement;
            studioStore.setState({
              inlineSelection: {
                textId: obj.id,
                start: el.selectionStart,
                end: el.selectionEnd,
              },
            });
          }}
          placeholder={t('studio.tools.typography.dialoguePlaceholder')}
          rows={3}
          className="w-full rounded-lg border border-[#262a3b] bg-[#12141c] p-2.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-[#e85c82] transition resize-y min-h-[64px] max-h-48 leading-relaxed font-sans"
        />

        {isSelectionActive && (
          <div className="flex items-center justify-between text-[11px] text-[#e85c82] bg-[#d23360]/10 px-2.5 py-1.5 rounded-lg border border-[#e85c82]/20 animate-in fade-in duration-150">
            <span className="truncate max-w-[210px] font-medium">
              {t('studio.tools.typography.formattingSelection', { text: obj.text?.slice(selStart, selEnd) ?? '' })}
            </span>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => studioStore.setState({ inlineSelection: null })}
              className="text-[10px] text-slate-400 hover:text-white shrink-0 ml-1 underline cursor-pointer"
            >
              {t('studio.tools.typography.deselect')}
            </button>
          </div>
        )}

        <div className="flex items-center justify-between text-[10px] text-[var(--color-studio-muted)] pt-0.5">
          <span>
            {t('studio.tools.typography.charCount', { count: (obj.text || '').length })} • {t('studio.tools.typography.lineCount', { count: (obj.text || '').split('\n').filter(Boolean).length || 1 })}
          </span>
          <span className="text-[var(--color-studio-muted)] text-[10px]">{t('studio.tools.typography.updatesLive')}</span>
        </div>
      </div>

      {/* ======================================================== */}
      {/* 3. TYPOGRAPHY CONTROLS (Font, Size, Align, Color)        */}
      {/* ======================================================== */}

      {/* Typesetting Mode Toggle */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="block text-slate-400 font-medium">{t('studio.tools.typography.typesettingEngine')}</label>
          <span className="text-[10px] text-[var(--color-studio-muted)] font-mono">
            {t(globalEditMode ? 'studio.tools.typography.globalAllBubbles' : 'studio.tools.typography.localSelected')}
          </span>
        </div>
        <div className="flex p-0.5 rounded-lg bg-[#090a0f] border border-[#282d3f] text-xs">
          <button
            type="button"
            onClick={() => handleToggleTypesetMode('contour')}
            disabled={!contourModeSelectable}
            className={`flex-1 py-1.5 px-1.5 rounded-md font-semibold transition flex items-center justify-center gap-1 text-[11px] ${
              !contourModeSelectable
                ? 'text-slate-600 cursor-not-allowed opacity-50'
                : effectiveTypesetMode === 'contour'
                ? 'bg-[#1c1f2e] text-[#e85c82] shadow-xs cursor-pointer'
                : 'text-slate-400 hover:text-white cursor-pointer'
            }`}
            title={t(contourModeSelectable
              ? 'studio.tools.typography.contourTitle'
              : 'studio.tools.typography.contourDisabledTitle')}
          >
            <CircleDot size={12} className={effectiveTypesetMode === 'contour' && contourModeSelectable ? 'text-[#e85c82]' : ''} />
            <span className="truncate">{t('studio.tools.typography.contour')}</span>
          </button>
          <button
            type="button"
            onClick={() => handleToggleTypesetMode('balloon')}
            className={`flex-1 py-1.5 px-1.5 rounded-md font-semibold transition flex items-center justify-center gap-1 cursor-pointer text-[11px] ${
              effectiveTypesetMode === 'balloon'
                ? 'bg-[#1c1f2e] text-[#e85c82] shadow-xs'
                : 'text-slate-400 hover:text-white'
            }`}
            title={t('studio.tools.typography.balancedFitTitle')}
          >
            <Sparkles size={12} className={effectiveTypesetMode === 'balloon' ? 'text-[#e85c82]' : ''} />
            <span className="truncate">{t('studio.tools.typography.balancedFit')}</span>
          </button>
          <button
            type="button"
            onClick={() => handleToggleTypesetMode('simple')}
            className={`flex-1 py-1.5 px-1.5 rounded-md font-semibold transition flex items-center justify-center gap-1 cursor-pointer text-[11px] ${
              effectiveTypesetMode === 'simple'
                ? 'bg-[#1c1f2e] text-[#e85c82] shadow-xs'
                : 'text-slate-400 hover:text-white'
            }`}
            title={t('studio.tools.typography.captionBoxTitle')}
          >
            <AlignLeft size={12} className={effectiveTypesetMode === 'simple' ? 'text-[#e85c82]' : ''} />
            <span className="truncate">{t('studio.tools.typography.captionBox')}</span>
          </button>
        </div>
        {selectedObj?.originalContourPoints && selectedObj?.detectedWidth && selectedObj?.detectedHeight &&
          (Math.round(selectedObj.width) !== Math.round(selectedObj.detectedWidth) || Math.round(selectedObj.height) !== Math.round(selectedObj.detectedHeight)) && (
          <button
            type="button"
            onClick={() => {
              if (!selectedObj.originalContourPoints || !selectedObj.detectedWidth || !selectedObj.detectedHeight) return;
              const scaleX = selectedObj.width > 0 ? selectedObj.detectedWidth / selectedObj.width : 1;
              const scaleY = selectedObj.height > 0 ? selectedObj.detectedHeight / selectedObj.height : 1;
              const scaledQuad = selectedObj.quadPoints?.map((point) => ({
                x: point.x * scaleX,
                y: point.y * scaleY,
              })) as TextObject['quadPoints'];
              updateSelected({
                width: selectedObj.detectedWidth,
                height: selectedObj.detectedHeight,
                contourPoints: [...selectedObj.originalContourPoints],
                ...(scaledQuad ? { quadPoints: scaledQuad } : {}),
              });
            }}
            className="mt-2 w-full py-1 px-2 rounded-md border border-[#282d3f] bg-[#12151f] hover:bg-[#1a1e2d] text-slate-300 hover:text-white transition flex items-center justify-center gap-1.5 text-[11px] cursor-pointer"
            title={t('studio.tools.typography.resetBubbleFrameTitle')}
          >
            <RotateCcw size={12} className="text-[#38bdf8]" />
            <span>{t('studio.tools.typography.resetBubbleFrame')}</span>
          </button>
        )}
        <p className="mt-1 text-[10px] text-[var(--color-studio-muted)]">
          {t('studio.tools.typography.modeHint')}
        </p>
      </div>

      {/* Font Family — shared picker: presets, on-demand catalog, and user imports */}
      <div>
        <label className="block text-slate-400 font-medium mb-1">{t('studio.tools.typography.fontFamily')}</label>
        <FontPickerDropdown
          ariaLabel={t('studio.tools.typography.fontFamily')}
          variant="studio"
          selection={RENDER_FONT_PRESETS.some((preset) => preset.fontFamily === effectiveFontFamily)
            ? { type: 'preset', presetId: RENDER_FONT_PRESETS.find((preset) => preset.fontFamily === effectiveFontFamily)!.id }
            : { type: 'family', family: displayFontFamily(effectiveFontFamily) }}
          onSelect={(sel) => {
            updateSelected({
              fontFamily: sel.type === 'preset'
                ? (RENDER_FONT_PRESETS.find((preset) => preset.id === sel.presetId)?.fontFamily ?? effectiveFontFamily)
                : sel.family,
            });
          }}
        />
      </div>

      {/* Font Size & Spacing */}
      <div className="grid grid-cols-2 gap-2">
        <div>
          <div className="flex justify-between text-slate-400 mb-1">
            <span>{t('studio.tools.typography.size')}</span>
            <span className="font-mono text-slate-200">{effectiveFontSize}px</span>
          </div>
          <input
            type="range"
            min="8"
            max={FONT_SIZE_SLIDER_MAX}
            value={effectiveFontSize}
            {...sliderGestureProps((value) => ({ fontSize: value }))}
            className="w-full accent-[#e85c82]"
          />
        </div>
        <div>
          <div className="flex justify-between text-slate-400 mb-1">
            <span>{t('studio.tools.typography.lineSpace')}</span>
            <span className="font-mono text-slate-200">
              {lineSpacingEffective ? (obj.lineSpacing || 1.2).toFixed(1) + 'x' : '1.2x'}
            </span>
          </div>
          <input
            type="range"
            min="0.8"
            max="2.5"
            step="0.1"
            value={obj.lineSpacing || 1.2}
            disabled={!lineSpacingEffective}
            title={lineSpacingEffective
              ? undefined
              : t('studio.tools.typography.lineSpacingFixedTitle')}
            {...sliderGestureProps((value) => ({ lineSpacing: value }))}
            className="w-full accent-[#e85c82] disabled:opacity-40 disabled:cursor-not-allowed"
          />
        </div>
      </div>
      {!lineSpacingEffective && (
        <p className="text-[11px] text-[var(--color-studio-muted)] -mt-1">
          {t('studio.tools.typography.lineSpacingFixedHint')}
        </p>
      )}

      {/* Formatting & Alignment */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => updateSelected({ bold: !effectiveBold })}
          className={`p-2 rounded-lg border transition ${
            effectiveBold
              ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82]'
              : 'border-[#282d3f] bg-[#090a0f] text-slate-400'
          }`}
          title={t('studio.tools.typography.bold')}
        >
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => updateSelected({ italic: !effectiveItalic })}
          className={`p-2 rounded-lg border transition ${
            effectiveItalic
              ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82]'
              : 'border-[#282d3f] bg-[#090a0f] text-slate-400'
          }`}
          title={t('studio.tools.typography.italic')}
        >
          <Italic className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => updateSelected({ uppercase: !obj.uppercase, lowercase: false })}
          className={`p-2 rounded-lg border transition ${
            obj.uppercase
              ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82]'
              : 'border-[#282d3f] bg-[#090a0f] text-slate-400'
          }`}
          title={t('studio.tools.typography.uppercase')}
        >
          <CaseUpper className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => updateSelected({ align: 'left' })}
          className={`p-2 rounded-lg border transition ${
            obj.align === 'left'
              ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82]'
              : 'border-[#282d3f] bg-[#090a0f] text-slate-400'
          }`}
          title={t('studio.tools.typography.alignLeft')}
        >
          <AlignLeft className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => updateSelected({ align: 'center' })}
          className={`p-2 rounded-lg border transition ${
            obj.align === 'center' || !obj.align
              ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82]'
              : 'border-[#282d3f] bg-[#090a0f] text-slate-400'
          }`}
          title={t('studio.tools.typography.alignCenter')}
        >
          <AlignCenter className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => updateSelected({ align: 'right' })}
          className={`p-2 rounded-lg border transition ${
            obj.align === 'right'
              ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82]'
              : 'border-[#282d3f] bg-[#090a0f] text-slate-400'
          }`}
          title={t('studio.tools.typography.alignRight')}
        >
          <AlignRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* CJK Vertical Layout Toggle */}
      <div className="flex items-center justify-between p-2 rounded-lg bg-[#090a0f] border border-[#282d3f]">
        <div>
          <span className="font-medium text-slate-200">{t('studio.tools.typography.cjkVertical')}</span>
          <p className="text-[11px] text-[var(--color-studio-muted)]">{t('studio.tools.typography.cjkVerticalHint')}</p>
        </div>
        <input
          type="checkbox"
          checked={obj.isVertical || false}
          onChange={(e) => updateSelected({ isVertical: e.target.checked })}
          className="rounded border-[#282d3f] bg-[#12141c] text-[#e85c82] focus:ring-0 accent-[#e85c82]"
        />
      </div>

      {/* Rotation & Angle */}
      <div className="space-y-1.5 p-2 rounded-lg bg-[#090a0f] border border-[#282d3f]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-slate-300 font-medium">
            <RotateCw className="w-3.5 h-3.5 text-[#e85c82]" />
            <span>{t('studio.tools.typography.rotationAngle')}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-slate-200">{obj.rotation || 0}°</span>
            {obj.rotation !== undefined && obj.rotation !== 0 && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => updateSelected({ rotation: 0 })}
                title={t('studio.tools.typography.resetAngleTitle')}
                className="px-1.5 py-0.5 rounded text-[10px] bg-[#1c1f2e] text-slate-400 hover:text-white transition"
              >
                {t('studio.tools.typography.reset')}
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="range"
            min="-180"
            max="180"
            step="1"
            value={obj.rotation || 0}
            {...sliderGestureProps((value) => ({ rotation: value }))}
            className="flex-1 accent-[#e85c82]"
          />
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                let deg = (obj.rotation || 0) - 90;
                deg = ((((deg % 360) + 540) % 360) - 180);
                updateSelected({ rotation: deg });
              }}
              title={t('studio.tools.typography.rotateMinus90Title')}
              className="px-1.5 py-0.5 rounded bg-[#1c1f2e] border border-[#282d3f] text-slate-300 hover:text-white text-[10px] font-mono transition"
            >
              -90°
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                let deg = (obj.rotation || 0) + 90;
                deg = ((((deg % 360) + 540) % 360) - 180);
                updateSelected({ rotation: deg });
              }}
              title={t('studio.tools.typography.rotatePlus90Title')}
              className="px-1.5 py-0.5 rounded bg-[#1c1f2e] border border-[#282d3f] text-slate-300 hover:text-white text-[10px] font-mono transition"
            >
              +90°
            </button>
          </div>
        </div>
      </div>

      {/* Text Color & Gradient */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label className="text-slate-400 font-medium">{t('studio.tools.typography.textFillColor')}</label>
          <label className="flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={obj.isGradient || false}
              onChange={(e) => updateSelected({ isGradient: e.target.checked })}
              className="rounded border-[#282d3f] bg-[#090a0f] text-[#e85c82] focus:ring-0 accent-[#e85c82]"
            />
            {t('studio.tools.typography.linearGradient')}
          </label>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="color"
            value={effectiveColor}
            onChange={(e) => updateSelected({ color: e.target.value })}
            className="w-7 h-7 rounded border border-[#282d3f] bg-transparent cursor-pointer"
          />
          {obj.isGradient && (
            <input
              type="color"
              value={obj.color2 || '#ef4444'}
              onChange={(e) => updateSelected({ color2: e.target.value })}
              className="w-7 h-7 rounded border border-[#282d3f] bg-transparent cursor-pointer"
            />
          )}
          <input
            type="text"
            value={effectiveColor}
            onChange={(e) => {
              beginEditGesture();
              updateSelected({ color: e.target.value }, { transient: true });
            }}
            onBlur={() => commitEditGesture()}
            onKeyDown={(e) => { if (e.key === 'Enter') commitEditGesture(); }}
            className="flex-1 rounded-lg border border-[#282d3f] bg-[#090a0f] px-2 py-1 font-mono text-slate-200"
          />
        </div>
      </div>

      {/* Stroke Outline & Drop Shadow Angle Dial */}
      <div className="space-y-2 pt-2">
        <div className="flex justify-between text-slate-400">
          <span className="font-medium">{t('studio.tools.typography.outlineStroke')}</span>
          <span className="font-mono text-slate-200">{effectiveStrokeWidth}px</span>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="color"
            value={effectiveStrokeColor}
            onChange={(e) => updateSelected({ strokeColor: e.target.value })}
            className="w-7 h-7 rounded border border-[#282d3f] bg-transparent cursor-pointer"
          />
          <input
            type="range"
            min="0"
            max="20"
            value={effectiveStrokeWidth}
            {...sliderGestureProps((value) => ({ strokeWidth: value }))}
            className="flex-1 accent-[#e85c82]"
          />
        </div>

        {/* Shadow distance & angle */}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <div>
            <div className="flex justify-between text-slate-400 mb-1">
              <span>{t('studio.tools.typography.shadowOffset')}</span>
              <span className="font-mono text-slate-200">{obj.shadowDistance || 0}px</span>
            </div>
            <input
              type="range"
              min="0"
              max="25"
              value={obj.shadowDistance || 0}
              {...sliderGestureProps((value) => ({ shadowDistance: value }))}
              className="w-full accent-[#e85c82]"
            />
          </div>
          <div>
            <div className="flex justify-between text-slate-400 mb-1">
              <span>{t('studio.tools.typography.shadowAngle')}</span>
              <span className="font-mono text-slate-200">{obj.shadowAngle || 45}°</span>
            </div>
            <input
              type="range"
              min="0"
              max="360"
              value={obj.shadowAngle || 45}
              {...sliderGestureProps((value) => ({ shadowAngle: value }))}
              className="w-full accent-[#e85c82]"
            />
          </div>
        </div>
      </div>

      {/* Bubble Background Fill Box */}
      <div className="space-y-2 pt-2">
        <label className="block text-slate-400 font-medium">{t('studio.tools.typography.bubbleBackgroundBox')}</label>
        <div className="flex items-center gap-2">
          <input
            type="color"
            value={obj.backgroundFill && obj.backgroundFill !== 'transparent' ? obj.backgroundFill : '#ffffff'}
            onChange={(e) => updateSelected({ backgroundFill: e.target.value })}
            className="w-7 h-7 rounded border border-[#282d3f] bg-transparent cursor-pointer"
          />
          <button
            onClick={() => updateSelected({ backgroundFill: 'transparent' })}
            className="px-2.5 py-1 rounded-md border border-[#282d3f] bg-[#090a0f] text-slate-400 hover:text-white"
          >
            {t('studio.tools.typography.clearFill')}
          </button>
        </div>
        {obj.backgroundFill && obj.backgroundFill !== 'transparent' && (
          <div className="grid grid-cols-2 gap-2 pt-1">
            <div>
              <div className="flex justify-between text-slate-400 mb-1">
                <span>{t('studio.tools.typography.padding')}</span>
                <span className="font-mono text-slate-200">{obj.backgroundPadding || 4}px</span>
              </div>
              <input
                type="range"
                min="0"
                max="30"
                value={obj.backgroundPadding || 4}
                {...sliderGestureProps((value) => ({ backgroundPadding: value }))}
                className="w-full accent-[#e85c82]"
              />
            </div>
            <div>
              <div className="flex justify-between text-slate-400 mb-1">
                <span>{t('studio.tools.typography.cornerRadius')}</span>
                <span className="font-mono text-slate-200">{obj.backgroundBorderRadius || 0}px</span>
              </div>
              <input
                type="range"
                min="0"
                max="50"
                value={obj.backgroundBorderRadius || 0}
                {...sliderGestureProps((value) => ({ backgroundBorderRadius: value }))}
                className="w-full accent-[#e85c82]"
              />
            </div>
          </div>
        )}
      </div>
        </>
      )}
    </div>
  );
};
