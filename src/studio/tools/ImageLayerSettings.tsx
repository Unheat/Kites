import React from 'react';
import { Upload, FolderOpen, FlipHorizontal, FlipVertical, Trash2, Loader } from 'lucide-react';
import { useI18n } from '../../shared/i18n';
import { studioStore, useStudioStore } from '../state/studioStore';
import { studioUndoStack } from '../state/undoStack';
import type { ImageLayer } from '../types';
import { STUDIO_IMAGE_INPUT_ACCEPT } from '../../shared/constants';
import { collectFolderUploadFiles } from '../../shared/studioUpload';
import { reconcileLayerTree } from '../layers/scene';
import { revokeImageLayerObjectUrl } from '../layers/persistence';
import { imageLayerId, removeLayer, setLayerLocked, setLayerOpacity, setLayerVisible } from '../layers/tree';

interface ImageLayerSettingsProps {
  onUploadPage?: (files: File[]) => Promise<void>;
  onUploadError?: (message: string) => void;
  isUploadingPage?: boolean;
  uploadProgress?: { current: number; total: number; currentFileName: string } | null;
}

/**
 * Displays sticker-layer controls and a separate full-page upload action.
 * @param props Page-upload callback, error callback, and shared queue-loading state from App.
 * @returns Existing sticker controls plus an explicitly labeled page translation control.
 */
export const ImageLayerSettings: React.FC<ImageLayerSettingsProps> = ({
  onUploadPage,
  onUploadError,
  isUploadingPage = false,
  uploadProgress = null,
}) => {
  const { t } = useI18n();
  const imageLayers = useStudioStore((s) => s.imageLayers);
  const selectedImageLayerId = useStudioStore((s) => s.selectedImageLayerId);

  const selectedLayer = imageLayers.find((l) => l.id === selectedImageLayerId);

  /**
   * Updates selected sticker and records undo history.
   * @param partial Layer properties to replace.
   * @returns Nothing; no-op when no sticker is selected.
   */
  const updateSelected = (partial: Partial<ImageLayer>) => {
    if (!selectedLayer || selectedLayer.isLocked) return;
    const prev = [...imageLayers];
    const next = imageLayers.map((l) => (l.id === selectedLayer.id ? { ...l, ...partial } : l));
    const state = studioStore.getState();
    let nextTree = reconcileLayerTree(state.layerTree, {
      textObjects: state.textObjects,
      imageLayers: next,
    });
    const layerId = imageLayerId(selectedLayer.id);
    if (partial.opacity !== undefined) nextTree = setLayerOpacity(nextTree, layerId, partial.opacity);
    if (partial.isVisible !== undefined) nextTree = setLayerVisible(nextTree, layerId, partial.isVisible);
    if (partial.isLocked !== undefined) nextTree = setLayerLocked(nextTree, layerId, partial.isLocked);
    studioStore.setState({ imageLayers: next, layerTree: nextTree });
    studioUndoStack.push({
      id: `layer-update-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.updateStickerLayer'),
      imageLayers: { before: prev, after: next },
    });
  };

  /**
   * Adds an image as a sticker, without running OCR or translating the page.
   * @param e Sticker file-input change event.
   * @returns Nothing; image decoding adds the layer asynchronously.
   */
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!file) return;

    const pageJobId = studioStore.getState().activeJobId;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => {
      revokeImageLayerObjectUrl(url);
    };
    img.onload = () => {
      const state = studioStore.getState();
      if (state.activeJobId !== pageJobId) {
        revokeImageLayerObjectUrl(url);
        return;
      }
      const newLayer: ImageLayer = {
        id: `sticker-${Date.now()}`,
        name: file.name.replace(/\.[^.]+$/, '') || undefined,
        src: url,
        blob: file,
        imageBitmap: img,
        x: 50,
        y: 50,
        width: Math.min(300, img.naturalWidth),
        height: Math.min(300, img.naturalHeight),
        rotation: 0,
        opacity: 1.0,
        flipH: false,
        flipV: false,
        isVisible: true,
        isLocked: false,
      };

      const prev = [...state.imageLayers];
      const next = [...state.imageLayers, newLayer];
      const nextTree = reconcileLayerTree(state.layerTree, {
        textObjects: state.textObjects,
        imageLayers: next,
      });
      studioStore.setState({
        imageLayers: next,
        layerTree: nextTree,
        selectedImageLayerId: newLayer.id,
      });
      studioUndoStack.push({
        id: `add-layer-${Date.now()}`,
        timestamp: Date.now(),
        description: t('studio.undo.addStickerLayer'),
        imageLayers: { before: prev, after: next },
      });
    };
    img.src = url;
  };

  /**
   * Passes page upload(s) to App and resets selection for repeat uploads.
   * @param event Page file-input change event, never the sticker input.
   * @returns Resolves after App handles persistence, queueing, and failure feedback.
   */
  const handlePageUpload = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const fileList = event.currentTarget.files;
    const files = fileList ? Array.from(fileList) : [];
    event.currentTarget.value = '';
    if (files.length > 0 && onUploadPage && !isUploadingPage) {
      await onUploadPage(files);
    }
  };

  /**
   * Filters and naturally sorts a selected folder, then passes supported pages to App.
   * @param event Folder file-input change event, never the sticker or multi-file input.
   * @returns Resolves after App handles persistence, queueing, and failure feedback.
   */
  const handleFolderUpload = async (event: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const fileList = event.currentTarget.files;
    const selection = collectFolderUploadFiles(fileList ?? []);
    event.currentTarget.value = '';
    if (isUploadingPage || !onUploadPage) return;
    if (selection.files.length === 0) {
      onUploadError?.(t('studio.common.noSupportedImages'));
      return;
    }
    await onUploadPage(selection.files);
  };

  /**
   * Removes selected sticker and records undo history.
   * @returns Nothing; no-op when no sticker is selected.
   */
  const handleDelete = () => {
    if (!selectedLayer || selectedLayer.isLocked) return;
    const state = studioStore.getState();
    const prev = [...state.imageLayers];
    const next = state.imageLayers.filter((l) => l.id !== selectedLayer.id);
    const beforeTree = reconcileLayerTree(state.layerTree, {
      textObjects: state.textObjects,
      imageLayers: state.imageLayers,
    });
    const nextTree = removeLayer(beforeTree, imageLayerId(selectedLayer.id));
    studioStore.setState({
      imageLayers: next,
      layerTree: nextTree,
      selectedImageLayerId: null,
    });
    revokeImageLayerObjectUrl(selectedLayer.src);
    studioUndoStack.push({
      id: `delete-layer-${Date.now()}`,
      timestamp: Date.now(),
      description: t('studio.undo.deleteStickerLayer'),
      imageLayers: { before: prev, after: next },
      layerTree: { before: beforeTree, after: nextTree },
    });
  };

  return (
    <div className="space-y-4 text-xs text-slate-200">
      <div className="pb-2">
        <h3 className="font-semibold text-sm text-slate-100">{t('studio.tools.imageLayer.title')}</h3>
        <p className="text-[11px] text-slate-400 mt-0.5">
          {t('studio.tools.imageLayer.description')}
        </p>
      </div>

      <div>
        <label className="flex flex-col items-center justify-center p-4 rounded-xl border-2 border-dashed border-[#282d3f] bg-[#090a0f] hover:border-[#e85c82]/60 hover:bg-[#12141c] cursor-pointer transition">
          <Upload className="w-5 h-5 text-[#e85c82] mb-1" />
          <span className="font-medium text-slate-200">{t('studio.tools.imageLayer.uploadSticker')}</span>
          <span className="text-[11px] text-[var(--color-studio-muted)]">{t('studio.tools.imageLayer.uploadStickerHint')}</span>
          <input type="file" accept={STUDIO_IMAGE_INPUT_ACCEPT} onChange={handleFileUpload} className="hidden" />
        </label>
      </div>

      {onUploadPage && (
        <div className="pt-3 space-y-2">
          <label className={`flex flex-col items-center justify-center p-4 rounded-xl border-2 border-dashed border-[#282d3f] bg-[#090a0f] transition ${isUploadingPage ? 'opacity-70 cursor-wait' : 'hover:border-[#e85c82] hover:bg-[#12141c] cursor-pointer'}`}>
            {isUploadingPage ? (
              <Loader className="w-5 h-5 text-[#e85c82] mb-1 animate-spin" />
            ) : (
              <Upload className="w-5 h-5 text-[#e85c82] mb-1" />
            )}
            <span className="font-medium text-slate-200">
              {uploadProgress && uploadProgress.total > 1
                ? t('studio.common.queueingProgress', { current: uploadProgress.current, total: uploadProgress.total })
                : isUploadingPage
                ? t('studio.common.queueingPage')
                : t('studio.tools.imageLayer.uploadTranslatePages')}
            </span>
            {uploadProgress && uploadProgress.total > 1 ? (
              <div className="w-full mt-2 space-y-1">
                <div className="w-full bg-[#1c1f2e] h-1.5 rounded-full overflow-hidden">
                  <div
                    className="bg-[#e85c82] h-full rounded-full transition duration-300 ease-out"
                    style={{
                      width: `${Math.round((uploadProgress.current / uploadProgress.total) * 100)}%`,
                    }}
                  />
                </div>
                <p className="text-[10px] text-slate-400 text-center truncate max-w-full">
                  {uploadProgress.currentFileName}
                </p>
              </div>
            ) : (
              <span className="text-[11px] text-[var(--color-studio-muted)]">
                {t(isUploadingPage ? 'studio.tools.imageLayer.fullPipeline' : 'studio.tools.imageLayer.uploadFormats')}
              </span>
            )}
            <input
              type="file"
              accept={STUDIO_IMAGE_INPUT_ACCEPT}
              multiple
              aria-label={t('studio.tools.imageLayer.uploadPagesAria')}
              onChange={handlePageUpload}
              disabled={isUploadingPage}
              className="hidden"
            />
          </label>
          <label className={`flex flex-col items-center justify-center p-3 rounded-xl border-2 border-dashed border-[#282d3f] bg-[#090a0f] transition ${isUploadingPage ? 'opacity-70 cursor-wait' : 'hover:border-[#e85c82] hover:bg-[#12141c] cursor-pointer'}`}>
            <FolderOpen className="w-5 h-5 text-[#e85c82] mb-1" />
            <span className="font-medium text-slate-200">{t('studio.tools.imageLayer.uploadFolder')}</span>
            <span className="text-[11px] text-[var(--color-studio-muted)]">
              {t('studio.tools.imageLayer.uploadFolderHint')}
            </span>
            <input
              type="file"
              webkitdirectory=""
              aria-label={t('studio.tools.imageLayer.uploadFolderAria')}
              onChange={handleFolderUpload}
              disabled={isUploadingPage}
              className="hidden"
            />
          </label>
        </div>
      )}

      {selectedLayer ? (
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-200">{t('studio.tools.imageLayer.selectedSticker')}</span>
            <button
              onClick={handleDelete}
              disabled={selectedLayer.isLocked}
              className="p-1 rounded text-[#e85c82] hover:bg-[#d23360]/15 transition disabled:opacity-40 disabled:cursor-not-allowed"
              title={t(selectedLayer.isLocked ? 'studio.tools.imageLayer.unlockToDelete' : 'studio.tools.imageLayer.deleteSticker')}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>

          {selectedLayer.isLocked && (
            <p className="text-[11px] text-[var(--color-studio-muted)]">
              {t('studio.tools.imageLayer.lockedHint')}
            </p>
          )}

          <div>
            <div className="flex justify-between text-slate-400 mb-1">
              <span>{t('studio.common.opacity')}</span>
              <span className="font-mono text-slate-200">{Math.round(selectedLayer.opacity * 100)}%</span>
            </div>
            <input
              type="range"
              aria-label={t('studio.tools.imageLayer.opacityAria')}
              min="0"
              max="1"
              step="0.05"
              value={selectedLayer.opacity}
              disabled={selectedLayer.isLocked}
              onChange={(e) => updateSelected({ opacity: Number(e.target.value) })}
              className="w-full accent-[#e85c82] disabled:opacity-40 disabled:cursor-not-allowed"
            />
          </div>

          <div className="flex gap-2">
            <button
              onClick={() => updateSelected({ flipH: !selectedLayer.flipH })}
              disabled={selectedLayer.isLocked}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border transition disabled:opacity-40 disabled:cursor-not-allowed ${
                selectedLayer.flipH
                  ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82]'
                  : 'border-[#282d3f] bg-[#090a0f] text-slate-400'
              }`}
            >
              <FlipHorizontal className="w-3.5 h-3.5" />
              {t('studio.tools.imageLayer.flipHorizontal')}
            </button>
            <button
              onClick={() => updateSelected({ flipV: !selectedLayer.flipV })}
              disabled={selectedLayer.isLocked}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border transition disabled:opacity-40 disabled:cursor-not-allowed ${
                selectedLayer.flipV
                  ? 'border-[#e85c82] bg-[#d23360]/15 text-[#e85c82]'
                  : 'border-[#282d3f] bg-[#090a0f] text-slate-400'
              }`}
            >
              <FlipVertical className="w-3.5 h-3.5" />
              {t('studio.tools.imageLayer.flipVertical')}
            </button>
          </div>
        </div>
      ) : (
        <div className="p-3 text-center text-[11px] text-[var(--color-studio-muted)]">
          {t(imageLayers.length > 0 ? 'studio.tools.imageLayer.clickSticker' : 'studio.tools.imageLayer.noStickers')}
        </div>
      )}
    </div>
  );
};
