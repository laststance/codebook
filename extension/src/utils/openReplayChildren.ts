import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  SWIFT_REPLAY_CHILD_LEVELS,
  SWIFT_REPLAY_MAX_ELEMENTS,
  SWIFT_REPLAY_MAX_JUDGED_ELEMENTS,
  SWIFT_REPLAY_MAX_READS,
  SWIFT_REPLAY_READS_BUDGET_MS,
} from '../constants'

import type { RustStopReads } from './buildRustStopSnapshot'
import {
  countElements,
  cutSwiftCollection,
  type CutCollection,
} from './cutSwiftCollection'
import { findRustSecretSiblingIndexes } from './findRustSecretSiblingIndexes'

/** Reads one value's children; `count` asks for the first elements of a longer collection. */
type ChildReader = (
  reference: number,
  count?: number,
) => Promise<DebugProtocol.Variable[]>

/** A value whose children are still to be read, and how deep they lie below a local. */
type ClosedValue = { variable: DebugProtocol.Variable; level: number }

/** One opened list as the walk goes on from it: the rows a replay keeps, and which of them a sibling names a secret. */
type OpenedList = Pick<CutCollection, 'rows' | 'secretIndexes'>

/** A list that is kept whole. */
function wholeList(rows: readonly DebugProtocol.Variable[]): OpenedList {
  return { rows, secretIndexes: findRustSecretSiblingIndexes(rows) }
}

/** The values of a list the walk may open: expandable, and not named a secret by a sibling. */
function closedValuesOf(
  { rows, secretIndexes }: OpenedList,
  level: number,
): ClosedValue[] {
  return rows.flatMap((variable, index) =>
    variable.variablesReference > 0 && !secretIndexes.has(index)
      ? [{ variable, level }]
      : [],
  )
}

/**
 * The lists one stop opened for its replay. Each goes in through {@link OpenedLists.keep}, so none is cut before its masks are decided.
 * Created by {@link openReplayChildren} for one stop.
 */
class OpenedLists {
  readonly opened = new Map<number, readonly DebugProtocol.Variable[]>()
  readonly cut = new Map<number, CutCollection>()

  /**
   * Keeps what the debugger listed below a value: a short list whole, a long collection cut.
   * @param reference - The value's reference.
   * @param listed - Its children, or the first of them.
   * @param collection - Its element count, when the debugger gave one, and its type.
   */
  keep(
    reference: number,
    listed: readonly DebugProtocol.Variable[],
    collection: { total?: number | undefined; type?: string | undefined } = {},
  ): void {
    const total = Math.max(collection.total ?? 0, countElements(listed))
    if (total > SWIFT_REPLAY_MAX_ELEMENTS)
      this.cut.set(
        reference,
        cutSwiftCollection(listed, { total, type: collection.type }),
      )
    else this.opened.set(reference, listed)
  }

  /** The list of a value, if it was opened. */
  of(reference: number): OpenedList | undefined {
    const rows = this.opened.get(reference)
    return this.cut.get(reference) ?? (rows && wholeList(rows))
  }
}

/**
 * Opens the locals of a recorded stop for its replay: the fields of structs, classes and enums and the first elements of collections, nearest to the locals first, within a small number of reads and a short time.
 *
 * Why it exists: LLDB's text of a Swift struct, class or collection is its type or its count, so a replay without the fields shows no value. A replay cannot ask the debugger later.
 * Of a long collection only the first elements are read when its type proves that they tell enough ({@link cutSwiftCollection}); one of texts is read whole up to {@link SWIFT_REPLAY_MAX_JUDGED_ELEMENTS}, since a later element can name an earlier one a secret.
 * Called by {@link VscodeRustLldbDebugger} for a `swift-test` stop while a history records the run, after the stop's declared values were read; one read is asked at a time, so a `continue` waits behind one read at most.
 *
 * @param reads - The locals as listed and what the declared values opened, each list whole.
 * @param read - Reads children under the pause's own bound and signal.
 * @param now - A monotonic clock in milliseconds.
 * @returns Every list opened whole by reference, and each long collection as it was cut. It never rejects: a read that fails ends the walk with what it has.
 * @example await openReplayChildren({ locals: { listed: [rows] }, opened: new Map() }, read) // => { opened: Map {}, cut: Map { 7 => { rows: [...16 rows], secretIndexes: Set {}, total: 601 } } }
 */
export async function openReplayChildren(
  reads: Pick<RustStopReads, 'locals' | 'opened'>,
  read: ChildReader,
  now: () => number = () => performance.now(),
): Promise<Required<Pick<RustStopReads, 'opened' | 'cut'>>> {
  const lists = new OpenedLists()
  // A declared value such as `rows.[0]` had its whole collection read; the limit holds for it too, also when the walk ends before it.
  for (const [reference, children] of reads.opened)
    lists.keep(reference, children)
  const endAtMs = now() + SWIFT_REPLAY_READS_BUDGET_MS
  let readsLeft = SWIFT_REPLAY_MAX_READS
  /** Asks once more, if the budget allows it; `undefined` when it does not or the read fails (the pause ended, the debugger refused). */
  const ask = async (
    reference: number,
    count?: number,
  ): Promise<DebugProtocol.Variable[] | undefined> => {
    if (readsLeft === 0 || now() >= endAtMs) return undefined
    readsLeft -= 1
    return read(reference, count).catch(() => undefined)
  }
  /** Gives a value's list, read now unless a declared value opened it; `undefined` ends the walk. */
  const listOf = async ({
    variablesReference: reference,
    indexedVariables: total = 0,
    type,
  }: DebugProtocol.Variable): Promise<OpenedList | undefined> => {
    const known = lists.of(reference)
    if (known) return known
    const isLong = total > SWIFT_REPLAY_MAX_ELEMENTS
    const first = await ask(
      reference,
      isLong ? SWIFT_REPLAY_MAX_ELEMENTS : undefined,
    )
    if (!first) return undefined
    lists.keep(reference, first, { total, type })
    // Its first elements do not tell what the others name: all are read, if they are not too many.
    if (
      lists.cut.get(reference)?.rows.length === 0 &&
      total <= SWIFT_REPLAY_MAX_JUDGED_ELEMENTS
    ) {
      const all = await ask(reference)
      if (all) lists.keep(reference, all, { total, type })
    }
    return lists.of(reference)
  }
  const closed =
    'listed' in reads.locals
      ? closedValuesOf(wholeList(reads.locals.listed), 1)
      : []
  // The list grows while it is read, so values nearer to the locals are opened first.
  for (const { variable, level } of closed) {
    const list = await listOf(variable)
    if (!list) break
    if (level < SWIFT_REPLAY_CHILD_LEVELS)
      closed.push(...closedValuesOf(list, level + 1))
  }
  return { opened: lists.opened, cut: lists.cut }
}
