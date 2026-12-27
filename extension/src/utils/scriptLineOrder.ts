import type { OneBasedLine } from '../domainTypes'

import {
  blocksSentence,
  insideSentence,
  leavesSentence,
  partSentence,
  throughSentence,
  usesSentence,
  type LineOrder,
  type LineOrders,
  type PieceLines,
} from './lineOrder'
import {
  scriptStatementsOf,
  type ScriptFunction,
  type ScriptStatement,
  type ScriptStatements,
  type TouchedPlace,
} from './scriptStatements'

const FREE: LineOrder = { kind: 'free' }
const OPEN: LineOrder = { kind: 'open' }

/** Whether one of two paths leads to the other or through it; a calculated property can be any. Called by {@link isSamePlace}. @example isOnOnePath(['rows'], ['rows', 'length']) // => true */
const isOnOnePath = (
  one: readonly string[],
  other: readonly string[],
): boolean =>
  one.every(
    (word, at) =>
      at >= other.length ||
      word === other[at] ||
      [word, other[at]].includes('[]'),
  )
/** Whether two places begin with one name of one scope. Called by {@link isSamePlace} and {@link canReach}. @example hasSameRoot(house, houseIsArmed) // => true */
const hasSameRoot = (one: TouchedPlace, other: TouchedPlace): boolean =>
  one.name !== '' && one.name === other.name && one.binding === other.binding
/** Whether two places can be one: the same property of a thing, or the whole of what the other names. Called by {@link metIn}. @example isSamePlace(house, houseIsArmed) // => true */
const isSamePlace = (one: TouchedPlace, other: TouchedPlace): boolean =>
  hasSameRoot(one, other) && isOnOnePath(one.path, other.path)
/** The words for a place two statements touch: as far as both name it. Called by {@link metIn}. @example wordsOf(house, houseIsArmed) // => 'house' */
function wordsOf(one: TouchedPlace, other: TouchedPlace): string {
  const end = one.path.findIndex(
    (word, at) => word === '[]' || word !== other.path[at],
  )
  return [one.name, ...(end === -1 ? one.path : one.path.slice(0, end))].join(
    '.',
  )
}
/** The first place that one list writes and another one touches. Called by {@link directOrder}. @returns Its words, or `undefined`. @example metIn([rowsWritten], [rowsRead]) // => 'rows' */
function metIn(
  writing: readonly TouchedPlace[],
  touching: readonly TouchedPlace[],
): string | undefined {
  for (const written of writing) {
    const met =
      written.isWritten && touching.find((place) => isSamePlace(written, place))
    if (met) return wordsOf(written, met)
  }
  return undefined
}
/** What a statement touches when it runs: a function it writes down counts only where it calls something, which may run it. Called by {@link directOrder}. @example touchedBy(statement).length // => 3 */
const touchedBy = ({
  touched,
  touchedLater,
  isAsking,
}: ScriptStatement): readonly TouchedPlace[] =>
  isAsking ? [...touched, ...touchedLater] : touched
/** Whether a property that is written can be one that is touched through another name. Called by {@link canReach}. @example canBeAlias(write, read) // => true for `this.x = 1` and `house.x` */
function canBeAlias(written: TouchedPlace, touched: TouchedPlace): boolean {
  const last = written.path.at(-1)
  return touched.path.some(
    (word) => word === last || [word, last].includes('[]'),
  )
}
/** Whether writing one property can change what is touched of another one, by a way the names do not show: writing or reading a property can run code, as `url.host = …` changes `url.href` and a new width changes what a page measures. Called by {@link isOpenBetween}. @example canReach(host, href) // => true; false for two fields of a class that only hold values */
const canReach = (written: TouchedPlace, touched: TouchedPlace): boolean =>
  written.isWritten &&
  written.path.length > 0 &&
  touched.path.length > 0 &&
  (!written.isPlainField ||
    canBeAlias(written, touched) ||
    (hasSameRoot(written, touched) && !touched.isPlainField))
/** Whether a property one statement writes can change what the other one does. Called by {@link isOpenBetween}. @example writesInto(write, copy) // => true for `user.x = 1` and `{ ...house }` */
const writesInto = (one: ScriptStatement, other: ScriptStatement): boolean =>
  one.touched.some(
    (written) =>
      (other.isCopying && written.isWritten && written.path.length > 0) ||
      other.touched.some((touched) => canReach(written, touched)),
  )
/** Whether code one statement runs can meet what the other does. Called by {@link isOpenBetween}. @example canMeet(call, read) // => true for `sort(rows)` and `rows[0]` */
const canMeet = (one: ScriptStatement, other: ScriptStatement): boolean =>
  one.isAsking && (other.isAsking || other.isLooking || other.isChanging)
/** Whether the source leaves open what happens when two statements change places. Called by {@link directOrder}. */
const isOpenBetween = (one: ScriptStatement, other: ScriptStatement): boolean =>
  canMeet(one, other) ||
  canMeet(other, one) ||
  writesInto(one, other) ||
  writesInto(other, one) ||
  metIn(one.touched, other.touchedLater) !== undefined ||
  metIn(other.touched, one.touchedLater) !== undefined
/** Whether a statement does something that another one's leaving would leave out. Called by {@link directOrder}. @example hasEffect(call) // => true */
const hasEffect = ({
  isAsking,
  isChanging,
  isLeaving,
}: ScriptStatement): boolean => isAsking || isChanging || isLeaving

/** Compares two statements that follow each other, without what stands between them. Called by {@link orderInList}. @example directOrder(guard, write) // => { kind: 'bound', because: 'line 2 can end the function …' } */
function directOrder(
  earlier: ScriptStatement,
  later: ScriptStatement,
): LineOrder {
  const [first, second] = [touchedBy(earlier), touchedBy(later)]
  const used = metIn(first, second)
  if (used !== undefined)
    return {
      kind: 'bound',
      because: usesSentence(later.firstLine, used, earlier.firstLine),
    }
  const given = metIn(second, first)
  if (given !== undefined)
    return {
      kind: 'bound',
      because: usesSentence(earlier.firstLine, given, later.firstLine),
    }
  const leaving = [earlier, later].find(({ isLeaving }) => isLeaving)
  if (leaving && hasEffect(earlier) && hasEffect(later))
    return { kind: 'bound', because: leavesSentence(leaving.firstLine) }
  return isOpenBetween(earlier, later) ? OPEN : FREE
}

/** The statements of one list that lines hold whole or begin; `undefined` where they begin none, or begin in the middle of a line. Called by {@link scriptLineOrder}. */
function statementsIn(
  { statements }: ScriptStatements,
  { line, endLine = line }: PieceLines,
): readonly ScriptStatement[] | undefined {
  const begun = statements.filter(
    ({ firstLine }) => firstLine >= line && firstLine <= endLine,
  )
  const [first] = begun
  // The list holds an outer statement before those inside it.
  return first?.isFirstOnLine
    ? begun.filter(({ list }) => list === first.list)
    : undefined
}

/** Finds what a statement hangs on, step by step through what stands between: a set of statements grows by each later one that is bound to one of them, or that is open to one. Called by {@link orderInList}. */
function reachedFrom(
  held: readonly ScriptStatement[],
  rest: readonly ScriptStatement[],
  isNear: (order: LineOrder) => boolean,
): Map<ScriptStatement, { by: ScriptStatement; order: LineOrder }> {
  const reached = new Map<
    ScriptStatement,
    { by: ScriptStatement; order: LineOrder }
  >()
  for (const statement of rest)
    for (const by of [...held, ...reached.keys()]) {
      const order = directOrder(by, statement)
      if (!isNear(order)) continue
      reached.set(statement, { by, order })
      break
    }
  return reached
}

/** Compares pieces of one list of statements, with all that stands between them. Called by {@link scriptLineOrder}. */
function orderInList(
  earlier: readonly ScriptStatement[],
  later: readonly ScriptStatement[],
): LineOrder {
  // A line that can end its function has its place, whatever stands beside it.
  const leaving = [...earlier, ...later].find(({ isLeaving }) => isLeaving)
  if (leaving)
    return { kind: 'bound', because: leavesSentence(leaving.firstLine) }
  const { list } = earlier[0]!
  const rest = list.slice(
    list.indexOf(earlier.at(-1)!) + 1,
    list.indexOf(later.at(-1)!) + 1,
  )
  const bound = reachedFrom(earlier, rest, ({ kind }) => kind === 'bound')
  const last = later.find((statement) => bound.has(statement))
  if (last) return throughWhat(last, earlier, bound)
  const open = reachedFrom(earlier, rest, ({ kind }) => kind !== 'free')
  return later.some((statement) => open.has(statement)) ? OPEN : FREE
}
/** Says why a statement hangs on an earlier one, naming the line between them where there is one. Called by {@link orderInList}. */
function throughWhat(
  last: ScriptStatement,
  earlier: readonly ScriptStatement[],
  bound: ReadonlyMap<
    ScriptStatement,
    { by: ScriptStatement; order: LineOrder }
  >,
): LineOrder {
  const { by, order } = bound.get(last)!
  if (earlier.includes(by)) return order
  return {
    kind: 'bound',
    because: throughSentence(
      last.firstLine,
      by.firstLine,
      earlier[0]!.firstLine,
    ),
  }
}

/** The innermost statement around a line that begins none. Called by {@link orderAcross}. @example statementAround(read, 5)?.firstLine // => 4 for the second line of a statement */
const statementAround = (
  { statements }: ScriptStatements,
  line: OneBasedLine,
): ScriptStatement | undefined =>
  statements.findLast(
    ({ firstLine, lastLine }) => firstLine <= line && line <= lastLine,
  )
/** Compares pieces of which one or both begin no statement: a part of one has its place in it. Called by {@link orderAcross}. */
function orderOfParts(
  read: ScriptStatements,
  pieces: readonly { line: OneBasedLine; isWhole: boolean }[],
): LineOrder {
  const parts = pieces.flatMap(({ line, isWhole }) => {
    const around = isWhole ? undefined : statementAround(read, line)
    return around ? [{ line, around }] : []
  })
  const [first, second] = parts
  if (!first) return OPEN
  return second && second.around === first.around
    ? OPEN
    : {
        kind: 'bound',
        because: partSentence(first.line, first.around.firstLine),
      }
}
/** Compares pieces that stand in two lists of statements, or of which one begins no statement. Called by {@link scriptLineOrder}. */
function orderAcross(
  read: ScriptStatements,
  [earlier, later]: readonly [PieceLines, PieceLines],
  [first, second]: readonly (ScriptStatement | undefined)[],
): LineOrder {
  if (first && later.line <= first.lastLine)
    return { kind: 'bound', because: insideSentence(later.line, earlier.line) }
  return first && second
    ? { kind: 'bound', because: blocksSentence(earlier.line, later.line) }
    : orderOfParts(read, [
        { line: earlier.line, isWhole: first !== undefined },
        { line: later.line, isWhole: second !== undefined },
      ])
}

/** The functions around a line, the outermost first; the first line of one is its head and stands outside. Called by {@link functionsApartIn}. */
const functionsAround = (
  { functions }: ScriptStatements,
  { line }: PieceLines,
): readonly ScriptFunction[] =>
  functions
    .filter(({ firstLine, lastLine }) => line > firstLine && line <= lastLine)
    .toSorted((one, other) => one.start - other.start || other.end - one.end)
/** Whether one function runs behind another one in a chain of calls, as in `load().then(…).then(…)`. Called by {@link functionsApartIn}. */
const isChained = (
  { calls }: ScriptStatements,
  one: ScriptFunction,
  other: ScriptFunction,
): boolean =>
  calls.some(
    ({ start, calleeEnd, given }) =>
      given.includes(other.start) && start <= one.start && one.end <= calleeEnd,
  )
/** Finds two functions that nothing puts into an order. Called by {@link scriptLineOrder}. */
function functionsApartIn(
  read: ScriptStatements,
  one: PieceLines,
  other: PieceLines,
): { one: number; other: number } | undefined {
  const [around, aroundOther] = [
    functionsAround(read, one),
    functionsAround(read, other),
  ]
  const at = around.findIndex((each, depth) => each !== aroundOther[depth])
  const [first, second] = [around[at], aroundOther[at]]
  if (!first || !second) return undefined
  const [before, behind] =
    first.start < second.start ? [first, second] : [second, first]
  return isChained(read, before, behind)
    ? undefined
    : { one: first.firstLine, other: second.firstLine }
}

/**
 * Tells what a script of JavaScript or TypeScript shows about the order of its lines.
 *
 * Two pieces may change places only when neither reads or writes what the other one writes, also through the statements between them, when neither leaves its function, and when neither runs code that is not seen here while the other does something such code could meet.
 * Called by {@link lineOrderOf}.
 *
 * @param lines - The file's lines.
 * @param path - Its path.
 * @returns The answers, or `undefined` for a file of another language and for one that cannot be read.
 * @example
 * const orders = scriptLineOrder(['const a = 1', 'const b = 2', 'say(a, b)'], 'src/a.ts')
 * orders?.between({ line: 1 }, { line: 2 }) // => { kind: 'free' }
 * orders?.between({ line: 1 }, { line: 3 }) // => { kind: 'bound', because: 'line 3 uses “a”, which line 1 sets' }
 */
export function scriptLineOrder(
  lines: readonly string[],
  path: string,
):
  | (Omit<LineOrders, 'idleIn'> & {
      isImport: (piece: PieceLines) => boolean
    })
  | undefined {
  const read = scriptStatementsOf(lines, path)
  if (!read) return undefined
  return {
    between: (earlier, later) => {
      const [first, second] = [
        statementsIn(read, earlier),
        statementsIn(read, later),
      ]
      return first && second && first[0]!.list === second[0]!.list
        ? orderInList(first, second)
        : orderAcross(read, [earlier, later], [first?.at(-1), second?.at(-1)])
    },
    functionsApart: (one, other) => functionsApartIn(read, one, other),
    isImport: (piece) => statementsIn(read, piece)?.[0]?.isImport === true,
  }
}
