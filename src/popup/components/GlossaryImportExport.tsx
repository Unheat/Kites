import { useRef, useState, type ChangeEvent } from 'react';
import { Download, Upload } from 'lucide-react';
import {
  serializeGlossaryFile,
  GLOSSARY_EXPORT_BASENAME,
  type GlossaryEntry,
  type GlossaryFileFormat,
} from '../../shared/glossary';
import { triggerBrowserDownload } from '../../shared/utils/download';
import type { GlossaryImportMode, GlossaryImportStatus } from './glossaryPanelHelpers';
import { useI18n } from '../../shared/i18n';

/** Props for the glossary import/export toolbar. */
export interface GlossaryImportExportProps {
  entries: readonly GlossaryEntry[];
  status: GlossaryImportStatus | null;
  onImport: (file: File, mode: GlossaryImportMode) => void;
}

const EXPORT_MIME_TYPES: Record<GlossaryFileFormat, string> = {
  json: 'application/json',
  tsv: 'text/tab-separated-values',
  txt: 'text/plain',
};

/**
 * Renders glossary file import/export controls and the status line.
 * @param props - Current entries, status, and import callback.
 * @returns The rendered toolbar and status line.
 */
export default function GlossaryImportExport({
  entries,
  status,
  onImport,
}: GlossaryImportExportProps) {
  const { t } = useI18n();
  const [importMode, setImportMode] = useState<GlossaryImportMode>('merge');
  const [exportFormat, setExportFormat] = useState<GlossaryFileFormat>('json');
  const fileInputRef = useRef<HTMLInputElement>(null);

  /**
   * Forwards the selected file and current import mode to the parent.
   * @param event - File input change event.
   * @returns Nothing.
   */
  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) onImport(file, importMode);
  };

  /**
   * Serializes the current entries and triggers a browser download.
   * @returns Nothing.
   */
  const handleExport = () => {
    const content = serializeGlossaryFile(entries, exportFormat);
    const mime = EXPORT_MIME_TYPES[exportFormat];
    triggerBrowserDownload(
      new Blob([content], { type: `${mime};charset=utf-8` }),
      `${GLOSSARY_EXPORT_BASENAME}.${exportFormat}`
    );
  };

  return (
    <>
      <div className="flex items-center gap-1.5 mt-2 pt-2 border-t border-[var(--color-dust)] border-opacity-40">
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.tsv,.txt,application/json,text/tab-separated-values,text/plain"
          aria-label={t('settings.glossary.io.importFile')}
          className="hidden"
          onChange={handleFileChange}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-1 px-1.5 py-1 text-[10px] bg-[var(--color-paper)] border border-[var(--color-dust)] rounded hover:bg-[var(--color-dust)] hover:bg-opacity-30 cursor-pointer"
          title={t('settings.glossary.io.importFile')}
        >
          <Upload size={11} /> {t('settings.glossary.io.import')}
        </button>
        <select
          aria-label={t('settings.glossary.io.importMode')}
          value={importMode}
          onChange={(e) => setImportMode(e.target.value as GlossaryImportMode)}
          className="px-1 py-1 text-[10px] bg-[var(--color-paper)] border border-[var(--color-dust)] rounded text-[var(--color-ink)]"
          title={t('settings.glossary.io.importMode')}
        >
          <option value="merge">{t('settings.glossary.io.merge')}</option>
          <option value="replace">{t('settings.glossary.io.replace')}</option>
        </select>
        <span className="flex-1" />
        <select
          aria-label={t('settings.glossary.io.exportFormat')}
          value={exportFormat}
          onChange={(e) => setExportFormat(e.target.value as GlossaryFileFormat)}
          className="px-1 py-1 text-[10px] bg-[var(--color-paper)] border border-[var(--color-dust)] rounded text-[var(--color-ink)]"
          title={t('settings.glossary.io.exportFormat')}
        >
          <option value="json">JSON</option>
          <option value="tsv">TSV</option>
          <option value="txt">TXT</option>
        </select>
        <button
          type="button"
          onClick={handleExport}
          disabled={entries.length === 0}
          className="flex items-center gap-1 px-1.5 py-1 text-[10px] bg-[var(--color-paper)] border border-[var(--color-dust)] rounded hover:bg-[var(--color-dust)] hover:bg-opacity-30 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          title={t('settings.glossary.io.exportGlossary')}
        >
          <Download size={11} /> {t('settings.glossary.io.export')}
        </button>
      </div>

      {status && (
        <p
          role={status.kind === 'error' ? 'alert' : 'status'}
          className={`text-[10px] mt-1.5 ${status.kind === 'error' ? 'text-[var(--color-danger)]' : 'text-[var(--color-muted)]'}`}
        >
          {status.message}
        </p>
      )}
    </>
  );
}
