import { posix } from 'node:path'

import type { SourceFunction } from './functionBodiesOf'
import type {
  CodePart,
  CodeUse,
  InnerFunction,
  SoughtCode,
  UseOrder,
} from './scriptUseOf'
import type { NamedPlace, SourceFlow } from './sourceFlowOf'

/** The file one piece of code stands in, as a reader by words needs it, and how to read the lines of another file. */
type WordCode = {
  lines: readonly string[]
  flow: SourceFlow
  linesOf: (path: string) => readonly string[]
}

/** The words for the object or the class a method runs on. */
const OWN_HOLDER = /^(?:\$?this|self|Self|cls|static|super|parent)$/
/** A line that takes names from another file: `from books import load`, `use crate::books::load;`, `import Books`. */
const TAKING_LINE =
  /^\s*(?:pub\s+)?(?:from|import|use|require|require_once|include|source)\b/
/** Shell code, where `load()` declares a function and calls none. */
const SHELL_PATH = /(?:\.sh|(?:^|\/)[^./]+)$/i
/** Languages in which a name of another file has to be taken before it can be used. */
const TAKING_PATH = /\.(?:py|rs|kt|java|scala)$/i
/** A line that begins a type, with its name: `impl Store {`, `class Store:`, `extension Store`. */
const TYPE_LINE =
  /^\s*(?:[a-z]+\s+)*(?:class|struct|enum|trait|impl(?:<[^>]*>)?|interface|protocol|extension|module|actor|object)\s+(?:[\w:]+\s+for\s+)?([\w\u0080-\uffff]+)/

/** A line that gives back a function without a name: `return func(w Writer) {`, and in Python `return lambda: load()`. */
const GIVEN_BACK_FUNCTION = /\breturn\s+(?:static\s+)?(?:function|func|fn)\b/
const GIVEN_BACK_LAMBDA = /\breturn\s+lambda\b/
/** A line that hands the function below it to a decorator, which registers it; `@wraps(run)` only copies its name. */
const REGISTERING_LINE = /^\s*@(?!(?:functools\.)?wraps\b)/

/** A name without its signs and capitals, so `book_store` and `BookStore` compare. Called by {@link wordUseOf} and its parts. @example bareWord('book_store') // => 'bookstore' */
const bareWord = (word: string): string =>
  word.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()

/** The names a piece of code can be reached by: its file, its folder, and the type around it. Called by {@link wordUseOf}. @example homesOf({ path: 'src/books.py', line: 3, … }, lines) // => Set { 'books', 'src' } */
function homesOf(
  { path, line }: CodePart,
  lines: readonly string[],
): ReadonlySet<string> {
  const { name, dir } = posix.parse(path)
  const around = lines.slice(0, line).findLast((text) => TYPE_LINE.test(text))
  const type = around === undefined ? '' : TYPE_LINE.exec(around)?.[1]
  return new Set(
    [name, posix.basename(dir), type ?? ''].map(bareWord).filter(Boolean),
  )
}

/** Finds the function inside the caller a place stands in that the caller only makes: it gives it back, or names it nowhere else. A class runs none of its functions, and all of them are its own. Called by {@link wordUseOf}. */
function madeFunctionAround(
  caller: CodePart,
  { lines, flow }: WordCode,
  { inners, line }: NamedPlace,
): InnerFunction | undefined {
  const lineAt = (number: number): string => lines[number - 1] ?? ''
  if (TYPE_LINE.test(lineAt(caller.line))) return undefined
  if (GIVEN_BACK_LAMBDA.test(lineAt(line)))
    return { name: undefined, handedTo: undefined }
  const isOnlyMade = ({ name, firstLine }: SourceFunction): boolean => {
    if (name === undefined) return GIVEN_BACK_FUNCTION.test(lineAt(firstLine))
    const isRegistered = REGISTERING_LINE.test(lineAt(firstLine - 1))
    const places = flow
      .namedIn(caller.line, caller.endLine, name)
      .filter(
        (place) => !place.inners.some((one) => one.firstLine === firstLine),
      )
    return !isRegistered && places.every(({ isGivenBack }) => isGivenBack)
  }
  const made = inners.find(isOnlyMade)
  return made && { name: made.name, handedTo: undefined }
}

/** What a place of the caller tells about the thing it names. */
type Meaning = { isSure: boolean; other: string | undefined }
const SURE: Meaning = { isSure: true, other: undefined }
const UNSURE: Meaning = { isSure: false, other: undefined }
const otherThing = (other: string): Meaning => ({ isSure: false, other })

/** Tells what a bare name of another file means in the caller's file: what a line takes under that name, what the file declares itself, or, where files share their names, that function. Called by {@link meaningIn}. */
function meaningOfBareName(
  { path }: CodePart,
  { lines }: WordCode,
  { word }: CodePart,
  homes: ReadonlySet<string>,
): Meaning {
  const taking = lines
    .filter((text) => TAKING_LINE.test(text))
    .map(wordsOf)
    .filter((words) => words.includes(word))
  if (taking.length)
    return taking.flat().some((taken) => homes.has(bareWord(taken)))
      ? SURE
      : otherThing('one its file takes from another place')
  if (lines.some((text) => declares(text, word, path)))
    return otherThing(`the one of ${path}`)
  return TAKING_PATH.test(path) ? UNSURE : SURE
}
/** Tells whether a name in one file means a piece of code of another one, by the words around it. Called by {@link wordUseOf}. */
function meaningIn(
  caller: CodePart,
  code: WordCode,
  part: CodePart,
  { holder }: NamedPlace,
): Meaning {
  const homes = homesOf(part, code.linesOf(part.path))
  if (holder !== undefined && !OWN_HOLDER.test(holder))
    return homes.has(bareWord(holder)) ? SURE : UNSURE
  if (caller.path === part.path) return SURE
  return holder === undefined
    ? meaningOfBareName(caller, code, part, homes)
    : UNSURE
}
/** The words of a line. Called by {@link meaningIn}. @example wordsOf('from books import load') // => ['from', 'books', 'import', 'load'] */
const wordsOf = (text: string): string[] =>
  text.match(/[\p{L}\p{N}_$-]+/gu) ?? []
/** Whether a line declares a function of a name: behind the word of its language, or in shell code as `load() {`. Called by {@link meaningIn}. @example declares('def load():', 'load', 'a.py') // => true */
const declares = (text: string, word: string, path: string): boolean => {
  const words = wordsOf(text)
  const at = words.indexOf(word)
  if (at > 0) return /^(?:function|fn|func|fun|def)$/.test(words[at - 1]!)
  return at === 0 && SHELL_PATH.test(path) && /^\s*\S+\s*\(\s*\)/.test(text)
}

/** The last word of the name a row gives something of a library, and what stands before it. Called by {@link wordUseOf}. */
function heldName(name: string): { holder: string | undefined; word: string } {
  const plain = name.replace(/\([^()]*\)$/, '')
  const found = /^(.*?)(?:\.|::|->)([^.:>]+)$/.exec(plain)
  return found
    ? { holder: found[1]?.split(/\.|::|->/).at(-1), word: found[2]! }
    : { holder: undefined, word: plain }
}

/** Whether a place belongs to what a row names before the dot: `$db->query()` and `db.query` name one holder. Called by {@link wordUseOf}. */
const isHeldBy = (
  { holder = '' }: NamedPlace,
  held: string | undefined,
): boolean => held === undefined || bareWord(holder) === bareWord(held)
/** How good a use is as an answer: a sure call first, then what is no call, what an inner function does, what is not sure, and another thing last. Called by {@link wordUseOf}. */
const rankOf = ({
  isSure,
  isCall,
  other,
  inner,
}: Meaning & NamedPlace & { inner: InnerFunction | undefined }): number =>
  [!isCall, inner !== undefined, !isSure, other !== undefined].lastIndexOf(true)

/**
 * Finds how one piece of code uses another one in a language no parser reads here, by its words.
 *
 * Why: a Call Tree says by itself on which line a function is called. Words tell a call, and often what it belongs to (`books.load()`, `Store::load()`, `from books import load`); where they do not, the use is marked as not sure, and the figure asks its author for a reason.
 * Called by {@link readFigureSource} for Python, Rust, Swift, PHP, shell code and the like.
 *
 * @param caller - The piece of code that uses.
 * @param sought - What is used.
 * @param code - The lines and the flow of the caller's file, and how to read the lines of another one.
 * @param order - What is looked for first; where elements come first, a call of a type draws it, as in SwiftUI.
 * @returns The use; one with `other` when only another thing of that name is used; `undefined` when nothing is.
 * @example
 * wordUseOf(open, { name: 'load', part: load }, { lines, flow, linesOf }, ['called'])?.line // => 4
 */
export function wordUseOf(
  caller: CodePart,
  { name, part }: SoughtCode,
  code: WordCode,
  order: UseOrder,
): CodeUse | undefined {
  const held = heldName(name)
  const word = part?.word ?? held.word
  const [best] = code.flow
    .namedIn(caller.line, caller.endLine, word)
    .filter((place) => part !== undefined || isHeldBy(place, held.holder))
    .map((place) => ({
      ...place,
      ...(part ? meaningIn(caller, code, part, place) : SURE),
      inner: madeFunctionAround(caller, code, place),
    }))
    .sort((one, other) => rankOf(one) - rankOf(other))
  if (!best) return undefined
  const isDrawing = order[0] === 'drawn' && /^\p{Lu}/u.test(word)
  const called = isDrawing ? 'drawn' : 'called'
  return {
    line: best.line,
    how: best.isCall ? called : 'handed on',
    isNamed: best.isSure,
    isSure: best.isSure && !best.inner,
    inner: best.inner,
    writtenAs: best.written,
    given: [],
    hasSpread: false,
    module: undefined,
    other: best.other,
  }
}
