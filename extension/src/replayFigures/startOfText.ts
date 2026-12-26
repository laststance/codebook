import { cutToSavedTextLimit } from '../utils/cutToSavedTextLimit'

/** The most characters a figure shows of one value, less in the narrow columns of a table and in the line that names a scenario's condition; the native debugger holds the whole text at that moment. */
export const SHOWN_VALUE_CHARS = {
  'trace-table': 80,
  carry: 200,
  'scenario-switch': 200,
  'operation-state-chain': 200,
  'state-machine-replay': 200,
  condition: 80,
}
/** The most characters a figure shows of a type's name. */
export const SHOWN_TYPE_CHARS = 60

/**
 * Cuts a text of a figure, or of its refusal, to its start and says so with an ellipsis; never inside a character, since half an emoji is no valid text for a strict JSON client, and never inside `[masked]`.
 *
 * Whatever is masked is masked on the whole text before it comes here: a cut secret is one no mask finds.
 * Called where a text leaves for its reader: by {@link projectReplayFigures} for the page, by {@link drawnFigureOf} for the chat, and by {@link excerptOf} for what an author wrote.
 * @param text - The whole text.
 * @param most - The most characters the result has, the ellipsis included.
 * @returns The text itself when it fits.
 * @example startOfText('abc', 2) // => 'a…'
 */
export const startOfText = (text: string, most: number): string =>
  cutToSavedTextLimit(text, most, '…')
