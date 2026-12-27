import type { ZeroBasedColumn, ZeroBasedLine } from '../domainTypes'

import { mappedIdentifiersOf } from './mappedIdentifiersOf'
import { walkSourceMapSegments } from './walkSourceMapSegments'

/** A name, a keyword or a number, as both texts write it. */
const WORD =
  /[A-Za-z_$][\w$]*|0[xob][\da-f]+|(?:\d[\d_]*(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/gi

/** What Vite's module runner transform writes for an import, a use of one and a dynamic import: other words than the source has, for the same thing. */
const VITE_REWRITES: readonly [RegExp, string][] = [
  // `{ noteLine }` becomes `{ noteLine: __vite_ssr_import_0__.noteLine }`.
  [/\b(\w+):\s*__vite_ssr_import_\d+__\.\1\b/g, '$1'],
  // `noteLine(…)` becomes `(0,__vite_ssr_import_0__.noteLine)(…)`.
  [/\(0,\s*__vite_ssr_import_\d+__(?:\.[\w$]+)?\)/g, ' '],
  // `import('./a')` becomes `__vite_ssr_dynamic_import__("/src/a.ts")`.
  [/__vite_ssr_dynamic_import__\("[^"]*"/g, ' '],
  [/__vite_ssr_\w+?__(?:\.[\w$]+)?/g, ' '],
  // esbuild notes that `new Map()` can be left out when nobody uses it.
  [/\/\* @__PURE__ \*\//g, ' '],
]

/** An imported value as Vite writes its use, `(0,__vite_ssr_import_0__.redirect)`, with the name its module exports it under. */
const IMPORTED_USE = /\(0,\s*__vite_ssr_import_\d+__\.([\w$]+)\)/g

/** How esbuild writes `undefined`; a source may write it so too, so both texts are read alike. */
const VOID_VALUE = /\bvoid 0\b/g

/** Lists the words of a text in order, a number by its value: the transform writes `1000` as `1e3` and `0.7` as `.7`. @example wordsOf('count += 1_000') // => ['count', '1000'] */
function wordsOf(text: string): string[] {
  const words = text.replaceAll(VOID_VALUE, 'undefined').matchAll(WORD)
  return [...words].map(([word]) =>
    /^[\d.]/.test(word) ? String(Number(word.replaceAll('_', ''))) : word,
  )
}

/** Lists the words of a line that ran, without what Vite and the compiler write themselves. @example ranWordsOf('const seen = /* @__PURE__ *\\/ new Set()') // => ['const', 'seen', 'new', 'Set'] */
function ranWordsOf(line: string): string[] {
  return wordsOf(
    VITE_REWRITES.reduce(
      (text, [written, instead]) => text.replace(written, instead),
      line,
    ),
  )
}

/** Tells whether every word stands in a longer list, in the same order. @example isInOrder(['a', 'c'], ['a', 'b', 'c']) // => true */
function isInOrder(
  words: readonly string[],
  among: readonly string[],
): boolean {
  let next = 0
  for (const word of among) if (word === words[next]) next++
  return next === words.length
}

/** What {@link isRanLineOfSource} judges. */
type RanLine = {
  /** The text that ran. */
  scriptSource: string
  /** The `mappings` and `names` of its map. */
  map: { mappings: string; names: readonly string[] }
  /** The index of the stop's file among the map's sources. */
  sourceIndex: number
  /** That file's text. */
  sourceText: string
  /** The zero-based line of the pause. */
  line: ZeroBasedLine
}

/**
 * Writes the line that ran with the source's names for the variables the compiler numbered.
 *
 * Why it exists: esbuild (Vite 6 and 7) calls a `note` that an outer one hides `note2`, and writes `{ note }` as `{ note: note2 }`. A name goes back only on three proofs: the map names it at the very place of the variable, the source holds that name at the place the map leads to, and the variable is that name with a number. Every other word stays, so the line of a wrong map still holds words its source line lacks. Called by {@link isRanLineOfSource}.
 * @param ran - The executed text and its map.
 * @param sourceLines - The lines of the source.
 * @returns The line, with what the map proves written as in the source.
 * @example lineWithSourceNames({ scriptSource: 'use({ note: note2 })', … }, ['use({ note })']) // => 'use({ note })'
 */
function lineWithSourceNames(
  { scriptSource, map, sourceIndex, line }: RanLine,
  sourceLines: readonly string[],
): string {
  const numbered = (mappedIdentifiersOf(scriptSource, map) ?? []).filter(
    ({ isNumbered, sourceName, segment: { generatedLine, original } }) =>
      isNumbered &&
      generatedLine === line &&
      original.sourceIndex === sourceIndex &&
      wordAt(sourceLines[original.line], original.column) === sourceName,
  )
  // From the end on, so the columns before a change stay as the map gives them.
  return numbered.reduceRight(
    (text, { identifier, sourceName, segment: { generatedColumn } }) => {
      const key = `${sourceName}: `
      const before = text.slice(0, generatedColumn)
      return (
        (before.endsWith(key) ? before.slice(0, -key.length) : before) +
        sourceName +
        text.slice(generatedColumn + identifier.length)
      )
    },
    scriptSource.split('\n')[line] ?? '',
  )
}

/** Reads the name that begins at a column of a source line. @example wordAt('use(note)', 4) // => 'note' */
function wordAt(
  line: string | undefined,
  column: ZeroBasedColumn,
): string | undefined {
  return /^[A-Za-z_$][\w$]*/.exec(line?.slice(column) ?? '')?.[0]
}

/**
 * Tells whether the line a server paused on is the source line its map names: the source holds the words of the line that ran, in the same order.
 *
 * Why it exists: a plugin that adds a line to a module and leaves its map as it was gives every later line the map of its neighbour. The source text in the map is right and the shift of the module's wrapper is right, and yet the debugger would show another line than the one that ran. The line that ran may lack words of the source (types are taken out, a long statement is written on several lines), never hold others, except what Vite writes itself ({@link VITE_REWRITES}) and what the map proves the compiler renamed ({@link lineWithSourceNames}). A line of markup becomes other code altogether and is refused. Called by {@link bundleOfViteServerModule}. Measured on 295 modules of four repositories, for the lines the debugger can pause at: on Vite 7.3.6 8,289 of 8,350 fit their true map (the others are a class field, an export or a directive), and on 8.4.5 7,550 of 7,572; of the same lines with the map of a line one to three away 325 of 7,409 and 116 of 5,861 fit, because the two lines hold the same words.
 * @param ran - The executed text, its map, the index of the stop's file among the sources, that file's text and the zero-based line of the pause.
 * @returns `true` when the words fit; `false` when they do not, or when the line has no word or no position in the file, which proves nothing.
 * @example
 * isRanLineOfSource({ scriptSource: 'const a = 1', map: { mappings: 'AAAA', names: [] }, sourceIndex: 0, sourceText: 'const a: number = 1', line: 0 }) // => true
 */
export function isRanLineOfSource(ran: RanLine): boolean {
  const places: { line: ZeroBasedLine; column: ZeroBasedColumn }[] = []
  const isWholeMapRead = walkSourceMapSegments(ran.map.mappings, (segment) => {
    if (
      segment.generatedLine === ran.line &&
      segment.original?.sourceIndex === ran.sourceIndex
    )
      places.push(segment.original)
  })
  if (!isWholeMapRead || places.length === 0) return false
  const sourceLines = ran.sourceText.split('\n')
  const line = lineWithSourceNames(ran, sourceLines)
  const words = ranWordsOf(line)
  if (words.length === 0) {
    // A line that only calls what it imports, such as `redirect()`, is known by the import's own name at the place the map leads to.
    const imported = [...line.matchAll(IMPORTED_USE)].map(([, name]) => name!)
    const named = new Set(
      places.map((place) => wordAt(sourceLines[place.line], place.column)),
    )
    return imported.length > 0 && imported.every((name) => named.has(name))
  }
  const lines = places.map((place) => place.line)
  const source = sourceLines.slice(Math.min(...lines), Math.max(...lines) + 1)
  return isInOrder(words, wordsOf(source.join('\n')))
}
