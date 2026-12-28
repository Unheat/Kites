import React, { useCallback } from 'react';
import { PanelLeftOpen, PanelRightOpen } from 'lucide-react';
import { useI18n } from '../../shared/i18n';
import { studioStore, useStudioStore } from '../state/studioStore';
import { StudioPanelResizeHandle } from './StudioPanelResizeHandle';
import type { StudioPanelSide } from './panelLayout';

/** Props for a resizable, collapsible Studio side panel. */
export interface StudioSidePanelProps {
  /** Which side panel this wrapper renders. */
  side: StudioPanelSide;
  /** Accessible name for the expanded panel landmark. */
  ariaLabel: string;
  /** Panel styling applied to the expanded `<aside>`. */
  className?: string;
  /** Panel content; not rendered while collapsed. */
  children: React.ReactNode;
}

/**
 * Resizable, collapsible Studio side panel wrapper.
 *
 * Reads its width and collapsed state from `studioStore` so only the wrapper re-renders during a
 * drag while the panel content keeps its element identity. Expanded panels expose an inner-edge
 * resize separator; collapsed panels render a slim reopen strip that restores the stored width.
 *
 * @param props - Side, accessible label, styling and panel content.
 * @returns Expanded panel or collapsed reopen strip.
 */
export const StudioSidePanel: React.FC<StudioSidePanelProps> = ({ side, ariaLabel, className, children }) => {
  const { t } = useI18n();
  const width = useStudioStore((s) => (side === 'left' ? s.panelLayout.leftWidth : s.panelLayout.rightWidth));
  const collapsed = useStudioStore((s) =>
    side === 'left' ? s.panelLayout.leftCollapsed : s.panelLayout.rightCollapsed
  );
  const panelId = `studio-${side}-panel`;
  const handleWidthChange = useCallback(
    (nextWidth: number) => studioStore.setPanelWidth(side, nextWidth),
    [side]
  );
  const handleCollapse = useCallback(() => studioStore.setPanelCollapsed(side, true), [side]);
  const handleReset = useCallback(() => studioStore.resetPanelWidth(side), [side]);

  if (collapsed) {
    const expandLabel = t(side === 'left' ? 'studio.layout.expandLeft' : 'studio.layout.expandRight');
    const collapsedLabel = t(side === 'left' ? 'studio.layout.collapsedLeft' : 'studio.layout.collapsedRight');
    return (
      <aside
        id={panelId}
        aria-label={ariaLabel}
        data-studio-panel={side}
        data-collapsed="true"
        className="h-full flex flex-col items-center justify-between py-2 px-1 bg-[#12141c] border border-[#262a3b] rounded-xl shadow-2xl shrink-0 z-30 select-none"
      >
        <button
          type="button"
          onClick={() => studioStore.setPanelCollapsed(side, false)}
          aria-label={expandLabel}
          title={expandLabel}
          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-[#1c1f2e] transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e85c82]"
        >
          {side === 'left' ? <PanelLeftOpen className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
        </button>
        <div className="[writing-mode:vertical-rl] rotate-180 text-xs font-semibold text-slate-400 tracking-wider">
          {collapsedLabel}
        </div>
        <div />
      </aside>
    );
  }

  return (
    <aside
      id={panelId}
      aria-label={ariaLabel}
      data-studio-panel={side}
      style={{ width: `${width}px` }}
      className={`relative shrink-0 ${className ?? ''}`}
    >
      {children}
      <StudioPanelResizeHandle
        side={side}
        width={width}
        controlsId={panelId}
        onWidthChange={handleWidthChange}
        onCollapse={handleCollapse}
        onReset={handleReset}
      />
    </aside>
  );
};
