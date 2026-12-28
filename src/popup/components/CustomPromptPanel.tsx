import { useState } from 'react';
import { Trans } from 'react-i18next';
import { X, MessageSquare, Sparkles } from 'lucide-react';
import HelpTooltip from './HelpTooltip';
import { useI18n } from '../../shared/i18n';

export const MAX_GLOBAL_CUSTOM_PROMPT_LENGTH = 250;

const PROMPT_PRESETS = [
  { labelKey: 'settings.prompt.presets.honorifics.label', textKey: 'settings.prompt.presets.honorifics.text' },
  { labelKey: 'settings.prompt.presets.slang.label', textKey: 'settings.prompt.presets.slang.text' },
  { labelKey: 'settings.prompt.presets.literal.label', textKey: 'settings.prompt.presets.literal.text' },
] as const;

export interface CustomPromptPanelProps {
  customPrompt: string;
  updateState: (patch: { customPrompt: string }) => void;
  onClose: () => void;
}

/**
 * Accordion panel for managing the shared global custom prompt.
 * Bounded to 250 characters (~60-80 tokens) to fit inside WebLLM's local WebGPU context window.
 * External APIs can override this with longer prompts inside Manage Custom APIs.
 *
 * @param props - Custom prompt state and mutation callback.
 * @returns The rendered custom prompt configuration panel.
 */
export default function CustomPromptPanel({
  customPrompt,
  updateState,
  onClose,
}: CustomPromptPanelProps) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(customPrompt || '');

  const handleChange = (text: string) => {
    const trimmed = text.slice(0, MAX_GLOBAL_CUSTOM_PROMPT_LENGTH);
    setDraft(trimmed);
    updateState({ customPrompt: trimmed });
  };

  const handleApplyPreset = (presetText: string) => {
    const next = draft ? `${draft.trim()} ${presetText}` : presetText;
    handleChange(next);
  };

  const handleClear = () => {
    setDraft('');
    updateState({ customPrompt: '' });
  };

  const charCount = draft.length;
  const isNearLimit = charCount > 180;

  return (
    <div className="p-3 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm">
      {/* Header */}
      <div className="flex justify-between items-center mb-2">
        <div className="flex items-center gap-1.5">
          <MessageSquare size={16} className="text-[var(--color-editorial)]" />
          <h3 className="text-sm font-bold text-[var(--color-editorial)]">{t('settings.prompt.title')}</h3>
          <HelpTooltip
            id="custom-prompt-help"
            size="sm"
            content={t('settings.prompt.help')}
          />
        </div>
        <button
          onClick={onClose}
          className="p-1 text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors cursor-pointer"
          title={t('settings.prompt.close')}
          aria-label={t('settings.prompt.close')}
        >
          <X size={16} />
        </button>
      </div>

      <p className="text-xs text-[var(--color-muted)] mb-2.5 leading-relaxed">
        {t('settings.prompt.description')}
      </p>

      {/* Preset Quick Chips */}
      <div className="flex flex-wrap gap-1.5 mb-2">
        {PROMPT_PRESETS.map((preset) => (
          <button
            key={preset.labelKey}
            type="button"
            onClick={() => handleApplyPreset(t(preset.textKey))}
            className="px-2 py-0.5 text-xs bg-[var(--color-vellum)] hover:bg-[var(--color-dust)]/20 text-[var(--color-ink)] border border-[var(--color-dust)]/50 rounded-full transition-colors cursor-pointer flex items-center gap-1"
          >
            <Sparkles size={11} className="text-[var(--color-editorial)]" />
            <span>+ {t(preset.labelKey)}</span>
          </button>
        ))}
      </div>

      {/* Textarea */}
      <div className="relative mb-1.5">
        <textarea
          value={draft}
          onChange={(e) => handleChange(e.target.value)}
          maxLength={MAX_GLOBAL_CUSTOM_PROMPT_LENGTH}
          rows={3}
          placeholder={t('settings.prompt.placeholder')}
          className="w-full p-2 text-xs bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded text-[var(--color-ink)] placeholder-[var(--color-muted)] focus:border-[var(--color-editorial)] transition-colors resize-none leading-relaxed"
        />
      </div>

      {/* Footer Indicators & Controls */}
      <div className="flex justify-between items-center text-xs">
        <div className="flex items-center gap-1.5">
          <span className={`font-mono ${isNearLimit ? 'text-[var(--color-warn)] font-semibold' : 'text-[var(--color-muted)]'}`}>
            {charCount}/{MAX_GLOBAL_CUSTOM_PROMPT_LENGTH}
          </span>
          <span className="text-[var(--color-muted)]">·</span>
          <span className={isNearLimit ? 'text-[var(--color-warn)] font-medium' : 'text-[var(--color-success)] font-medium'}>
            {isNearLimit ? t('settings.prompt.highUsage') : t('settings.prompt.compatible')}
          </span>
        </div>

        {draft && (
          <button
            type="button"
            onClick={handleClear}
            className="text-[var(--color-muted)] hover:text-[var(--color-danger)] transition-colors cursor-pointer"
          >
            {t('settings.prompt.clear')}
          </button>
        )}
      </div>

      {/* Microcopy Callout */}
      <div className="mt-2.5 pt-2 text-[11px] text-[var(--color-muted)] leading-relaxed">
        <Trans
          i18nKey="settings.prompt.microcopy"
          components={{ strong: <strong className="text-[var(--color-ink)]" /> }}
        />
      </div>
    </div>
  );
}
