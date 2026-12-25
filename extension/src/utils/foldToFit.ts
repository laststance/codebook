import { CHAT_ANSWER_LIMIT_BYTES } from '../constants'

/** Measures a value as an answer writes it. @example answerBytesOf({ a: 1 }) // => 7 */
export function answerBytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '')
}

/**
 * Writes an object without the members that gave way, which one entry names with their address.
 * @param members - The object's members in their order.
 * @param folded - The names of those that gave way.
 * @param uri - The object's address.
 * @returns The members left, and `more` with the address pattern and the names.
 * @example foldedObjectOf([['a', 1], ['b', 2]], new Set(['b']), 'codebook://help/x') // => { a: 1, more: { readAt: 'codebook://help/x/<member>', members: ['b'] } }
 */
function foldedObjectOf(
  members: readonly (readonly [string, unknown])[],
  folded: ReadonlySet<string>,
  uri: string,
): object {
  return {
    ...Object.fromEntries(members.filter(([name]) => !folded.has(name))),
    more: {
      readAt: `${uri}/<member>`,
      members: members.flatMap(([name]) => (folded.has(name) ? name : [])),
    },
  }
}

/** Writes a list in which each entry that gave way reads as its own address, so the others keep their places. @example foldedListOf([['0', 'a'], ['1', 'b']], new Set(['1']), 'codebook://help/x') // => ['a', { readAt: 'codebook://help/x/1' }] */
function foldedListOf(
  members: readonly (readonly [string, unknown])[],
  folded: ReadonlySet<string>,
  uri: string,
): unknown[] {
  return members.map(([index, entry]) =>
    folded.has(index) ? { readAt: `${uri}/${index}` } : entry,
  )
}

/**
 * Makes an answer short enough for an editor's chat to show whole: the longest members give way to the address they are read at, one after another, until the rest fits.
 *
 * Why it exists: a chat gets a longer answer as a file and searches it with shell commands while the learner waits. Nothing is dropped, and no list of what to shorten has to be kept beside the texts, so a text that grows later folds by itself. Called by {@link readHelpPage}, {@link readStatusResource} and {@link leanStatusOf}.
 * @param value - The answer.
 * @param uri - The address the answer is read at; a member's own address follows it ({@link memberAt} finds it there).
 * @param limitBytes - The most bytes the answer may take.
 * @param kept - The names of members that give way last, whatever their length.
 * @returns
 * - the value itself when it fits, and a single text or number whatever its length
 * - an object without its longest members, which `more` names with their address
 * - a list whose longest entries read as `{ readAt }`
 * @example foldToFit({ entry: 'Short.', configurationSchema: longSchema }, 'codebook://help/rust-test') // => { entry: 'Short.', more: { readAt: 'codebook://help/rust-test/<member>', members: ['configurationSchema'] } }
 */
export function foldToFit(
  value: unknown,
  uri: string,
  limitBytes: number = CHAT_ANSWER_LIMIT_BYTES,
  kept: ReadonlySet<string> = new Set(),
): unknown {
  if (
    value === null ||
    typeof value !== 'object' ||
    answerBytesOf(value) <= limitBytes
  )
    return value
  const members = Object.entries(value)
  const longestFirst = members
    .map(([name, member]) => ({
      name,
      bytes: answerBytesOf(member),
      isKept: kept.has(name),
    }))
    .sort(
      (one, other) =>
        Number(one.isKept) - Number(other.isKept) || other.bytes - one.bytes,
    )
  const write = Array.isArray(value) ? foldedListOf : foldedObjectOf
  const folded = new Set<string>()
  for (const { name } of longestFirst) {
    folded.add(name)
    const answer = write(members, folded, uri)
    if (answerBytesOf(answer) <= limitBytes) return answer
  }
  // Only a list of very many entries comes here: its places alone take more than an answer.
  return { more: { readAt: `${uri}/<index>`, entries: members.length } }
}
