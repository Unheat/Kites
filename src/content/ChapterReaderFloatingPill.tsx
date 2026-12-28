import { useEffect, useState, useRef } from 'react';
import { BookOpen, X } from 'lucide-react';
import { useI18n } from '../shared/i18n';
import {
  clampOnPageOpacity,
  isOnPageOpacityInteractive,
  onPageOpacityFraction,
} from '../shared/onPageVisibility';

/** Multiplier applied to the configured pill opacity while the page is scrolling. */
const SCROLL_DIM_FACTOR = 0.35;

interface ChapterReaderFloatingPillProps {
  pageCount: number;
  /** Configured opacity percentage (0–100) for the pill wrapper; 0% makes it non-interactive. */
  opacity: number;
  onOpen: () => void;
  onDismiss: () => void;
}

/**
 * Discreet floating pill docked at the bottom-right of the manga reading page.
 * Appears when multiple translated pages exist, allowing immediate entry into
 * distraction-free chapter reader mode without opening the extension popup.
 *
 * @param props - Page count, configured opacity, open handler, and dismissal callback.
 * @returns Floating pill element or null.
 */
export default function ChapterReaderFloatingPill({
  pageCount,
  opacity,
  onOpen,
  onDismiss,
}: ChapterReaderFloatingPillProps) {
  const { t } = useI18n();
  const [isScrolling, setIsScrolling] = useState(false);
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolling(true);
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
      scrollTimeoutRef.current = setTimeout(() => {
        setIsScrolling(false);
      }, 400);
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    };
  }, []);

  const clampedOpacity = clampOnPageOpacity(opacity);
  const opacityFraction = onPageOpacityFraction(clampedOpacity);
  const interactive = isOnPageOpacityInteractive(clampedOpacity);
  const wrapperOpacity = isScrolling ? opacityFraction * SCROLL_DIM_FACTOR : opacityFraction;

  if (pageCount < 2) return null;

  return (
    <div
      className={`kites-reader-pill ${isScrolling ? 'kites-scrolling' : ''}`}
      aria-hidden={interactive ? undefined : true}
      style={{
        position: 'fixed',
        bottom: '20px',
        right: '20px',
        zIndex: 999998,
        display: 'flex',
        alignItems: 'center',
        backgroundColor: 'rgba(18, 18, 18, 0.92)',
        color: '#ffffff',
        fontSize: '12px',
        borderRadius: '9999px',
        boxShadow: '0 4px 20px rgba(0, 0, 0, 0.5)',
        border: '1px solid rgba(255, 255, 255, 0.2)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        opacity: wrapperOpacity,
        pointerEvents: interactive ? 'auto' : 'none',
        transition: 'opacity 0.2s ease, transform 0.2s ease',
        fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      }}
    >
      <button
        onClick={onOpen}
        disabled={!interactive}
        tabIndex={interactive ? undefined : -1}
        className="kites-reader-pill-btn"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          padding: '6px 12px 6px 14px',
          background: 'transparent',
          border: 'none',
          color: '#ffffff',
          cursor: 'pointer',
          fontWeight: 500,
          fontSize: '12px',
          lineHeight: 1,
        }}
        title={t('content.pill.openTitle')}
      >
        <BookOpen size={14} color="#f4446d" />
        <span>{t('content.pill.open')}</span>
        <span
          className="kites-reader-pill-count"
          style={{
            fontFamily: 'monospace',
            fontSize: '10px',
            fontWeight: 700,
            backgroundColor: 'rgba(255, 255, 255, 0.2)',
            padding: '2px 6px',
            borderRadius: '9999px',
          }}
        >
          {pageCount}
        </span>
      </button>

      <button
        onClick={(e) => {
          e.stopPropagation();
          onDismiss();
        }}
        disabled={!interactive}
        tabIndex={interactive ? undefined : -1}
        className="kites-reader-pill-close"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '6px 10px 6px 4px',
          background: 'transparent',
          border: 'none',
          color: 'rgba(255, 255, 255, 0.45)',
          cursor: 'pointer',
        }}
        title={t('content.pill.dismissTitle')}
      >
        <X size={12} />
      </button>
    </div>
  );
}
