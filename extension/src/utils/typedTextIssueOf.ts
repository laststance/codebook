import { TYPING_CHARACTER_LIMIT, TYPING_DURATION_LIMIT_MS } from '../constants'
import type { RepositoryOperation } from '../repositoryConfigSchemas'

import { typedCharactersOf } from './typedKeys'

/**
 * Says what is wrong with a `text` operation's `typing`, called by the configuration's cross-field rules before a run starts.
 * Why it exists: an operation has 20 s until its stop or its acknowledgement, a secret typed key by key would stand half typed in the page's values where no mask knows it, and a line break or a tab in a field is another key with another effect.
 * @param operation - A `text` operation that declares `typing`.
 * @returns One sentence that says what to change; `undefined` for a declaration that can be typed.
 * @example typedTextIssueOf({ kind: 'text', title: 'Term', selector: '#q', text: 'cats', typing: { everyMs: 120 } }) // => undefined
 */
export function typedTextIssueOf(
  operation: Extract<RepositoryOperation, { kind: 'text' }>,
): string | undefined {
  const { text, typing } = operation
  if (!typing) return undefined
  if (text === undefined)
    return 'typing goes with text only: a secret is never typed key by key. Leave typing out.'
  if (/\p{Cc}/u.test(text))
    return 'typing takes no line break, tab or other control character: declare a press operation with Enter or Tab for that key.'
  const count = typedCharactersOf(text).length
  if (count === 0 || count > TYPING_CHARACTER_LIMIT)
    return `typing takes 1 to ${TYPING_CHARACTER_LIMIT} characters, and this text has ${count}. Type the part the question is about.`
  const lastsMs = count * typing.everyMs
  return lastsMs > TYPING_DURATION_LIMIT_MS
    ? `typing may last ${TYPING_DURATION_LIMIT_MS / 1000} s in all, and ${count} characters every ${typing.everyMs} ms last ${lastsMs / 1000} s. Shorten the text or the pace.`
    : undefined
}
