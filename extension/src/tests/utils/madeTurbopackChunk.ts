import type { GeneratedPlace } from '../../utils/placedText'

import { vlq } from './libraryBuildHarness'

/** A module of a made-up chunk. */
export interface MadeModule {
  /** Its name, as Turbopack writes it. */
  name: string
  /** Its compiled code. */
  code: string
  /** The file its map names, and that file's text; absent for a module without a map. */
  source?: { address: string; text: string }
}

/** How a chunk is written: by the server of Next 16.5, by its page, with the strict modules in a list of their own, by Next 16.0, or as the object of Next 15.4 and before. */
type ChunkForm = 'server' | 'page' | 'strict-in-front' | 'plain' | 'object'

const MODULE_START = '((__turbopack_context__) => {\n\n\n'
const MODULE_END = '\n})'
const PAGE_START =
  '(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push(["object"==typeof document?document.currentScript:void 0,'

/** Writes modules one behind the other; the form decides what stands around them. */
const CHUNK_FORMS: Record<
  ChunkForm,
  { start: string; between: string; end: string }
> = {
  server: {
    start: '(()=>{"use strict";module.exports=[',
    between: ',',
    end: '];})()',
  },
  page: {
    start: `(()=>{"use strict";${PAGE_START}`,
    between: ',',
    end: ']);})()',
  },
  // The first module is strict, the others are not.
  'strict-in-front': {
    start: 'module.exports=[(()=>{"use strict";return[',
    between: ']})(),',
    end: '];',
  },
  plain: { start: 'module.exports = [\n', between: ',\n', end: ',\n];' },
  object: { start: 'module.exports = {\n\n', between: ',\n', end: ',\n\n};' },
}

/** A word that stands in both texts, a whole number (`1e-8`), or the use of an import with the name it exports. */
const WORD =
  /__TURBOPACK__[\w$]+(?:\["([^"]+)"\])?|[A-Za-z_$][\w$]*|\d[\w.]*(?:(?<=[eE])[+-]\d+)?/g
/** The words that a map gives no name. */
const KEYWORDS = new Set([
  'const',
  'return',
  'function',
  'async',
  'await',
  'if',
])

/** What V8 takes for the end of a line, and Turbopack where a module begins; a module's own map takes `\n` alone. */
const SCRIPT_LINE_END = /[\n\u2028\u2029]/

/** Counts the lines before an offset and the characters before it on its line. */
function placeAt(
  text: string,
  offset: number,
  lineEnd: RegExp = /\n/,
): GeneratedPlace {
  const before = text.slice(0, offset).split(lineEnd)
  return { line: before.length - 1, column: before.at(-1)!.length }
}

/**
 * Finds the place at which some words of a script begin, behind other words when they stand there more than once.
 * @throws When the words do not stand there: a pause at a made-up place would let a test pass for another reason than its own.
 */
export function placeOf(
  scriptText: string,
  words: string,
  behind = '',
): GeneratedPlace {
  const start = scriptText.indexOf(behind)
  const offset = scriptText.indexOf(words, start + behind.length)
  if (start < 0 || offset < 0)
    throw new Error(`The script holds no "${words}" behind "${behind}"`)
  return placeAt(scriptText, offset, SCRIPT_LINE_END)
}

/**
 * Makes the flat map of a module as the compiler would: each word of the code leads to the same word of the source, both read from the top. Lines that Turbopack writes itself lead nowhere.
 */
export function madeMap({
  code,
  source,
}: {
  code: string
  source: { address: string; text: string }
}): Record<string, unknown> {
  const names: string[] = []
  const previous = { line: 0, column: 0, name: 0 }
  let read = 0
  const lines = code.split('\n').map((line) => {
    if (/^(?:var __TURBOPACK__|__turbopack_context__)/.test(line)) return ''
    let column = 0
    const segments: string[] = []
    for (const { 0: written, 1: exported, index } of line.matchAll(WORD)) {
      const word = exported ?? written
      const at = source.text.indexOf(word, read)
      if (at < 0) continue
      read = at + word.length
      const original = placeAt(source.text, at)
      let segment = [
        index - column,
        0,
        original.line - previous.line,
        original.column - previous.column,
      ]
        .map(vlq)
        .join('')
      if (!KEYWORDS.has(word) && exported === undefined && !/^\d/.test(word)) {
        if (!names.includes(word)) names.push(word)
        segment += vlq(names.indexOf(word) - previous.name)
        previous.name = names.indexOf(word)
      }
      segments.push(segment)
      column = index
      previous.line = original.line
      previous.column = original.column
    }
    return segments.join(',')
  })
  return {
    version: 3,
    sources: [source.address],
    sourcesContent: [source.text],
    names,
    mappings: lines.join(';'),
  }
}

/**
 * Makes a Turbopack chunk and the map beside it, in the form that Next writes.
 * @param modules - The chunk's modules, in order.
 * @param form - Which of Next's forms.
 * @returns The script's text and its map's.
 * @example
 * const { scriptText, mapText } = madeTurbopackChunk([{ name: '[project]/app/page.tsx [app-rsc] (ecmascript)', code: 'const a = 1', source: { address: 'file:///shop/app/page.tsx', text: 'const a = 1' } }])
 */
export function madeTurbopackChunk(
  modules: readonly MadeModule[],
  form: ChunkForm = 'server',
): { scriptText: string; mapText: string } {
  const { start, between, end } = CHUNK_FORMS[form]
  const sections: { offset: GeneratedPlace; map: Record<string, unknown> }[] =
    []
  let scriptText = start
  modules.forEach(({ name, code, source }, index) => {
    // Only the first module stands in a list of its own.
    if (index > 0) scriptText += index === 1 ? between : ','
    scriptText += `${JSON.stringify(name)}${form === 'object' ? ': ' : ','}${MODULE_START}`
    if (source)
      sections.push({
        offset: placeAt(scriptText, scriptText.length, SCRIPT_LINE_END),
        map: madeMap({ code, source }),
      })
    scriptText += `${code}${MODULE_END}`
  })
  return {
    scriptText: `${scriptText}${end}\n\n//# sourceMappingURL=made._.js.map`,
    mapText: JSON.stringify({ version: 3, sources: [], sections }),
  }
}
