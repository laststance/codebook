import type { ChromeExtensionConfiguration } from '../chromeExtensionConfigSchemas'
import type { ResolvedExtensionClick } from '../chromeExtensionContracts'
import { EXTENSION_PENDING_TEXT_MIN_CHARS } from '../constants'
import type { OperationNumber } from '../domainTypes'

import { createKnownValueMask } from './createKnownValueMask'
import type { PreparedTextState } from './redactPreparedTexts'

/** An action of a Chrome extension run, as it is declared or as the run resolved it. */
export type ExtensionAction =
  ChromeExtensionConfiguration['clicks'][number] | ResolvedExtensionClick

/** Gives the texts that an action types, in the order in which a run keeps their states. @example typedTextsOf({ kind: 'text', title: 'Search', selector: '#search', text: 'tea' }) // => ['tea'] */
export function typedTextsOf(action: ExtensionAction): string[] {
  if (action.kind === 'text') return [action.text]
  const inputs: readonly { text: string }[] =
    ('inputs' in action ? action.inputs : undefined) ?? []
  return inputs.map(({ text }) => text)
}

/**
 * Hides in a line about an operation what its action types, but for the texts whose field is known to show them.
 *
 * Why it exists: the chat words the title of an action itself and can repeat a password in it, also one that a later action types, while the text alone was masked. Whether a field takes a secret is known only once it was looked at right before the typing, so a text that nobody looked at yet is hidden too; one of another action from {@link EXTENSION_PENDING_TEXT_MIN_CHARS} on, since a shorter one stands in ordinary words.
 * Called by {@link OwnedChromeExtensionRun} for each line of an operation that it keeps or answers, and by {@link shownActionTitles}.
 * @param line - The title, or a sentence that names it.
 * @param actions - Every declared action of the run.
 * @param states - The state of each action's texts, by action and then by text, as the run's view tells them.
 * @param operation - The operation that the line is about.
 * @returns The line with single spaces, and with the mask in place of each such text.
 * @example hideInputTexts('Unlock with hunter2', actions, [['secret']], 1) // => 'Unlock with [masked]'
 */
export function hideInputTexts(
  line: string,
  actions: readonly ExtensionAction[],
  states: readonly (readonly (PreparedTextState | undefined)[])[],
  operation: OperationNumber,
): string {
  const hidden = actions.flatMap((action, position) =>
    typedTextsOf(action).filter((text, input) => {
      const state = states[position]?.[input]
      if (state === 'secret' || state === 'plain') return state === 'secret'
      return (
        position + 1 === operation ||
        text.length >= EXTENSION_PENDING_TEXT_MIN_CHARS
      )
    }),
  )
  // A title shows its spaces as one, so a text that differs from it in them alone would be read there all the same.
  const inOneLine = (text: string): string => text.replace(/\s+/g, ' ')
  return createKnownValueMask(() => new Set(hidden.map(inOneLine)))(
    inOneLine(line),
  )
}
