import type { ConfiguredObservation } from '../configuredStudySchemas'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import { afterOperationOf } from './afterOperationOf'
import { configuredStops } from './configuredStops'
import { declaredOperationsOf } from './declaredOperationsOf'
import { typedCharactersOf } from './typedKeys'

/**
 * Says for the run resource's `conditionNotes` that a field reads something else once its text was typed; it names no value.
 * Called by {@link ConfiguredBrowserRun} for a typed text whose value check failed, which does not end the run.
 * @param index - The operation (1-based).
 * @param title - Its title.
 * @returns The sentence.
 * @example typedFieldChangedNote(1, 'Phone') // => 'Operation 1 (Phone) typed its whole text, but …'
 */
export function typedFieldChangedNote(index: number, title: string): string {
  return `Operation ${index} (${title}) typed its whole text, but its field does not read that text afterwards: the app changed the field or left it while the text was typed.`
}

/**
 * Says how much of a text typed key by key the page had received at a pause, for the chat at the pause and for the replay at the same moment (API 1.69).
 * Why it exists: a stop in the middle of a typing means nothing without what stood there; the observation keeps the number alone, and the declared text, never a secret, gives the words. Called by {@link StudyService.state}, the inspection resource and {@link StudyWorkspace}.
 * @param observation - The live or saved observation; a live one and one of format 32 always name their stop.
 * @param run - Its study, or the definition of the live run.
 * @returns `{ typedSoFar }`; an empty object for a pause that belongs to no typed text.
 * @example typedSoFarOf({ typedCharacters: 2, declaredIndex: 0 }, study) // => { typedSoFar: 'Operation 1 (Type the term): the page had received “ca” of “cats”, one key every 120 ms.' }
 */
export function typedSoFarOf(
  observation: Pick<ConfiguredObservation, 'typedCharacters' | 'declaredIndex'>,
  run: { readonly configuration: RetainedRepositoryConfiguration } | undefined,
): { typedSoFar?: string } {
  const { typedCharacters, declaredIndex } = observation
  if (
    typedCharacters === undefined ||
    declaredIndex === undefined ||
    run?.configuration.version !== 3
  )
    return {}
  const { configuration } = run
  const stop = configuredStops(configuration)[declaredIndex]
  const index = stop && afterOperationOf(stop)
  const operation = index && declaredOperationsOf(configuration)[index - 1]
  if (!operation || operation.kind !== 'text' || !operation.typing) return {}
  const characters = typedCharactersOf(operation.text ?? '')
  const typed = characters.slice(0, typedCharacters).join('')
  const amount =
    typedCharacters >= characters.length
      ? `all of “${typed}”`
      : `“${typed}” of “${operation.text}”`
  return {
    typedSoFar: `Operation ${index} (${operation.title}): the page had received ${typedCharacters === 0 ? 'nothing yet' : amount}, one key every ${operation.typing.everyMs} ms.`,
  }
}
