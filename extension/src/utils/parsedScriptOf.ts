import { extname } from 'node:path'

import type * as Babel from '@babel/parser' with { 'resolution-mode': 'import' }

import { SCRIPT_SYNTAX_MAX_DEPTH } from '../constants'
import type { OneBasedLine } from '../domainTypes'

/** The parser itself, for {@link turbopackModuleAt}, which reads a script that ran. Node24 can load this ESM package synchronously; the VSIX build bundles it as CJS. */
export const { parse }: typeof Babel = require('@babel/parser')

/** What a file may hold beside plain JavaScript, by the parser's name for it. */
type Plugins = readonly Babel.ParserPlugin[]

/** A node of a parsed script: its type, its lines, and its parts under the names the parser gives them. */
export type SyntaxNode = {
  type: string
  loc?: { start: { line: OneBasedLine }; end: { line: OneBasedLine } } | null
  [part: string]: unknown
}

/** What every file may hold beside its own dialect: decorators, `accessor` fields, and the imports that wait or give a module's source. */
const COMMON_PLUGINS: Plugins = [
  'decorators-legacy',
  'decoratorAutoAccessors',
  'deferredImportEvaluation',
  'sourcePhaseImports',
  'exportDefaultFrom',
]
/** The dialects a file is tried in, the likeliest first. A cast such as `<Row>value` needs the reading without JSX, types of Flow a reading of their own. */
const TYPED: readonly Plugins[] = [['typescript']]
const TYPED_JSX: readonly Plugins[] = [['typescript', 'jsx']]
const PLAIN: readonly Plugins[] = [
  ['jsx'],
  ['jsx', 'flow'],
  ['typescript', 'jsx'],
]
const ANY: readonly Plugins[] = [...TYPED, ...TYPED_JSX]
const DIALECTS: Readonly<Record<string, readonly Plugins[]>> = {
  '.ts': TYPED,
  '.mts': TYPED,
  '.cts': TYPED,
  '.tsx': TYPED_JSX,
  '.js': PLAIN,
  '.mjs': PLAIN,
  '.cjs': PLAIN,
  '.jsx': PLAIN,
  '.vue': ANY,
  '.svelte': ANY,
  '.astro': ANY,
}
/** Mistakes that leave no doubt about what is written, so the reading behind them holds: names declared twice, words an old or a strict script forbids, an export of nothing. Every other one means that the parser guessed. */
const HARMLESS_MISTAKES: ReadonlySet<string> = new Set([
  'VarRedeclaration',
  'DuplicateExport',
  'DuplicateDefaultExport',
  'DuplicateProto',
  'DuplicateConstructor',
  'ModuleExportUndefined',
  'StrictDelete',
  'StrictWith',
  'StrictFunction',
  'StrictEvalArguments',
  'StrictEvalArgumentsBinding',
  'StrictNumericEscape',
  'StrictOctalLiteral',
  'SloppyFunction',
  'UnexpectedReservedWord',
  'UnsupportedParameterPropertyKind',
  // `const a: string` of a `.d.ts` file.
  'DeclarationMissingInitializer',
])

/** Whether a file can be read as a script at all: JavaScript or TypeScript, alone or inside a component. Called by {@link scriptSyntaxOf}. @example isScriptPath('src/a.vue') // => true */
export const isScriptPath = (path: string): boolean =>
  Object.hasOwn(DIALECTS, extname(path).toLowerCase())

/** Whether a syntax is nested deeper than a number of nodes, looked at one level after the other, so that its depth costs no stack. Called by {@link parsedScriptOf}. @example isDeeperThan(programOf('run(a)'), 3) // => true */
function isDeeperThan(program: SyntaxNode, most: number): boolean {
  let level = [program]
  for (let depth = 1; level.length; depth++) {
    if (depth > most) return true
    level = level.flatMap((node) => Object.values(node).flat().filter(isNode))
  }
  return false
}

/** Reads a text in one dialect. Called by {@link parsedScriptOf}. @returns The program, or `undefined` for a text this dialect cannot read without a guess. */
function programIn(
  text: string,
  plugins: Plugins,
  lineOffset: number,
): SyntaxNode | undefined {
  const options: Babel.ParserOptions = {
    sourceType: 'unambiguous',
    errorRecovery: true,
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
    allowSuperOutsideMethod: true,
    allowUndeclaredExports: true,
    plugins: [...plugins, ...COMMON_PLUGINS],
  }
  try {
    const { program, errors } = parse(
      `${'\n'.repeat(lineOffset)}${text}`,
      options,
    )
    return errors?.some(
      ({ reasonCode }) => !HARMLESS_MISTAKES.has(reasonCode ?? ''),
    )
      ? undefined
      : (program as unknown as SyntaxNode)
  } catch {
    // A text that is no script of this dialect, or one nested deeper than the stack: neither is read.
    return undefined
  }
}

/**
 * Parses a script of JavaScript or TypeScript.
 *
 * Why: a figure of a Wiki says which line calls a function and which draws a component; only a parser tells a call from the same word in a text, a type or the prose of a page.
 * It answers nothing rather than a guess: a text with a mistake that leaves its form in doubt is not read, nor is one nested so deep ({@link SCRIPT_SYNTAX_MAX_DEPTH}) that a reader of its syntax could overflow the stack. So no reader has to look out for either.
 * Called by {@link scriptSyntaxOf} for a file, and for each script of a component file.
 *
 * @param text - The script.
 * @param path - The path of its file, whose extension names the dialect.
 * @param lineOffset - How many lines of the file stand before the script.
 * @returns The program with the lines of the file, or `undefined` for a text that cannot be read.
 * @example
 * parsedScriptOf('run()', 'src/a.ts', 0)?.type // => 'Program'
 * parsedScriptOf('run(', 'src/a.ts', 0)        // => undefined
 */
export function parsedScriptOf(
  text: string,
  path: string,
  lineOffset: number,
): SyntaxNode | undefined {
  for (const plugins of DIALECTS[extname(path).toLowerCase()] ?? []) {
    const program = programIn(text, plugins, lineOffset)
    if (program)
      return isDeeperThan(program, SCRIPT_SYNTAX_MAX_DEPTH)
        ? undefined
        : program
  }
  return undefined
}

/** Whether a value is a node of a parsed script. Called by the readers of its parts. @example isNode({ type: 'Identifier' }) // => true */
export const isNode = (value: unknown): value is SyntaxNode =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as SyntaxNode).type === 'string'
/** A part of a node that is one node. Called by {@link scriptSyntaxOf} and its parts. @example partOf(call, 'callee')?.type // => 'Identifier' */
export const partOf = (
  node: SyntaxNode | undefined,
  name: string,
): SyntaxNode | undefined => {
  const part = node?.[name]
  return isNode(part) ? part : undefined
}
/** A part of a node that is a list of nodes; its holes (`[a, , b]`) are left out. Called by {@link scriptSyntaxOf} and its parts. @example partsOf(call, 'arguments').length // => 2 */
export const partsOf = (
  node: SyntaxNode | undefined,
  name: string,
): SyntaxNode[] => {
  const parts = node?.[name]
  return Array.isArray(parts) ? parts.filter(isNode) : []
}
/** A part of a node that is a text, such as the name of an identifier. Called by {@link scriptSyntaxOf} and its parts. @example wordOf(identifier, 'name') // => 'load' */
export const wordOf = (
  node: SyntaxNode | undefined,
  name: string,
): string | undefined => {
  const word = node?.[name]
  return typeof word === 'string' ? word : undefined
}
/** The line a node begins on, counted from 1. Called by {@link scriptSyntaxOf} and its parts. @example firstLineOf(node) // => 3 */
export const firstLineOf = (node: SyntaxNode): number =>
  node.loc?.start.line ?? 1
/** The line a node ends on, counted from 1. Called by {@link scriptSyntaxOf} and its parts. @example lastLineOf(node) // => 9 */
export const lastLineOf = (node: SyntaxNode): number => node.loc?.end.line ?? 1
