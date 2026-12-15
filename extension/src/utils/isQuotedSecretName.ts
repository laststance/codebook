import { SECRET_NAME_SCAN_LIMIT_CHARS } from '../constants'

import { isSecretHeaderName, unquotePreviewString } from './secretShapes'

/**
 * Tells whether a debugger's text is one quoted string that holds a secret name (`"password"`, `"x-api-key"`), the words a struct's `name` or `key` field holds beside a masked `value`.
 * Why: a Rust tuple or sequence carries meaning by position, so a field that holds a secret name makes the fields beside it secret; one test for a field's own value ({@link findRustSecretSiblingIndexes}) and for an element inside a summary ({@link rustSummaryPairsSecretName}), so the opened fields and the summary text agree.
 * @param text - A field's value, or one quoted element cut from a summary, quotes included.
 * @returns `true` when the text is exactly one closed quoted string of at most {@link SECRET_NAME_SCAN_LIMIT_CHARS} characters whose content is a secret name ({@link isSecretHeaderName}); `false` for anything else, a cut string included.
 * @example
 * isQuotedSecretName('"password"') // => true
 * isQuotedSecretName('"hunter2"') // => false
 * isQuotedSecretName('Some("password")') // => false
 */
export function isQuotedSecretName(text: string): boolean {
  // The two quotes do not count toward the name's length.
  if (text.length > SECRET_NAME_SCAN_LIMIT_CHARS + 2) return false
  const content = unquotePreviewString(text)
  return content !== undefined && isSecretHeaderName(content)
}
