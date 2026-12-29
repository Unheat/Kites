import type { ReactNode } from 'react';

export interface SettingsSectionProps {
  /** Optional section heading; omitted when the pane already names itself. */
  title?: string;
  /** Optional supporting line shown under the heading. */
  description?: string;
  children: ReactNode;
}

/**
 * One titled group inside the popup Settings tab.
 * @param props - Section title, optional description and the rows it contains.
 * @returns The rendered section.
 */
export function SettingsSection({ title, description, children }: SettingsSectionProps) {
  return (
    <section className="flex flex-col gap-2.5">
      {title ? (
        <div className="flex flex-col gap-0.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-muted)]">
            {title}
          </h3>
          {description ? (
            <p className="text-[11px] leading-relaxed text-[var(--color-muted)]">{description}</p>
          ) : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export interface SettingsRowProps {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  control: ReactNode;
}

/**
 * A label/hint pair aligned with one control on the same 32px row. Wraps the control onto the next
 * line when the label and control cannot fit side by side at the 320px popup width.
 * @param props - Row label, optional `for` id, optional hint and the control.
 * @returns The rendered row.
 */
export function SettingsRow({ label, htmlFor, hint, control }: SettingsRowProps) {
  return (
    <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <label htmlFor={htmlFor} className="text-sm font-medium">
          {label}
        </label>
        {hint}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

/** Shared 32px select styling for the Settings tab. */
export const SETTINGS_SELECT_CLASS =
  'h-8 px-2.5 text-sm bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md font-medium text-[var(--color-ink)] cursor-pointer focus:border-[var(--color-editorial)]';

/** Shared 32px integration-row styling for the Settings tab. */
export const SETTINGS_ROW_BUTTON_CLASS =
  'w-full min-h-8 flex items-center justify-between gap-2 px-2.5 py-1.5 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md hover:border-[var(--color-ink)] transition-colors cursor-pointer';
