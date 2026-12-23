import { extname } from 'node:path'

/** Attributes and modifiers that may stand before a Swift declaration; `class` is one only before `func`, `var`, `let` or `subscript` (`override class var cellClass`). */
const SWIFT_DECLARATION_PREFIX =
  '(?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:(?:public|private|fileprivate|internal|open|package|static|final|override|mutating|nonmutating|nonisolated|lazy|weak|unowned|convenience|required|indirect|dynamic|async|class(?=\\s+(?:func|var|let|subscript)\\b))(?:\\([^)]*\\))?\\s+)*'
/** A line that declares something in Swift: its indentation, the words before the keyword, the keyword. */
const SWIFT_DECLARATION = new RegExp(
  `^(\\s*)${SWIFT_DECLARATION_PREFIX}(func|class|struct|enum|protocol|extension|actor|var|let|init|subscript|typealias)\\b`,
)
/** The keyword that says the same to the declaration rules of TypeScript, JavaScript and Rust; every other Swift keyword already reads alike there. */
const SWIFT_KEYWORD_VIEW: Readonly<Record<string, string>> = {
  func: 'function',
  protocol: 'class',
  extension: 'class',
  actor: 'class',
  typealias: 'type',
}
/** A shell function's head: `name() {`, `function name {`, `name() (`, each with an optional comment after it. */
const SHELL_FUNCTION_HEAD =
  /^(\s*)(?:function\s+([\w$]+)\s*(?:\(\s*\))?|([\w$]+)\s*\(\s*\))\s*([{(])\s*(?:#.*)?$/

/** Reads a Swift line the way {@link declarationViewOf} describes. @example swiftView('  @objc private func tick(now: Double) {') // => '  function tick(now: Double) {' */
function swiftView(line: string): string {
  return line.replace(
    SWIFT_DECLARATION,
    (_match, indentation: string, keyword: string) =>
      `${indentation}${SWIFT_KEYWORD_VIEW[keyword] ?? keyword}`,
  )
}

/** Reads a shell line the way {@link declarationViewOf} describes: a function head, the lone `)` that closes a subshell body, and a `#` comment line (never the `#!` line). @example shellView('cmd_end() { # ends it') // => 'function cmd_end() {' */
function shellView(line: string): string {
  const head = SHELL_FUNCTION_HEAD.exec(line)
  if (head) return `${head[1]}function ${head[2] ?? head[3]}() {`
  if (/^\)\s*$/.test(line)) return '}'
  return line.replace(/^(\s*)#(?!!)/, '$1//')
}

/** Tells whether a file without an extension, or named `.sh`, holds shell code, by its first line for the former. @example isShellSource('scripts/dw', '#!/bin/bash') // => true */
function isShellSource(path: string, firstLine: string): boolean {
  const extension = extname(path).toLowerCase()
  if (extension === '.sh') return true
  return (
    extension === '' &&
    /^#!.*\b(?:ba|z|k|da)?sh\b|^#\s*shellcheck\s+shell=/.test(firstLine)
  )
}

/**
 * Gives the lines of a Swift or shell source as the declaration rules of TypeScript, JavaScript and Rust read them, so one set of rules finds the function a question names in every language.
 *
 * Why: those rules (which line declares a name, where its block ends, which comment documents it) work on lines, indentation and braces, which Swift and shell share; only the words before a name and the comment sign differ. Rewriting the words keeps every rule, and every result for the other languages, as it is.
 * Called by {@link selectWikiSourceLines} and {@link declaredNamesLineOf}. The view picks lines; the excerpt and its citations always show the file's own text.
 *
 * @param lines - The source's lines.
 * @param path - The source's path, which names the language; `undefined` changes nothing.
 * @returns As many lines, each at its own index and indentation: rewritten for Swift and shell, the same array for any other source.
 * @example
 * ```ts
 * declarationViewOf(['private func draw() {'], 'hud/BorderGlow.swift') // => ['function draw() {']
 * declarationViewOf(['# Ends it.', 'cmd_end() {'], 'scripts/end.sh')   // => ['// Ends it.', 'function cmd_end() {']
 * declarationViewOf(['func: 1'], 'src/a.ts')                           // => ['func: 1']
 * ```
 */
export function declarationViewOf(
  lines: readonly string[],
  path: string | undefined,
): readonly string[] {
  if (path === undefined) return lines
  if (extname(path).toLowerCase() === '.swift') return lines.map(swiftView)
  if (isShellSource(path, lines[0] ?? '')) return lines.map(shellView)
  return lines
}
