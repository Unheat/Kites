import { useEffect, useState, useRef, useCallback } from 'react';
import { useFocusTrap } from './useFocusTrap';
import { getChapterScopeId } from '../shared/siteRules';
import {
  clampReaderPageIndex,
  getReaderProgressPageIndex,
  loadReaderProgress,
  saveReaderProgress,
} from '../shared/readerProgress';
import ChapterReaderContextPanel, { type ChapterReaderStoryContext } from './ChapterReaderContextPanel';
import {
  X,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Columns,
  FileText,
  Download,
  BookOpen,
  ArrowLeftRight,
  Sparkles,
  Check,
  Loader,
  MessageSquare,
} from 'lucide-react';

export type ReaderViewMode = 'webtoon' | 'single' | 'double';
export type WebtoonWidthPreset = 'md' | 'lg' | 'full';

export interface ChapterReaderPage {
  id: string;
  url: string;
  width: number;
  height: number;
  top: number;
  isTranslated: boolean;
  translatedUrl?: string;
  jobId?: number;
  status?: 'idle' | 'queued' | 'processing' | 'completed' | 'error';
}

export interface ChapterReaderModalProps {
  isOpen: boolean;
  onClose: () => void;
  pages: ChapterReaderPage[];
  title?: string;
  /** Canonical chapter scope id; defaults to getChapterScopeId(window.location.href). */
  scopeId?: string;
  onExportZip?: () => void;
  onTranslateAll?: (urls: string[]) => void;
  isTranslatingChapter?: boolean;
  /** Live chapter story-context state; absent while loading or when unavailable. */
  storyContext?: ChapterReaderStoryContext;
  /** Persists the chapter note through the background session. */
  onSaveStoryContext?: (note: string) => Promise<void>;
  /** Promotes the live chapter session into a Studio project. */
  onCreateProjectFromChapter?: () => Promise<void>;
}

const WIDTH_CLASSES: Record<WebtoonWidthPreset, string> = {
  md: 'width-md',
  lg: 'width-lg',
  full: 'width-full',
};

/** Delay before persisting a page change so rapid webtoon scrolling writes once. */
const READER_PROGRESS_SAVE_DEBOUNCE_MS = 400;

/**
 * Distraction-free full-screen chapter reader modal displaying all manga/webtoon pages.
 * Opens immediately with raw pages for zero-wait reading, and supports streaming top-to-bottom
 * translation where pages smoothly hot-swap live as background jobs settle.
 *
 * @param props - Component props containing open state, pages, title, and translation callbacks.
 * @returns The rendered full-screen reader modal or null.
 */
export default function ChapterReaderModal({
  isOpen,
  onClose,
  pages,
  title,
  scopeId,
  onExportZip,
  onTranslateAll,
  isTranslatingChapter = false,
  storyContext,
  onSaveStoryContext,
  onCreateProjectFromChapter,
}: ChapterReaderModalProps) {
  const [viewMode, setViewMode] = useState<ReaderViewMode>('webtoon');
  const [webtoonWidth, setWebtoonWidth] = useState<WebtoonWidthPreset>('md');
  const [showOriginal, setShowOriginal] = useState(false);
  const [isRtl, setIsRtl] = useState(true); // Default RTL for Japanese manga
  const [currentIndex, setCurrentIndex] = useState(0);
  const [activeScrollPage, setActiveScrollPage] = useState(1);
  const [isExporting, setIsExporting] = useState(false);
  const [showContextPanel, setShowContextPanel] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastKind, setToastKind] = useState<'info' | 'error'>('info');
  const containerRef = useRef<HTMLDivElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const resolvedScopeId = scopeId ?? getChapterScopeId(window.location.href);
  const currentPageIndexRef = useRef(0);
  const restoreCompletedRef = useRef(false);
  const pendingScrollIndexRef = useRef<number | null>(null);

  useFocusTrap(modalRef, isOpen);

  /**
   * Shows a transient message. Errors stay until dismissed or replaced; ordinary
   * confirmations clear after 3.5s. The timer is cleared before a new message.
   */
  const showToast = (message: string, kind: 'info' | 'error' = 'info', persistent = false) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToastMessage(message);
    setToastKind(kind);
    toastTimerRef.current = persistent
      ? null
      : window.setTimeout(() => setToastMessage(null), 3500);
  };

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
  }, []);

  useEffect(() => {
    if (!isOpen) setShowContextPanel(false);
  }, [isOpen]);


  const totalPages = pages.length;
  const untranslatedUrls = pages.filter((p) => !p.isTranslated).map((p) => p.url);
  const translatedCount = pages.filter((p) => p.isTranslated).length;
  const isAllTranslated = totalPages > 0 && translatedCount === totalPages;
  const currentPageIndex = totalPages > 0
    ? clampReaderPageIndex(viewMode === 'webtoon' ? activeScrollPage - 1 : currentIndex, totalPages)
    : 0;

  useEffect(() => {
    currentPageIndexRef.current = currentPageIndex;
  }, [currentPageIndex]);

  // Restore the last read page once per open session, after pages are available.
  useEffect(() => {
    if (!isOpen) {
      restoreCompletedRef.current = false;
      pendingScrollIndexRef.current = null;
      return;
    }
    if (restoreCompletedRef.current || pages.length === 0 || !resolvedScopeId) return;
    let cancelled = false;
    void loadReaderProgress().then((entries) => {
      if (cancelled) return;
      restoreCompletedRef.current = true;
      const savedIndex = getReaderProgressPageIndex(entries, resolvedScopeId, pages.length);
      if (savedIndex === null) return;
      setCurrentIndex(savedIndex);
      setActiveScrollPage(savedIndex + 1);
      pendingScrollIndexRef.current = savedIndex;
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, pages.length, resolvedScopeId]);

  // Scroll the webtoon viewport to a restored or mode-switched page.
  useEffect(() => {
    if (!isOpen || viewMode !== 'webtoon') return;
    const targetIndex = pendingScrollIndexRef.current;
    if (targetIndex === null) return;
    pendingScrollIndexRef.current = null;
    const container = containerRef.current;
    if (!container) return;
    const pageElement = container.querySelector<HTMLElement>(`[data-reader-page="${targetIndex + 1}"]`);
    if (!pageElement) return;
    const previousScrollBehavior = container.style.scrollBehavior;
    container.style.scrollBehavior = 'auto';
    container.scrollTop = pageElement.offsetTop;
    container.style.scrollBehavior = previousScrollBehavior;
  }, [isOpen, viewMode, pages.length, currentIndex, activeScrollPage]);

  // Persist page changes after a short debounce; closing flushes immediately.
  useEffect(() => {
    if (!isOpen || pages.length === 0 || !resolvedScopeId) return;
    const timer = window.setTimeout(() => {
      if (!restoreCompletedRef.current) return;
      void saveReaderProgress(resolvedScopeId, currentPageIndexRef.current);
    }, READER_PROGRESS_SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [isOpen, resolvedScopeId, pages.length, viewMode, currentIndex, activeScrollPage]);

  const handleClose = useCallback(() => {
    if (isOpen && pages.length > 0 && resolvedScopeId && restoreCompletedRef.current) {
      void saveReaderProgress(resolvedScopeId, currentPageIndexRef.current);
    }
    onClose();
  }, [isOpen, onClose, pages.length, resolvedScopeId]);

  const handleViewModeChange = (nextMode: ReaderViewMode) => {
    if (nextMode === viewMode) return;
    if (nextMode === 'webtoon') {
      const targetIndex = clampReaderPageIndex(currentIndex, totalPages);
      setActiveScrollPage(targetIndex + 1);
      pendingScrollIndexRef.current = targetIndex;
    } else if (viewMode === 'webtoon') {
      setCurrentIndex(clampReaderPageIndex(activeScrollPage - 1, totalPages));
    }
    setViewMode(nextMode);
  };

  const handleZipClick = async () => {
    if (translatedCount === 0) {
      showToast('⚠️ Translate pages in this reader before downloading ZIP.', 'error', true);
      return;
    }
    if (!onExportZip || isExporting) return;
    setIsExporting(true);
    try {
      await onExportZip();
      showToast(`✓ Download started (${translatedCount} pages)`);
    } catch {
      showToast('ZIP Export failed. Try again.', 'error', true);
    } finally {
      setIsExporting(false);
    }
  };

  // Lock body scroll while modal is mounted
  useEffect(() => {
    if (!isOpen) return;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, [isOpen]);

  // Keyboard navigation
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if typing inside an editable field
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
        return;
      }

      if (e.key === 'f' || e.key === 'F') {
        if (!e.altKey && !e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          setShowOriginal((prev) => !prev);
          return;
        }
      }

      if (e.key === 'w' || e.key === 'W') {
        if (!e.altKey && !e.ctrlKey && !e.metaKey && viewMode === 'webtoon') {
          e.preventDefault();
          setWebtoonWidth((prev) => (prev === 'md' ? 'lg' : prev === 'lg' ? 'full' : 'md'));
          return;
        }
      }

      if (viewMode === 'single' || viewMode === 'double') {
        const step = viewMode === 'double' ? 2 : 1;
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          if (isRtl) {
            // RTL: ArrowRight = previous page
            setCurrentIndex((prev) => Math.max(0, prev - step));
          } else {
            // LTR: ArrowRight = next page
            setCurrentIndex((prev) => Math.min(totalPages - 1, prev + step));
          }
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (isRtl) {
            // RTL: ArrowLeft = next page
            setCurrentIndex((prev) => Math.min(totalPages - 1, prev + step));
          } else {
            // LTR: ArrowLeft = previous page
            setCurrentIndex((prev) => Math.max(0, prev - step));
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleClose, viewMode, totalPages, isRtl]);

  // Track active page during continuous vertical scrolling
  const handleScroll = useCallback(() => {
    if (viewMode !== 'webtoon' || !containerRef.current) return;
    const container = containerRef.current;
    const pageElements = container.querySelectorAll<HTMLElement>('[data-reader-page]');
    const viewportMiddle = container.scrollTop + container.clientHeight / 2;

    for (const el of Array.from(pageElements)) {
      const top = el.offsetTop;
      const height = el.offsetHeight;
      if (viewportMiddle >= top && viewportMiddle <= top + height) {
        const pageNum = Number(el.getAttribute('data-reader-page'));
        if (pageNum) setActiveScrollPage(pageNum);
        break;
      }
    }
  }, [viewMode]);

  if (!isOpen) return null;

  return (
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-label="Distraction-Free Chapter Reader"
      className="kites-reader-modal"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100dvh',
        zIndex: 1000000,
        backgroundColor: 'rgba(10, 10, 10, 0.98)',
        color: '#ffffff',
        display: 'flex',
        flexDirection: 'column',
        userSelect: 'none',
        overflow: 'hidden',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      }}
    >
      {/* Top Controls Header Bar */}
      <header
        className="kites-reader-header"
        style={{
          height: '48px',
          minHeight: '48px',
          backgroundColor: 'rgba(18, 18, 18, 0.95)',
          borderBottom: '1px solid rgba(255, 255, 255, 0.12)',
          padding: '0 16px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: '12px',
          flexShrink: 0,
          zIndex: 1000001,
          width: '100%',
          boxSizing: 'border-box',
        }}
      >
        {/* Left: Close & Title & Page counter */}
        <div className="kites-reader-header-left" style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
          <button
            onClick={handleClose}
            className="kites-reader-btn"
            style={{
              padding: '6px 8px',
              borderRadius: '6px',
              color: 'rgba(255, 255, 255, 0.8)',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              cursor: 'pointer',
              background: 'rgba(255, 255, 255, 0.08)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
            }}
            title="Exit Reader (Esc)"
          >
            <X size={15} />
            <kbd className="kites-reader-kbd" style={{ fontSize: '10px', padding: '1px 4px', borderRadius: '3px', background: 'rgba(255, 255, 255, 0.15)' }}>
              Esc
            </kbd>
          </button>

          <div style={{ height: '16px', width: '1px', backgroundColor: 'rgba(255, 255, 255, 0.2)' }} />

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
            <span
              className="kites-reader-title"
              style={{ fontWeight: 600, color: '#ffffff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '240px' }}
              title={title || document.title}
            >
              {title || document.title}
            </span>
            <span
              className="kites-reader-page-counter"
              style={{ fontSize: '11px', fontFamily: 'monospace', color: 'rgba(255, 255, 255, 0.5)', whiteSpace: 'nowrap' }}
            >
              {viewMode === 'webtoon'
                ? `Page ${activeScrollPage} / ${totalPages}`
                : `Page ${currentIndex + 1}${viewMode === 'double' && currentIndex + 1 < totalPages ? `-${currentIndex + 2}` : ''} / ${totalPages}`}
            </span>
          </div>
        </div>

        {/* Center: View Mode Selector */}
        <div
          className="kites-reader-mode-group"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '2px',
            backgroundColor: 'rgba(255, 255, 255, 0.06)',
            padding: '2px',
            borderRadius: '8px',
            border: '1px solid rgba(255, 255, 255, 0.1)',
          }}
        >
          <button
            onClick={() => handleViewModeChange('webtoon')}
            className={`kites-reader-btn ${viewMode === 'webtoon' ? 'active' : ''}`}
            style={{
              padding: '4px 8px',
              borderRadius: '6px',
              fontSize: '11px',
              fontWeight: 500,
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              cursor: 'pointer',
              border: 'none',
              backgroundColor: viewMode === 'webtoon' ? 'rgba(255, 255, 255, 0.2)' : 'transparent',
              color: viewMode === 'webtoon' ? '#ffffff' : 'rgba(255, 255, 255, 0.6)',
            }}
            title="Continuous Vertical Stream (Webtoon)"
          >
            <BookOpen size={13} />
            <span>Webtoon</span>
          </button>
          <button
            onClick={() => handleViewModeChange('single')}
            className={`kites-reader-btn ${viewMode === 'single' ? 'active' : ''}`}
            style={{
              padding: '4px 8px',
              borderRadius: '6px',
              fontSize: '11px',
              fontWeight: 500,
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              cursor: 'pointer',
              border: 'none',
              backgroundColor: viewMode === 'single' ? 'rgba(255, 255, 255, 0.2)' : 'transparent',
              color: viewMode === 'single' ? '#ffffff' : 'rgba(255, 255, 255, 0.6)',
            }}
            title="Single Page Mode"
          >
            <FileText size={13} />
            <span>Single</span>
          </button>
          <button
            onClick={() => handleViewModeChange('double')}
            className={`kites-reader-btn ${viewMode === 'double' ? 'active' : ''}`}
            style={{
              padding: '4px 8px',
              borderRadius: '6px',
              fontSize: '11px',
              fontWeight: 500,
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              cursor: 'pointer',
              border: 'none',
              backgroundColor: viewMode === 'double' ? 'rgba(255, 255, 255, 0.2)' : 'transparent',
              color: viewMode === 'double' ? '#ffffff' : 'rgba(255, 255, 255, 0.6)',
            }}
            title="Double Page Spread Mode"
          >
            <Columns size={13} />
            <span>Double</span>
          </button>
        </div>

        {/* Right: Translate All / Width / Flip / Direction / ZIP */}
        <div className="kites-reader-header-right" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {(storyContext || onSaveStoryContext) && (
            <button
              type="button"
              onClick={() => setShowContextPanel((prev) => !prev)}
              aria-label="Story context"
              aria-expanded={showContextPanel}
              className="kites-reader-btn"
              style={{
                padding: '4px 8px',
                borderRadius: '6px',
                fontSize: '11px',
                fontWeight: 500,
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                cursor: 'pointer',
                border: showContextPanel ? '1px solid rgba(244, 68, 109, 0.6)' : '1px solid rgba(255, 255, 255, 0.15)',
                backgroundColor: showContextPanel ? 'rgba(244, 68, 109, 0.18)' : 'rgba(255, 255, 255, 0.08)',
                color: '#ffffff',
              }}
              title="Edit story context for this chapter"
            >
              <MessageSquare size={13} />
              <span>
                Context{storyContext && storyContext.previousPagesCount > 0 ? ` (${storyContext.previousPagesCount})` : ''}
              </span>
            </button>
          )}

          {/* Top-to-Bottom Translate All Action Button */}
          {isAllTranslated ? (
            <div
              style={{
                padding: '4px 10px',
                borderRadius: '6px',
                fontSize: '11px',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                backgroundColor: 'rgba(16, 185, 129, 0.15)',
                color: '#34d399',
                border: '1px solid rgba(16, 185, 129, 0.3)',
              }}
              title="All chapter pages are translated"
            >
              <Check size={13} />
              <span>All Translated</span>
            </div>
          ) : isTranslatingChapter ? (
            <div
              style={{
                padding: '4px 10px',
                borderRadius: '6px',
                fontSize: '11px',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                backgroundColor: 'rgba(244, 68, 109, 0.15)',
                color: '#f4446d',
                border: '1px solid rgba(244, 68, 109, 0.3)',
              }}
              title="Translating pages in background sequentially"
            >
              <Loader size={12} className="animate-spin" />
              <span>Translating {translatedCount}/{totalPages}…</span>
            </div>
          ) : onTranslateAll && untranslatedUrls.length > 0 ? (
            <button
              onClick={() => onTranslateAll(untranslatedUrls)}
              className="kites-reader-btn kites-reader-btn-primary"
              style={{
                padding: '5px 12px',
                borderRadius: '6px',
                fontSize: '11px',
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                cursor: 'pointer',
                backgroundColor: '#f4446d',
                color: '#ffffff',
                border: '1px solid #f4446d',
                boxShadow: '0 2px 8px rgba(244, 68, 109, 0.35)',
              }}
              title="Translate all pages in top-to-bottom sequence"
            >
              <Sparkles size={13} />
              <span>Translate Chapter ({untranslatedUrls.length})</span>
            </button>
          ) : null}

          {/* Width Preset (Webtoon only) */}
          {viewMode === 'webtoon' && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '2px',
                backgroundColor: 'rgba(255, 255, 255, 0.06)',
                padding: '2px',
                borderRadius: '6px',
                border: '1px solid rgba(255, 255, 255, 0.1)',
              }}
            >
              {(['md', 'lg', 'full'] as WebtoonWidthPreset[]).map((preset) => (
                <button
                  key={preset}
                  onClick={() => setWebtoonWidth(preset)}
                  className={`kites-reader-btn ${webtoonWidth === preset ? 'active' : ''}`}
                  style={{
                    padding: '3px 6px',
                    borderRadius: '4px',
                    textTransform: 'uppercase',
                    fontFamily: 'monospace',
                    fontSize: '10px',
                    cursor: 'pointer',
                    border: 'none',
                    backgroundColor: webtoonWidth === preset ? 'rgba(255, 255, 255, 0.2)' : 'transparent',
                    color: webtoonWidth === preset ? '#ffffff' : 'rgba(255, 255, 255, 0.5)',
                    fontWeight: webtoonWidth === preset ? 700 : 400,
                  }}
                  title={`Width: ${preset}`}
                >
                  {preset}
                </button>
              ))}
            </div>
          )}

          {/* Reading Direction Toggle (Single/Double mode) */}
          {(viewMode === 'single' || viewMode === 'double') && (
            <button
              onClick={() => setIsRtl((prev) => !prev)}
              className="kites-reader-btn"
              style={{
                padding: '4px 8px',
                borderRadius: '6px',
                color: 'rgba(255, 255, 255, 0.7)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                fontSize: '11px',
                border: '1px solid rgba(255, 255, 255, 0.1)',
                background: 'rgba(255, 255, 255, 0.06)',
              }}
              title={`Reading Direction: ${isRtl ? 'Right-to-Left (Manga)' : 'Left-to-Right (Webtoon)'}`}
            >
              <ArrowLeftRight size={13} />
              <span style={{ fontFamily: 'monospace', fontSize: '10px' }}>{isRtl ? 'RTL' : 'LTR'}</span>
            </button>
          )}

          {/* Original vs Translated Flip Toggle */}
          <button
            onClick={() => setShowOriginal((prev) => !prev)}
            className="kites-reader-btn"
            style={{
              padding: '4px 8px',
              borderRadius: '6px',
              fontSize: '11px',
              fontWeight: 500,
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              cursor: 'pointer',
              border: showOriginal ? '1px solid rgba(245, 158, 11, 0.5)' : '1px solid rgba(255, 255, 255, 0.15)',
              backgroundColor: showOriginal ? 'rgba(245, 158, 11, 0.15)' : 'rgba(255, 255, 255, 0.08)',
              color: showOriginal ? '#fbbf24' : '#ffffff',
            }}
            title="Toggle Original Artwork / Translation (F)"
          >
            {showOriginal ? <EyeOff size={13} /> : <Eye size={13} />}
            <span>{showOriginal ? 'Original' : 'Translated'}</span>
            <kbd className="kites-reader-kbd" style={{ fontSize: '9px', padding: '1px 4px', background: 'rgba(255, 255, 255, 0.2)' }}>
              F
            </kbd>
          </button>

          {/* ZIP Export Button */}
          {onExportZip && (
            <button
              onClick={handleZipClick}
              disabled={isExporting}
              className="kites-reader-btn"
              style={{
                padding: '6px 8px',
                borderRadius: '6px',
                color: translatedCount === 0 ? 'rgba(255, 255, 255, 0.4)' : 'rgba(255, 255, 255, 0.9)',
                cursor: isExporting ? 'wait' : translatedCount === 0 ? 'not-allowed' : 'pointer',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                background: translatedCount === 0 ? 'rgba(255, 255, 255, 0.04)' : 'rgba(255, 255, 255, 0.08)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                opacity: translatedCount === 0 ? 0.5 : 1,
              }}
              title={
                translatedCount === 0
                  ? 'No translated pages in this reader yet. Translate pages first to export ZIP.'
                  : `Download Chapter ZIP (${translatedCount} page${translatedCount === 1 ? '' : 's'})`
              }
            >
              {isExporting ? <Loader size={14} className="animate-spin text-[#f4446d]" /> : <Download size={14} />}
            </button>
          )}
        </div>
      </header>

      {(storyContext || onSaveStoryContext) && showContextPanel && (
        <ChapterReaderContextPanel
          storyContext={storyContext}
          onSave={onSaveStoryContext}
          onCreateProject={onCreateProjectFromChapter}
          onClose={() => setShowContextPanel(false)}
        />
      )}

      {/* Floating Status / Error Feedback Toast */}
      {toastMessage && (
        <div
          role={toastKind === 'error' ? 'alert' : 'status'}
          aria-live={toastKind === 'error' ? 'assertive' : 'polite'}
          style={{
            position: 'fixed',
            top: '56px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 999999,
            backgroundColor: 'rgba(20, 20, 24, 0.95)',
            color: '#ffffff',
            padding: '8px 18px',
            borderRadius: '9999px',
            boxShadow: '0 6px 24px rgba(0, 0, 0, 0.6)',
            border: '1px solid rgba(255, 255, 255, 0.15)',
            fontSize: '12px',
            fontWeight: 500,
            backdropFilter: 'blur(10px)',
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          {toastMessage}
        </div>
      )}

      {/* Main Reading Viewport Area */}
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className="kites-reader-viewport"
        style={{
          flex: '1 1 0%',
          overflowY: 'auto',
          overflowX: 'hidden',
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          backgroundColor: '#050505',
          width: '100%',
          height: 'calc(100dvh - 48px)',
          scrollBehavior: 'smooth',
        }}
      >
        {pages.length === 0 ? (
          <div
            style={{
              flex: '1 1 0%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '32px',
              textAlign: 'center',
              color: 'rgba(255, 255, 255, 0.5)',
            }}
          >
            <BookOpen size={36} style={{ marginBottom: '12px', opacity: 0.4 }} />
            <p style={{ fontSize: '14px', fontWeight: 500, margin: '0 0 6px 0' }}>No chapter pages found on this tab.</p>
            <p style={{ fontSize: '12px', color: 'rgba(255, 255, 255, 0.4)', margin: 0 }}>Open a manga or webtoon reader page to view chapter panels.</p>
          </div>
        ) : viewMode === 'webtoon' ? (
          /* Continuous Vertical Stream (Webtoon) */
          <div
            className={`kites-reader-webtoon-container ${WIDTH_CLASSES[webtoonWidth]}`}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              width: '100%',
              maxWidth: webtoonWidth === 'md' ? '768px' : webtoonWidth === 'lg' ? '1024px' : '100%',
              margin: '0 auto',
              padding: 0,
            }}
          >
            {pages.map((page, idx) => {
              const isShowingOriginal = showOriginal || !page.isTranslated || !page.translatedUrl;
              const src = isShowingOriginal ? page.url : page.translatedUrl;
              const isPageTranslating = isTranslatingChapter && !page.isTranslated;

              return (
                <div
                  key={page.id || `${page.url}-${idx}`}
                  data-reader-page={idx + 1}
                  className="kites-reader-page-item"
                  style={{
                    position: 'relative',
                    width: '100%',
                    backgroundColor: '#000000',
                    lineHeight: 0,
                    margin: 0,
                    padding: 0,
                    aspectRatio: page.width > 0 && page.height > 0 ? `${page.width} / ${page.height}` : undefined,
                  }}
                >
                  <img
                    src={src}
                    alt={`Page ${idx + 1}`}
                    loading={idx < 3 ? 'eager' : 'lazy'}
                    className="kites-reader-page-img"
                    style={{
                      width: '100%',
                      height: 'auto',
                      display: 'block',
                      userSelect: 'none',
                      margin: 0,
                      padding: 0,
                      border: 'none',
                      transition: 'opacity 0.25s ease',
                    }}
                    draggable={false}
                  />

                  {/* Live Streaming Translation Pill */}
                  {isPageTranslating && (
                    <div
                      style={{
                        position: 'absolute',
                        left: '12px',
                        bottom: '12px',
                        backgroundColor: 'rgba(0, 0, 0, 0.82)',
                        backdropFilter: 'blur(6px)',
                        WebkitBackdropFilter: 'blur(6px)',
                        color: '#f4446d',
                        fontSize: '11px',
                        fontFamily: 'system-ui, sans-serif',
                        fontWeight: 600,
                        padding: '4px 10px',
                        borderRadius: '9999px',
                        border: '1px solid rgba(244, 68, 109, 0.4)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        pointerEvents: 'none',
                        zIndex: 10,
                      }}
                    >
                      <Loader size={11} className="animate-spin" />
                      <span>Translating page {idx + 1}…</span>
                    </div>
                  )}

                  {/* Subtle page indicator badge */}
                  <div
                    className="kites-reader-page-badge"
                    style={{
                      position: 'absolute',
                      right: '12px',
                      bottom: '12px',
                      backgroundColor: 'rgba(0, 0, 0, 0.75)',
                      color: 'rgba(255, 255, 255, 0.75)',
                      fontSize: '10px',
                      fontFamily: 'monospace',
                      padding: '2px 8px',
                      borderRadius: '4px',
                      pointerEvents: 'none',
                      zIndex: 10,
                    }}
                  >
                    {page.isTranslated && !showOriginal ? `✓ p. ${idx + 1}` : `p. ${idx + 1}`}
                  </div>
                </div>
              );
            })}
          </div>
        ) : viewMode === 'single' ? (
          /* Single Page View */
          <div
            className="kites-reader-panel-container"
            style={{
              flex: '1 1 0%',
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              position: 'relative',
              padding: '16px',
              boxSizing: 'border-box',
            }}
          >
            {pages[currentIndex] && (
              <div style={{ position: 'relative', display: 'inline-block' }}>
                <img
                  src={
                    showOriginal || !pages[currentIndex].isTranslated || !pages[currentIndex].translatedUrl
                      ? pages[currentIndex].url
                      : pages[currentIndex].translatedUrl
                  }
                  alt={`Page ${currentIndex + 1}`}
                  className="kites-reader-single-img"
                  style={{
                    maxHeight: 'calc(100dvh - 80px)',
                    maxWidth: '100%',
                    objectFit: 'contain',
                    boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)',
                    display: 'block',
                    transition: 'opacity 0.25s ease',
                  }}
                  draggable={false}
                />
                {isTranslatingChapter && !pages[currentIndex].isTranslated && (
                  <div
                    style={{
                      position: 'absolute',
                      left: '12px',
                      bottom: '12px',
                      backgroundColor: 'rgba(0, 0, 0, 0.82)',
                      color: '#f4446d',
                      fontSize: '11px',
                      fontWeight: 600,
                      padding: '4px 10px',
                      borderRadius: '9999px',
                      border: '1px solid rgba(244, 68, 109, 0.4)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    <Loader size={11} className="animate-spin" />
                    <span>Translating page {currentIndex + 1}…</span>
                  </div>
                )}
              </div>
            )}

            {/* Click zones for navigation */}
            <button
              onClick={() => setCurrentIndex((prev) => (isRtl ? Math.min(totalPages - 1, prev + 1) : Math.max(0, prev - 1)))}
              disabled={isRtl ? currentIndex >= totalPages - 1 : currentIndex <= 0}
              className="kites-reader-nav-prev"
              style={{
                position: 'absolute',
                left: '16px',
                top: '50%',
                transform: 'translateY(-50%)',
                width: '48px',
                height: '80px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'rgba(255, 255, 255, 0.08)',
                color: '#ffffff',
                border: '1px solid rgba(255, 255, 255, 0.15)',
                borderRadius: '8px',
                cursor: 'pointer',
                zIndex: 1000002,
              }}
              title={isRtl ? 'Next Page' : 'Previous Page'}
            >
              <ChevronLeft size={24} />
            </button>
            <button
              onClick={() => setCurrentIndex((prev) => (isRtl ? Math.max(0, prev - 1) : Math.min(totalPages - 1, prev + 1)))}
              disabled={isRtl ? currentIndex <= 0 : currentIndex >= totalPages - 1}
              className="kites-reader-nav-next"
              style={{
                position: 'absolute',
                right: '16px',
                top: '50%',
                transform: 'translateY(-50%)',
                width: '48px',
                height: '80px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'rgba(255, 255, 255, 0.08)',
                color: '#ffffff',
                border: '1px solid rgba(255, 255, 255, 0.15)',
                borderRadius: '8px',
                cursor: 'pointer',
                zIndex: 1000002,
              }}
              title={isRtl ? 'Previous Page' : 'Next Page'}
            >
              <ChevronRight size={24} />
            </button>
          </div>
        ) : (
          /* Double Page Spread View */
          <div
            className="kites-reader-panel-container"
            style={{
              flex: '1 1 0%',
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              position: 'relative',
              padding: '16px',
              boxSizing: 'border-box',
            }}
          >
            <div
              className="kites-reader-double-container"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '4px',
                maxHeight: 'calc(100dvh - 80px)',
                maxWidth: '100%',
                flexDirection: isRtl ? 'row-reverse' : 'row',
              }}
            >
              {pages[currentIndex] && (
                <div style={{ position: 'relative', display: 'inline-block' }}>
                  <img
                    src={
                      showOriginal || !pages[currentIndex].isTranslated || !pages[currentIndex].translatedUrl
                        ? pages[currentIndex].url
                        : pages[currentIndex].translatedUrl
                    }
                    alt={`Page ${currentIndex + 1}`}
                    className="kites-reader-double-img"
                    style={{
                      maxHeight: 'calc(100dvh - 80px)',
                      maxWidth: 'calc(50vw - 24px)',
                      objectFit: 'contain',
                      boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)',
                      display: 'block',
                      transition: 'opacity 0.25s ease',
                    }}
                    draggable={false}
                  />
                  {isTranslatingChapter && !pages[currentIndex].isTranslated && (
                    <div
                      style={{
                        position: 'absolute',
                        left: '8px',
                        bottom: '8px',
                        backgroundColor: 'rgba(0, 0, 0, 0.82)',
                        color: '#f4446d',
                        fontSize: '10px',
                        fontWeight: 600,
                        padding: '3px 8px',
                        borderRadius: '9999px',
                        border: '1px solid rgba(244, 68, 109, 0.4)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                    >
                      <Loader size={10} className="animate-spin" />
                      <span>Translating p. {currentIndex + 1}…</span>
                    </div>
                  )}
                </div>
              )}
              {currentIndex + 1 < totalPages && pages[currentIndex + 1] && (
                <div style={{ position: 'relative', display: 'inline-block' }}>
                  <img
                    src={
                      showOriginal || !pages[currentIndex + 1].isTranslated || !pages[currentIndex + 1].translatedUrl
                        ? pages[currentIndex + 1].url
                        : pages[currentIndex + 1].translatedUrl
                    }
                    alt={`Page ${currentIndex + 2}`}
                    className="kites-reader-double-img"
                    style={{
                      maxHeight: 'calc(100dvh - 80px)',
                      maxWidth: 'calc(50vw - 24px)',
                      objectFit: 'contain',
                      boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)',
                      display: 'block',
                      transition: 'opacity 0.25s ease',
                    }}
                    draggable={false}
                  />
                  {isTranslatingChapter && !pages[currentIndex + 1].isTranslated && (
                    <div
                      style={{
                        position: 'absolute',
                        left: '8px',
                        bottom: '8px',
                        backgroundColor: 'rgba(0, 0, 0, 0.82)',
                        color: '#f4446d',
                        fontSize: '10px',
                        fontWeight: 600,
                        padding: '3px 8px',
                        borderRadius: '9999px',
                        border: '1px solid rgba(244, 68, 109, 0.4)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}
                    >
                      <Loader size={10} className="animate-spin" />
                      <span>Translating p. {currentIndex + 2}…</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Click navigation */}
            <button
              onClick={() => setCurrentIndex((prev) => (isRtl ? Math.min(totalPages - 1, prev + 2) : Math.max(0, prev - 2)))}
              disabled={isRtl ? currentIndex + 1 >= totalPages - 1 : currentIndex <= 0}
              className="kites-reader-nav-prev"
              style={{
                position: 'absolute',
                left: '16px',
                top: '50%',
                transform: 'translateY(-50%)',
                width: '48px',
                height: '80px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'rgba(255, 255, 255, 0.08)',
                color: '#ffffff',
                border: '1px solid rgba(255, 255, 255, 0.15)',
                borderRadius: '8px',
                cursor: 'pointer',
                zIndex: 1000002,
              }}
              title={isRtl ? 'Next Spread' : 'Previous Spread'}
            >
              <ChevronLeft size={24} />
            </button>
            <button
              onClick={() => setCurrentIndex((prev) => (isRtl ? Math.max(0, prev - 2) : Math.min(totalPages - 1, prev + 2)))}
              disabled={isRtl ? currentIndex <= 0 : currentIndex + 1 >= totalPages - 1}
              className="kites-reader-nav-next"
              style={{
                position: 'absolute',
                right: '16px',
                top: '50%',
                transform: 'translateY(-50%)',
                width: '48px',
                height: '80px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: 'rgba(255, 255, 255, 0.08)',
                color: '#ffffff',
                border: '1px solid rgba(255, 255, 255, 0.15)',
                borderRadius: '8px',
                cursor: 'pointer',
                zIndex: 1000002,
              }}
              title={isRtl ? 'Previous Spread' : 'Next Spread'}
            >
              <ChevronRight size={24} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
