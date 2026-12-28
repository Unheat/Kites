import { useId, useState, useMemo } from 'react';
import { Trans } from 'react-i18next';
import { Keyboard, ChevronDown, ChevronUp } from 'lucide-react';
import { useI18n, type TranslateFn } from '../../shared/i18n';

/**
 * Describes one keyboard shortcut for display in the help panel.
 * @property keys - Readable key combo, e.g. "Ctrl / Alt + Shift + Z".
 * @property label - Short purpose description for the end user.
 * @property note - Optional extra context shown below the label.
 */
export interface ShortcutEntry {
  keys: string;
  label: string;
  note?: string;
}

/**
 * Builds reading shortcuts tailored to the operating system (macOS vs Windows/Linux).
 * @param t - Active translator function.
 * @returns Array of shortcut entries with platform-aware key labels.
 */
export function getPlatformShortcuts(t: TranslateFn): ShortcutEntry[] {
  const isMac = typeof navigator !== 'undefined' &&
    Boolean(navigator.userAgent?.includes('Mac') || navigator.platform?.includes('Mac'));

  const mod = isMac ? '⌃ / ⌥ + ⇧' : 'Ctrl / Alt + Shift';

  return [
    {
      keys: `${mod} + Z`,
      label: t('settings.shortcuts.translateLabel'),
      note: t('settings.shortcuts.translateNote'),
    },
    {
      keys: `${mod} + X`,
      label: t('settings.shortcuts.cropLabel'),
      note: t('settings.shortcuts.cropNote'),
    },
    {
      keys: `${mod} + C`,
      label: t('settings.shortcuts.repeatLabel'),
      note: t('settings.shortcuts.repeatNote'),
    },
    {
      keys: `${mod} + M`,
      label: t('settings.shortcuts.readerLabel'),
      note: t('settings.shortcuts.readerNote'),
    },
    {
      keys: 'F',
      label: t('settings.shortcuts.peekLabel'),
      note: t('settings.shortcuts.peekNote'),
    },
  ];
}

/**
 * Collapsible keyboard-shortcut reference card for the popup settings view.
 *
 * @returns A disclosure panel listing every reading shortcut with key combos.
 */
export default function ReadingShortcutsHelp() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const shortcuts = useMemo(() => getPlatformShortcuts(t), [t]);

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between p-2.5 bg-[var(--color-vellum)] border border-[var(--color-dust)] rounded-md hover:border-[var(--color-ink)] transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <Keyboard size={16} className="text-[var(--color-muted)]" />
          <span className="font-medium text-sm">{t('settings.shortcuts.heading')}</span>
        </div>
        {open
          ? <ChevronUp size={14} className="text-[var(--color-muted)]" />
          : <ChevronDown size={14} className="text-[var(--color-muted)]" />}
      </button>

      <div id={panelId} hidden={!open} className={open ? 'mt-2 flex flex-col gap-2' : undefined}>
        {shortcuts.map(({ keys, label, note }) => (
          <div
            key={keys}
            className="flex items-start gap-3 p-2 rounded bg-[var(--color-vellum)] border border-[var(--color-dust)] border-opacity-40"
          >
            <kbd className="shrink-0 px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold bg-[var(--color-ink)] text-[var(--color-paper)] whitespace-nowrap">
              {keys}
            </kbd>
            <div className="min-w-0">
              <span className="text-sm font-medium">{label}</span>
              {note && <p className="text-[11px] text-[var(--color-muted)] mt-0.5">{note}</p>}
            </div>
          </div>
        ))}

        <p className="text-[10px] text-[var(--color-muted)] px-1 leading-relaxed">
          <Trans
            i18nKey="settings.shortcuts.footer"
            components={{ mono: <span className="font-mono text-[var(--color-ink)]" /> }}
          />
        </p>
      </div>
    </div>
  );
}
