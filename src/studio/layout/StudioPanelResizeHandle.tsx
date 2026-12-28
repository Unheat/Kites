import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../shared/i18n';
import {
  STUDIO_PANEL_BOUNDS,
  STUDIO_PANEL_KEYBOARD_STEP,
  clampPanelWidth,
  type StudioPanelSide,
} from './panelLayout';

/** Props for the inner-edge resize separator of a Studio side panel. */
export interface StudioPanelResizeHandleProps {
  /** Which side panel the handle resizes. */
  side: StudioPanelSide;
  /** Current panel width in CSS pixels. */
  width: number;
  /** Id of the panel element controlled by this separator. */
  controlsId: string;
  /** Called with a clamped width while dragging or using the keyboard. */
  onWidthChange: (width: number) => void;
  /** Called when a drag passes below the panel minimum width. */
  onCollapse: () => void;
  /** Called on double-click or Home/End to restore the default width. */
  onReset: () => void;
}

interface DragState {
  pointerId: number | undefined;
  startX: number;
  startWidth: number;
}

/**
 * Vertical separator on a Studio side panel's canvas-facing edge.
 *
 * Pointer drag resizes the panel and collapses it when dragged below the minimum width;
 * ArrowLeft/ArrowRight step the width, Home/End and double-click reset it. Pointer capture and
 * window listeners keep the drag alive outside the handle, and body text selection is suppressed
 * for the duration of the gesture.
 *
 * @param props - Side, width, panel id and resize callbacks.
 * @returns Focusable separator element with a visible grip.
 */
export const StudioPanelResizeHandle: React.FC<StudioPanelResizeHandleProps> = ({
  side,
  width,
  controlsId,
  onWidthChange,
  onCollapse,
  onReset,
}) => {
  const { t } = useI18n();
  const bounds = STUDIO_PANEL_BOUNDS[side];
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const previousBodyStylesRef = useRef<{ userSelect: string; cursor: string } | null>(null);
  const callbacksRef = useRef({ onWidthChange, onCollapse });
  callbacksRef.current = { onWidthChange, onCollapse };

  const restoreBodyStyles = (): void => {
    const previous = previousBodyStylesRef.current;
    if (!previous) return;
    previousBodyStylesRef.current = null;
    document.body.style.userSelect = previous.userSelect;
    document.body.style.cursor = previous.cursor;
  };

  useEffect(() => {
    return () => {
      const previous = previousBodyStylesRef.current;
      if (!previous) return;
      previousBodyStylesRef.current = null;
      document.body.style.userSelect = previous.userSelect;
      document.body.style.cursor = previous.cursor;
    };
  }, []);

  useEffect(() => {
    if (!isDragging) return;
    const handleMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId) {
        return;
      }
      const deltaX = event.clientX - drag.startX;
      const rawWidth = side === 'left' ? drag.startWidth + deltaX : drag.startWidth - deltaX;
      if (rawWidth < bounds.minWidth) {
        dragRef.current = null;
        setIsDragging(false);
        restoreBodyStyles();
        callbacksRef.current.onWidthChange(drag.startWidth);
        callbacksRef.current.onCollapse();
        return;
      }
      callbacksRef.current.onWidthChange(clampPanelWidth(side, rawWidth));
    };
    const handleEnd = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId) {
        return;
      }
      dragRef.current = null;
      setIsDragging(false);
      restoreBodyStyles();
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleEnd);
    window.addEventListener('pointercancel', handleEnd);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleEnd);
      window.removeEventListener('pointercancel', handleEnd);
    };
  }, [isDragging, side, bounds.minWidth]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    const panel = event.currentTarget.closest('[data-studio-panel]') as HTMLElement | null;
    const renderedWidth = panel?.getBoundingClientRect().width ?? 0;
    const startWidth = renderedWidth > 0 ? Math.round(renderedWidth) : width;
    const pointerId = event.pointerId;
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      try {
        event.currentTarget.setPointerCapture(pointerId);
      } catch {
        // Pointer capture is best-effort; window listeners still track the drag.
      }
    }
    if (!previousBodyStylesRef.current) {
      previousBodyStylesRef.current = {
        userSelect: document.body.style.userSelect,
        cursor: document.body.style.cursor,
      };
    }
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    dragRef.current = { pointerId, startX: event.clientX, startWidth };
    setIsDragging(true);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      const delta = side === 'left' ? direction : -direction;
      onWidthChange(clampPanelWidth(side, width + delta * STUDIO_PANEL_KEYBOARD_STEP));
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      onReset();
    }
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    onReset();
  };

  const resizeLabel = t(side === 'left' ? 'studio.layout.resizeLeftAria' : 'studio.layout.resizeRightAria');

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={resizeLabel}
      aria-controls={controlsId}
      aria-valuenow={Math.round(width)}
      aria-valuemin={bounds.minWidth}
      aria-valuemax={bounds.maxWidth}
      tabIndex={0}
      title={t('studio.layout.resizeHint')}
      data-studio-resize-handle={side}
      data-dragging={isDragging ? 'true' : undefined}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onDoubleClick={handleDoubleClick}
      className={`group absolute top-0 bottom-0 z-40 flex w-4 cursor-col-resize touch-none select-none items-center justify-center outline-none transition-colors hover:bg-[#e85c82]/10 focus-visible:bg-[#e85c82]/10 focus-visible:ring-2 focus-visible:ring-[#e85c82] focus-visible:ring-offset-1 focus-visible:ring-offset-[#090a0f] ${
        side === 'left' ? '-right-2' : '-left-2'
      } ${isDragging ? 'bg-[#e85c82]/10' : ''}`}
    >
      <span
        aria-hidden="true"
        className={`h-10 w-0.5 rounded-full transition-colors ${
          isDragging ? 'bg-[#e85c82]' : 'bg-[#262a3b] group-hover:bg-[#e85c82] group-focus-visible:bg-[#e85c82]'
        }`}
      />
    </div>
  );
};
