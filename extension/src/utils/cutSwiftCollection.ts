import type { DebugProtocol } from '@vscode/debugprotocol'

import { SWIFT_REPLAY_MAX_ELEMENTS } from '../constants'

import { findRustSecretSiblingIndexes } from './findRustSecretSiblingIndexes'

/** The first elements of a long collection, with what the whole collection said about them before it was cut. */
export type CutCollection = {
  /** The kept elements; none when the collection could not be judged as a whole. */
  readonly rows: readonly DebugProtocol.Variable[]
  /** Positions in {@link CutCollection.rows} a sibling names a secret, also one that was cut off. */
  readonly secretIndexes: ReadonlySet<number>
  /** How many elements the collection has. */
  readonly total: number
}

/** The name `lldb-dap` gives an element of a collection. */
const ELEMENT_NAME = /^\[\d+\]$/
/** The type of a dictionary's element: a pair of its key and value. */
const ENTRY_TYPE = /^\(key: (.+), value: (.+)\)$/
/** The start of a value that is a text. */
const QUOTED_TEXT = /^["'`]/
/** A type whose values can have any other type behind them. */
const OPEN_TYPE = /\bAny|\bany\b/

/**
 * Counts the elements of a list that is a collection's.
 * Called by {@link cutSwiftCollection} and {@link openReplayChildren}.
 * @param children - What the debugger lists below a value.
 * @returns The count; 0 for the fields of a struct, class or enum.
 * @example countElements([{ name: '[0]', value: '7', variablesReference: 0 }]) // => 1
 */
export function countElements(
  children: readonly DebugProtocol.Variable[],
): number {
  return children.filter(({ name }) => ELEMENT_NAME.test(name)).length
}

/**
 * Says whether no element of a collection can be a text, judged by its first ones: the collection's type names one closed element type, each element seen has that very type, and none reads as a quoted text. Every other element is then written the same way, so none can name its neighbour a secret.
 * @param type - The collection's type as LLDB writes it: `[Int]`, `[Int : String]`, `Set<main.Rule>`.
 * @param first - Its first elements.
 */
function holdsNoText(
  type: string | undefined,
  first: readonly DebugProtocol.Variable[],
): boolean {
  const elementType = first[0]?.type
  if (!type || !elementType || OPEN_TYPE.test(elementType)) return false
  const [, key, value] = ENTRY_TYPE.exec(elementType) ?? []
  const names = [
    `[${elementType}]`,
    `Set<${elementType}>`,
    `[${key} : ${value}]`,
  ]
  return (
    names.includes(type.replace(/\?$/, '')) &&
    first.every(
      (element) =>
        element.type === elementType && !QUOTED_TEXT.test(element.value),
    )
  )
}

/**
 * Cuts a collection to its first elements for a replay, after deciding which of them a sibling names a secret.
 *
 * Why it exists: an element is masked because of another one (`"password"` beside `"hunter2"`), and that other one may lie behind the cut. So the only way to a cut list goes through here: the masks come from the whole collection, or from its first elements when its type proves that no other element can name a secret; else nothing of it is kept.
 * Called by {@link openReplayChildren}; {@link buildRustStopSnapshot} records what it gives.
 *
 * @param listed - All elements, or the first ones.
 * @param collection - How many elements the collection has, and its type.
 * @returns The kept elements; no rows when the elements that were not listed could name a listed one a secret.
 * @example cutSwiftCollection(sixteenOf601, { total: 601, type: '[Int]' }).rows.length // => 16
 * @example cutSwiftCollection(sixteenOf5000, { total: 5_000, type: '[String]' }).rows // => []
 */
export function cutSwiftCollection(
  listed: readonly DebugProtocol.Variable[],
  { total, type }: { total: number; type?: string | undefined },
): CutCollection {
  const isJudged = countElements(listed) >= total || holdsNoText(type, listed)
  return {
    rows: isJudged ? listed.slice(0, SWIFT_REPLAY_MAX_ELEMENTS) : [],
    secretIndexes: findRustSecretSiblingIndexes(listed),
    total,
  }
}
