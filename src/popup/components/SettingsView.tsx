import { useState, type ReactNode } from 'react';
import type { PopupState, HistoryRetentionPeriod } from '../../shared/types';
import { DEFAULT_POPUP_STATE } from '../../shared/types';
import { DEFAULT_SFX_POLICY, SFX_POLICIES, type SfxPolicyId } from '../../shared/sfx/sfxPolicy';
import {
  KeyRound,
  Network,
  BookOpen,
  Globe,
  MessageSquare,
  Pencil,
  ChevronLeft,
} from 'lucide-react';
import GlossaryPanel from './GlossaryPanel';
import CustomPromptPanel from './CustomPromptPanel';
import SiteRulesPanel from './SiteRulesPanel';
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
}

/** The three panes of the Settings tab. */
type SettingsPane = 'engines' | 'reading' | 'advanced';

/** Integration panels that open inside the Advanced pane. */
type IntegrationPanel = 'api' | 'fallback' | 'glossary' | 'prompt' | 'siteRules';

const SETTINGS_PANES: { id: SettingsPane; label: string }[] = [
  { id: 'engines', label: 'Engines' },
  { id: 'reading', label: 'Reading' },
  { id: 'advanced', label: 'Advanced' },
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
}: SettingsViewProps) {
  const [pane, setPane] = useState<SettingsPane>(initialPane ?? 'engines');
  const [openPanel, setOpenPanel] = useState<IntegrationPanel | null>(initialPanel ?? null);
  const [pendingDraftTarget, setPendingDraftTarget] = useState<string | null>(initialDraftTarget ?? null);

  const concurrency = Math.min(5, Math.max(1, state.concurrency));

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
      case 'siteRules':
        return <SiteRulesPanel state={state} updateState={updateState} onClose={closePanel} />;
      default:
        return null;
    }
  };

  return (
    <div className="flex flex-col gap-3.5">
      <h2 className="sr-only">Settings</h2>

      <div
        role="tablist"
        aria-label="Settings sections"
        className="flex p-1 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md"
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
              className={`flex-1 py-1.5 text-sm font-medium rounded-sm transition-colors cursor-pointer ${
                isActive
                  ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-sm'
                  : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
              }`}
            >
              {item.label}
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
          <SettingsSection title="Selection">
            <div className="flex flex-col gap-2">
              <span className="font-medium block text-sm px-0.5">Manual Selection Method</span>
              <div className="flex p-1 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md">
                <button
                  onClick={() => updateState({ manualMode: 'hover' })}
                  className={`flex-1 py-1.5 text-sm font-medium rounded-sm transition-colors cursor-pointer ${
                    state.manualMode === 'hover'
                      ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-sm'
                      : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                  }`}
                >
                  Hover
                </button>
                <button
                  onClick={() => updateState({ manualMode: 'persistent' })}
                  className={`flex-1 py-1.5 text-sm font-medium rounded-sm transition-colors cursor-pointer ${
                    state.manualMode === 'persistent'
                      ? 'bg-[var(--color-paper)] text-[var(--color-ink)] shadow-sm'
                      : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                  }`}
                >
                  Persistent
                </button>
              </div>
              <p className="text-xs text-[var(--color-muted)] px-0.5 leading-relaxed">
                {state.manualMode === 'hover'
                  ? 'translate button appears when hovering over images'
                  : 'translate button is pinned to every detectable image'}
              </p>
            </div>
          </SettingsSection>

          <FloatingVisibilityControls state={state} updateState={updateState} />

          <SettingsSection title="History">
            <SettingsRow
              label="Auto-delete History"
              htmlFor="history-retention"
              hint={
                <FieldHint id="history-retention-description">
                  {state.historyRetention === 'never'
                    ? 'Auto-delete is disabled. History is kept until you delete it manually.'
                    : 'Deletes inactive job records and their cached images and text older than the selected window. Queued, downloading, and processing jobs are kept.'}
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
                  <option value="1day">1 day</option>
                  <option value="1week">1 week</option>
                  <option value="1month">1 month</option>
                  <option value="never">Never</option>
                </select>
              }
            />
          </SettingsSection>

          <SettingsSection title="Sound">
            <SettingsRow
              label="Sound Effects"
              htmlFor="sfx-policy"
              hint={
                <FieldHint id="sfx-policy-description">
                  {
                    SFX_POLICIES.find(
                      (policy) => policy.id === (state.sfxPolicy ?? DEFAULT_SFX_POLICY)
                    )?.description
                  }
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
                      {policy.label}
                    </option>
                  ))}
                </select>
              }
            />
          </SettingsSection>

          <SettingsSection title="Shortcuts">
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
                Advanced
              </button>
              {renderIntegrationPanel()}
            </div>
          ) : (
            <>
              <SettingsSection title="Performance">
                <GpuAccelerationPanel state={state} updateState={updateState} />
              </SettingsSection>

              <SettingsSection title="Integrations">
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={() => setOpenPanel('api')}
                    className={SETTINGS_ROW_BUTTON_CLASS}
                  >
                    <div className="flex items-center gap-2">
                      <KeyRound size={16} className="text-[var(--color-muted)]" />
                      <span className="font-medium text-sm">Manage Custom APIs</span>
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
                      <span className="font-medium text-sm">Configure Fallback Chain</span>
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
                    <div className="flex items-center gap-2">
                      <BookOpen size={16} className="text-[var(--color-muted)]" />
                      <span className="font-medium text-sm">Name Dictionary</span>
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
                    <div className="flex items-center gap-2">
                      <MessageSquare size={16} className="text-[var(--color-muted)]" />
                      <span className="font-medium text-sm">Custom Prompt</span>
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
                      <span className="font-medium text-sm">Site Rules &amp; Domains</span>
                    </div>
                    <Pencil
                      size={14}
                      className="text-[var(--color-editorial)] shrink-0"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </SettingsSection>

              <SettingsSection title="Queue">
                <div className="flex flex-col gap-1.5">
                  <div className="flex justify-between items-center">
                    <div className="flex items-center gap-1.5">
                      <label htmlFor="max-queue-capacity" className="font-medium text-sm">
                        Max Queue Capacity
                      </label>
                      <FieldHint>
                        Maximum images allowed in translation queue. Processed sequentially for GPU
                        stability.
                      </FieldHint>
                    </div>
                    <span className="text-sm font-bold text-[var(--color-editorial)]">
                      {state.concurrency}
                    </span>
                  </div>
                  <input
                    id="max-queue-capacity"
                    type="range"
                    aria-label="Max queue capacity"
                    aria-valuetext={`${concurrency} of 5`}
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
