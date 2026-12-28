import React, { useEffect, useState } from 'react';
import { Type, Upload, X, Check, AlertCircle, Download } from 'lucide-react';
import { useI18n } from '../../shared/i18n';
import { FONT_CATALOG } from '../../shared/fontCatalog';

export interface FontManagerModalProps {
  onClose: () => void;
}

/** Families shipped in the extension package and registered by `src/index.css`. */
const BUNDLED_FAMILIES = [
  'CC Wild Words',
  'WildWords',
  'Kites Comic',
  'Anime Ace',
  'MTO Comic 1',
  'MTO Comic 2',
  'Patrick Hand SC',
] as const;

/** A font the browser can currently render, and where it came from. */
interface InstalledFont {
  family: string;
  source: 'bundled' | 'session' | 'catalog';
}

/** Result of the most recent upload attempt, rendered with matching semantics. */
interface UploadStatus {
  kind: 'success' | 'error';
  message: string;
}

/**
 * Reads the families the document can actually render.
 *
 * `document.fonts` lists registered `FontFace` objects, including the bundled
 * faces declared in CSS and any font uploaded this session. It cannot tell a
 * bundled face from a catalog download, so the caller labels those separately.
 *
 * @returns The installed family names, excluding the bundled list.
 */
function readDocumentFamilies(): string[] {
  const families: string[] = [];
  document.fonts.forEach((face) => {
    const family = face.family.replace(/^["']|["']$/g, '');
    if (family) families.push(family);
  });
  return families;
}

/**
 * Lists installed and downloadable fonts without claiming a download exists.
 *
 * Uploads register a `FontFace` on the document for this session; the record is
 * not persisted, and the UI says so instead of implying library storage.
 */
export const FontManagerModal: React.FC<FontManagerModalProps> = ({ onClose }) => {
  const { t } = useI18n();
  const [sessionFonts, setSessionFonts] = useState<string[]>([]);
  const [documentFamilies, setDocumentFamilies] = useState<string[]>([]);
  const [uploadStatus, setUploadStatus] = useState<UploadStatus | null>(null);

  useEffect(() => {
    setDocumentFamilies(readDocumentFamilies());
  }, []);

  const installedFamilyNames = new Set<string>([...BUNDLED_FAMILIES, ...documentFamilies]);
  const installedFonts: InstalledFont[] = [
    ...BUNDLED_FAMILIES.filter((family) => installedFamilyNames.has(family)).map((family) => ({
      family,
      source: 'bundled' as const,
    })),
    ...sessionFonts.map((family) => ({ family, source: 'session' as const })),
    ...FONT_CATALOG.filter((entry) => installedFamilyNames.has(entry.family) && !sessionFonts.includes(entry.family)).map((entry) => ({
      family: entry.family,
      source: 'catalog' as const,
    })),
  ];
  const downloadableFonts = FONT_CATALOG.filter((entry) => !installedFamilyNames.has(entry.family));

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const buffer = await file.arrayBuffer();
      const fontName = file.name.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_');
      const fontFace = new FontFace(fontName, buffer);
      await fontFace.load();
      document.fonts.add(fontFace);

      setSessionFonts((prev) => (prev.includes(fontName) ? prev : [...prev, fontName]));
      setUploadStatus({ kind: 'success', message: t('studio.modals.fontManager.addedSession', { name: fontName }) });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setUploadStatus({ kind: 'error', message: t('studio.modals.fontManager.loadFailed', { detail }) });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-xl border border-[#282d3f] bg-[#12141c] p-5 shadow-2xl text-slate-100 flex flex-col">
        <div className="flex items-center justify-between pb-3 border-b border-[#282d3f]">
          <div className="flex items-center gap-2 font-medium text-sm text-slate-200">
            <Type className="w-4 h-4 text-[#e85c82]" />
            {t('studio.modals.fontManager.title')}
          </div>
          <button
            onClick={onClose}
            aria-label={t('studio.modals.fontManager.closeAria')}
            className="p-1 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1c1f2e] transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-4">
          <label className="flex flex-col items-center justify-center p-4 rounded-xl border-2 border-dashed border-[#282d3f] bg-[#090a0f] hover:border-[#e85c82]/60 hover:bg-[#12141c] cursor-pointer transition">
            <Upload className="w-6 h-6 text-[#e85c82] mb-1" />
            <span className="text-xs font-medium text-slate-200">{t('studio.modals.fontManager.uploadLabel')}</span>
            <span className="text-[11px] text-[var(--color-studio-muted)] mt-0.5">
              {t('studio.modals.fontManager.uploadHint')}
            </span>
            <input
              type="file"
              accept=".ttf,.otf,.woff,.woff2"
              onChange={handleFileUpload}
              className="hidden"
            />
          </label>
        </div>

        {uploadStatus && (
          <div
            role={uploadStatus.kind === 'error' ? 'alert' : 'status'}
            className={`mt-3 p-2 rounded-lg border text-xs flex items-start gap-2 ${
              uploadStatus.kind === 'error'
                ? 'bg-[#451a1e] border-[#fca5a5]/40 text-[#fca5a5]'
                : 'bg-[#166534]/20 border-[#6ee7b7]/40 text-[#6ee7b7]'
            }`}
          >
            {uploadStatus.kind === 'error' ? (
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            ) : (
              <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            )}
            <span className="leading-relaxed">{uploadStatus.message}</span>
          </div>
        )}

        <div className="mt-4">
          <h4 className="text-xs font-semibold text-slate-400 mb-2">
            {t('studio.modals.fontManager.installedHeading', { count: installedFonts.length })}
          </h4>
          <div className="space-y-1.5 max-h-[180px] overflow-y-auto pr-1">
            {installedFonts.map((font) => (
              <div
                key={`${font.source}:${font.family}`}
                className="flex items-center justify-between p-2.5 rounded-lg bg-[#090a0f] border border-[#282d3f]/60 text-xs"
              >
                <span className="font-medium text-slate-200 truncate" style={{ fontFamily: font.family }}>
                  {font.family}
                </span>
                <span className="px-2 py-0.5 rounded text-[10px] bg-[#1c1f2e] text-[var(--color-studio-muted)] shrink-0 ml-2">
                  {t(font.source === 'bundled' ? 'studio.modals.fontManager.bundled' : font.source === 'session' ? 'studio.modals.fontManager.thisSession' : 'studio.modals.fontManager.downloaded')}
                </span>
              </div>
            ))}
            {installedFonts.length === 0 && (
              <p className="text-[11px] text-[var(--color-studio-muted)] p-2">
                {t('studio.modals.fontManager.empty')}
              </p>
            )}
          </div>
        </div>

        {downloadableFonts.length > 0 && (
          <div className="mt-4">
            <h4 className="text-xs font-semibold text-slate-400 mb-2">
              {t('studio.modals.fontManager.availableHeading', { count: downloadableFonts.length })}
            </h4>
            <div className="space-y-1.5 max-h-[120px] overflow-y-auto pr-1">
              {downloadableFonts.map((font) => (
                <div
                  key={font.id}
                  className="flex items-center justify-between p-2.5 rounded-lg bg-[#090a0f] border border-[#282d3f]/60 text-xs"
                >
                  <span className="text-slate-300 truncate">{font.label}</span>
                  <span className="flex items-center gap-1 text-[10px] text-[var(--color-studio-muted)] shrink-0 ml-2">
                    <Download className="w-3 h-3" />
                    {Math.max(1, Math.round(font.sizeBytes / 1024))} KB
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-5 flex justify-end pt-3 border-t border-[#282d3f]">
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1c1f2e] border border-[#282d3f] text-slate-200 hover:bg-[#282d3f] transition"
          >
            {t('studio.modals.fontManager.done')}
          </button>
        </div>
      </div>
    </div>
  );
};
