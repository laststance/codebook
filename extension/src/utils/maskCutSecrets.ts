import { PHP_MASKED_VALUE_MIN_CHARS, REDACTION_MASK } from '../constants'

/** What PHP and PHPUnit write in place of the part of a text they leave out. */
export const CUT_MARK = '...'
/** How many of a long text's last characters PHPUnit writes behind {@link CUT_MARK}. */
const EXPORTED_TAIL_CHARS = 7

/** How far a text goes on as a secret begins, counted from where both start. */
function sharedLength(text: string, at: number, secret: string): number {
  let length = PHP_MASKED_VALUE_MIN_CHARS
  while (length < secret.length && text[at + length] === secret[length])
    length += 1
  return length
}

/** Hides each cut beginning of one secret. */
function maskCutSecret(text: string, secret: string): string {
  const head = secret.slice(0, PHP_MASKED_VALUE_MIN_CHARS)
  let masked = text
  for (let at = masked.indexOf(head); at !== -1;) {
    let end = at + sharedLength(masked, at, secret)
    let next = at + 1
    if (masked.startsWith(CUT_MARK, end)) {
      end += CUT_MARK.length
      const tail = secret.slice(-EXPORTED_TAIL_CHARS)
      if (masked.startsWith(tail, end)) end += tail.length
      masked = masked.slice(0, at) + REDACTION_MASK + masked.slice(end)
      next = at + REDACTION_MASK.length
    }
    at = masked.indexOf(head, next)
  }
  return masked
}

/**
 * Hides a secret of which a text shows only the beginning.
 *
 * Why it exists: the stack trace of an uncaught exception holds the first 15 characters of each text argument (`Db->open('hunter2-is-my-p...')`), and PHPUnit's report the first 30 and the last 7 of a long value of a data set. No mask of the whole value finds these.
 * Called by {@link PhpRunSecrets} after the whole values were hidden.
 *
 * @param text - Any text of the run.
 * @param secrets - The values as they are, each of {@link PHP_MASKED_VALUE_MIN_CHARS} characters or more.
 * @returns The text with each such beginning masked, its mark of the cut included.
 * @example maskCutSecrets("open('hunter2-is-my-p...')", ['hunter2-is-my-password']) // => "open('[masked]')"
 */
export function maskCutSecrets(
  text: string,
  secrets: Iterable<string>,
): string {
  // Most texts were cut nowhere.
  if (!text.includes(CUT_MARK)) return text
  let masked = text
  for (const secret of secrets) masked = maskCutSecret(masked, secret)
  return masked
}
