import { TURBOPACK_SCRIPT_LIMIT_BYTES } from '../constants'

import { layerOfTurbopack } from './layerOfTurbopack'
import {
  isNode,
  parse,
  partOf,
  partsOf,
  wordOf,
  type SyntaxNode,
} from './parsedScriptOf'
import {
  isWithin,
  offsetOfPlace,
  placedTextOf,
  type GeneratedPlace,
  type PlacedText,
  type TextRange,
} from './placedText'
import { turbopackModuleNameOf } from './turbopackModuleNameOf'
import { refusedPause, type TurbopackRefusal } from './turbopackRefusal'

/** A module of a Turbopack chunk: one file compiled for one layer. A chunk can hold the same file twice, so its range tells it from its copy. */
export type TurbopackModule = NonNullable<
  ReturnType<typeof turbopackModuleNameOf>
> & {
  /** The whole name in front of its code. */
  name: string
  /** The layer in Codebook's words. */
  layer: NonNullable<ReturnType<typeof layerOfTurbopack>>
  /** Where the function that holds its code stands in the script. */
  range: TextRange
  /** Where the innermost statement around the asked place stands. */
  statement: TextRange
}

/** One entry of a chunk's list: the names in front of a function, and where the function stands. */
type ListedModule = { names: readonly unknown[]; range: TextRange }

/** A chunk that was parsed once: its text and its list of modules. Without the parsed code, which takes many times the room of the text. */
export type TurbopackChunk = {
  script: PlacedText
  modules: readonly ListedModule[]
}

/** Whether a node is a function written as an expression, as every module's code is. */
const isFunction = (node: SyntaxNode | undefined): node is SyntaxNode =>
  node?.type === 'ArrowFunctionExpression' ||
  node?.type === 'FunctionExpression'

/** Gives where a node stands. The parser counts offsets as a string does. */
const rangeOf = ({ start, end }: SyntaxNode): TextRange => ({
  start: Number(start),
  end: Number(end),
})

/** Parses a script that ran, or a function of it. V8 has run it, so what the parser holds against it and still reads is a rule that V8 does not have. */
function programOf(scriptText: string): SyntaxNode | undefined {
  try {
    const { program } = parse(scriptText, {
      sourceType: 'script',
      errorRecovery: true,
    })
    return isNode(program) ? program : undefined
  } catch {
    // Not JavaScript that this parser knows, or nested deeper than its stack.
    return undefined
  }
}

/** Gives the statements inside `(() => { … })()`, in which Turbopack puts code to make it strict; `undefined` for anything else. */
function statementsCalledAtOnce(
  node: SyntaxNode | undefined,
): readonly SyntaxNode[] | undefined {
  if (node?.type !== 'CallExpression' || partsOf(node, 'arguments').length > 0)
    return undefined
  const called = partOf(node, 'callee')
  return isFunction(called)
    ? partsOf(partOf(called, 'body'), 'body')
    : undefined
}

/** Gives the items of a list: an array's, or of an object, as Next wrote it before 15.5, each name and the function behind it. `undefined` for another node. */
function itemsOf(
  node: SyntaxNode | undefined,
): readonly SyntaxNode[] | undefined {
  if (node?.type === 'ObjectExpression')
    return partsOf(node, 'properties').flatMap(({ key, value }) =>
      [key, value].filter(isNode),
    )
  return node?.type === 'ArrayExpression'
    ? partsOf(node, 'elements')
    : undefined
}

/** Gives the name behind the last dot: `push` of `list.push`. */
const memberNameOf = (node: SyntaxNode | undefined): string | undefined =>
  wordOf(partOf(node, 'property'), 'name')

/**
 * Gives the list of modules that a statement hands over: `module.exports = [ … ]` in the server, `(globalThis.TURBOPACK || …).push([script, … ])` in the page, whose first item names the script.
 */
function listOf(statement: SyntaxNode): readonly SyntaxNode[] | undefined {
  const expression = partOf(statement, 'expression')
  if (memberNameOf(partOf(expression, 'left')) === 'exports')
    return itemsOf(partOf(expression, 'right'))
  return memberNameOf(partOf(expression, 'callee')) === 'push'
    ? itemsOf(partsOf(expression, 'arguments')[0])?.slice(1)
    : undefined
}

/** Gives the list that stands in a list as its first item: the strict modules, `(() => { return [ … ] })()`, or the object of an older page chunk. */
const listInFrontOf = (
  items: readonly SyntaxNode[],
): readonly SyntaxNode[] | undefined =>
  itemsOf(partOf(statementsCalledAtOnce(items[0])?.[0], 'argument')) ??
  itemsOf(items[0])

/** Whether a node is a module's name: a text, or the number that a build without names gives. */
const isModuleId = ({ type }: SyntaxNode): boolean =>
  type === 'StringLiteral' || type === 'NumericLiteral'

/** Reads a list in a row: one or more names, then the function they name, and so on. Called by {@link modulesOf}. */
function modulesInRow(
  items: readonly SyntaxNode[],
): readonly ListedModule[] | undefined {
  const modules: ListedModule[] = []
  let names: unknown[] = []
  for (const item of items)
    if (isModuleId(item)) names.push(item.value)
    else if (isFunction(item) && names.length > 0) {
      modules.push({ names, range: rangeOf(item) })
      names = []
    } else return undefined
  return names.length === 0 ? modules : undefined
}

/**
 * Reads the list of a chunk as Turbopack's runtime does (`installCompressedModuleFactories`): modules in a row, and in front of them, where there is one, a list of the same kind.
 * @returns The modules; `undefined` for a list with anything else in it.
 */
function modulesOf(
  items: readonly SyntaxNode[],
): readonly ListedModule[] | undefined {
  const listInFront = listInFrontOf(items)
  if (!listInFront) return modulesInRow(items)
  const inFront = modulesInRow(listInFront)
  const behind = modulesInRow(items.slice(1))
  return inFront && behind && [...inFront, ...behind]
}

/** Lists the modules of a chunk. @returns `undefined` for a script that is no chunk of a known form. */
function modulesOfChunk(
  program: SyntaxNode,
): readonly ListedModule[] | undefined {
  const lists = partsOf(program, 'body')
    .flatMap(
      (statement) =>
        statementsCalledAtOnce(partOf(statement, 'expression')) ?? [statement],
    )
    .flatMap((statement) => {
      const items = listOf(statement)
      return items ? [items] : []
    })
  return lists.length === 1 ? modulesOf(lists[0]!) : undefined
}

/** Whether a script is one module alone, which Next evaluates after an edit: `(context) => { … }`, in the server inside `(require) => …`. */
function isHotUpdate(program: SyntaxNode): boolean {
  const statements = partsOf(program, 'body')
  return (
    statements.length === 1 && isFunction(partOf(statements[0], 'expression'))
  )
}

/** Moves a range by a number of places. @example shifted({ start: 1, end: 4 }, 10) // => { start: 11, end: 14 } */
const shifted = ({ start, end }: TextRange, by: number): TextRange => ({
  start: start + by,
  end: end + by,
})

/** Finds the innermost statement around an offset of a module; the module's whole function where there is none. The function alone is parsed again: it is small beside its chunk. */
function statementAt(
  { text }: PlacedText,
  range: TextRange,
  offset: number,
): TextRange {
  // A function is no statement by itself; in parentheses it is an expression.
  const inFunction = offset - range.start + 1
  let statement = range
  let node = programOf(`(${text.slice(range.start, range.end)})`)
  while (node) {
    if (/(?:Statement|Declaration)$/.test(node.type) && node.start !== 0)
      statement = shifted(rangeOf(node), range.start - 1)
    node = Object.values(node)
      .flat()
      .filter(isNode)
      .find((part) => isWithin(rangeOf(part), inFunction))
  }
  return statement
}

/** Reads the module of a list's entry, whose code holds the offset. Called by {@link turbopackModuleAt}. */
function moduleOf(
  { names, range }: ListedModule,
  script: PlacedText,
  offset: number,
): { kind: 'module'; module: TurbopackModule } | TurbopackRefusal {
  const [name] = names
  if (names.length > 1)
    return refusedPause('merged-module', `One function is ${names.join(', ')}`)
  const parts =
    typeof name === 'string' ? turbopackModuleNameOf(name) : undefined
  if (typeof name !== 'string' || !parts)
    return refusedPause('module-name-unreadable', `Module ${String(name)}`)
  const layer = layerOfTurbopack(parts.turbopackLayer)
  if (!layer) return refusedPause('layer-unknown', `Module ${name}`)
  return {
    kind: 'module',
    module: {
      ...parts,
      name,
      layer,
      range,
      statement: statementAt(script, range, offset),
    },
  }
}

/**
 * Reads the list of modules of a Turbopack chunk.
 *
 * Why it exists: Turbopack puts many modules into one script, and one file can be there twice, once for each layer. Neither the script's address nor the nearest name before a place tells which one ran, and the learner's own code can hold a text that looks like a name. So the script is parsed, once for all pauses in it.
 * Called by {@link turbopackScriptOf} the first time a script is asked about.
 * @param scriptText - The script as it ran (`Debugger.getScriptSource`).
 * @param limitBytes - How large a script is read; a test hands in its own.
 * @returns The chunk, or the reason why it is none that is known.
 * @example
 * const read = turbopackChunkOf(scriptText)
 * if (read.kind === 'chunk') read.chunk.modules.length // => 12
 */
export function turbopackChunkOf(
  scriptText: string,
  limitBytes = TURBOPACK_SCRIPT_LIMIT_BYTES,
): { kind: 'chunk'; chunk: TurbopackChunk } | TurbopackRefusal {
  const bytes = Buffer.byteLength(scriptText)
  if (bytes > limitBytes)
    return refusedPause('script-too-large', `${bytes} bytes`)
  const program = programOf(scriptText)
  if (!program) return refusedPause('script-unreadable', `${bytes} bytes`)
  if (isHotUpdate(program))
    return refusedPause('hot-update', 'The script is one module alone')
  const modules = modulesOfChunk(program)
  return modules
    ? { kind: 'chunk', chunk: { script: placedTextOf(scriptText), modules } }
    : refusedPause('not-a-chunk', 'The script lists no modules')
}

/**
 * Says which module of a Turbopack chunk a paused place is in: the one whose function holds the place.
 * Called at each pause of a Turbopack run, by {@link bundleOfTurbopackChunk}.
 * @param chunk - The chunk, from {@link turbopackChunkOf}.
 * @param place - The paused place, zero-based, as V8 names it.
 * @returns The module, or the reason why none is known.
 * @example
 * const found = turbopackModuleAt(chunk, { line: 18, column: 4 })
 * if (found.kind === 'module') found.module.path // => 'app/orders/page.tsx'
 */
export function turbopackModuleAt(
  { script, modules }: TurbopackChunk,
  place: GeneratedPlace,
): { kind: 'module'; module: TurbopackModule } | TurbopackRefusal {
  const offset = offsetOfPlace(script, place)
  if (offset === undefined)
    return refusedPause(
      'no-module',
      'The script does not have the paused place',
    )
  const listed = modules.find(({ range }) => isWithin(range, offset))
  return listed
    ? moduleOf(listed, script, offset)
    : refusedPause('no-module', `Offset ${offset} is in no module`)
}
