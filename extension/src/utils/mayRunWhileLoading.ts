import type { OneBasedLine } from '../domainTypes'

import {
  firstLineOf,
  isNode,
  lastLineOf,
  parsedScriptOf,
  partOf,
  wordOf,
  type SyntaxNode,
} from './parsedScriptOf'

const setOf = (words: string): ReadonlySet<string> => new Set(words.split(' '))
const FUNCTIONS = setOf(
  'FunctionDeclaration FunctionExpression ArrowFunctionExpression',
)
/** What leaves the value inside it as it is. */
const CASTS = setOf(
  'TSAsExpression TSSatisfiesExpression TSNonNullExpression TypeCastExpression',
)
const NAMES = setOf('Identifier JSXIdentifier')
/** Where a name stands without anything running or being handed on: types, the heads of an overloaded function, and `export { name }`. */
const IDLE = setOf(
  'TSTypeQuery TSTypeReference TSDeclareFunction ExportSpecifier',
)

/** A function that a file declares, and that runs only once something uses its name. */
type DeclaredFunction = {
  /** Absent for a default export without a name, which its own file cannot use. */
  name: string | undefined
  code: SyntaxNode
}

/** Gives a value without the casts around it. Called by {@link declaredFunctionOf} and {@link runningPartsOf}. @example uncast(node)?.type // => 'ArrowFunctionExpression' for `(() => 1) as Load` */
const uncast = (value: SyntaxNode | undefined): SyntaxNode | undefined =>
  value && CASTS.has(value.type) ? uncast(partOf(value, 'expression')) : value

/**
 * Gives the function that a node declares and does nothing else with: `function f() {}`, `const f = () => {}`, or a default export.
 * Called by {@link mayRunWhileLoading}. Every other function is a value that is handed on: an argument, a member, what is called at once, what a pattern takes apart (`const { length = first() } = () => {}`, whose defaults and computed keys run at once).
 * @param node - A node of the file.
 * @returns The function with its name; `undefined` for any other node.
 * @example declaredFunctionOf(node)?.name // => 'Shop' for `export default function Shop() {}`
 */
function declaredFunctionOf(node: SyntaxNode): DeclaredFunction | undefined {
  const value =
    node.type === 'VariableDeclarator' &&
    partOf(node, 'id')?.type === 'Identifier'
      ? partOf(node, 'init')
      : node.type === 'ExportDefaultDeclaration'
        ? partOf(node, 'declaration')
        : node.type === 'FunctionDeclaration'
          ? node
          : undefined
  const code = uncast(value)
  return code && FUNCTIONS.has(code.type)
    ? { name: wordOf(partOf(node, 'id') ?? partOf(code, 'id'), 'name'), code }
    : undefined
}

const partsIn = (node: SyntaxNode): SyntaxNode[] =>
  Object.values(node).flat().filter(isNode)

/**
 * Gives the parts of a node that run, or hand something on, when the node does.
 * Called by {@link mayRunWhileLoading}.
 * @param node - A node that declares no function.
 * @returns All its parts but two names that reach nobody: the one that is the default export, and the one that only gets a property (`Shop.displayName = 'Shop'`).
 * @example runningPartsOf(node) // => [] for `export default Shop`
 */
function runningPartsOf(node: SyntaxNode): SyntaxNode[] {
  const isNameExported =
    node.type === 'ExportDefaultDeclaration' &&
    uncast(partOf(node, 'declaration'))?.type === 'Identifier'
  if (IDLE.has(node.type) || isNameExported) return []
  const target =
    node.type === 'AssignmentExpression' ? partOf(node, 'left') : undefined
  const owner = target && partOf(target, 'object')
  if (!target || owner?.type !== 'Identifier') return partsIn(node)
  return [...partsIn(node), ...partsIn(target)].filter(
    (part) => part !== target && part !== owner,
  )
}

/**
 * Tells whether a line of a file can run while the file itself is loaded. It cannot only where it stands inside a function that nothing outside the functions reaches: whose name the code that runs with the load does not use, neither for a call nor to hand it on. An export is no use, and a component that another function of the file draws is not reached by it.
 *
 * Why it exists: a stop on such a line is only met when the debugger halts before each script of the server runs, and those halts made the first compile of a page about five times slower (a made-up page of 400 modules on a busy computer, 2026-12-31: 64 to 106 s with them, 13 to 20 s with a debugger and no halts, 4 to 12 s without a debugger). A line inside a component or another function that the file only declares runs again with each render, so its stop needs none of them.
 * It asks for the way to the function and not for the ways a function can be called (a getter, an iterator, a decorator, a template), so one that is not known here costs time and no stop.
 * A function that only another file calls as that one loads gets none either: the preparation window takes a pause for the learner's only while the stop's own file is loaded ({@link isModuleEvaluationStack}).
 * Called by {@link ConfiguredBrowserRun} for the stops of its preparation window.
 * @param text - The file.
 * @param path - Its path, whose extension names the dialect.
 * @param line - The line.
 * @returns `false` only for a line between the first and the last line of the body of such a function; `true` also for a file that cannot be read.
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
  let unreached: DeclaredFunction[] = []
  const usedNames = new Set<string>()
  // What runs with the load. A function whose name is used in it joins with all its parts, so what that one uses is found too.
  const running = [program]
  for (let node = running.pop(); node; node = running.pop()) {
    const declared = declaredFunctionOf(node)
    const name = NAMES.has(node.type) ? wordOf(node, 'name') : undefined
    if (name !== undefined) usedNames.add(name)
    if (declared) unreached.push(declared)
    else running.push(...runningPartsOf(node))
    // Asked at both ends: a function can be used before the line that declares it, and after.
    if (!declared && name === undefined) continue
    const isReached = (other: DeclaredFunction): boolean =>
      other.name !== undefined && usedNames.has(other.name)
    for (const { code } of unreached.filter(isReached))
      running.push(...partsIn(code))
    unreached = unreached.filter((other) => !isReached(other))
  }
  // The first and the last line of a body can hold code around the function too.
  return !unreached.some(({ code }) => {
    const body = partOf(code, 'body')
    return body && firstLineOf(body) < line && line < lastLineOf(body)
  })
}
