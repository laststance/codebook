import { isSecretName } from './isSecretName'
import { splitNameIntoWords } from './splitNameIntoWords'

/** Words of a path that name a thing with an id of its own (a workout, a chat), although a property of that name holds a credential. */
const THING_WORDS: ReadonlySet<string> = new Set(['session', 'sessions'])

/** Words that stand before a credential in a path, although a property called so alone may be any key. */
const KEY_WORDS: ReadonlySet<string> = new Set(['key', 'keys'])

/**
 * Says whether a segment of a path announces a credential in the segment behind it, as in `/reset/token/<token>`.
 *
 * Why it exists: a path word is no name of a value. `/sessions/<id>` leads to one session among many, and its id is as plain as an item's; what the value itself is gets judged when it was answered ({@link isSecretLikeValue}). Called for each `{{name}}` in a path ({@link describeCarriedValueIssues}).
 * @param segment - The segment right before the value, decoded.
 * @returns `true` for a word of a credential: `token`, `password`, `api-keys`, `session-id`, `key`.
 * @example isCredentialSegment('sessions') // => false
 * @example isCredentialSegment('access-token') // => true
 */
export function isCredentialSegment(segment: string): boolean {
  const words = splitNameIntoWords(segment)
  const last = words.at(-1) ?? ''
  if (THING_WORDS.has(last)) return false
  return isSecretName(segment) || (words.length === 1 && KEY_WORDS.has(last))
}
