import type { OneBasedLine } from '../domainTypes'

/** Lines of a source, counted from 1, both ends included. */
export type PieceLines = {
  line: OneBasedLine
  endLine?: OneBasedLine | undefined
}
/**
 * What a source shows about two pieces of it that change places:
 * - `free`: the code does the same either way
 * - `open`: the source does not tell, because both run code that is not seen here
 * - `bound`: it does something else; `because` says why, naming both lines
 */
export type LineOrder =
  { kind: 'free' } | { kind: 'open' } | { kind: 'bound'; because: string }
/** What is known about the order of the lines of one source. */
export type LineOrders = {
  /** Tells whether two pieces may change places; the earlier one of the source is given first. */
  between: (earlier: PieceLines, later: PieceLines) => LineOrder
  /** The first lines of the two functions the pieces stand in, where nothing says which of the two runs first; `undefined` for pieces that have an order. */
  functionsApart: (
    one: PieceLines,
    other: PieceLines,
  ) => { one: number; other: number } | undefined
  /** What a piece holds that has no order at all: only a comment, or an import. */
  idleIn: (piece: PieceLines) => 'a comment' | 'an import' | undefined
}

/** Says that a line needs what another one gives. Called by the readers of an order. @example usesSentence(4, 'windows', 3) // => 'line 4 uses “windows”, which line 3 sets' */
export const usesSentence = (
  using: number,
  name: string,
  setting: number,
): string => `line ${using} uses “${name}”, which line ${setting} sets`
/** Says that what stands behind a line does not always run. Called by the readers of an order. @example leavesSentence(5) // => 'line 5 can end the function or a turn of its loop' */
export const leavesSentence = (line: OneBasedLine): string =>
  `line ${line} can end the function or a turn of its loop`
/** Says that a line stands in what another one begins. Called by the readers of an order. @example insideSentence(5, 4) // => 'line 5 stands inside what line 4 begins' */
export const insideSentence = (inner: number, outer: number): string =>
  `line ${inner} stands inside what line ${outer} begins`
/** Says that two lines stand in two blocks. Called by the readers of an order. @example blocksSentence(3, 6) // => 'lines 3 and 6 stand in two blocks' */
export const blocksSentence = (earlier: number, later: number): string =>
  `lines ${earlier} and ${later} stand in two blocks`
/** Says that a line is no statement by itself. Called by the readers of an order. @example partSentence(6, 4) // => 'line 6 is a part of what line 4 begins' */
export const partSentence = (line: OneBasedLine, first: number): string =>
  `line ${line} is a part of what line ${first} begins`
/** Says that a line needs an earlier one through a line between them. Called by the readers of an order. @example throughSentence(7, 5, 4) // => 'line 7 needs line 5, which needs line 4' */
export const throughSentence = (
  last: number,
  between: number,
  first: number,
): string => `line ${last} needs line ${between}, which needs line ${first}`
