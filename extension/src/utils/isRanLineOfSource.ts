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
]

/** Lists the words of a text in order, a number by its value: the transform writes `1000` as `1e3` and `0.7` as `.7`. @example wordsOf('count += 1_000') // => ['count', '1000'] */
function wordsOf(text: string): string[] {
  return [...text.matchAll(WORD)].map(([word]) =>
    /^[\d.]/.test(word) ? String(Number(word.replaceAll('_', ''))) : word,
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

/**
 * Tells whether the line a server paused on is the source line its map names: the source holds the words of the line that ran, in the same order.
 *
 * Why it exists: a plugin that adds a line to a module and leaves its map as it was gives every later line the map of its neighbour. The source text in the map is right and the shift of the module's wrapper is right, and yet the debugger would show another line than the one that ran. The line that ran may lack words of the source (types are taken out, a long statement is written on several lines), never hold others, except what Vite writes itself ({@link VITE_REWRITES}). A line of markup becomes other code altogether and is refused. Called by {@link bundleOfViteServerModule}. Measured on the JavaScript and TypeScript modules of five apps, all 296 lines of a true map fit, and 1,157 of the same lines moved by one to three source lines do not, against 27.
 * @param ran - The executed text, its map's mappings, the index of the stop's file among the sources, that file's text and the zero-based line of the pause.
 * @returns `true` when the words fit; `false` when they do not, or when the line has no word or no position in the file, which proves nothing.
 * @example
 * isRanLineOfSource({ scriptSource: 'const a = 1', mappings: 'AAAA', sourceIndex: 0, sourceText: 'const a: number = 1', line: 0 }) // => true
 */
export function isRanLineOfSource(ran: {
  scriptSource: string
  mappings: string
  sourceIndex: number
  sourceText: string
  line: number
}): boolean {
  const sourceLines: number[] = []
  const isWholeMapRead = walkSourceMapSegments(ran.mappings, (segment) => {
    if (
      segment.generatedLine === ran.line &&
      segment.original?.sourceIndex === ran.sourceIndex
    )
      sourceLines.push(segment.original.line)
  })
  if (!isWholeMapRead || sourceLines.length === 0) return false
  const text = VITE_REWRITES.reduce(
    (line, [written, instead]) => line.replace(written, instead),
    ran.scriptSource.split('\n')[ran.line] ?? '',
  )
  const words = wordsOf(text)
  const source = ran.sourceText
    .split('\n')
    .slice(Math.min(...sourceLines), Math.max(...sourceLines) + 1)
  return words.length > 0 && isInOrder(words, wordsOf(source.join('\n')))
}
