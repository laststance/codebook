import {
  isWithin,
  offsetOfPlace,
  type PlacedText,
  type TextRange,
} from './placedText'
import { refusedPause, type TurbopackRefusal } from './turbopackRefusal'
import type { SourceMapSegment } from './walkSourceMapSegments'

/** A word of a text: a name or keyword, a number by its value, what stands between quotes, or the export that an import is read from, whose name in the file can be another. */
type Word = { kind: 'name' | 'number' | 'text' | 'export'; written: string }

/** What {@link turbopackMapMismatchOf} compares. */
type MappedStatement = {
  /** The script that ran. */
  script: PlacedText
  /** The source file, as the learner sees it. */
  source: PlacedText
  /** The map's segments of the module. */
  segments: readonly SourceMapSegment[]
  /** The names that the map gives to places of the source. */
  names: readonly string[]
  /** Which of the map's sources the file is. */
  sourceIndex: number
  /** Where the paused statement stands in the script. */
  statement: TextRange
}

/** A name, a number or a quoted text, where a text begins with one. */
const WORD =
  /([\p{ID_Start}$_][\p{ID_Continue}$]*)|(0[xXoObB]\w*|\d[\d_.]*(?:[eE][+-]?\d[\d_]*)?\w*)|"([^"\\\n]*)"|'([^'\\\n]*)'/uy
/** Every whole name of a text, keywords and the words of its quoted texts included. */
const NAMES = /[\p{ID_Start}$_][\p{ID_Continue}$]*/gu
/** How Turbopack writes the use of an import: the module's object, and the name it exports unless the whole module was imported. */
const IMPORTED_USE = /__TURBOPACK__[\w$]+(?:\["([^"\\]+)"\])?/y
/** How Turbopack writes an import: a line of its own, whatever the source has there. */
const IMPORT_LINE = 'var __TURBOPACK__'
/** One word in so many has to be found where the map leads. */
const WORDS_FOR_ONE_FOUND = 3
/** Of a module with more places than this, so many are looked at, one behind the other at equal distances: a table of data has tens of thousands, and its line can run often. */
const PLACES_LOOKED_AT = 2_000

/** Reads a number by its value, as `1_000` and `1e3` are one; nothing for a form that `Number` does not take. */
function numberWordOf(digits: string): Word | undefined {
  const value = Number(digits.replaceAll('_', ''))
  return Number.isNaN(value)
    ? undefined
    : { kind: 'number', written: String(value) }
}

/** Reads the word that begins at an offset. @example wordAt('count(1_000)', 6) // => { kind: 'number', written: '1000' } */
function wordAt(text: string, offset: number | undefined): Word | undefined {
  if (offset === undefined) return undefined
  IMPORTED_USE.lastIndex = offset
  const imported = IMPORTED_USE.exec(text)
  // A module that was imported whole has no name of an export behind it.
  if (imported) return { kind: 'export', written: imported[1] ?? '' }
  WORD.lastIndex = offset
  const [, name, number, ...quoted] = WORD.exec(text) ?? []
  if (name !== undefined) return { kind: 'name', written: name }
  if (number !== undefined) return numberWordOf(number)
  const written = quoted.find((words) => words !== undefined)
  return written === undefined ? undefined : { kind: 'text', written }
}

/** Whether two texts hold the same word; the compiler puts a number behind a variable whose name an outer one has: `item1`, and Babel `item_0`. */
const isSameWord = (ran: Word, read: Word): boolean =>
  ran.written === read.written ||
  (ran.kind === 'name' &&
    ran.written.startsWith(read.written) &&
    /^_?\d+$/.test(ran.written.slice(read.written.length)))

/** A word of the source beside the one that ran, and where that stands in the script; `ran` is absent where the script has no word, `name` where the map names nothing. */
type WordPair = Readonly<{
  ran: Word | undefined
  read: Word
  name: string | undefined
  offset: number
  /** Where the word stands in the source. */
  readAt: number
}>

const isSame = ({ ran, read }: WordPair): boolean =>
  ran !== undefined && isSameWord(ran, read)

/** Whether two words differ in a way that no compiler makes: two numbers. Of other differences it makes many: `process.env.NODE_ENV` becomes a text, an `enum` a function, a helper stands in front of a call, and the React Compiler gives a value a name of its own. */
const isOtherNumber = (pair: WordPair): boolean =>
  pair.ran?.kind === 'number' && pair.read.kind === 'number' && !isSame(pair)

/** Reads the words that a segment puts beside each other. Nothing for a segment of another source, and where the source has no word. */
function wordsAt(
  { generatedLine: line, generatedColumn: column, original }: SourceMapSegment,
  { script, source, sourceIndex, names }: MappedStatement,
): WordPair[] {
  const offset = offsetOfPlace(script, { line, column })
  if (offset === undefined || original?.sourceIndex !== sourceIndex) return []
  const readAt = offsetOfPlace(source, original)
  const read = wordAt(source.text, readAt)
  if (!read || readAt === undefined) return []
  const { nameIndex } = original
  const name = nameIndex === undefined ? undefined : names[nameIndex]
  return [{ ran: wordAt(script.text, offset), read, name, offset, readAt }]
}

/** How a word of the source fares in its module: how much more often it was found where the map leads than not, and whether it was found at all. */
type Found = { balance: number; isFound: boolean }

/** Looks for each word of the source where the map leads. Called by {@link turbopackMapMismatchOf}. */
function wordsFoundIn(mapped: MappedStatement): ReadonlyMap<string, Found> {
  const { text, lineStarts } = mapped.script
  const step = Math.ceil(mapped.segments.length / PLACES_LOOKED_AT)
  const pairs = mapped.segments
    .filter(
      ({ generatedLine }, index) =>
        index % step === 0 &&
        !text.startsWith(IMPORT_LINE, lineStarts[generatedLine]),
    )
    .flatMap((segment) => wordsAt(segment, mapped))
    // What stands there in another kind is the compiler's doing, and says nothing.
    .filter(({ ran, read }) => ran === undefined || ran.kind === read.kind)
  const words = new Map<string, Found>()
  for (const pair of pairs) {
    const { balance, isFound } = words.get(pair.read.written) ?? {
      balance: 0,
      isFound: false,
    }
    words.set(
      pair.read.written,
      isSame(pair)
        ? { balance: balance + 1, isFound: true }
        : { balance: balance - 1, isFound },
    )
  }
  return words
}

/**
 * Whether a map is the one of the script: at least a third of the source's words, each counted once, are where it says.
 *
 * Why so: a map that is off by a line still finds the words that many lines have (`const`, `return`, the keys of a table), and a compiler that rewrites much still leaves most words. Of 423 modules each that Next 16.5.3 compiled with its own compiler, with Babel and with the React Compiler, every true map had 44 % or more, and each moved by one to three lines 22 % or less (measured 2027-01-01). The columns tell less: Babel puts up to a third of a module's places behind the end of their line.
 * Called by {@link turbopackMapMismatchOf}.
 */
function isMapOfScript(words: ReadonlyMap<string, Found>): boolean {
  const found = [...words.values()].filter(({ balance }) => balance > 0)
  return found.length * WORDS_FOR_ONE_FOUND >= words.size
}

/** Lists the names on the lines of the source that a statement comes from, from the first to the last that its places name; whole ones, since `paid` holds an `id` that is no name there. Called by {@link turbopackMapMismatchOf}. */
function namesOnLinesOf(
  pairs: readonly WordPair[],
  { text }: PlacedText,
): ReadonlySet<string> {
  // A table of data can hold more places than a call takes arguments.
  const [first, last] = pairs.reduce(
    ([least, most], { readAt }) => [
      Math.min(least, readAt),
      Math.max(most, readAt),
    ],
    [text.length, 0],
  )
  const start = text.lastIndexOf('\n', first - 1) + 1
  const end = text.indexOf('\n', last)
  return new Set(text.slice(start, end < 0 ? undefined : end).match(NAMES))
}

/**
 * Whether another variable of the file ran than the one that the map names there: the line that ran is not the one the map leads to.
 *
 * Both are found elsewhere in the module, so a name that only the compiler gives, such as `t9` or `item_0`, contradicts nothing. And the one that ran stands nowhere on the source lines of the statement: Babel's maps lead some parameters to the type beside them (`readCut` to `Buffer`), and a statement holds the names of its own lines. No true map was refused so, of 158,000 places in the modules of 680 files that each of Next's three compilers made (measured 2027-01-01).
 * Called by {@link turbopackMapMismatchOf} for the paused statement.
 */
function isOtherVariable(
  { ran, read, name }: WordPair,
  words: ReadonlyMap<string, Found>,
  namesOnLines: ReadonlySet<string>,
): boolean {
  return (
    name !== undefined &&
    name === read.written &&
    ran?.kind === 'name' &&
    ran.written !== name &&
    [name, ran.written].every((word) => words.get(word)?.isFound) &&
    !namesOnLines.has(ran.written)
  )
}

/**
 * Says how a statement that ran speaks against the map beside its script.
 *
 * Why it exists: Turbopack writes a chunk and its map as two files, so a rebuild can leave the script that ran beside a newer map. The map then still holds the learner's text and still leads to a line of it, and only the words tell that it is not the line that ran. So the words of the module are compared with those at the places in the source that the map gives them, and then those of the paused statement: at least one of these has to be the same, no two numbers may differ, and no other variable of the file may stand where the map names one.
 * Called by {@link bundleOfTurbopackChunk}.
 * @param mapped - The two texts, the map's segments of the module, and the statement.
 * @returns The refusal; `undefined` when script and map belong together:
 * - `map-of-another-build` for a module whose words stand elsewhere, and for a statement with another number or another variable of the file
 * - `compiler-statement` for a statement of which no word stands in the source
 * @example
 * // `const count = 3` ran, and the map leads its place to `const count = 2`
 * turbopackMapMismatchOf(mapped)?.detail // => "'3' ran where the source has '2'"
 */
export function turbopackMapMismatchOf(
  mapped: MappedStatement,
): TurbopackRefusal | undefined {
  const words = wordsFoundIn(mapped)
  if (!isMapOfScript(words))
    return refusedPause(
      'map-of-another-build',
      'Most words of the module do not stand where the map leads',
    )
  const pairs = mapped.segments
    .flatMap((segment) => wordsAt(segment, mapped))
    .filter(({ offset }) => isWithin(mapped.statement, offset))
  const namesOnLines = namesOnLinesOf(pairs, mapped.source)
  const other = pairs.find(
    (pair) => isOtherNumber(pair) || isOtherVariable(pair, words, namesOnLines),
  )
  if (other)
    return refusedPause(
      'map-of-another-build',
      `'${other.ran?.written}' ran where the source has '${other.read.written}'`,
    )
  return pairs.some(isSame)
    ? undefined
    : refusedPause(
        'compiler-statement',
        'No word of the statement that ran stands in the source',
      )
}
