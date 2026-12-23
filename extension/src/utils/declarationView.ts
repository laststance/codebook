import { extname } from 'node:path'

import { isScriptFirstLine } from './isScriptFirstLine'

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
/** A case that a Swift enum declares: `case idle`, `case failed(Error)`, `case low = 1`; a `case .idle:` or `case let value:` of a switch is none. */
const SWIFT_ENUM_CASE =
  /^(\s*)(?:indirect )?case (?!let\b|var\b|is\b)(?=\w+\s*(?:[,(=]|\/\/|$))/
/** The start of a shell function: `name()` or `function name`, with its indentation and name; the braces and spaces after it are read apart, so a long run of spaces is read once; the rest may hold a line end `.` does not match, such as a lone CR. */
const SHELL_FUNCTION_START =
  /^(\s*)(?:function\s+([\w$]+)(?:\s*\(\s*\))?|([\w$]+)\s*\(\s*\))([^]*)$/
/** A shell variable set at the start of a line, alone or after `readonly`, `export` or `declare`: the words before its name. */
const SHELL_VARIABLE = /^(?:(?:readonly|export|declare)(?: -\w+)* )?(?=\w+=)/

/** Reads a Swift line the way {@link declarationViewOf} describes. @example swiftView('  @objc private func tick(now: Double) {') // => '  function tick(now: Double) {' */
function swiftView(line: string): string {
  return line
    .replace(SWIFT_ENUM_CASE, '$1const ')
    .replace(
      SWIFT_DECLARATION,
      (_match, indentation: string, keyword: string) =>
        `${indentation}${SWIFT_KEYWORD_VIEW[keyword] ?? keyword}`,
    )
}

/**
 * Reads the text after a shell function's name as the text after a JavaScript one, or gives undefined when it starts no function body.
 * Called by {@link shellView}.
 * @param afterName - What follows `name()` or `function name` on the line.
 * @returns ` {` for an opener with only a comment after it, `(` of a subshell body included; the text itself for a body on the same line; an empty text when the opener stands on the next line.
 * @example
 * shellBodyStart(' { # ends it')     // => ' {'
 * shellBodyStart(' { echo "$1"; }')  // => ' { echo "$1"; }'
 * shellBodyStart(' | grep x')        // => undefined
 */
function shellBodyStart(afterName: string): string | undefined {
  const text = afterName.trim()
  if (text === '' || text.startsWith('#')) return ''
  if (!text.startsWith('{') && !text.startsWith('(')) return undefined
  const body = text.slice(1).trimStart()
  return body === '' || body.startsWith('#') ? ' {' : ` ${text}`
}

/** Reads a shell line the way {@link declarationViewOf} describes: a function's first line, a variable set at the start of a line, the lone `)` that closes a subshell body, and a `#` comment line (never the `#!` line). @example shellView('cmd_end() { # ends it') // => 'function cmd_end() {' */
function shellView(line: string): string {
  const start = SHELL_FUNCTION_START.exec(line)
  const body = start ? shellBodyStart(start[4] ?? '') : undefined
  if (start && body !== undefined)
    return `${start[1]}function ${start[2] ?? start[3]}()${body}`
  if (/^\)\s*$/.test(line)) return '}'
  if (SHELL_VARIABLE.test(line)) return line.replace(SHELL_VARIABLE, 'const ')
  return line.replace(/^(\s*)#(?!!)/, '$1//')
}

/** Tells whether a file is shell code: by the extension `.sh`, or without an extension by its first line ({@link isScriptFirstLine}) when that names no other interpreter. @example isShellSource('scripts/dw', '#!/bin/bash') // => true */
function isShellSource(path: string, firstLine: string): boolean {
  const extension = extname(path).toLowerCase()
  if (extension === '.sh') return true
  return (
    extension === '' &&
    isScriptFirstLine(firstLine) &&
    /\b(?:ba|z|k|da)?sh\b|shellcheck/.test(firstLine)
  )
}

/**
 * Gives the lines of a Swift or shell source as the declaration rules of TypeScript, JavaScript and Rust read them, so one set of rules finds the function a question names in every language.
 *
 * Why: those rules (which line declares a name, where its block ends, which comment documents it) work on lines, indentation and braces, which Swift and shell share; only the words before a name and the comment sign differ. Rewriting the words keeps every rule, and every result for the other languages, as it is.
 * Called by {@link selectWikiSourceLines}, {@link declaredNamesLineOf} and {@link answerDeepWikiQuestionWithPrompt} for a source the question names. The view finds declarations; a question's words are matched on the file's own text, which the excerpt and its citations show.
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
