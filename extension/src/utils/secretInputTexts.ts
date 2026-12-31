import { EXTENSION_PENDING_TEXT_MIN_CHARS } from '../constants'

import { typedTextsOf, type ExtensionAction } from './hideInputTexts'
import type { PreparedTextState } from './redactPreparedTexts'

/**
 * Gives the texts that the actions of an extension run typed into fields that take a secret, for a mask that hides them wherever they stand.
 *
 * Why it exists: a variable is hidden by its name, and a password in one with a plain name could be read at a stop, in the replay and in an explanation.
 * Called by {@link OwnedChromeExtensionRun} for its pauses, its observed values and its lines, and by {@link StudyService.explainNodeHistory}.
 * @param actions - Every action of the run.
 * @param states - The state of each action's texts, by action and then by text; one is `secret` before its text is sent.
 * @returns The texts, but for one below {@link EXTENSION_PENDING_TEXT_MIN_CHARS} characters, which stands in ordinary words and values too.
 * @example secretInputTexts([{ title: 'Unlock', selector: '#go', inputs: [{ selector: '#pw', text: 'hunter2' }] }], [['secret']]) // => ['hunter2']
 */
export function secretInputTexts(
  actions: readonly ExtensionAction[],
  states: readonly (readonly (PreparedTextState | undefined)[])[],
): string[] {
  return actions.flatMap((action, position) =>
    typedTextsOf(action).filter(
      (text, input) =>
        states[position]?.[input] === 'secret' &&
        text.length >= EXTENSION_PENDING_TEXT_MIN_CHARS,
    ),
  )
}
