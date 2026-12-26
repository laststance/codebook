import type {
  ConfiguredObservation,
  ConfiguredOperationRecord,
} from '../configuredStudySchemas'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import { afterOperationOf } from './afterOperationOf'
import { configuredStops } from './configuredStops'
import { declaredOperationsOf } from './declaredOperationsOf'
import { typedCharactersOf } from './typedKeys'

/**
 * Gives the word an operation's record keeps for the check of its value.
 * Called by {@link ConfiguredBrowserRun} once the value was checked.
 * @param passed - Whether the control holds the declared value; `undefined` when it could not be read again.
 * @returns `n/a` for a value nobody read, as for an operation without one.
 * @example valueCheckOf(undefined) // => 'n/a'
 */
export function valueCheckOf(
  passed: boolean | undefined,
): 'passed' | 'failed' | 'n/a' {
  if (passed === undefined) return 'n/a'
  return passed ? 'passed' : 'failed'
}

/**
 * Says what became of the field of a text that was typed key by key, when the check after its last key did not pass; it names no value, and says that the app changed the field only when another text was read there.
 * Why it exists: the run goes on after such a check, so the learner must read it. Called by {@link ConfiguredBrowserRun} for the run resource's `conditionNotes` and by {@link unmetNoteOf} for the saved record.
 * @param record - The operation's record.
 * @returns The sentence; `undefined` for a field that reads the text, for a check that did not come yet, and for every operation that is not typed key by key.
 * @example typedFieldNoteOf({ index: 1, title: 'Phone', typedCharacters: 4, valueCheck: 'failed' }) // => 'Operation 1 (Phone) typed its whole text, but …'
 */
export function typedFieldNoteOf({
  index,
  title,
  typedCharacters,
  valueCheck,
}: Pick<
  ConfiguredOperationRecord,
  'index' | 'title' | 'typedCharacters' | 'valueCheck'
>): string | undefined {
  if (typedCharacters === undefined) return undefined
  const typed = `Operation ${index} (${title}) typed its whole text, but its field`
  if (valueCheck === 'failed')
    return `${typed} does not read that text afterwards: the app changed the field or left it while the text was typed.`
  return valueCheck === 'n/a'
    ? `${typed} could not be read again afterwards, so Codebook does not say what the field holds.`
    : undefined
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
