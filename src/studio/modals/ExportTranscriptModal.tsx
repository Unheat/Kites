import React, { useState, useMemo } from 'react';
import { FileText, Copy, Download, Check, X } from 'lucide-react';
import { useI18n } from '../../shared/i18n';
import { useStudioStore } from '../state/studioStore';

export interface ExportTranscriptModalProps {
  onClose: () => void;
}

export type ExportFormat = 'combined' | 'translated_only' | 'original_only' | 'separate';

export const ExportTranscriptModal: React.FC<ExportTranscriptModalProps> = ({ onClose }) => {
  const { t } = useI18n();
  const textObjects = useStudioStore((s) => s.textObjects);
  const [format, setFormat] = useState<ExportFormat>('combined');
  const [includeIndices, setIncludeIndices] = useState(true);
  const [extraSpacing, setExtraSpacing] = useState(true);
  const [copied, setCopied] = useState(false);

  const transcript = useMemo(() => {
    if (textObjects.length === 0) return t('studio.modals.exportTranscript.empty');

    const separator = extraSpacing ? '\n\n' : '\n';

    if (format === 'combined') {
      return textObjects
        .map((obj, i) => {
          const header = includeIndices ? `${t('studio.modals.exportTranscript.bubbleHeader', { index: i + 1 })}\n` : '';
          const orig = obj.originalText ? `${t('studio.modals.exportTranscript.originalLine', { text: obj.originalText })}\n` : '';
          const trans = t('studio.modals.exportTranscript.translatedLine', { text: obj.text });
          return `${header}${orig}${trans}`;
        })
        .join(separator);
    }

    if (format === 'translated_only') {
      return textObjects
        .map((obj, i) => (includeIndices
          ? t('studio.modals.exportTranscript.indexedLine', { index: i + 1, text: obj.text })
          : obj.text))
        .join(separator);
    }

    if (format === 'original_only') {
      return textObjects
        .map((obj, i) => {
          const text = obj.originalText || obj.text;
          return includeIndices
            ? t('studio.modals.exportTranscript.indexedLine', { index: i + 1, text })
            : text;
        })
        .join(separator);
    }

    if (format === 'separate') {
      const formatLine = (text: string, index: number) =>
        includeIndices
          ? t('studio.modals.exportTranscript.indexedLine', { index, text })
          : text;
      const origList = textObjects
        .map((obj, i) => formatLine(obj.originalText || t('studio.modals.exportTranscript.none'), i + 1))
        .join('\n');
      const transList = textObjects
        .map((obj, i) => formatLine(obj.text, i + 1))
        .join('\n');
      return `${t('studio.modals.exportTranscript.originalSection')}\n${origList}\n\n${t('studio.modals.exportTranscript.translatedSection')}\n${transList}`;
    }

    return '';
  }, [textObjects, format, includeIndices, extraSpacing, t]);

  const handleCopy = () => {
    navigator.clipboard.writeText(transcript);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = () => {
    const blob = new Blob([transcript], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `manga_transcript_${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-lg rounded-xl border border-[#282d3f] bg-[#12141c] p-5 shadow-2xl text-slate-100 flex flex-col max-h-[85vh]">
        <div className="flex items-center justify-between pb-3 border-b border-[#282d3f]">
          <div className="flex items-center gap-2 font-medium text-sm text-slate-200">
            <FileText className="w-4 h-4 text-[#e85c82]" />
            {t('studio.modals.exportTranscript.title')}
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1c1f2e] transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
          <button
            onClick={() => setFormat('combined')}
            className={`p-2 rounded-lg border text-left transition ${
              format === 'combined'
                ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82] font-medium'
                : 'border-[#282d3f] bg-[#090a0f] text-slate-400 hover:border-slate-700'
            }`}
          >
            {t('studio.modals.exportTranscript.combined')}
          </button>
          <button
            onClick={() => setFormat('translated_only')}
            className={`p-2 rounded-lg border text-left transition ${
              format === 'translated_only'
                ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82] font-medium'
                : 'border-[#282d3f] bg-[#090a0f] text-slate-400 hover:border-slate-700'
            }`}
          >
            {t('studio.modals.exportTranscript.translatedOnly')}
          </button>
          <button
            onClick={() => setFormat('original_only')}
            className={`p-2 rounded-lg border text-left transition ${
              format === 'original_only'
                ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82] font-medium'
                : 'border-[#282d3f] bg-[#090a0f] text-slate-400 hover:border-slate-700'
            }`}
          >
            {t('studio.modals.exportTranscript.originalOnly')}
          </button>
          <button
            onClick={() => setFormat('separate')}
            className={`p-2 rounded-lg border text-left transition ${
              format === 'separate'
                ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82] font-medium'
                : 'border-[#282d3f] bg-[#090a0f] text-slate-400 hover:border-slate-700'
            }`}
          >
            {t('studio.modals.exportTranscript.separate')}
          </button>
        </div>

        <div className="flex items-center gap-4 mt-3">
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeIndices}
              onChange={(e) => setIncludeIndices(e.target.checked)}
              className="rounded border-[#282d3f] bg-[#090a0f] text-[#e85c82] focus:ring-0"
            />
            {t('studio.modals.exportTranscript.includeNumbers')}
          </label>
          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={extraSpacing}
              onChange={(e) => setExtraSpacing(e.target.checked)}
              className="rounded border-[#282d3f] bg-[#090a0f] text-[#e85c82] focus:ring-0"
            />
            {t('studio.modals.exportTranscript.extraSpacing')}
          </label>
        </div>

        <div className="mt-3 flex-1 min-h-[160px]">
          <textarea
            readOnly
            value={transcript}
            className="w-full h-full min-h-[160px] max-h-[300px] rounded-lg border border-[#282d3f] bg-[#090a0f] p-3 text-xs font-mono text-slate-200 resize-none"
          />
        </div>

        <div className="mt-4 flex items-center justify-between pt-3 border-t border-[#282d3f]">
          <span className="text-xs text-[var(--color-studio-muted)]">
            {t('studio.modals.exportTranscript.total', { count: textObjects.length })}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={handleCopy}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-[#282d3f] bg-[#1c1f2e] text-slate-200 hover:bg-[#282d3f] transition"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {t(copied ? 'studio.common.copiedBang' : 'studio.common.copy')}
            </button>
            <button
              onClick={handleDownload}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#d23360] text-white hover:bg-[#bb2952] transition shadow-sm"
            >
              <Download className="w-3.5 h-3.5" />
              {t('studio.modals.exportTranscript.downloadTxt')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
