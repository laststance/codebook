import { z } from 'zod'

import {
  HISTORY_SHARED_MAX_SEQUENCE,
  NODE_TEST_FACT_PATH_LIMIT_CHARS,
} from '../constants'

import { startOfText } from './startOfText'

/**
 * Bounds of a record's texts in characters, the same as the Wiki's figures have where both have the field.
 * - `text`: a sentence or a paragraph, with its reason and its exceptions. Far more than one needs, so only a flood is refused.
 * - `title`: the heading of a figure.
 * - `name`: a name or label that wraps, such as a table's head, with room for a name that carries its namespace.
 */
export const TEXT_LIMITS = { text: 2_000, title: 200, name: 200 }

/** A character a reader sees: neither white space nor an invisible format character. */
const VISIBLE_CHARACTER = /[^\s\p{Cf}]/u
const CONTROL_CHARACTER = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/

/** Builds the check of a plain text of at most `most` characters that a reader sees. @example plainText(80).safeParse(' ').success // => false */
export const plainText = (most: number) =>
  z
    .string()
    .max(most)
    .refine((text) => VISIBLE_CHARACTER.test(text), 'is empty.')
    .refine(
      (text) => !CONTROL_CHARACTER.test(text),
      'holds a control character; write plain text.',
    )
const recordId = z
  .string()
  .regex(
    /^[A-Za-z][\w-]{0,47}$/,
    'must start with a letter and hold only letters, digits, “-” or “_”, at most 48.',
  )
/** What a refusal says of a value that can be no stop; the bounds of a number would read as a count of stops. */
const NO_STOP_NUMBER =
  "is no stop number; write the sequence of a recorded stop, as the history's citableEvents list it, or in a browser run the number of the pause."
/** The sequence of a recorded stop, as the history's `citableEvents` names it; in a browser run the number of the pause, 1 for the first ({@link recordedStopsOfStudy}). */
export const stopSequence = z
  .number({
    // A field that is not there is missing, as every other one ({@link readExplainerRecord}).
    error: ({ input }) => (input === undefined ? undefined : NO_STOP_NUMBER),
  })
  .int(NO_STOP_NUMBER)
  .min(1, NO_STOP_NUMBER)
  .max(HISTORY_SHARED_MAX_SEQUENCE, NO_STOP_NUMBER)
/** The path of a value at a stop. */
export const factPath = plainText(NODE_TEST_FACT_PATH_LIMIT_CHARS)
export const commonFields = {
  id: recordId,
  title: plainText(TEXT_LIMITS.title),
  point: plainText(TEXT_LIMITS.text),
}

/** Shows the start of a text an author wrote, for a refusal. @example excerptOf('a'.repeat(300)).length // => 80 */
export const excerptOf = (text: string): string => startOfText(text, 80)
