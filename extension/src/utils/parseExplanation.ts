import type { z } from 'zod'

import { StudyError } from '../errors'

/** How many places of an explanation one refusal names; the rest are counted. */
const NAMED_ISSUE_LIMIT = 6

/** Writes one issue of a parse: the field's place in the explanation, and what is wrong there; a sentence that a schema wrote itself names its place already. @example wordsOf({ path: ['steps', 0, 'reference', 'context'], code: 'invalid_type', message: 'Invalid input: expected string, received undefined' }) // => 'steps[0].reference.context is missing' */
function wordsOf({ code, message, path }: z.core.$ZodIssue): string {
  if (code === 'custom') return message.replace(/\.$/, '')
  const place = path
    .map((part) =>
      typeof part === 'number' ? `[${part}]` : `.${String(part)}`,
    )
    .join('')
    .replace(/^\./, '')
  const isMissing =
    code === 'invalid_type' && message.endsWith('received undefined')
  return isMissing ? `${place} is missing` : `${place}: ${message}`
}

/**
 * Words the refusal of an explanation whose fields do not fit the history it is saved for.
 *
 * Why it exists: every kind of history asks for its own fields (an extension's stop needs the context it was recorded in), the save accepts them all, and the failed parse answered as a failed run, with the advice to stop it. Called by {@link parseExplanation}, and for a history that one `end` closes.
 * @param error - The failed parse.
 * @returns The refusal: `INVALID_REFERENCE`, each place by its path, nothing saved.
 * @example explanationRefusalOf(error).message // => 'The explanation was not saved: steps[0].reference.context is missing.'
 */
export function explanationRefusalOf(error: z.ZodError): StudyError {
  const named = error.issues.slice(0, NAMED_ISSUE_LIMIT).map(wordsOf)
  const others = error.issues.length - named.length
  const message = `The explanation was not saved: ${named.join('; ')}${others > 0 ? `; and ${others} more` : ''}.`
  return new StudyError(
    'INVALID_REFERENCE',
    message,
    message,
    'Nothing was saved and the recording is unharmed. Correct the named fields of content (a reference copies the entry that citableEvents of the history lists: sequence, with sourceHash and context for a stop) and save again with the same expectedRevision. Side effects: none.',
  )
}

/**
 * Parses an explanation with the schema of the history it is saved for.
 * Called by {@link StudyService.explainNodeHistory} for the histories of a test, a server and an extension.
 * @param schema - That history's schema.
 * @param content - The explanation as the chat wrote it.
 * @returns The parsed explanation.
 * @throws As {@link explanationRefusalOf} words it.
 * @example parseExplanation(chromeExtensionLearningMaterialContentSchema, content).steps.length // => 4
 */
export function parseExplanation<Schema extends z.ZodType>(
  schema: Schema,
  content: unknown,
): z.output<Schema> {
  const parsed = schema.safeParse(content)
  if (parsed.success) return parsed.data
  throw explanationRefusalOf(parsed.error)
}
