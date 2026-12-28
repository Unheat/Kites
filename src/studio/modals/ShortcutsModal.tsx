import React from 'react';
import { Keyboard, X } from 'lucide-react';
import { useI18n } from '../../shared/i18n';

export interface ShortcutsModalProps {
  onClose: () => void;
}

const SHORTCUT_GROUPS = [
  {
    titleKey: 'studio.modals.shortcuts.groups.tools',
    items: [
      { keyKey: 'studio.modals.shortcuts.keys.textTool', descKey: 'studio.modals.shortcuts.items.textTool' },
      { keyKey: 'studio.modals.shortcuts.keys.eraseBrush', descKey: 'studio.modals.shortcuts.items.eraseBrush' },
      { keyKey: 'studio.modals.shortcuts.keys.paintBrush', descKey: 'studio.modals.shortcuts.items.paintBrush' },
      { keyKey: 'studio.modals.shortcuts.keys.inpaintBrush', descKey: 'studio.modals.shortcuts.items.inpaintBrush' },
      { keyKey: 'studio.modals.shortcuts.keys.ocrArea', descKey: 'studio.modals.shortcuts.items.ocrArea' },
      { keyKey: 'studio.modals.shortcuts.keys.warp', descKey: 'studio.modals.shortcuts.items.warp' },
      { keyKey: 'studio.modals.shortcuts.keys.stickers', descKey: 'studio.modals.shortcuts.items.stickers' },
    ],
  },
  {
    titleKey: 'studio.modals.shortcuts.groups.viewport',
    items: [
      { keyKey: 'studio.modals.shortcuts.keys.mouseWheel', descKey: 'studio.modals.shortcuts.items.verticalScroll' },
      { keyKey: 'studio.modals.shortcuts.keys.shiftWheel', descKey: 'studio.modals.shortcuts.items.horizontalScroll' },
      { keyKey: 'studio.modals.shortcuts.keys.ctrlWheel', descKey: 'studio.modals.shortcuts.items.zoom' },
      { keyKey: 'studio.modals.shortcuts.keys.spaceDrag', descKey: 'studio.modals.shortcuts.items.pan' },
    ],
  },
  {
    titleKey: 'studio.modals.shortcuts.groups.transforms',
    items: [
      { keyKey: 'studio.modals.shortcuts.keys.topNubDrag', descKey: 'studio.modals.shortcuts.items.rotate' },
      { keyKey: 'studio.modals.shortcuts.keys.aNubDrag', descKey: 'studio.modals.shortcuts.items.scaleFont' },
      { keyKey: 'studio.modals.shortcuts.keys.wrapNubDrag', descKey: 'studio.modals.shortcuts.items.wrapLines' },
      { keyKey: 'studio.modals.shortcuts.keys.cornerHandles', descKey: 'studio.modals.shortcuts.items.resize' },
    ],
  },
  {
    titleKey: 'studio.modals.shortcuts.groups.editing',
    items: [
      { keyKey: 'studio.modals.shortcuts.keys.undo', descKey: 'studio.modals.shortcuts.items.undo' },
      { keyKey: 'studio.modals.shortcuts.keys.redo', descKey: 'studio.modals.shortcuts.items.redo' },
      { keyKey: 'studio.modals.shortcuts.keys.copyStyle', descKey: 'studio.modals.shortcuts.items.copyStyle' },
      { keyKey: 'studio.modals.shortcuts.keys.pasteStyle', descKey: 'studio.modals.shortcuts.items.pasteStyle' },
      { keyKey: 'studio.modals.shortcuts.keys.delete', descKey: 'studio.modals.shortcuts.items.delete' },
      { keyKey: 'studio.modals.shortcuts.keys.duplicate', descKey: 'studio.modals.shortcuts.items.duplicate' },
      { keyKey: 'studio.modals.shortcuts.keys.history', descKey: 'studio.modals.shortcuts.items.history' },
    ],
  },
];

export const ShortcutsModal: React.FC<ShortcutsModalProps> = ({ onClose }) => {
  const { t } = useI18n();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-lg rounded-xl border border-[#282d3f] bg-[#12141c] p-5 shadow-2xl text-slate-100 max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between pb-3 border-b border-[#282d3f]">
          <div className="flex items-center gap-2 font-medium text-sm text-slate-200">
            <Keyboard className="w-4 h-4 text-[#e85c82]" />
            {t('studio.modals.shortcuts.title')}
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-100 hover:bg-[#1c1f2e] transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4 overflow-y-auto pr-1">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.titleKey}>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
                {t(group.titleKey)}
              </h4>
              <div className="space-y-1.5">
                {group.items.map((item) => (
                  <div
                    key={item.keyKey}
                    className="flex items-center justify-between p-2 rounded-lg bg-[#090a0f] border border-[#282d3f]/60 text-xs"
                  >
                    <span className="text-slate-300">{t(item.descKey)}</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-[#1c1f2e] border border-[#363c54] font-mono text-[11px] text-[#e85c82] font-medium">
                      {t(item.keyKey)}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-5 flex justify-end pt-3 border-t border-[#282d3f]">
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1c1f2e] border border-[#282d3f] text-slate-200 hover:bg-[#282d3f] transition"
          >
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  );
};
