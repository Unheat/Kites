import { BookMarked, X } from 'lucide-react';
import HelpTooltip from './HelpTooltip';
import StoryContextPanel from './StoryContextPanel';
import { isStoryContextFeatureEnabled } from '../../shared/storyContext';
import type { PopupState } from '../../shared/types';
import { useI18n } from '../../shared/i18n';

export interface StoryContextSectionProps {
  /** Saved popup state (feature toggle, active engine and custom APIs). */
  state: PopupState;
  /** Persists popup state updates. */
  updateState: (updates: Partial<PopupState>) => void | Promise<void>;
  /** Active tab id used to resolve the chapter session. */
  activeTabId?: number;
  /** Active tab title used as the promoted project title. */
  activeTabTitle?: string;
  /** Active tab URL used as a label fallback. */
  activeTabUrl?: string;
  /** Opens Manage Custom APIs, optionally editing one saved API. */
  onManageApis?: (apiId?: string) => void;
  /** Closes the integration panel and returns to the Integrations list. */
  onClose: () => void;
}

/**
 * Settings → Advanced → Integrations panel for the opt-in Story context feature.
 *
 * Renders the panel header with the help/privacy tooltip, the scope line, the global feature
 * switch, and the compact chapter panel only while the feature is enabled.
 *
 * @param props - Popup state, state updater, active tab identity, API manager callback, and close callback.
 * @returns The rendered Story context integration panel.
 */
export default function StoryContextSection({
  state,
  updateState,
  activeTabId,
  activeTabTitle,
  activeTabUrl,
  onManageApis,
  onClose,
}: StoryContextSectionProps) {
  const { t } = useI18n();
  const enabled = isStoryContextFeatureEnabled(state);
  const helpId = 'story-context-help';
  const helpContent = (
    <div className="flex flex-col gap-1.5">
      <p>{t('popup.storyContext.help')}</p>
      <p className="opacity-80">{t('popup.storyContext.privacyNote')}</p>
    </div>
  );

  return (
    <div className="p-3 bg-[var(--color-paper)] border border-[var(--color-dust)] rounded-md shadow-sm">
      <div className="flex justify-between items-center mb-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <BookMarked size={16} className="text-[var(--color-editorial)] shrink-0" />
          <h3 className="text-sm font-bold text-[var(--color-editorial)]">
            {t('popup.storyContext.title')}
          </h3>
          <HelpTooltip id={helpId} content={helpContent} size="sm" width={240} />
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors cursor-pointer"
          title={t('common.close')}
          aria-label={t('common.close')}
        >
          <X size={16} />
        </button>
      </div>

      <p className="mb-2.5 text-[11px] leading-snug text-[var(--color-muted)]">
        {t('settings.integrations.scopeStoryContext')}
      </p>

      <div className="flex flex-col gap-2.5">
        <div className="flex min-h-8 items-center justify-between gap-3">
          <span id="story-context-feature-label" className="text-sm font-medium">
            {t('popup.storyContext.featureLabel')}
          </span>
          <button
            id="story-context-feature-toggle"
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label={t('popup.storyContext.featureToggleAria')}
            aria-describedby={helpId}
            data-state={enabled ? 'checked' : 'unchecked'}
            onClick={() => void updateState({ storyContextFeatureEnabled: !enabled })}
            className="kites-switch kites-switch-md"
          >
            <span className="kites-switch-thumb" />
          </button>
        </div>
        {enabled ? (
          <StoryContextPanel
            state={state}
            updateState={updateState}
            onManageApis={onManageApis}
            activeTabId={activeTabId}
            activeTabTitle={activeTabTitle}
            activeTabUrl={activeTabUrl}
          />
        ) : null}
      </div>
    </div>
  );
}
