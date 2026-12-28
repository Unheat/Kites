import type { CSSProperties } from 'react';

/** Floating panel style anchored under the reader header. */
export const READER_CONTEXT_PANEL_STYLE: CSSProperties = {
  position: 'absolute',
  top: '52px',
  right: '16px',
  width: '320px',
  maxWidth: 'calc(100vw - 32px)',
  zIndex: 1000002,
  backgroundColor: 'rgba(18, 18, 18, 0.98)',
  border: '1px solid rgba(255, 255, 255, 0.16)',
  borderRadius: '10px',
  padding: '12px',
  boxShadow: '0 8px 28px rgba(0, 0, 0, 0.55)',
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  fontSize: '12px',
  color: '#ffffff',
};
