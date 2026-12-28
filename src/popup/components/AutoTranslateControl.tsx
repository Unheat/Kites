import type { PopupState } from '../../shared/types';
import { useI18n } from '../../shared/i18n';

interface AutoTranslateControlProps {
  state: PopupState;
  updateState: (updates: Partial<PopupState>) => void;
}

export default function AutoTranslateControl({ state, updateState }: AutoTranslateControlProps) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-3">
      {/* Main Auto-Translate Toggle Card */}
      <div className="flex items-center justify-between p-3 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md">
        <div>
          <span className="font-medium block text-sm">{t('popup.autoTranslate.label')}</span>
        </div>
        <button 
          onClick={() => updateState({ isAuto: !state.isAuto })}
          className="kites-switch kites-switch-md"
          data-state={state.isAuto ? 'checked' : 'unchecked'}
        >
          <span className="sr-only">{t('popup.autoTranslate.toggle')}</span>
          <span className="kites-switch-thumb" />
        </button>
      </div>
    </div>
  );
}
