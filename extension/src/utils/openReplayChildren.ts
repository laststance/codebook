import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  SWIFT_REPLAY_CHILD_LEVELS,
  SWIFT_REPLAY_MAX_ELEMENTS,
  SWIFT_REPLAY_MAX_READS,
  SWIFT_REPLAY_READS_BUDGET_MS,
} from '../constants'

import type { RustStopReads } from './buildRustStopSnapshot'
import { findRustSecretSiblingIndexes } from './findRustSecretSiblingIndexes'

/** Reads one value's children; `count` asks for the first elements of a longer collection. */
type ChildReader = (
  reference: number,
  count?: number,
) => Promise<DebugProtocol.Variable[]>

/** A value whose children are still to be read, and how deep they lie below a local. */
type ClosedValue = { variable: DebugProtocol.Variable; level: number }

/** The values of a list the walk may open: expandable, and not named a secret by a sibling. */
function closedValuesOf(
  variables: readonly DebugProtocol.Variable[],
  level: number,
): ClosedValue[] {
  const secretIndexes = findRustSecretSiblingIndexes(variables)
  return variables.flatMap((variable, index) =>
    variable.variablesReference > 0 && !secretIndexes.has(index)
      ? [{ variable, level }]
      : [],
  )
}

/** The name `lldb-dap` gives an element of a collection. */
const ELEMENT_NAME = /^\[\d+\]$/

/** Counts the elements of a list that is a collection's; 0 for the fields of a struct, class or enum. */
function elementCountOf(children: readonly DebugProtocol.Variable[]): number {
  return children.filter(({ name }) => ELEMENT_NAME.test(name)).length
}

/** Reads a value's children, or the first elements of a long collection; `undefined` when the read fails. */
function readFirst(
  { variablesReference, indexedVariables = 0 }: DebugProtocol.Variable,
  read: ChildReader,
): Promise<DebugProtocol.Variable[] | undefined> {
  return read(
    variablesReference,
    indexedVariables > SWIFT_REPLAY_MAX_ELEMENTS
      ? SWIFT_REPLAY_MAX_ELEMENTS
      : undefined,
  ).catch(() => undefined)
}

/**
 * Opens the locals of a recorded stop for its replay: the fields of structs, classes and enums and the first elements of collections, nearest to the locals first, within a small number of reads and a short time.
 *
 * Why it exists: LLDB's text of a Swift struct, class or collection is its type or its count, so a replay without the fields shows no value. A replay cannot ask the debugger later.
 * Called by {@link VscodeRustLldbDebugger} for a `swift-test` stop while a history records the run, after the stop's declared values were read; one read is asked at a time, so a `continue` waits behind one read at most.
 *
 * @param reads - The locals as listed and what the declared values opened.
 * @param read - Reads children under the pause's own bound and signal.
 * @param now - A monotonic clock in milliseconds.
 * @returns Every opened list by reference, and the full count of each collection that was read in part. It never rejects: a read that fails ends the walk with what it has.
 * @example await openReplayChildren({ locals: { listed: [rows] }, opened: new Map() }, read) // => { opened: Map { 7 => [...16 rows] }, shortened: Map { 7 => 601 } }
 */
export async function openReplayChildren(
  reads: Pick<RustStopReads, 'locals' | 'opened'>,
  read: ChildReader,
  now: () => number = () => performance.now(),
): Promise<Required<Pick<RustStopReads, 'opened' | 'shortened'>>> {
  const opened = new Map(reads.opened)
  const shortened = new Map<number, number>()
  // A declared value such as `rows.[0]` had its whole collection read; the limit holds for it too, also when the walk ends before it.
  for (const [reference, children] of reads.opened) {
    const count = elementCountOf(children)
    if (count <= SWIFT_REPLAY_MAX_ELEMENTS) continue
    opened.set(reference, children.slice(0, SWIFT_REPLAY_MAX_ELEMENTS))
    shortened.set(reference, count)
  }
  const endAtMs = now() + SWIFT_REPLAY_READS_BUDGET_MS
  let readsLeft = SWIFT_REPLAY_MAX_READS
  /** Gives a value's children, read now unless a declared value opened it; `undefined` ends the walk (no budget, the pause ended, the debugger refused). */
  const childrenOf = async (
    variable: DebugProtocol.Variable,
  ): Promise<readonly DebugProtocol.Variable[] | undefined> => {
    const { variablesReference: reference, indexedVariables = 0 } = variable
    const known = opened.get(reference)
    if (known) return known
    if (readsLeft === 0 || now() >= endAtMs) return undefined
    readsLeft -= 1
    const children = await readFirst(variable, read)
    if (children) opened.set(reference, children)
    if (children && indexedVariables > SWIFT_REPLAY_MAX_ELEMENTS)
      shortened.set(reference, indexedVariables)
    return children
  }
  const closed =
    'listed' in reads.locals ? closedValuesOf(reads.locals.listed, 1) : []
  // The list grows while it is read, so values nearer to the locals are opened first.
  for (const { variable, level } of closed) {
    const children = await childrenOf(variable)
    if (!children) break
    if (level < SWIFT_REPLAY_CHILD_LEVELS)
      closed.push(...closedValuesOf(children, level + 1))
  }
  return { opened, shortened }
}
