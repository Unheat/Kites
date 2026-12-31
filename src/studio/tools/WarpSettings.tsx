import React, { useRef } from 'react';
import { Maximize2, RotateCcw } from 'lucide-react';
import { Trans } from 'react-i18next';
import { useI18n } from '../../shared/i18n';
import { studioStore, useStudioStore } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import { WarpMesh, type WarpPreset } from '../canvas/WarpMesh';
import type { TextObject } from '../types';

const WARP_PRESETS: { id: WarpPreset; labelKey: string }[] = [
  { id: 'none', labelKey: 'studio.tools.warp.presets.none' },
  { id: 'arch', labelKey: 'studio.tools.warp.presets.arch' },
  { id: 'bulge', labelKey: 'studio.tools.warp.presets.bulge' },
  { id: 'wave', labelKey: 'studio.tools.warp.presets.wave' },
  { id: 'twist', labelKey: 'studio.tools.warp.presets.twist' },
  { id: 'squeeze', labelKey: 'studio.tools.warp.presets.squeeze' },
];

export const WarpSettings: React.FC = () => {
  const { t } = useI18n();
  const textObjects = useStudioStore((s) => s.textObjects);
  const selectedTextId = useStudioStore((s) => s.selectedTextId);

  const selectedObj = textObjects.find((obj) => obj.id === selectedTextId);
  /** Open bend-slider gesture snapshot; one drag or held arrow key commits a single undo entry. */
  const bendGestureRef = useRef<TextObject[] | null>(null);

  /**
   * Applies a warp field edit to the selected box.
   * @param partial - Warp fields to merge onto the object.
   * @param options - Transient updates (slider frames) defer the undo entry to gesture commit.
   * @returns Nothing; updates the store and records one undo entry unless transient.
   */
  const update = (partial: Partial<TextObject>, options: { transient?: boolean } = {}) => {
    if (!selectedObj) return;
    const liveTexts = studioStore.getState().textObjects;
    const prev = [...liveTexts];
    const next = liveTexts.map((obj) => (obj.id === selectedObj.id ? { ...obj, ...partial } : obj));
    studioStore.setState({ textObjects: next });
    if (options.transient) return;
    studioUndoStack.push({
      id: `warp-update-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.updateWarpPreset'),
      textObjects: { before: prev, after: next },
    });
  };

  /**
   * Opens the bend slider gesture: snapshots the scene once before the first drag frame so
   * the whole gesture becomes a single undo entry.
   * @returns Nothing.
   */
  const beginBendGesture = () => {
    if (!bendGestureRef.current) {
      bendGestureRef.current = [...studioStore.getState().textObjects];
    }
  };

  /**
   * Commits the open bend slider gesture as one undo entry when the scene actually changed.
   * @returns Nothing.
   */
  const commitBendGesture = () => {
    const before = bendGestureRef.current;
    bendGestureRef.current = null;
    if (!before) return;
    const after = studioStore.getState().textObjects;
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    studioUndoStack.push({
      id: `warp-update-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.updateWarpPreset'),
      textObjects: { before, after },
    });
  };

  if (!selectedObj) {
    return (
      <div className="p-5 text-center text-xs text-slate-400">
        <p>{t('studio.tools.warp.noSelection')}</p>
        <p className="mt-1 text-[11px] text-[var(--color-studio-muted)]">
          {t('studio.tools.warp.noSelectionHint')}
        </p>
      </div>
    );
  }

  const currentPreset = (selectedObj.warpPreset as WarpPreset) || 'none';
  const currentBend = selectedObj.warpBend ?? 0.5;

  const handlePresetSelect = (preset: WarpPreset) => {
    const quad = WarpMesh.generatePresetQuad(selectedObj.width, selectedObj.height, preset, currentBend);
    update({
      warpPreset: preset,
      warpBend: currentBend,
      quadPoints: quad,
    });
  };

  const handleBendChange = (bend: number) => {
    beginBendGesture();
    const quad = WarpMesh.generatePresetQuad(selectedObj.width, selectedObj.height, currentPreset, bend);
    update({
      warpBend: bend,
      quadPoints: quad,
    }, { transient: true });
  };

  const handleResetQuad = () => {
    const defaultQuad: [any, any, any, any] = [
      { x: 0, y: 0 },
      { x: selectedObj.width, y: 0 },
      { x: selectedObj.width, y: selectedObj.height },
      { x: 0, y: selectedObj.height },
    ];
    update({
      warpPreset: 'none',
      warpBend: 0,
      quadPoints: defaultQuad,
    });
  };

  return (
    <div className="space-y-4 text-xs text-slate-200">
      <div className="pb-2">
        <div className="flex items-center gap-2">
          <Maximize2 className="w-4 h-4 text-[#e85c82]" />
          <h3 className="font-semibold text-sm text-slate-100">{t('studio.tools.warp.title')}</h3>
        </div>
        <p className="text-[11px] text-slate-400 mt-1">
          {t('studio.tools.warp.description')}
        </p>
      </div>

      <div>
        <label className="block text-slate-400 font-medium mb-1.5">{t('studio.tools.warp.presetsLabel')}</label>
        <div className="grid grid-cols-2 gap-1.5">
          {WARP_PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => handlePresetSelect(p.id)}
              className={`py-2 px-2.5 rounded-lg border text-left transition ${
                currentPreset === p.id
                  ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82] font-medium'
                  : 'border-[#282d3f] bg-[#090a0f] text-slate-400 hover:text-slate-200'
              }`}
            >
              {t(p.labelKey)}
            </button>
          ))}
        </div>
      </div>

      {currentPreset !== 'none' && (
        <div>
          <div className="flex justify-between text-slate-400 mb-1">
            <span>{t('studio.tools.warp.bendIntensity')}</span>
            <span className="font-mono text-slate-200">{Math.round(currentBend * 100)}%</span>
          </div>
          <input
            type="range"
            min="-1"
            max="1"
            step="0.05"
            value={currentBend}
            onPointerDown={beginBendGesture}
            onChange={(e) => handleBendChange(Number(e.target.value))}
            onPointerUp={commitBendGesture}
            onPointerCancel={commitBendGesture}
            onBlur={commitBendGesture}
            onKeyUp={(e) => { if (!e.repeat) commitBendGesture(); }}
            className="w-full accent-[#e85c82]"
          />
        </div>
      )}

      <div className="pt-2">
        <button
          onClick={handleResetQuad}
          className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-[#282d3f] bg-[#1c1f2e] text-slate-300 hover:bg-[#282d3f] transition"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          {t('studio.tools.warp.resetQuad')}
        </button>
      </div>

      <div className="p-3 rounded-lg bg-[#d23360]/10 border border-[#e85c82]/30 text-[11px] text-[#e85c82] leading-relaxed">
        <Trans i18nKey="studio.tools.warp.handles" components={{ strong: <strong /> }} />
      </div>
    </div>
  );
};
