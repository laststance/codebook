import { z } from 'zod'

import {
  HISTORY_SHARED_MAX_SEQUENCE,
  NODE_TEST_FACT_PATH_LIMIT_CHARS,
} from '../constants'

import { startOfText } from './startOfText'

/** The version of the records this Codebook draws in a saved replay. A release that adds a kind or a field raises it, so an older Codebook tells a record it cannot know from a mistake ({@link readExplainerRecord}). */
export const EXPLAINER_RECORDS_VERSION = 1
/** Bounds of one saved replay: its records, all of them as JSON in bytes, and the values and gaps Codebook draws for them. */
export const REPLAY_FIGURE_LIMITS = { records: 24, bytes: 131_072, cells: 600 }
/** Bounds of a record's texts in characters, the same as the Wiki's figures have where both have the field. */
const TEXT_LIMITS = { title: 80, point: 200, label: 40, note: 200 }

/** A character a reader sees: neither white space nor an invisible format character. */
const VISIBLE_CHARACTER = /[^\s\p{Cf}]/u
const CONTROL_CHARACTER = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/

/** Builds the check of a plain text of at most `most` characters that a reader sees. @example plainText(80).safeParse(' ').success // => false */
const plainText = (most: number) =>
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
  "is no stop number; write the sequence of a recorded stop, as the history's citableEvents list it."
/** The sequence of a recorded stop, as the history's `citableEvents` names it. */
const stopSequence = z
  .number({
    // A field that is not there is missing, as every other one ({@link sentenceOfIssue}).
    error: ({ input }) => (input === undefined ? undefined : NO_STOP_NUMBER),
  })
  .int(NO_STOP_NUMBER)
  .min(1, NO_STOP_NUMBER)
  .max(HISTORY_SHARED_MAX_SEQUENCE, NO_STOP_NUMBER)
/** The path of a value at a stop. */
const factPath = plainText(NODE_TEST_FACT_PATH_LIMIT_CHARS)
const commonFields = {
  id: recordId,
  title: plainText(TEXT_LIMITS.title),
  point: plainText(TEXT_LIMITS.point),
}

/** Trace Table: one row for each stop, one column for each fact. */
const traceTableSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('trace-table'),
  columns: z
    .array(
      z.strictObject({ label: plainText(TEXT_LIMITS.label), fact: factPath }),
    )
    .min(1)
    .max(8),
  rows: z
    .array(
      z.strictObject({
        stop: stopSequence,
        label: plainText(TEXT_LIMITS.label).optional(),
        gaps: z.array(factPath).max(8).optional(),
      }),
    )
    .min(2)
    .max(32),
})
/** 運搬型: one value on its way through several steps, and its form at each. */
const carrySchema = z.strictObject({
  ...commonFields,
  kind: z.literal('carry'),
  steps: z
    .array(
      z.strictObject({
        stop: stopSequence,
        fact: factPath,
        label: plainText(TEXT_LIMITS.label),
        note: plainText(TEXT_LIMITS.note).optional(),
        gap: z.boolean().optional(),
      }),
    )
    .min(2)
    .max(12),
})

export type TraceTableRecord = z.infer<typeof traceTableSchema>
export type CarryRecord = z.infer<typeof carrySchema>
/** A record this Codebook draws in a saved replay. */
export type ExplainerRecord = TraceTableRecord | CarryRecord

/** Every kind this version draws in a saved replay, by its name on the Explainer Pattern page. */
const RECORD_SCHEMAS = new Map<string, z.ZodType<ExplainerRecord>>([
  ['trace-table', traceTableSchema],
  ['carry', carrySchema],
])

/**
 * The `explainers` argument of `codebook_explain_node_history`: a list of records and no more, so the tool list of a chat carries no format. The formats stand in the skill's `references/explainer-recorded.md`; {@link checkedExplainers} reads each record.
 * The four fields every record has are named, because some models send an object without declared fields empty.
 */
export const explainersInputSchema = z
  .array(
    z.looseObject({
      id: z.string().optional(),
      kind: z.string().optional(),
      title: z.string().optional(),
      point: z.string().optional(),
    }),
  )
  .max(REPLAY_FIGURE_LIMITS.records)
  .optional()
  .describe(
    "Optional figures of the saved explanation (Explainer Patterns), drawn from this history's recorded values: a list of records. Read references/explainer-recorded.md in Codebook's skill folder for the kinds and their fields. Leave it out to keep the figures the replay has; [] takes them away.",
  )

/** The words of a type a field must have, for {@link sentenceOfIssue}. */
const TYPE_WORDS: Readonly<Record<string, string>> = {
  string: 'a text',
  boolean: 'true or false',
  array: 'a list',
  object: 'an object',
}
/** Counts what a bounded field holds, in the unit its limit is given in. @example sizeOf([1, 2]) // => '2 items' */
const sizeOf = (value: unknown): string =>
  Array.isArray(value)
    ? `${value.length} items`
    : `${String(value).length} characters`
/** Shows the start of a text an author wrote, for a refusal. @example excerptOf('a'.repeat(300)).length // => 80 */
export const excerptOf = (text: string): string => startOfText(text, 80)
/** Lists the fields an object may have, for the refusal of another one. @example fieldNamesOf(schema) // => 'stop, label, gaps' */
const fieldNamesOf = (schema: unknown): string =>
  schema instanceof z.ZodObject ? Object.keys(schema.shape).join(', ') : ''

/**
 * Says what is wrong with one field in words an author corrects it by. Used as the error map of each record's parse; a sentence a schema gives itself wins over it.
 * @param issue - What the schema found.
 * @returns The sentence, without the field's place.
 * @example sentenceOfIssue({ code: 'invalid_type', expected: 'string', input: undefined }) // => 'is missing.'
 */
function sentenceOfIssue(issue: z.core.$ZodRawIssue): string {
  switch (issue.code) {
    case 'invalid_type':
      return issue.input === undefined
        ? 'is missing.'
        : `must be ${TYPE_WORDS[issue.expected] ?? issue.expected}.`
    case 'too_big':
      return `has ${sizeOf(issue.input)}; at most ${issue.maximum} fit.`
    case 'too_small':
      return `has ${sizeOf(issue.input)}; at least ${issue.minimum} are needed.`
    case 'unrecognized_keys':
      return `has no field ${issue.keys.map((key) => `“${excerptOf(key)}”`).join(', ')}; its fields are ${fieldNamesOf(issue.inst)}.`
    default:
      return 'is not valid.'
  }
}
/** Writes the place of a field as an author reads it. @example placeOf(['rows', 2, 'gaps', 0]) // => 'rows[2].gaps[0]' */
const placeOf = (path: readonly PropertyKey[]): string =>
  path
    .map((part) =>
      typeof part === 'number' ? `[${part}]` : `.${String(part)}`,
    )
    .join('')
    .replace(/^\./, '')

/** What reading one record gave: the record, what is wrong with it, or that only a newer Codebook knows it. */
type ReadExplainerRecord =
  | { status: 'known'; record: ExplainerRecord }
  | { status: 'newer' }
  | { status: 'wrong'; problems: string[] }

/**
 * Reads one record as the text, numbers and lists its kind names, so nothing else of it ever reaches a page.
 * Called for each record of a save ({@link checkedExplainers}) and for each saved one ({@link figureOfSavedRecord}).
 * @param record - The record as a chat wrote it or a file holds it.
 * @param version - The version the records carry: a kind or a field this Codebook does not have is a mistake at its own version, and at a higher one a record of a newer Codebook.
 * @returns
 * - `known` with the record
 * - `newer` for one of a newer Codebook
 * - `wrong` with each place to correct
 * @example readExplainerRecord({ id: 'a', kind: 'quiz' }, 1) // => { status: 'wrong', problems: ['kind: “quiz” is no figure of a saved replay; it draws trace-table, carry.'] }
 */
export function readExplainerRecord(
  record: Readonly<Record<string, unknown>>,
  version: number,
): ReadExplainerRecord {
  const isNewer = version > EXPLAINER_RECORDS_VERSION
  const { kind } = record
  const schema = typeof kind === 'string' ? RECORD_SCHEMAS.get(kind) : undefined
  if (!schema) {
    if (isNewer) return { status: 'newer' }
    const named = typeof kind === 'string' ? `“${excerptOf(kind)}”` : 'this'
    return {
      status: 'wrong',
      problems: [
        `kind: ${named} is no figure of a saved replay; it draws ${[...RECORD_SCHEMAS.keys()].join(', ')}.`,
      ],
    }
  }
  const parsed = schema.safeParse(record, { error: sentenceOfIssue })
  if (parsed.success) return { status: 'known', record: parsed.data }
  const { issues } = parsed.error
  if (isNewer && issues.some(({ code }) => code === 'unrecognized_keys'))
    return { status: 'newer' }
  return {
    status: 'wrong',
    problems: issues.map(({ path, message }) =>
      path.length === 0 ? message : `${placeOf(path)}: ${message}`,
    ),
  }
}

/** The words of a figure whose record only a newer Codebook draws, from what of it is plain text. Called by {@link figureOfSavedRecord}. @example wordsOfNewerRecord({ id: 'x', kind: 'flame-graph' }) // => { id: 'x', title: 'Figure', notice: 'Flame Graph: this figure needs a newer Codebook.' } */
export function wordsOfNewerRecord(record: Readonly<Record<string, unknown>>): {
  id: string
  title: string
  point?: string
  notice: string
} {
  const title = commonFields.title.safeParse(record.title)
  const point = commonFields.point.safeParse(record.point)
  const kind = z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,47}$/)
    .safeParse(record.kind)
  const kindName = kind.success
    ? kind.data
        .split('-')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ')
    : 'A new kind'
  return {
    id: typeof record.id === 'string' ? record.id : '',
    title: title.success ? title.data : 'Figure',
    ...(point.success ? { point: point.data } : {}),
    notice: `${kindName}: this figure needs a newer Codebook.`,
  }
}
