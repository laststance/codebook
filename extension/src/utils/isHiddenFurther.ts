import { isDeepStrictEqual } from 'node:util'

import { REDACTION_MASK, REPLAY_DEBUG_TRUNCATION_MARKER } from '../constants'

/** What a cut leaves behind the last word of a text ({@link cutMaskedTextSafely}). */
const CUT_MARKS = [REPLAY_DEBUG_TRUNCATION_MARKER, '…']

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Says whether the end of a hidden text is the end of the earlier one, or a part of it where the text was cut because the mask is longer than what it hides. Called by {@link isTextHiddenFurther}. */
function isKeptEnd(end: string, rest: string): boolean {
  const mark = CUT_MARKS.find((cut) => end.endsWith(cut))
  return (
    rest.endsWith(end) ||
    (mark !== undefined && rest.includes(end.slice(0, -mark.length)))
  )
}

/**
 * Says whether a text is the earlier one with `[masked]` in the place of some of it: what stands between the masks has to stand in the earlier text, in that order.
 * Called by {@link isHiddenFurther}.
 * @example isTextHiddenFurther('the token ObXSegB8 of a page', 'the token [masked] of a page') // => true
 */
function isTextHiddenFurther(prior: string, next: string): boolean {
  const [first = '', ...kept] = next.split(REDACTION_MASK)
  const end = kept.pop()
  if (end === undefined || !prior.startsWith(first)) return false
  let from = first.length
  for (const part of kept) {
    const start = prior.indexOf(part, from)
    if (start === -1) return false
    from = start + part.length
  }
  return isKeptEnd(end, prior.slice(from))
}

/** Says whether a record is a recorded object or array: its one line is written from its members once one of them is hidden, so it is no fact of its own. Called by {@link isHiddenFurther}. */
const isRowOfMembers = ({ children, unavailable }: Record<string, unknown>) =>
  Array.isArray(children) && (children.length > 0 || unavailable !== undefined)

/**
 * Says whether a value of a saved study is the earlier one, or differs from it only by what is hidden in it.
 *
 * Why it exists: a later checkpoint never rewrites what an earlier one saved. A secret of the page's requests can become known after the pause that shows it was saved, and has to go from there; nothing else may change with it.
 * Called by {@link captureStudy} before it hides something in a saved pause, and by {@link assertStudyCheckpoint} for a `laravel-dev` study.
 *
 * @param prior - The value of the kept checkpoint.
 * @param next - The value of the checkpoint being saved.
 * @returns `true` for the same value; for a text with more of it hidden; for a number, a mark of a type or a cited fact that is hidden as a whole; and for a list or an object whose every member is so. The one line that shows a recorded object may differ, because it is written from the members.
 * @example
 * isHiddenFurther({ csrf: 'ObXSegB8' }, { csrf: '[masked]' }) // => true
 * isHiddenFurther({ csrf: '[masked]' }, { csrf: 'ObXSegB8' }) // => false
 */
export function isHiddenFurther(prior: unknown, next: unknown): boolean {
  if (isDeepStrictEqual(prior, next)) return true
  if (typeof prior === 'string' && typeof next === 'string')
    return isTextHiddenFurther(prior, next)
  // A number that is a secret, or the mark of a type that names one, is hidden as a whole.
  if (next === REDACTION_MASK)
    return (
      typeof prior === 'number' ||
      typeof prior === 'boolean' ||
      (isRecord(prior) && 'type' in prior)
    )
  if (Array.isArray(prior) && Array.isArray(next))
    return (
      prior.length === next.length &&
      prior.every((value, index) => isHiddenFurther(value, next[index]))
    )
  if (!isRecord(prior) || !isRecord(next)) return false
  // A cited fact that is hidden names its inspection by its place alone.
  if (next.redacted === true && 'path' in prior) return true
  const names = Object.keys(prior)
  const isRow = isRowOfMembers(prior)
  return (
    names.length === Object.keys(next).length &&
    names.every(
      (name) =>
        name in next &&
        ((isRow && name === 'value') ||
          isHiddenFurther(prior[name], next[name])),
    )
  )
}
