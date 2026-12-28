import { useState, type ReactNode } from 'react';
import type { PopupState, HistoryRetentionPeriod } from '../../shared/types';
import { DEFAULT_POPUP_STATE } from '../../shared/types';
import { DEFAULT_SFX_POLICY, SFX_POLICIES, type SfxPolicyId } from '../../shared/sfx/sfxPolicy';
import {
  DEFAULT_UI_LANGUAGE_SETTING,
  UI_LANGUAGES,
  getUiLanguageLabel,
  resolveUiLanguage,
  type UiLanguageSetting,
} from '../../shared/i18n/uiLanguages';
import { useI18n } from '../../shared/i18n';
import {
  KeyRound,
  Network,
  BookOpen,
  BookMarked,
  Globe,
  MessageSquare,
  Pencil,
  ChevronLeft,
} from 'lucide-react';
import GlossaryPanel from './GlossaryPanel';
import CustomPromptPanel from './CustomPromptPanel';
import SiteRulesPanel from './SiteRulesPanel';
import StoryContextSection from './StoryContextSection';
import ReadingShortcutsHelp from './ReadingShortcutsHelp';
import ApiManagerPanel from './ApiManagerPanel';
import FallbackConfigPanel from './FallbackConfigPanel';
import EngineSelectionPanel from './EngineSelectionPanel';
import GpuAccelerationPanel from './GpuAccelerationPanel';
import { AccountCard } from './AccountCard';
import {
  SettingsSection,
  SettingsRow,
  SETTINGS_SELECT_CLASS,
  SETTINGS_ROW_BUTTON_CLASS,
} from './SettingsSection';
import HelpTooltip from './HelpTooltip';
import { FloatingVisibilityControls } from './OnPageVisibilityControls';

interface SettingsViewProps {
  state: PopupState;
  updateState: (updates: Partial<PopupState>) => void | Promise<void>;
  /** Pane to show on first mount (deep link or restored Custom API draft). */
  initialPane?: SettingsPane;
  /** Integration panel to open on first mount. */
  initialPanel?: IntegrationPanel | null;
  /** Draft target (`new` or an API id) whose form should open on first mount. */
  initialDraftTarget?: string | null;
  /** Active tab id used by the Story context panel to resolve the chapter session. */
  activeTabId?: number;
  /** Active tab title used as the promoted project title. */
  activeTabTitle?: string;
  /** Active tab URL used as a label fallback. */
  activeTabUrl?: string;
}

/** The three panes of the Settings tab. */
type SettingsPane = 'engines' | 'reading' | 'advanced';

/** Integration panels that open inside the Advanced pane. */
type IntegrationPanel = 'api' | 'fallback' | 'glossary' | 'prompt' | 'storyContext' | 'siteRules';

const SETTINGS_PANES: { id: SettingsPane; labelKey: string }[] = [
  { id: 'engines', labelKey: 'settings.panes.engines' },
  { id: 'reading', labelKey: 'settings.panes.reading' },
  { id: 'advanced', labelKey: 'settings.panes.advanced' },
];

/**
 * Hover-only "?" hint matching the engine panel tooltip pattern; keeps long
 * descriptions out of the popup flow. Content stays in the DOM for screen readers.
 *
 * @param props - Optional id for aria-describedby wiring plus the hint content.
 * @returns The rendered help icon with its tooltip.
 */
function FieldHint({ id, children }: { id?: string; children: ReactNode }) {
  return <HelpTooltip id={id} content={children} size="sm" />;
}

export default function SettingsView({
  state,
  updateState,
  initialPane,
  initialPanel,
  initialDraftTarget,
  activeTabId,
  activeTabTitle,
  activeTabUrl,
}: SettingsViewProps) {
  const { t } = useI18n();
  const [pane, setPane] = useState<SettingsPane>(initialPane ?? 'engines');
  const [openPanel, setOpenPanel] = useState<IntegrationPanel | null>(initialPanel ?? null);
  const [pendingDraftTarget, setPendingDraftTarget] = useState<string | null>(initialDraftTarget ?? null);

  const concurrency = Math.min(5, Math.max(1, state.concurrency));
  const uiLanguageSetting = state.uiLanguage ?? DEFAULT_UI_LANGUAGE_SETTING;
  const isUiLanguageAuto = uiLanguageSetting === 'auto';
  const detectedUiLanguageLabel = getUiLanguageLabel(resolveUiLanguage('auto'));
  const activeSfxPolicy = SFX_POLICIES.find(
    (policy) => policy.id === (state.sfxPolicy ?? DEFAULT_SFX_POLICY)
  );

  const closePanel = () => {
    setOpenPanel(null);
    setPendingDraftTarget(null);
  };

  const renderIntegrationPanel = () => {
    switch (openPanel) {
      case 'api':
        return (
          <ApiManagerPanel
            state={state}
            updateState={updateState}
            onClose={closePanel}
            initialDraftTarget={pendingDraftTarget}
          />
        );
      case 'fallback':
        return <FallbackConfigPanel state={state} updateState={updateState} onClose={closePanel} />;
      case 'glossary':
        return (
          <GlossaryPanel
            glossaryEnabled={state.glossaryEnabled ?? false}
            glossaryEntries={state.glossaryEntries ?? []}
            updateState={updateState}
            onClose={closePanel}
          />
        );
      case 'prompt':
        return (
          <CustomPromptPanel
            customPrompt={state.customPrompt ?? ''}
            updateState={updateState}
            onClose={closePanel}
          />
        );
      case 'storyContext':
        return (
          <StoryContextSection
            state={state}
            updateState={updateState}
            activeTabId={activeTabId}
            activeTabTitle={activeTabTitle}
            activeTabUrl={activeTabUrl}
            onManageApis={(apiId) => {
              setPendingDraftTarget(apiId ?? null);
              setOpenPanel('api');
            }}
            onClose={closePanel}
          />
        );
      case 'siteRules':
        return <SiteRulesPanel state={state} updateState={updateState} onClose={closePanel} />;
      default:
        return null;
    }
  };

  return (
    <div className="flex flex-col gap-3.5">
      <h2 className="sr-only">{t('settings.title')}</h2>

      <div
        role="tablist"
        aria-label={t('settings.sectionsLabel')}
        className="kites-tab-strip"
        onKeyDown={(event) => {
          if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const index = SETTINGS_PANES.findIndex((item) => item.id === pane);
          const next =
            event.key === 'Home'
              ? SETTINGS_PANES[0]
              : event.key === 'End'
                ? SETTINGS_PANES[SETTINGS_PANES.length - 1]
                : SETTINGS_PANES[
                    (index + (event.key === 'ArrowRight' ? 1 : -1) + SETTINGS_PANES.length) %
                      SETTINGS_PANES.length
                  ];
          setPane(next.id);
          document.getElementById(`settings-tab-${next.id}`)?.focus();
        }}
      >
        {SETTINGS_PANES.map((item) => {
          const isActive = pane === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`settings-tab-${item.id}`}
              aria-selected={isActive}
              aria-controls={`settings-panel-${item.id}`}
              tabIndex={isActive ? 0 : -1}
              onClick={() => {
                setPane(item.id);
              }}
              className="kites-tab flex-1"
            >
              {t(item.labelKey)}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id="settings-panel-engines"
        aria-labelledby="settings-tab-engines"
        hidden={pane !== 'engines'}
        className="flex flex-col gap-3.5"
      >
          <SettingsSection title={t('settings.language.section')}>
            <SettingsRow
              label={t('settings.language.label')}
              htmlFor="ui-language"
              control={
                <select
                  id="ui-language"
                  aria-describedby={isUiLanguageAuto ? 'ui-language-detected' : undefined}
                  value={uiLanguageSetting}
                  onChange={(e) =>
                    updateState({ uiLanguage: e.target.value as UiLanguageSetting })
                  }
                  className={SETTINGS_SELECT_CLASS}
                >
                  <option value="auto">{t('settings.language.auto')}</option>
                  {UI_LANGUAGES.map((language) => (
                    <option key={language.id} value={language.id}>
                      {language.label}
                    </option>
                  ))}
                </select>
              }
            />
            {isUiLanguageAuto ? (
              <p id="ui-language-detected" className="text-[11px] text-[var(--color-muted)] px-0.5">
                {t('settings.language.detected', { language: detectedUiLanguageLabel })}
              </p>
            ) : null}
          </SettingsSection>

          <AccountCard
            userAccount={state.userAccount}
            onAccountChange={(account) => {
              if (!account && state.activeEngineId === 'cloudflare-translate') {
                updateState({
                  userAccount: undefined,
                  activeEngineId: DEFAULT_POPUP_STATE.activeEngineId,
                  fallbackChain: (state.fallbackChain ?? []).filter(
                    (id) => id !== 'cloudflare-translate'
                  ),
                });
              } else {
                updateState({ userAccount: account });
              }
            }}
          />
          <SettingsSection>
            <EngineSelectionPanel state={state} updateState={updateState} />
          </SettingsSection>
      </div>

      <div
        role="tabpanel"
        id="settings-panel-reading"
        aria-labelledby="settings-tab-reading"
        hidden={pane !== 'reading'}
        className="flex flex-col gap-4"
      >
          <SettingsSection title={t('settings.selection.title')}>
            <div className="flex flex-col gap-2">
              <span className="font-medium block text-sm px-0.5">{t('settings.selection.manualMethod')}</span>
              <div className="flex p-1 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md">
                <button
                  onClick={() => updateState({ manualMode: 'hover' })}
                  className={`flex-1 py-1.5 text-sm font-medium rounded-sm transition-colors cursor-pointer ${
                    state.manualMode === 'hover'
                      ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-sm'
                      : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                  }`}
                >
                  {t('settings.selection.hover')}
                </button>
                <button
                  onClick={() => updateState({ manualMode: 'persistent' })}
                  className={`flex-1 py-1.5 text-sm font-medium rounded-sm transition-colors cursor-pointer ${
                    state.manualMode === 'persistent'
                      ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-sm'
                      : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                  }`}
                >
                  {t('settings.selection.persistent')}
                </button>
              </div>
              <p className="text-xs text-[var(--color-muted)] px-0.5 leading-relaxed">
                {state.manualMode === 'hover'
                  ? t('settings.selection.hoverHint')
                  : t('settings.selection.persistentHint')}
              </p>
            </div>
          </SettingsSection>

          <FloatingVisibilityControls state={state} updateState={updateState} />

          <SettingsSection title={t('settings.history.title')}>
            <SettingsRow
              label={t('settings.history.autoDelete')}
              htmlFor="history-retention"
              hint={
                <FieldHint id="history-retention-description">
                  {state.historyRetention === 'never'
                    ? t('settings.history.hintNever')
                    : t('settings.history.hintWindow')}
                </FieldHint>
              }
              control={
                <select
                  id="history-retention"
                  aria-describedby="history-retention-description"
                  value={state.historyRetention ?? DEFAULT_POPUP_STATE.historyRetention}
                  onChange={(e) =>
                    updateState({ historyRetention: e.target.value as HistoryRetentionPeriod })
                  }
                  className={SETTINGS_SELECT_CLASS}
                >
                  <option value="1day">{t('settings.history.oneDay')}</option>
                  <option value="1week">{t('settings.history.oneWeek')}</option>
                  <option value="1month">{t('settings.history.oneMonth')}</option>
                  <option value="never">{t('settings.history.never')}</option>
                </select>
              }
            />
          </SettingsSection>

          <SettingsSection title={t('settings.sound.title')}>
            <SettingsRow
              label={t('settings.sound.sfx')}
              htmlFor="sfx-policy"
              hint={
                <FieldHint id="sfx-policy-description">
                  {activeSfxPolicy
                    ? t(`catalog.sfx.${activeSfxPolicy.id}.description`, {
                        defaultValue: activeSfxPolicy.description,
                      })
                    : undefined}
                </FieldHint>
              }
              control={
                <select
                  id="sfx-policy"
                  aria-describedby="sfx-policy-description"
                  value={state.sfxPolicy ?? DEFAULT_SFX_POLICY}
                  onChange={(e) => updateState({ sfxPolicy: e.target.value as SfxPolicyId })}
                  className={SETTINGS_SELECT_CLASS}
                >
                  {SFX_POLICIES.map((policy) => (
                    <option key={policy.id} value={policy.id}>
                      {t(`catalog.sfx.${policy.id}.label`, { defaultValue: policy.label })}
                    </option>
                  ))}
                </select>
              }
            />
          </SettingsSection>

          <SettingsSection title={t('settings.shortcuts.title')}>
            <ReadingShortcutsHelp />
          </SettingsSection>
      </div>

      <div
        role="tabpanel"
        id="settings-panel-advanced"
        aria-labelledby="settings-tab-advanced"
        hidden={pane !== 'advanced'}
        className="flex flex-col gap-4"
      >
          {openPanel ? (
            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                onClick={closePanel}
                className="flex w-fit items-center gap-1 text-xs font-medium text-[var(--color-muted)] hover:text-[var(--color-ink)] transition-colors cursor-pointer"
              >
                <ChevronLeft size={14} aria-hidden="true" />
                {t('settings.backToAdvanced')}
              </button>
              {renderIntegrationPanel()}
            </div>
          ) : (
            <>
              <SettingsSection title={t('settings.performance.title')}>
                <GpuAccelerationPanel state={state} updateState={updateState} />
              </SettingsSection>

              <SettingsSection title={t('settings.integrations.title')}>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => setOpenPanel('api')}
                    className={SETTINGS_ROW_BUTTON_CLASS}
                  >
                    <div className="flex items-center gap-2">
                      <KeyRound size={16} className="text-[var(--color-muted)]" />
                      <span className="font-medium text-sm">{t('settings.integrations.manageApis')}</span>
                    </div>
                    <Pencil
                      size={14}
                      className="text-[var(--color-editorial)] shrink-0"
                      aria-hidden="true"
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpenPanel('fallback')}
                    className={SETTINGS_ROW_BUTTON_CLASS}
                  >
                    <div className="flex items-center gap-2">
                      <Network size={16} className="text-[var(--color-muted)]" />
                      <span className="font-medium text-sm">{t('settings.integrations.fallbackChain')}</span>
                    </div>
                    <Pencil
                      size={14}
                      className="text-[var(--color-editorial)] shrink-0"
                      aria-hidden="true"
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpenPanel('glossary')}
                    className={SETTINGS_ROW_BUTTON_CLASS}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <BookOpen size={16} className="text-[var(--color-muted)] shrink-0" />
                      <span className="flex min-w-0 flex-col text-left">
                        <span className="font-medium text-sm">{t('settings.integrations.glossary')}</span>
                        <span className="text-[11px] leading-snug text-[var(--color-muted)]">
                          {t('settings.integrations.scopeAllImages')}
                        </span>
                      </span>
                    </div>
                    <Pencil
                      size={14}
                      className="text-[var(--color-editorial)] shrink-0"
                      aria-hidden="true"
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpenPanel('prompt')}
                    className={SETTINGS_ROW_BUTTON_CLASS}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <MessageSquare size={16} className="text-[var(--color-muted)] shrink-0" />
                      <span className="flex min-w-0 flex-col text-left">
                        <span className="font-medium text-sm">{t('settings.integrations.customPrompt')}</span>
                        <span className="text-[11px] leading-snug text-[var(--color-muted)]">
                          {t('settings.integrations.scopeAllImages')}
                        </span>
                      </span>
                    </div>
                    <Pencil
                      size={14}
                      className="text-[var(--color-editorial)] shrink-0"
                      aria-hidden="true"
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpenPanel('storyContext')}
                    className={SETTINGS_ROW_BUTTON_CLASS}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <BookMarked size={16} className="text-[var(--color-muted)] shrink-0" />
                      <span className="flex min-w-0 flex-col text-left">
                        <span className="font-medium text-sm">{t('settings.integrations.storyContext')}</span>
                        <span className="text-[11px] leading-snug text-[var(--color-muted)]">
                          {t('settings.integrations.scopeStoryContext')}
                        </span>
                      </span>
                    </div>
                    <Pencil
                      size={14}
                      className="text-[var(--color-editorial)] shrink-0"
                      aria-hidden="true"
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpenPanel('siteRules')}
                    className={SETTINGS_ROW_BUTTON_CLASS}
                  >
                    <div className="flex items-center gap-2">
                      <Globe size={16} className="text-[var(--color-muted)]" />
                      <span className="font-medium text-sm">{t('settings.integrations.siteRules')}</span>
                    </div>
                    <Pencil
                      size={14}
                      className="text-[var(--color-editorial)] shrink-0"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </SettingsSection>

              <SettingsSection title={t('settings.queue.title')}>
                <div className="flex flex-col gap-1.5">
                  <div className="flex justify-between items-center">
                    <div className="flex items-center gap-1.5">
                      <label htmlFor="max-queue-capacity" className="font-medium text-sm">
                        {t('settings.queue.maxCapacity')}
                      </label>
                      <FieldHint>
                        {t('settings.queue.maxCapacityHint')}
                      </FieldHint>
                    </div>
                    <span className="text-sm font-bold text-[var(--color-editorial)]">
                      {concurrency}
                    </span>
                  </div>
                  <input
                    id="max-queue-capacity"
                    type="range"
                    aria-label={t('settings.queue.maxCapacityAria')}
                    aria-valuetext={t('settings.queue.valueOfMax', { value: concurrency })}
                    min="1"
                    max="5"
                    value={concurrency}
                    onChange={(e) => updateState({ concurrency: parseInt(e.target.value, 10) })}
                    className="w-full h-2 bg-[var(--color-vellum)] rounded-lg appearance-none cursor-pointer accent-[var(--color-editorial)]"
                  />
                  <div className="flex justify-between text-xs text-[var(--color-muted)]">
                    <span>1</span>
                    <span>5</span>
                  </div>
                </div>
              </SettingsSection>
            </>
          )}
      </div>
    </div>
  );
}
