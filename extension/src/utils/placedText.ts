import type { ZeroBasedColumn, ZeroBasedLine } from '../domainTypes'

import { lineAt } from './sourcePlaces'

/** A place in a script as V8 and a source map name it. */
export type GeneratedPlace = { line: ZeroBasedLine; column: ZeroBasedColumn }

/** A piece of a text: where it begins and the offset behind its end. */
export type TextRange = { start: number; end: number }

/** A text with the offsets at which its lines begin. Made by {@link placedTextOf}. */
export type PlacedText = { text: string; lineStarts: readonly number[] }

/** What ends a line of a script that runs: V8 counts these, and so does Turbopack where it says at which line of a chunk a module begins (measured with Next 16.5.3). */
export const SCRIPT_LINE_END = /\r\n|[\n\r\u2028\u2029]/g
/** What ends a line of a source file: the editors and the map of a module count these. */
export const SOURCE_LINE_END = /\r\n|[\n\r]/g

/** Notes where the lines of a script begin, or of a source file with {@link SOURCE_LINE_END}. Called once for a text of which several places are asked. @example placedTextOf('a\r\nb').lineStarts // => [0, 3] */
export function placedTextOf(
  text: string,
  lineEnd = SCRIPT_LINE_END,
): PlacedText {
  const breaks = Array.from(
    text.matchAll(lineEnd),
    ({ 0: written, index }) => index + written.length,
  )
  return { text, lineStarts: [0, ...breaks] }
}

/**
 * Gives the offset of a place in a text.
 * Called for the paused place and for each place that a source map names.
 * @returns The offset, the end of the text included; `undefined` for a place that the text does not have.
 * @example
 * offsetOfPlace(placedTextOf('ab\ncd'), { line: 1, column: 1 }) // => 4
 * offsetOfPlace(placedTextOf('ab\ncd'), { line: 0, column: 9 }) // => undefined
 */
export function offsetOfPlace(
  { text, lineStarts }: PlacedText,
  { line, column }: GeneratedPlace,
): number | undefined {
  const start = lineStarts[line]
  if (start === undefined || column < 0) return undefined
  const offset = start + column
  // The line break belongs to its own line; a column behind it is a place of no line.
  return offset <= text.length && lineAt(lineStarts, offset) === line
    ? offset
    : undefined
}

/** Takes the byte order mark off a source file's text, as compilers do before they write it into a map. @example withoutMark('\uFEFFrun()') // => 'run()' */
export const withoutMark = (text: string): string => text.replace(/^\uFEFF/, '')

/** Whether an offset stands in a range. Called where a mapped place has to be inside one module or statement. @example isWithin({ start: 4, end: 6 }, 6) // => false */
export const isWithin = ({ start, end }: TextRange, offset: number): boolean =>
  start <= offset && offset < end
