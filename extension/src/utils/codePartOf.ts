import { posix } from 'node:path'

import type { OneBasedLine } from '../domainTypes'

import { isComponentSourcePath } from './componentScriptLines'
import {
  declarationAt,
  type ScriptDeclaration,
  type ScriptSyntax,
} from './scriptSyntaxOf'
import type { CodePart } from './scriptUseOf'

/** Files whose folder gives them their name: `shelf/index.tsx`, `shelf/page.tsx`. */
const FOLDER_NAMED = /^(?:index|page|layout|default|mod|init|main)$/
/** Shell code, in whose names a `-` is a sign like any other. */
const SHELL_PATH = /(?:\.sh|(?:^|\/)[^./]+)$/i

/** A word without its signs and capitals. Called by {@link isNameOfFile}. @example bareWord('book-cover') // => 'bookcover' */
const bareWord = (word: string): string =>
  word.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase()

/**
 * The word code calls a thing by, from the name a row gives it: `load` of `store.load()`, `Store::load` and `Store#load`.
 * Called by {@link codePartOf}.
 * @param name - The name of the row.
 * @param path - The file, because a name of shell code holds a `-`.
 * @returns The word, with the `#` of a private member.
 * @example calledWordOf('db.select(rows)', 'src/a.ts') // => 'select'
 */
function calledWordOf(name: string, path: string): string {
  const plain = name
    .trim()
    .replace(/^new\s+/, '')
    .replace(/\([^()]*\)$/, '')
  if (SHELL_PATH.test(path)) return plain
  const last = plain.split(/\.|::|->|(?<=[^\s.])#/).at(-1) ?? plain
  return /[#\p{L}\p{N}_$][\p{L}\p{N}_$]*[?!]?$/u.exec(last)?.[0] ?? plain
}

/**
 * Whether a name is that of a file: `BookCover` of `book-cover.vue`, `Shelf` or `ShelfPage` of `shelf/page.tsx`.
 * Called for what a file declares without a name of its own: a component that is the whole file, and `export default () => …`.
 * @example isNameOfFile('BookCover', 'ui/book-cover.vue') // => true
 */
export function isNameOfFile(name: string, path: string): boolean {
  const { name: file, dir } = posix.parse(path)
  const base = bareWord(file)
  const folder = bareWord(posix.basename(dir))
  const names = FOLDER_NAMED.test(base) ? [base, folder, folder + base] : [base]
  return names.includes(bareWord(name))
}

/** What a script exports as its default from a line, without a name of its own. Called by {@link codePartOf}. */
const namelessDefaultAt = (
  { exports }: ScriptSyntax,
  line: OneBasedLine,
): ScriptDeclaration | undefined =>
  exports.find(
    (entry) =>
      entry.line === line &&
      /^(?:default|=)$/.test(entry.exported) &&
      entry.declaration?.names.length === 0,
  )?.declaration

/**
 * Finds the piece of code a row of a figure cites: what its line declares under its name.
 *
 * A function that is exported without a name, and a component that is a whole file, have only the name others give them; `isNameless` says so, and the figure compares the row's name with the file and with the code that uses it.
 * Called by {@link readFigureSource}.
 *
 * @param cited - The line, and the name of the row.
 * @param source.path - The file.
 * @param source.lineCount - Its number of lines.
 * @param source.syntax - Its facts, for a file the parser reads.
 * @param source.endOf - The end of a declaration, for a file read by words.
 * @returns The piece, or `undefined` when the line does not declare it.
 * @example
 * codePartOf({ line: 3, name: 'load' }, { path: 'src/a.ts', lineCount: 9, syntax, endOf })?.endLine // => 5
 */
export function codePartOf(
  { line, name }: { line: OneBasedLine; name: string },
  {
    path,
    lineCount,
    syntax,
    endOf,
  }: {
    path: string
    lineCount: number
    syntax: ScriptSyntax | undefined
    endOf: (line: OneBasedLine, word: string) => number | undefined
  },
): (CodePart & { isNameless: boolean }) | undefined {
  const word = calledWordOf(name, path)
  const part = { path, word, line, isWholeFile: false, isNameless: false }
  if (!syntax) {
    const endLine = endOf(line, word)
    return endLine === undefined
      ? undefined
      : { ...part, endLine, declaration: undefined }
  }
  const named = declarationAt(syntax, line, word)
  const declaration = named ?? namelessDefaultAt(syntax, line)
  if (declaration)
    return {
      ...part,
      line: declaration.firstLine,
      endLine: declaration.endLine,
      declaration,
      isNameless: !named,
    }
  return isComponentSourcePath(path)
    ? {
        ...part,
        line: 1,
        endLine: lineCount,
        declaration: undefined,
        isWholeFile: true,
        isNameless: true,
      }
    : undefined
}

/** Whether a name can be that of a component: `Cover` or `X`, not `ITEMS`. Called by {@link componentAt}. */
const isComponentName = (name = ''): boolean =>
  /^\p{Lu}.*\p{Ll}|^\p{Lu}$/u.test(name)

/** Whether a declaration around a line is code that can draw it: a function, a class, or a value with a function in it, as in `memo((props) => …)`. Called by {@link componentAt}. */
const canDraw = (
  holder: ScriptDeclaration,
  holders: readonly ScriptDeclaration[],
): boolean =>
  /^(?:function|class|method)$/.test(holder.kind) ||
  (holder.kind === 'value' &&
    holders.some(
      ({ within, kind }) => within === holder && kind === 'function',
    ))

/**
 * Names the component that draws a line: the nearest function or class around it whose name begins with a capital, or the file that is one component.
 * Called by {@link readFigureSource} for a UI → Code Map. A handler, a query or `render` draws nothing by its name, so it is passed over.
 * @param line - The line, counted from 1.
 * @param source - The file's path and facts.
 * @returns The name, or `undefined` where the code gives none.
 * @example componentAt(6, { path: 'ui/cover.tsx', syntax }) // => 'Cover'
 */
export function componentAt(
  line: OneBasedLine,
  { path, syntax }: { path: string; syntax: ScriptSyntax },
): string | undefined {
  const holders = syntax.declarations.filter(
    ({ firstLine, endLine }) => firstLine <= line && line <= endLine,
  )
  // What stands further in is declared later.
  const component = holders.findLast(
    (holder) => isComponentName(holder.name) && canDraw(holder, holders),
  )
  if (component) return component.name
  const { name } = posix.parse(path)
  return isComponentSourcePath(path) && /^\p{Lu}/u.test(name) ? name : undefined
}
