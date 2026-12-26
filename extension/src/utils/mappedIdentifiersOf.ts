import { MAPPED_IDENTIFIER_SCAN_CHARS } from '../constants'
import { DEFAULT_SOURCE_MAP_LIMITS } from '../sourceMapLimits'

import {
  walkSourceMapSegments,
  type SourceMapSegment,
} from './walkSourceMapSegments'

/** A name, as it begins a piece of code. */
const FIRST_NAME = /^[A-Za-z_$][\w$]*/
/** The object a bundler or Vite binds a whole imported module to: a map may name it after the one export the source reads from it, but it stands for the module. */
const MODULE_OBJECT =
  /__(?:WEBPACK_(?:IMPORTED|EXTERNAL)_MODULE|vite_ssr_import)_\d+__/

/** An identifier of the text that ran and the name its source map says the source has there. */
export type MappedIdentifier = {
  /** Where it begins in the script. */
  offset: number
  /** The identifier as it ran. */
  identifier: string
  /** The name of the source. */
  sourceName: string
  /** Whether it is that name with a number behind it, as esbuild calls a variable whose own name an outer one has. */
  isNumbered: boolean
  /** Its generated line and column, and its place in the source; all zero-based, as the map holds them. */
  segment: Required<Pick<SourceMapSegment, 'original'>> & SourceMapSegment
}

/** Finds where each line of a text begins. @example lineStartsOf('a\nb') // => [0, 2] */
function lineStartsOf(text: string): number[] {
  const starts = [0]
  for (let index = 0; index < text.length; index++)
    if (text[index] === '\n') starts.push(index + 1)
  return starts
}

/** Tells whether a name behind a place belongs to an object: `a.currentState` is no variable of the frame, but the dots of a spread are none of an object. Called by {@link variableAt}. @example isPropertyAt('a.title', 2) // => true */
function isPropertyAt(script: string, offset: number): boolean {
  const before = script.slice(Math.max(0, offset - 3), offset)
  return before.endsWith('.') && !before.endsWith('...')
}

/** Tells whether a map means the member behind an object and not the object: `_react.default`, `_store.title`, or a module's own object. Called by {@link variableAt}. @example isMemberMeant('_store', '.title', 'title') // => true */
function isMemberMeant(
  identifier: string,
  behind: string,
  sourceName: string,
): boolean {
  const member = /^(?:\.|\[["'])([\w$]+)/.exec(behind)?.[1]
  return (
    MODULE_OBJECT.test(identifier) ||
    member === sourceName ||
    member === 'default'
  )
}

/**
 * Reads the variable at a place of the text that ran.
 * Called by {@link mappedIdentifiersOf} at each place the map gives a name.
 * @param script - The text that ran.
 * @param offset - The place.
 * @param sourceName - The name the map gives it.
 * @returns The identifier and whether it is the name with a number; `undefined` where none begins, for a property, and for an object whose member stands for the name.
 * @example variableAt('return title2', 7, 'title') // => { identifier: 'title2', isNumbered: true }
 */
function variableAt(
  script: string,
  offset: number,
  sourceName: string,
): Pick<MappedIdentifier, 'identifier' | 'isNumbered'> | undefined {
  const text = script.slice(offset, offset + MAPPED_IDENTIFIER_SCAN_CHARS)
  const identifier = FIRST_NAME.exec(text)?.[0]
  if (identifier === undefined || isPropertyAt(script, offset)) return undefined
  const isNumbered =
    identifier.startsWith(sourceName) &&
    /^\d+$/.test(identifier.slice(sourceName.length))
  const isVariable =
    isNumbered ||
    identifier === sourceName ||
    !isMemberMeant(identifier, text.slice(identifier.length), sourceName)
  return isVariable ? { identifier, isNumbered } : undefined
}

/**
 * Lists the variables of a script whose place its source map gives a name, so a variable the compiler renamed leads back to the source's own name.
 *
 * Why it exists: esbuild writes `title2` for a `title` that an outer `title` hides, and a minifier writes `l` for `currentState`; the map's `names` are the only record of it. Called by the reading of inspected values ({@link renamedVariableReader}) and by the seal of a server module ({@link isRanLineOfSource}), so both follow the same proof.
 * @param script - The text that ran.
 * @param map - Its source map's `names` and `mappings`.
 * @returns The variables in the order of the text; `undefined` for a malformed map or one the walk could not read to its end, because the unread rest may name the same variable otherwise.
 * @example
 * mappedIdentifiersOf('const title2 = 1', { names: ['title'], mappings: 'MAAMA' }) // => [{ offset: 6, identifier: 'title2', isNumbered: true, sourceName: 'title', … }]
 */
export function mappedIdentifiersOf(
  script: string,
  map: { names: readonly string[]; mappings: string },
): MappedIdentifier[] | undefined {
  const lineStarts = lineStartsOf(script)
  const found: MappedIdentifier[] = []
  const note = (segment: SourceMapSegment): void => {
    const { original, generatedLine, generatedColumn } = segment
    const sourceName =
      original?.nameIndex === undefined
        ? undefined
        : map.names[original.nameIndex]
    const lineStart = lineStarts[generatedLine]
    if (!original || sourceName === undefined || lineStart === undefined) return
    const offset = lineStart + generatedColumn
    const variable = variableAt(script, offset, sourceName)
    if (variable !== undefined)
      found.push({
        offset,
        ...variable,
        sourceName,
        segment: { ...segment, original },
      })
  }
  try {
    const isWholeMapRead = walkSourceMapSegments(
      map.mappings,
      note,
      DEFAULT_SOURCE_MAP_LIMITS,
    )
    return isWholeMapRead ? found : undefined
  } catch {
    return undefined
  }
}
