import { useState } from 'react';
import { Languages } from 'lucide-react';
import type { PopupState } from '../../shared/types';
import {
  MAX_ON_PAGE_OPACITY,
  MIN_ON_PAGE_OPACITY,
  ON_PAGE_FLOATING_CONTROLS,
  ON_PAGE_OPACITY_STEP,
  clampOnPageOpacity,
  getOnPageOpacityLabel,
  getOnPageOpacityState,
  isOnPageControlVisible,
  onPageOpacityFraction,
  type OnPageFloatingControl,
} from '../../shared/onPageVisibility';
import HelpTooltip from './HelpTooltip';
import { SettingsSection } from './SettingsSection';
import { useI18n } from '../../shared/i18n';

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
 * Renders the live preview tile showing the control at its configured opacity.
 *
 * @param props - Catalog control, clamped opacity percentage and effective visibility.
 * @returns Decorative preview tile.
 */
function ControlPreview({
  control,
  opacity,
  visible,
}: {
  control: OnPageFloatingControl;
  opacity: number;
  visible: boolean;
}) {
  const isTranslate = control.id === 'translateButton';
  const opacityFraction = onPageOpacityFraction(opacity);
  return (
    <span
      aria-hidden="true"
      className="flex h-8 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[5px] border border-[var(--color-dust)] bg-[var(--color-paper)]"
    >
      {visible ? (
        isTranslate ? (
          <span
            data-kites-opacity-preview={control.id}
            className="flex h-4 w-4 items-center justify-center rounded-full bg-[#f4446d] text-white shadow-sm"
            style={{ opacity: opacityFraction }}
          >
            <Languages size={9} aria-hidden="true" />
          </span>
        ) : (
          <span
            data-kites-opacity-preview={control.id}
            className="flex h-3 items-center gap-0.5 rounded-full border border-white/20 bg-[#121212] px-1 shadow-sm"
            style={{ opacity: opacityFraction }}
          >
            <span className="h-1 w-1 rounded-full bg-[#f4446d]" />
            <span className="h-[3px] w-2.5 rounded-sm bg-white/85" />
            <span className="h-1 w-1 rounded-full bg-white/40" />
          </span>
        )
      ) : (
        <span
          data-kites-opacity-preview={control.id}
          className={
            isTranslate
              ? 'h-4 w-4 rounded-full border border-dashed border-[var(--color-dust)]'
              : 'h-3 w-8 rounded-full border border-dashed border-[var(--color-dust)]'
          }
        />
      )}
    </span>
  );
}

/**
 * Renders one uniform floating-control card: name, help hint, live preview tile,
 * switch and an opacity row with the label and value inline with the slider.
 *
 * @param props - Catalog control, current popup state and state updater.
 * @returns Card with switch and opacity controls.
 */
function FloatingControlCard({
  control,
  state,
  updateState,
}: OnPageVisibilityControlsProps & { control: OnPageFloatingControl }) {
  const { t } = useI18n();
  const show = state[control.showField] !== false;
  const opacity = clampOnPageOpacity(state[control.opacityField]);
  const visible = isOnPageControlVisible(show, opacity);
  const opacityState = visible ? getOnPageOpacityState(opacity) : 'hidden';
  const opacityLabel = visible
    ? t(`catalog.opacityStates.${getOnPageOpacityState(opacity)}`, {
        defaultValue: getOnPageOpacityLabel(opacity),
      })
    : t('catalog.opacityStates.hidden');
  const controlLabel = t(`catalog.floatingControls.${control.id}.label`, { defaultValue: control.label });
  const controlHint = t(`catalog.floatingControls.${control.id}.hint`, { defaultValue: control.hint });
  const nameId = `${control.id}-name`;
  const hintId = `${control.switchId}-description`;
  const [isDragging, setIsDragging] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const isInteracting = isDragging || isFocused;

  const handleShowChange = (next: boolean) => {
    if (next && opacity === 0) {
      updateState({ [control.showField]: true, [control.opacityField]: control.defaultOpacity });
      return;
    }
    updateState({ [control.showField]: next });
  };

  const handleOpacityChange = (raw: number) => {
    const next = clampOnPageOpacity(raw);
    if (next === 0) {
      updateState({ [control.opacityField]: 0, [control.showField]: false });
      return;
    }
    if (!show) {
      updateState({ [control.opacityField]: next, [control.showField]: true });
      return;
    }
    updateState({ [control.opacityField]: next });
  };

  return (
    <div
      role="group"
      aria-labelledby={nameId}
      data-kites-control={control.id}
      className="flex flex-col gap-2 rounded-md border border-[var(--color-dust)] bg-[var(--color-vellum)] p-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span id={nameId} className="whitespace-nowrap text-sm font-medium">
            {controlLabel}
          </span>
          <HelpTooltip id={hintId} content={controlHint} size="sm" />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ControlPreview control={control} opacity={opacity} visible={visible} />
          <SettingsSwitch
            id={control.switchId}
            label={controlLabel}
            checked={visible}
            describedBy={hintId}
            onChange={handleShowChange}
          />
        </div>
      </div>

      <div className="flex items-center gap-2">
        <label htmlFor={control.sliderId} className="shrink-0 text-xs text-[var(--color-muted)]">
          {t('settings.floatingControls.opacity')}
        </label>
        <input
          id={control.sliderId}
          type="range"
          min={MIN_ON_PAGE_OPACITY}
          max={MAX_ON_PAGE_OPACITY}
          step={ON_PAGE_OPACITY_STEP}
          value={opacity}
          disabled={!visible && !isInteracting}
          aria-label={t('settings.floatingControls.opacityAria', { control: controlLabel })}
          aria-valuetext={t('settings.floatingControls.opacityValue', { opacity, state: opacityLabel })}
          onChange={(event) => handleOpacityChange(Number(event.target.value))}
          onPointerDown={() => setIsDragging(true)}
          onPointerUp={() => setIsDragging(false)}
          onPointerCancel={() => setIsDragging(false)}
          onLostPointerCapture={() => setIsDragging(false)}
          onFocus={() => setIsFocused(true)}
          onBlur={() => {
            setIsFocused(false);
            setIsDragging(false);
          }}
          className="h-2 min-w-0 flex-1 cursor-pointer appearance-none rounded-lg border border-[var(--color-dust)] bg-[var(--color-paper)] accent-[var(--color-editorial)] disabled:cursor-not-allowed disabled:opacity-50"
        />
        <span className="shrink-0 text-sm font-bold text-[var(--color-editorial)] tabular-nums">
          {opacity}%
        </span>
        <span
          className="shrink-0 text-xs font-medium text-[var(--color-muted)]"
          data-kites-opacity-state={opacityState}
        >
          {opacityLabel}
        </span>
      </div>
    </div>
  );
}

/**
 * Renders the Settings → Reading → Floating Controls section with one uniform
 * card per floating on-page control, driven by the shared catalog.
 *
 * @param props - Current popup state and state updater.
 * @returns Floating Controls section with the translate-button and reader-pill cards.
 */
export function FloatingVisibilityControls({ state, updateState }: OnPageVisibilityControlsProps) {
  const { t } = useI18n();
  return (
    <SettingsSection title={t('settings.floatingControls.title')}>
      <div className="flex flex-col gap-2">
        {ON_PAGE_FLOATING_CONTROLS.map((control) => (
          <FloatingControlCard
            key={control.id}
            control={control}
            state={state}
            updateState={updateState}
          />
        ))}
      </div>
    </SettingsSection>
  );
}
