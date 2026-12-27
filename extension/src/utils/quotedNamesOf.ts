import { extname } from 'node:path'

import { WIKI_CODE_EXTENSIONS, WIKI_QUOTED_NAME_LIMIT } from '../constants'
import type { ZeroBasedLine } from '../domainTypes'

import { codeOnlyLines } from './codeOnlyLines'
import { matchesRouteIdentifier } from './matchesRouteIdentifier'
import type { ModuleBinding } from './moduleBindingsOf'
import { splitNameIntoWords } from './splitNameIntoWords'

/** A source a Wiki question quotes, with the lines it quotes. */
export type QuotedSource = {
  path: string
  lines: readonly string[]
  selectedLines: readonly number[]
  /** What it imports, when its lines do not show it ({@link maskSecretSourceValues}). */
  imports?: { bindings: ModuleBinding[] }
}

/** A name that a quoted line of code uses. */
export type QuotedName<Source extends QuotedSource> = {
  name: string
  /** The name before the dot: `ActingRule` in `ActingRule.notchMargin`. */
  owner?: string
  source: Source
  /** The first quoted line that uses the name. */
  line: ZeroBasedLine
  /** Whether a line that holds the name also holds a word of the question or a name the model named. */
  isOnMatchingLine: boolean
}

/** A name with its uses in other functions, where the same name can mean another declaration. */
type UsedName<Source extends QuotedSource> = QuotedName<Source> & {
  otherUses: Pick<QuotedName<Source>, 'line' | 'isOnMatchingLine'>[]
}

/** The most functions one name is looked up in. */
const USE_LIMIT = 8

/** The words of a question and the names a model named for it, all in lower case. */
export type QuestionWords = {
  terms: readonly string[]
  identifiers: readonly string[]
}

const CODE_EXTENSIONS: ReadonlySet<string> = new Set(WIKI_CODE_EXTENSIONS)
/** Words of the languages, and names every program has, whose definition no repository holds. */
const LANGUAGE_WORDS: ReadonlySet<string> = new Set(
  `abstract actor any as assert async await bool boolean break case catch chan char class const constructor continue crate debugger declare def default defer del delete do double each elif else end enum except export extends extension extern false final finally float fn for from func function get global go goto guard if impl implements import in inout init instanceof int interface internal is isize i32 i64 u8 u32 u64 usize f32 f64 keyof lambda lazy let long loop match mod module move mut mutating namespace native never new nil none None nonlocal not null number object of open operator or override package pass private protected protocol pub public raise range readonly ref require rescue rethrows return satisfies self Self set short sizeof some static str string struct subscript super switch symbol synchronized template this throw throws trait true True False try type typealias typeof undefined union unknown unless unsafe until use using val var void volatile when where while with yield
  Array ArrayBuffer BigInt Boolean Buffer Date Error Infinity Int JSON Map Math NaN Number Object Option Promise Proxy React Record Reflect RegExp Result Set String Symbol TypeError URL URLSearchParams Vec WeakMap WeakSet CGFloat Double Bool console document exports fetch global globalThis module process window`
    .split(/\s+/)
    .filter(Boolean),
)
/** A constant by its form: `OUTPUT_ROWS`. */
const CONSTANT_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/
/** The first line of an import, of any language. */
export const IMPORT_LINE = /^\s*(?:import|use|using|package|from|#include)\b/

/** Tells whether a name is written as a constant is (`OUTPUT_ROWS`). Called by {@link quotedNamesOf} and {@link definitionsOfQuotedNames}. @example isConstantName('ROWS') // => true */
export function isConstantName(name: string): boolean {
  return name.length > 1 && CONSTANT_NAME.test(name)
}

/** Takes the plural `s` off a word, so `rows` in a question meets `ROW` in a name. @example stemOf('rows') // => 'row' */
const stemOf = (word: string): string =>
  word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word

/** Lists the names one line of code uses, each with its owner. A key of an object, an argument's label and an attribute (`limit={…}`, `limit: 5`) name nothing; after a `?` a colon belongs to a condition. Called by {@link quotedNamesOf}, and by {@link definitionsOfQuotedNames} for the names a definition uses. @example namesOfLine('limit={Limits.ROWS}') // => [{ name: 'Limits' }, { name: 'ROWS', owner: 'Limits' }] */
export function namesOfLine(code: string): { name: string; owner?: string }[] {
  const names: { name: string; owner?: string }[] = []
  const conditionAt = code.indexOf('?')
  let owner: string | undefined
  let ownerEnd = 0
  // A dotted chain is read pair by pair: `a.b.C` gives a, then b of a, then C of b.
  for (const match of code.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const name = match[0]
    const end = match.index + name.length
    const isMember = /^\s*(?:\?\.|\.|::)\s*$/.test(
      code.slice(ownerEnd, match.index),
    )
    const isInCondition = conditionAt >= 0 && conditionAt < match.index
    const isKey =
      !isInCondition && /^(?:\s*:(?!:)|=[{"'])/.test(code.slice(end, end + 4))
    if (!isKey && !LANGUAGE_WORDS.has(name))
      names.push(isMember && owner ? { name, owner } : { name })
    owner = name
    ownerEnd = end
  }
  return names
}

/** Lists the lines of a source that belong to an import, those between its braces included. Called by {@link quotedNamesOf}. @example importLinesOf(['import {', '  ROWS,', "} from './limits'"]) // => Set { 0, 1, 2 } */
function importLinesOf(codeLines: readonly string[]): Set<number> {
  const importLines = new Set<number>()
  let isInBraces = false
  for (const [index, line] of codeLines.entries()) {
    if (!isInBraces && !IMPORT_LINE.test(line)) continue
    importLines.add(index)
    isInBraces = isInBraces
      ? !line.includes('}')
      : line.includes('{') && !line.includes('}')
  }
  return importLines
}

/** Tells whether a line holds a word of the question or a name the model named. Called by {@link quotedNamesOf}. @example isMatchingLine('limit={OUTPUT_ROWS}', { terms: ['rows'], identifiers: [] }) // => true */
function isMatchingLine(line: string, words: QuestionWords): boolean {
  const lowerLine = line.toLowerCase()
  return (
    words.terms.some((term) => lowerLine.includes(term)) ||
    words.identifiers.some((name) => matchesRouteIdentifier(lowerLine, name))
  )
}

/** Places a name in the order in which definitions are looked for: constants beside a word of the question, then names that share a word with it, then other names of those lines, then constants of other quoted lines. Called by {@link quotedNamesOf}. @returns 0 to 3; `undefined` for a name nothing asks about. @example placeOf({ name: 'OUTPUT_ROWS', isOnMatchingLine: true }, new Set(['row'])) // => 0 */
function placeOf(
  name: { name: string; isOnMatchingLine: boolean },
  stems: ReadonlySet<string>,
): number | undefined {
  const isConstant = isConstantName(name.name)
  if (!name.isOnMatchingLine) return isConstant ? 3 : undefined
  if (isConstant) return 0
  const sharesWord = splitNameIntoWords(name.name).some((word) =>
    stems.has(stemOf(word)),
  )
  return sharesWord ? 1 : 2
}

/** Finds for each line the outermost statement it stands in, by the last line above it that is not indented. Called by {@link countNames}. @example outerLinesOf(['function a() {', '  b()', '}']) // => [0, 0, 0] */
function outerLinesOf(codeLines: readonly string[]): number[] {
  let outer = 0
  return codeLines.map((line, index) => {
    // A line that only closes belongs to what it closes.
    if (/^[^\s)\]}]/.test(line)) outer = index
    return outer
  })
}

/** Notes one more use of a name: in a function it was seen in, or in another one. Called by {@link countNames}. */
function noteUse<Source extends QuotedSource>(
  quoted: UsedName<Source>,
  use: Pick<QuotedName<Source>, 'line' | 'isOnMatchingLine'>,
  outerLines: readonly number[],
): void {
  const known = [quoted, ...quoted.otherUses].find(
    ({ line }) => outerLines[line] === outerLines[use.line],
  )
  if (known) known.isOnMatchingLine ||= use.isOnMatchingLine
  else if (quoted.otherUses.length < USE_LIMIT) quoted.otherUses.push(use)
}

/** Collects the names of one source's quoted lines with how often each is used. Called by {@link quotedNamesOf}. */
function countNames<Source extends QuotedSource>(
  source: Source,
  words: QuestionWords,
  counted: Map<string, { quoted: UsedName<Source>; uses: number }>,
): void {
  const codeLines = codeOnlyLines(source.lines, source.path)
  const outerLines = outerLinesOf(codeLines)
  const importLines = importLinesOf(codeLines)
  for (const line of source.selectedLines) {
    if (importLines.has(line)) continue
    const isOnMatchingLine = isMatchingLine(source.lines[line] ?? '', words)
    for (const { name, owner } of namesOfLine(codeLines[line] ?? '')) {
      const key = `${source.path}\0${owner ?? ''}\0${name}`
      const known = counted.get(key)
      if (known) {
        known.uses += 1
        noteUse(known.quoted, { line, isOnMatchingLine }, outerLines)
      } else
        counted.set(key, {
          quoted: {
            name,
            owner,
            source,
            line,
            isOnMatchingLine,
            otherUses: [],
          },
          uses: 1,
        })
    }
  }
}

/**
 * Lists the names the quoted code uses, those that matter most to the question first, so a Wiki question can bring their definitions.
 *
 * Why: an answer took a comment for the value of a constant, because the excerpt showed where the constant is used and not where it is set.
 * Called by {@link definitionsOfQuotedNames} once the lines of a question are chosen. Only files of code are read; comments, texts, imports and the words of the languages name nothing.
 *
 * @param sources - The quoted sources, best first.
 * @param words - The question's words and the names the model named for it.
 * @returns At most {@link WIKI_QUOTED_NAME_LIMIT} names: constants beside a word of the question, names that share a word with it, other names of those lines by how often they are used, then the constants of the other quoted lines.
 * @example
 * quotedNamesOf([{ path: 'a.tsx', lines: ['<Text limit={OUTPUT_ROWS} />'], selectedLines: [0] }], { terms: ['rows'], identifiers: [] })
 * // => [{ name: 'OUTPUT_ROWS', source, line: 0, isOnMatchingLine: true, otherUses: [] }, { name: 'Text', … }]
 */
export function quotedNamesOf<Source extends QuotedSource>(
  sources: readonly Source[],
  words: QuestionWords,
): UsedName<Source>[] {
  const counted = new Map<string, { quoted: UsedName<Source>; uses: number }>()
  for (const source of sources) {
    const extension = extname(source.path).toLowerCase()
    if (extension === '' || CODE_EXTENSIONS.has(extension))
      countNames(source, words, counted)
  }
  const stems = new Set(words.terms.map(stemOf))
  return [...counted.values()]
    .flatMap(({ quoted, uses }) => {
      const isOnMatchingLine = [quoted, ...quoted.otherUses].some(
        (use) => use.isOnMatchingLine,
      )
      const place = placeOf({ name: quoted.name, isOnMatchingLine }, stems)
      return place === undefined ? [] : [{ quoted, uses, place }]
    })
    .sort(
      (first, second) => first.place - second.place || second.uses - first.uses,
    )
    .slice(0, WIKI_QUOTED_NAME_LIMIT)
    .map(({ quoted }) => quoted)
}
