import type {
  ConfiguredObservation,
  ConfiguredOperationRecord,
} from '../configuredStudySchemas'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'

import { afterOperationOf } from './afterOperationOf'
import { configuredStops } from './configuredStops'
import { declaredOperationsOf } from './declaredOperationsOf'
import { operationHasValueCheck } from './operationHasValueCheck'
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
 * Says what became of a text that was put into its field at once, or of a choice, when the control did not simply keep it.
 * Why it exists: what an app makes of a value (a limit, a correction, a message) is often the very question, so the run goes on, and the learner must read that the control holds something else. Called by {@link fieldNoteOf}, and by the extension's run, which keeps no record of this kind.
 * @param what - Names the input, as `Operation 2 (Amount)`.
 * @param valueCheck - The word of {@link valueCheckOf}.
 * @param isAllowed - Whether the control's own limits allow the value; a saved record does not keep it.
 * @returns The sentence, without any value; `undefined` for a control that holds what was sent and allows it.
 * @example sentValueNoteOf('Operation 2 (Amount)', 'failed') // => 'Operation 2 (Amount) was sent, but its control does not hold what was sent: …'
 */
export function sentValueNoteOf(
  what: string,
  valueCheck: ReturnType<typeof valueCheckOf>,
  isAllowed = true,
): string | undefined {
  const sent = `${what} was sent, but its control`
  if (valueCheck === 'failed')
    return `${sent} does not hold what was sent: the app changed it.`
  if (valueCheck === 'n/a')
    return `${sent} could not be read again afterwards, so Codebook does not say what it holds.`
  return isAllowed
    ? undefined
    : `${what} was sent, and its control holds it, but the field's own limits (min, max, step) do not allow it: the browser sends no form that holds such a value, unless the form or the app says otherwise.`
}

/**
 * Says what became of the field of a text or of a choice, when the check after it did not pass; it names no value, and says that the app changed the field only when something else was read there.
 * Why it exists: the run goes on after such a check, so the learner must read it. Called by {@link ConfiguredBrowserRun} for the run resource's `conditionNotes` and by {@link unmetNoteOf} for the saved record.
 * @param record - The operation's record.
 * @param isAllowed - As {@link sentValueNoteOf} takes it.
 * @returns The sentence; `undefined` for a field that holds what was sent, for a check that did not come yet, for a click or a key, and for an operation that ended the run, whose failure says why.
 * @example fieldNoteOf({ index: 1, kind: 'text', title: 'Phone', state: 'done', typedCharacters: 4, valueCheck: 'failed' }) // => 'Operation 1 (Phone) typed its whole text, but …'
 */
export function fieldNoteOf(
  {
    index,
    kind,
    title,
    state,
    typedCharacters,
    valueCheck,
  }: Pick<
    ConfiguredOperationRecord,
    'index' | 'kind' | 'title' | 'state' | 'typedCharacters' | 'valueCheck'
  >,
  isAllowed = true,
): string | undefined {
  if (typedCharacters === undefined)
    return operationHasValueCheck(kind) &&
      state !== 'failed' &&
      valueCheck !== 'pending'
      ? sentValueNoteOf(`Operation ${index} (${title})`, valueCheck, isAllowed)
      : undefined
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
