import { hideInputTexts, type ExtensionAction } from './hideInputTexts'
import type { PreparedTextState } from './redactPreparedTexts'

/**
 * Gives the title of each action as it may be shown and kept.
 * Called by {@link OwnedChromeExtensionRun} for its Application view, by {@link StudyWorkspace} for the status bar and by {@link redactExtensionInputs} for the declaration that the run resource serves.
 * @param actions - The actions, in order.
 * @param states - As {@link hideInputTexts} takes them.
 * @returns The titles, in the order of the actions.
 * @example shownActionTitles([{ title: 'Unlock with hunter2', selector: '#go', inputs: [{ selector: '#pw', text: 'hunter2' }] }], []) // => ['Unlock with [masked]']
 */
export function shownActionTitles(
  actions: readonly ExtensionAction[],
  states: readonly (readonly (PreparedTextState | undefined)[])[],
): string[] {
  return actions.map(({ title }, position) =>
    hideInputTexts(title, actions, states, position + 1),
  )
}
