import { Languages } from 'lucide-react';
import type { PopupState } from '../../shared/types';
import {
  MAX_TRANSLATE_BUTTON_OPACITY,
  MIN_TRANSLATE_BUTTON_OPACITY,
  TRANSLATE_BUTTON_OPACITY_STEP,
  clampTranslateButtonOpacity,
  getTranslateButtonOpacityLabel,
  getTranslateButtonOpacityState,
  translateButtonOpacityFraction,
} from '../../shared/onPageVisibility';
import HelpTooltip from './HelpTooltip';
import { SettingsRow, SettingsSection } from './SettingsSection';

interface OnPageVisibilityControlsProps {
  state: PopupState;
  updateState: (updates: Partial<PopupState>) => void;
}

interface SettingsSwitchProps {
  id: string;
  label: string;
  checked: boolean;
  describedBy?: string;
  onChange: (checked: boolean) => void;
}

/**
 * Renders a switch matching the popup's existing `kites-switch` styling.
 *
 * @param props - Switch identity, checked state and change handler.
 * @returns Accessible switch button.
 */
function SettingsSwitch({ id, label, checked, describedBy, onChange }: SettingsSwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      data-state={checked ? 'checked' : 'unchecked'}
      onClick={() => onChange(!checked)}
      className="kites-switch kites-switch-md"
    >
      <span className="kites-switch-thumb" />
    </button>
  );
}

/**
 * Renders the translate-button visibility switch and opacity slider for the
 * Settings → Reading → Selection section.
 *
 * @param props - Current popup state and state updater.
 * @returns Switch row followed by the opacity slider and live preview.
 */
export function TranslateButtonControls({ state, updateState }: OnPageVisibilityControlsProps) {
  const showTranslateButton = state.showTranslateButton !== false;
  const opacity = clampTranslateButtonOpacity(state.translateButtonOpacity);
  const opacityLabel = getTranslateButtonOpacityLabel(opacity);
  const opacityState = getTranslateButtonOpacityState(opacity);
  const opacityFraction = translateButtonOpacityFraction(opacity);

  return (
    <>
      <SettingsRow
        label="Show Translate Button"
        htmlFor="show-translate-button"
        hint={
          <HelpTooltip
            id="show-translate-button-description"
            content="Off hides the floating translate button on images. Right-click an image and choose Translate Image instead."
            size="sm"
          />
        }
        control={
          <SettingsSwitch
            id="show-translate-button"
            label="Show Translate Button"
            checked={showTranslateButton}
            describedBy="show-translate-button-description"
            onChange={(next) => updateState({ showTranslateButton: next })}
          />
        }
      />

      <div className="flex flex-col gap-1.5">
        <SettingsRow
          label="Button Opacity"
          htmlFor="translate-button-opacity"
          control={
            <div className="flex items-center gap-2">
              <span
                className="text-xs font-medium text-[var(--color-muted)]"
                data-kites-opacity-state={opacityState}
              >
                {opacityLabel}
              </span>
              <span className="text-sm font-bold text-[var(--color-editorial)] tabular-nums">
                {opacity}%
              </span>
            </div>
          }
        />
        <div className="flex items-center gap-2.5 px-0.5">
          <input
            id="translate-button-opacity"
            type="range"
            min={MIN_TRANSLATE_BUTTON_OPACITY}
            max={MAX_TRANSLATE_BUTTON_OPACITY}
            step={TRANSLATE_BUTTON_OPACITY_STEP}
            value={opacity}
            disabled={!showTranslateButton}
            aria-label="Button opacity"
            aria-valuetext={`${opacity}% (${opacityLabel})`}
            onChange={(event) =>
              updateState({
                translateButtonOpacity: clampTranslateButtonOpacity(Number(event.target.value)),
              })
            }
            className="flex-1 h-2 bg-[var(--color-vellum)] rounded-lg appearance-none cursor-pointer accent-[var(--color-editorial)] disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <span
            data-kites-opacity-preview="true"
            aria-hidden="true"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#f4446d] text-white shadow-sm"
            style={{ opacity: opacityFraction }}
          >
            <Languages size={13} aria-hidden="true" />
          </span>
        </div>
      </div>
    </>
  );
}

/**
 * Renders the Reader section switch controlling the floating Open Reader pill.
 *
 * @param props - Current popup state and state updater.
 * @returns Reader settings section with the pill visibility switch.
 */
export function ReaderPillControls({ state, updateState }: OnPageVisibilityControlsProps) {
  const showReaderPill = state.showReaderPill !== false;

  return (
    <SettingsSection title="Reader">
      <SettingsRow
        label="Floating Open Reader Pill"
        htmlFor="show-reader-pill"
        hint={
          <HelpTooltip
            id="show-reader-pill-description"
            content="Shows the Open Reader pill at the bottom-right when translated pages are available."
            size="sm"
          />
        }
        control={
          <SettingsSwitch
            id="show-reader-pill"
            label="Floating Open Reader Pill"
            checked={showReaderPill}
            describedBy="show-reader-pill-description"
            onChange={(next) => updateState({ showReaderPill: next })}
          />
        }
      />
    </SettingsSection>
  );
}
