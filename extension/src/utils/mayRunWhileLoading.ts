import type { OneBasedLine } from '../domainTypes'

import {
  firstLineOf,
  isNode,
  lastLineOf,
  parsedScriptOf,
  partOf,
  type SyntaxNode,
} from './parsedScriptOf'

const setOf = (words: string): ReadonlySet<string> => new Set(words.split(' '))
/** What holds code that runs only when it is called. */
const FUNCTIONS = setOf(
  'FunctionDeclaration FunctionExpression ArrowFunctionExpression ObjectMethod ClassMethod ClassPrivateMethod',
)
/** What gives a function to an object or a class, whose members also run without a call: a getter, a setter, an iterator, a `toString`. */
const MEMBERS = setOf(
  'ObjectMethod ObjectProperty ClassMethod ClassPrivateMethod ClassProperty ClassPrivateProperty ClassAccessorProperty AssignmentExpression',
)
/** What can call one of the file's own functions. */
const CALLS = setOf(
  'CallExpression OptionalCallExpression NewExpression TaggedTemplateExpression Decorator',
)

/** Whether a node gives an object or a class a member that the line belongs to. Called by {@link mayRunWhileLoading}. @example isMemberAround(getter, 3) // => true for `get size() {…}` on the lines 2 to 4 */
const isMemberAround = (node: SyntaxNode, line: OneBasedLine): boolean =>
  MEMBERS.has(node.type) &&
  firstLineOf(node) <= line &&
  line <= lastLineOf(node)

/**
 * Tells whether a line of a file can run while the file itself is loaded: it stands outside every function, the file calls something as it loads, which may be the function around the line, or that function is a member of an object or a class, which the file can run without a call.
 *
 * Why it exists: a stop on such a line is only met when the debugger halts before each script of the server runs, and those halts made the first compile of a page about five times slower (a made-up page of 400 modules on a busy computer, 2026-12-31: 64 to 106 s with them, 13 to 20 s with a debugger and no halts, 4 to 12 s without a debugger). A line inside a component or another function that the file only declares runs again with each render, so its stop needs none of them.
 * A function that only another file calls as that one loads gets none either: the preparation window takes a pause for the learner's only while the stop's own file is loaded ({@link isModuleEvaluationStack}).
 * Called by {@link ConfiguredBrowserRun} for the stops of its preparation window.
 * @param text - The file.
 * @param path - Its path, whose extension names the dialect.
 * @param line - The line.
 * @returns `false` only for a line between the first and the last line of the body of a function that is no member, in a file that calls nothing outside its functions; `true` also for a file that cannot be read.
 * @example
 * mayRunWhileLoading('export function Page() {\n  return 1\n}', 'app/page.tsx', 2)    // => false
 * mayRunWhileLoading('export const db = connect()', 'lib/db.ts', 1)                      // => true
 * mayRunWhileLoading('const a = make()\nfunction make() {\n  return 1\n}', 'lib/a.ts', 3) // => true
 */
export function mayRunWhileLoading(
  text: string,
  path: string,
  line: OneBasedLine,
): boolean {
  const program = parsedScriptOf(text, path, 0)
  if (!program) return true
  let isInsideFunction = false
  const waiting = [program]
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    if (CALLS.has(node.type) || isMemberAround(node, line)) return true
    const body = FUNCTIONS.has(node.type) ? partOf(node, 'body') : undefined
    // The first and the last line of a body can hold code around the function too.
    if (body && firstLineOf(body) < line && line < lastLineOf(body))
      isInsideFunction = true
    for (const part of Object.values(node).flat().filter(isNode))
      // What a function does is no part of the load.
      if (part !== body) waiting.push(part)
  }
  return !isInsideFunction
}
