import type { OneBasedLine } from '../domainTypes'

import {
  firstLineOf,
  isNode,
  lastLineOf,
  partOf,
  partsOf,
  wordOf,
  type SyntaxNode,
} from './parsedScriptOf'
import { placedScriptsOf } from './placedScriptsOf'
import {
  isCall,
  isMember,
  memberWordOf,
  unwrapped,
  writtenNameOf,
} from './scriptNames'

/** The lines a script says something on: those of its names, and those of the calls and results that matter, each with the lines it stands under. */
type ScriptLevels = {
  /** The lines on which something with a name begins. */
  names: ReadonlySet<number>
  /** The lines the names alone need: the names and what they stand in. */
  named: ReadonlySet<number>
  /** The lines the calls that matter need, beside those. */
  called: ReadonlySet<number>
}
/** What stands around a node: the lines that show it, from outside in. */
type Around = {
  /** The first line of each statement, member and block around it. */
  firsts: readonly number[]
  /** The whole heads of the blocks around it: from the first line to the brace. */
  heads: readonly number[]
  /** The line on which the statement, the member or the argument it belongs to begins. */
  itemLine: number
}

const setOf = (words: string): ReadonlySet<string> => new Set(words.split(' '))
const FUNCTION_VALUES = setOf(
  'FunctionExpression ArrowFunctionExpression ClassExpression',
)
/** Declarations that always have a name a reader looks for. */
const NAMED = setOf(
  'FunctionDeclaration ClassDeclaration ClassMethod ClassPrivateMethod ObjectMethod TSInterfaceDeclaration TSTypeAliasDeclaration TSEnumDeclaration TSModuleDeclaration',
)
/** Members that have a name when they hold a function. */
const HOLDING = setOf(
  'ClassProperty ClassPrivateProperty ClassAccessorProperty ObjectProperty',
)
/** The nodes whose braces hold others, so a line inside is read with their head. */
const BLOCKS = setOf(
  'BlockStatement ClassBody ObjectExpression TSModuleBlock TSInterfaceBody StaticBlock',
)
/** The parts of a node that begin something of their own: a statement, a member, an argument. */
const ITEMS = setOf(
  'body properties arguments elements declaration cases consequent handler',
)
/** Blocks that begin on a line of their own behind another one: `} else {`, `} finally {`. */
const LATER_BLOCKS = setOf('alternate finalizer')
/** Calls that belong to the language. */
const LANGUAGE_CALLS = setOf('parseInt parseFloat isNaN isFinite require super')
/** What stands in a node that is no code. */
const NO_CODE = setOf(
  'loc extra leadingComments trailingComments innerComments typeAnnotation returnType typeParameters typeArguments implements',
)

/** Whether a call hands its function a name of its own: `const send = useCallback(() => …)`. What a list makes of its items (`rows.map(`) is no function. Called by {@link holdsFunction}. */
function givesFunction(value: SyntaxNode): boolean {
  if (!isCall(value)) return false
  const callee = unwrapped(partOf(value, 'callee') ?? value)
  const holder = partOf(callee, 'object')
  const isOfLibrary =
    !isMember(callee) || /^[A-Z]/.test(wordOf(holder, 'name') ?? '')
  return (
    isOfLibrary &&
    partsOf(value, 'arguments').some(({ type }) => FUNCTION_VALUES.has(type))
  )
}
/** Whether a value is a function or a class, or the result of a call that is given one. Called by {@link isNamed}. */
function holdsFunction(value: SyntaxNode | undefined): boolean {
  if (!value) return false
  const bare = unwrapped(value)
  return FUNCTION_VALUES.has(bare.type) || givesFunction(bare)
}
/** Whether a node begins something a reader knows by its name. Called by the walk. @param isExported - Whether the module gives it to others. */
function isNamed(node: SyntaxNode, isExported: boolean): boolean {
  if (NAMED.has(node.type)) return true
  if (HOLDING.has(node.type)) return holdsFunction(partOf(node, 'value'))
  if (node.type === 'VariableDeclaration')
    return (
      isExported ||
      partsOf(node, 'declarations').some((one) =>
        holdsFunction(partOf(one, 'init')),
      )
    )
  if (node.type === 'AssignmentExpression')
    return holdsFunction(partOf(node, 'right'))
  if (node.type === 'FunctionExpression')
    return partOf(node, 'id') !== undefined
  return node.type === 'ExportDefaultDeclaration'
}
/** The name others call something by. Called by {@link ownNamesIn}. */
function calledNameOf(node: SyntaxNode): string | undefined {
  const key = partOf(node, 'id') ?? partOf(node, 'key')
  const left = partOf(node, 'left')
  if (key?.type === 'PrivateName')
    return `#${wordOf(partOf(key, 'id'), 'name') ?? ''}`
  if (left && isMember(left)) return memberWordOf(left)
  return wordOf(key, 'name') ?? wordOf(left, 'name')
}
/** The nodes a node holds, each with the part it stands in. Called by the walks. */
const heldBy = (node: SyntaxNode): [string, SyntaxNode][] =>
  Object.entries(node).flatMap(([part, value]) =>
    NO_CODE.has(part)
      ? []
      : [value]
          .flat()
          .filter(isNode)
          .map((held): [string, SyntaxNode] => [part, held]),
  )
/** Collects the names of a script's own functions and classes. Called by {@link scriptLevelsOf}. */
function ownNamesIn(node: SyntaxNode, names: Set<string>): void {
  const isValue =
    node.type === 'VariableDeclarator' && holdsFunction(partOf(node, 'init'))
  const name = calledNameOf(node)
  if (name !== undefined && (isValue || isNamed(node, false))) names.add(name)
  for (const [, held] of heldBy(node)) ownNamesIn(held, names)
}
/** The names a script takes from other modules. Called by {@link scriptLevelsOf}. */
const importedNamesIn = (program: SyntaxNode): string[] =>
  partsOf(program, 'body').flatMap((statement) =>
    statement.type === 'ImportDeclaration'
      ? partsOf(statement, 'specifiers').map(
          (specifier) => wordOf(partOf(specifier, 'local'), 'name') ?? '',
        )
      : partsOf(statement, 'declarations').flatMap((one) => {
          const init = partOf(one, 'init')
          const isRequired =
            init &&
            wordOf(partOf(unwrapped(init), 'callee'), 'name') === 'require'
          return isRequired ? [wordOf(partOf(one, 'id'), 'name') ?? ''] : []
        }),
  )
/** The line a reader finds the name of a node on: behind its decorators. Called by the walk. */
const nameLineOf = (node: SyntaxNode): number =>
  partsOf(node, 'decorators').length
    ? firstLineOf(partOf(node, 'id') ?? partOf(node, 'key') ?? node)
    : firstLineOf(node)
/** All lines from one to another. Called by the walk. @example linesFrom(3, 5) // => [3, 4, 5] */
const linesFrom = (first: number, last: number): number[] =>
  Array.from({ length: Math.max(0, last - first + 1) }, (_no, at) => first + at)

/** The last line of an arrow function's head, whose result stands behind it without a brace. Called by {@link lastHeadLineOf}. */
function arrowLineOf(arrow: SyntaxNode, body: SyntaxNode): number {
  const last = partOf(arrow, 'returnType') ?? partsOf(arrow, 'params').at(-1)
  const line = last ? lastLineOf(last) : firstLineOf(arrow)
  // Parameters on lines of their own leave the `) =>` to the next one.
  const isApart = line > firstLineOf(arrow) && line < firstLineOf(body)
  return isApart ? line + 1 : line
}
/** The line the head of a node ends on: that of its brace, or of its arrow. Called by the walk. @returns `undefined` for a node that holds no others under a head. */
function lastHeadLineOf(node: SyntaxNode): number | undefined {
  const body = partOf(node, 'body')
  if (node.type === 'ArrowFunctionExpression' && body && !BLOCKS.has(body.type))
    return arrowLineOf(node, body)
  if (node.type === 'SwitchStatement')
    return lastLineOf(partOf(node, 'discriminant') ?? node)
  return BLOCKS.has(node.type) ? firstLineOf(node) : undefined
}
/** The function or the block something with a name holds. Called by {@link headEndOf}. */
const heldFunctionOf = (node: SyntaxNode): SyntaxNode | undefined =>
  partOf(node, 'body') ??
  partOf(partsOf(node, 'declarations')[0], 'init') ??
  partOf(node, 'value') ??
  partOf(node, 'right') ??
  partOf(node, 'declaration')
/** The last line of the head of something with a name. Called by the walk. */
function headEndOf(node: SyntaxNode): number {
  const held = heldFunctionOf(node)
  const inner = held && unwrapped(held)
  if (!inner) return firstLineOf(node)
  const own = lastHeadLineOf(inner)
  if (own !== undefined) return own
  const isFunction = FUNCTION_VALUES.has(inner.type)
  return isFunction ? headEndOf(inner) : firstLineOf(node)
}

/** What a call runs, where that is a name: the callee, the tag of a template, or the component of an element. Called by the walk. */
function runBy(node: SyntaxNode): SyntaxNode | undefined {
  if (node.type === 'JSXOpeningElement') return partOf(node, 'name')
  if (node.type === 'TaggedTemplateExpression') return partOf(node, 'tag')
  const isRun = isCall(node) || node.type === 'NewExpression'
  return isRun ? partOf(node, 'callee') : undefined
}

/** Walks through one script and notes its lines. Called by {@link scriptLevelsOf}. */
class LevelReader {
  readonly names = new Set<number>()
  readonly named = new Set<number>()
  readonly called = new Set<number>()

  constructor(
    private readonly own: ReadonlySet<string>,
    private readonly imported: ReadonlySet<string>,
  ) {}

  /** Whether a call goes to a function that matters: one of the file, one of another module, or one that a bare name holds, such as a callback. */
  private doesMatter(node: SyntaxNode): boolean {
    const written = writtenNameOf(node)
    if (!written) return false
    const words = written.name.replaceAll('()', '').split('.')
    const [first = ''] = words
    const isBare = words.length === 1 && !/^[A-Z]/.test(first)
    // An element of the page (`<label>`) calls nothing, and any other one is a component.
    if (node.type.startsWith('JSX')) return !isBare
    return this.isKnown(words) || (isBare && !LANGUAGE_CALLS.has(first))
  }

  /** Whether a called name is one of the file, or begins with one of another module. */
  private isKnown(words: readonly string[]): boolean {
    return this.own.has(words.at(-1) ?? '') || this.imported.has(words[0] ?? '')
  }

  private show(line: OneBasedLine, { firsts, heads }: Around): void {
    for (const shown of [line, ...firsts, ...heads]) this.called.add(shown)
  }

  private readName(node: SyntaxNode, around: Around): void {
    const line = nameLineOf(node)
    this.names.add(line)
    for (const shown of [line, ...around.firsts]) this.named.add(shown)
    for (const shown of linesFrom(line, headEndOf(node))) this.called.add(shown)
  }

  /** What stands around the parts of a node that has a block: its head goes from the line it begins on to the brace. */
  private insideOf(node: SyntaxNode, around: Around): Around {
    const brace = lastHeadLineOf(node)
    if (brace === undefined) return around
    return {
      ...around,
      firsts: [...around.firsts, around.itemLine],
      heads: [...around.heads, ...linesFrom(around.itemLine, brace)],
    }
  }

  /** Where a part of a node begins something of its own, its first line leads to what stands in it. */
  private aroundPart(part: string, held: SyntaxNode, around: Around): Around {
    // The braces of a function belong to its head.
    const isOwnItem = LATER_BLOCKS.has(part) || !BLOCKS.has(held.type)
    if (!isOwnItem || !(ITEMS.has(part) || LATER_BLOCKS.has(part)))
      return around
    const line = nameLineOf(held)
    return { ...around, itemLine: line, firsts: [...around.firsts, line] }
  }

  visit(node: SyntaxNode, around: Around, isExported = false): void {
    if (node.type === 'ImportDeclaration') return
    if (isNamed(node, isExported)) this.readName(node, around)
    const run = runBy(node)
    if (run && this.doesMatter(run)) this.show(lineOfWord(run), around)
    if (/^(?:Return|Throw)Statement$/.test(node.type))
      this.show(firstLineOf(node), around)
    const inside = this.insideOf(node, around)
    for (const [part, held] of heldBy(node))
      this.visit(
        held,
        this.aroundPart(part, held, inside),
        node.type === 'ExportNamedDeclaration',
      )
  }
}
/** The line the last word of a called name stands on. Called by {@link LevelReader}. */
function lineOfWord(node: SyntaxNode): number {
  const value = unwrapped(node)
  return firstLineOf(
    (isMember(value) ? partOf(value, 'property') : undefined) ?? value,
  )
}

/**
 * Tells which lines of a JavaScript or TypeScript source show its names, and which its calls that matter, what a function gives back and what it throws, each with the lines they stand under.
 *
 * Called by {@link sourceLevelsOf}.
 * @param lines - The source's lines.
 * @param path - Its path.
 * @returns The lines, counted from 1; `undefined` for a source that cannot be read without a guess.
 * @example [...scriptLevelsOf(['const area = (a) =>', '  size(a)'], 'src/a.ts')!.called] // => [2, 1]
 */
export function scriptLevelsOf(
  lines: readonly string[],
  path: string,
): ScriptLevels | undefined {
  const scripts = placedScriptsOf(lines, path)
  if (!scripts) return undefined
  const own = new Set<string>()
  for (const { program } of scripts) ownNamesIn(program, own)
  const reader = new LevelReader(
    own,
    new Set(scripts.flatMap(({ program }) => importedNamesIn(program))),
  )
  for (const { program } of scripts)
    for (const statement of partsOf(program, 'body')) {
      const line = nameLineOf(statement)
      reader.visit(statement, { firsts: [line], heads: [], itemLine: line })
    }
  return reader
}
