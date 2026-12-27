import { createContext, useContext } from 'react';
import type { PopupState } from '../../shared/types';

/**
 * Shares the live popup state with components rendered through `SettingsView`,
 * which forwards only the props it needs itself.
 */
export const PopupStateContext = createContext<PopupState | null>(null);

/**
 * Reads the live popup state from the nearest provider.
 *
 * @returns The current popup state, or `null` when rendered outside the popup shell.
 */
export function usePopupState(): PopupState | null {
  return useContext(PopupStateContext);
}
