import type { ShownWords } from './createShownWords'
import type { TextRange } from './maskedSource'
import {
  isNode,
  partOf,
  partsOf,
  wordOf,
  type SyntaxNode,
} from './parsedScriptOf'
import type { PlacedScript } from './placedScriptsOf'
import { TYPE_BINDING, type TypeShape, type WrittenType } from './writtenType'

/** What the nodes of a written type say about the words in it, each by the place it begins at. */
type TypeFacts = {
  /** The names of other types. */
  names: Map<number, { name: string; binding: number; list: SyntaxNode[] }>
  /** The texts that name a field. */
  keys: Set<number>
  /** The ends of members that only the end of a line parts from the next. */
  stops: Set<number>
}
/** Where the walk through a written type stands. */
type TypePlace = {
  /** How closely what stands around binds. */
  binding: number
  /** The names that stand for something inside this type alone: `<T>(one: T) => T`. */
  bound: ReadonlySet<string>
  /** Whether a text here names a field. */
  isKey: boolean
}

/** The words of a written type: a comment, a text, a name or a number, blanks, or a sign. */
const TYPE_WORD =
  /(\/\/[^\n]*|\/\*[^]*?\*\/|\s+)|("(?:\\[^]|[^"\\])*"|'(?:\\[^]|[^'\\])*'|`(?:\\[^]|[^`\\])*`)|([\p{L}_$#][\w$\u0080-\uffff]*)|(\d[\w.]*)|[^]/gu
/** The types that take the names of fields, each with the place of those names in its list. */
const KEYED_TYPES: ReadonlySet<string> = new Set(['Omit', 'Pick'])
/** How closely a node binds the types in its parts; every other part stands by itself. */
const PART_BINDING: Readonly<Record<string, number>> = {
  'TSArrayType elementType': TYPE_BINDING.single,
  'TSIndexedAccessType objectType': TYPE_BINDING.single,
  'TSOptionalType typeAnnotation': TYPE_BINDING.single,
  'TSTypeOperator typeAnnotation': TYPE_BINDING.operator,
  'TSIntersectionType types': TYPE_BINDING.both,
  'TSUnionType types': TYPE_BINDING.choice,
  'TSConditionalType checkType': TYPE_BINDING.choice,
  'TSConditionalType extendsType': TYPE_BINDING.choice,
}
/** How closely the parts of a type hold together, by its node; every other type is one piece. */
const OWN_BINDING: Readonly<Record<string, number>> = {
  TSFunctionType: TYPE_BINDING.open,
  TSConstructorType: TYPE_BINDING.open,
  TSConditionalType: TYPE_BINDING.open,
  TSTypePredicate: TYPE_BINDING.open,
  TSUnionType: TYPE_BINDING.choice,
  TSIntersectionType: TYPE_BINDING.both,
  TSTypeOperator: TYPE_BINDING.operator,
  TSInferType: TYPE_BINDING.operator,
}
/** Parts of a node that hold no type: places, comments, and the name of a member. */
const NO_TYPE = new Set([
  'loc',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
  'typeName',
  'key',
  'exprName',
])

/** The name a type is written with: `types.Ship`. Called by {@link createTypeWriter} and {@link scriptTypesOf}. @returns `undefined` for a type without one. @example typeNameOf(reference) // => 'types.Ship' */
export function typeNameOf(node: SyntaxNode | undefined): string | undefined {
  if (!node) return undefined
  if (node.type === 'Identifier') return wordOf(node, 'name')
  const left = typeNameOf(partOf(node, 'left') ?? partOf(node, 'object'))
  const right = typeNameOf(partOf(node, 'right') ?? partOf(node, 'property'))
  return left === undefined || right === undefined
    ? undefined
    : `${left}.${right}`
}
/** The types a type is given. Called by {@link createTypeWriter} and {@link scriptTypesOf}. @example typesGivenTo(reference).length // => 1 */
export const typesGivenTo = (
  node: SyntaxNode,
  part = 'typeArguments',
): SyntaxNode[] => partsOf(partOf(node, part), 'params')
/** The names of the parameters a node declares. Called by {@link namesBoundBy} and {@link scriptTypesOf}. @example parameterNodesOf(interfaceNode).length // => 1 */
export const parameterNodesOf = (node: SyntaxNode): SyntaxNode[] =>
  partsOf(partOf(node, 'typeParameters'), 'params')
/** The nodes the parts of a node hold, each with the name of its part. Called by the walks below. */
const typePartsOf = (node: SyntaxNode): [string, SyntaxNode[]][] =>
  Object.entries(node).flatMap(([name, value]): [string, SyntaxNode[]][] => {
    if (NO_TYPE.has(name)) return []
    const nodes = (Array.isArray(value) ? value : [value]).filter(isNode)
    return nodes.length ? [[name, nodes]] : []
  })
/** The names `infer` gives inside a node. Called by {@link namesBoundBy}. */
const inferredNamesIn = (node: SyntaxNode | undefined): string[] => {
  if (!node) return []
  const own =
    node.type === 'TSInferType'
      ? [typeNameOf(partOf(partOf(node, 'typeParameter'), 'name')) ?? '']
      : []
  return [
    ...own,
    ...typePartsOf(node).flatMap(([, nodes]) => nodes.flatMap(inferredNamesIn)),
  ]
}
/** The names that stand for something inside a node alone. Called by {@link createTypeWriter}. @example namesBoundBy(functionType) // => ['T'] for `<T>(one: T) => T` */
const namesBoundBy = (node: SyntaxNode): string[] => [
  ...parameterNodesOf(node).map(
    (parameter) => typeNameOf(partOf(parameter, 'name')) ?? '',
  ),
  ...(node.type === 'TSMappedType'
    ? [typeNameOf(partOf(node, 'key')) ?? '']
    : []),
  ...(node.type === 'TSConditionalType'
    ? inferredNamesIn(partOf(node, 'extendsType'))
    : []),
]

/** Writes the types of one script. */
export type TypeWriter = {
  /** The text of a node. */
  write: (node: SyntaxNode) => WrittenType
  /** The text of a stretch, whose types stand in the given nodes. */
  writeRange: (range: TextRange, nodes: readonly SyntaxNode[]) => WrittenType
}

/**
 * Makes the writing of a script's types: each on one line, without its comments, what can be a secret hidden, and with the places of the names that can open.
 *
 * Called by {@link scriptTypesOf} once for a script.
 * @param text - The file's lines joined by line feeds.
 * @param script - The parsed script.
 * @param shownWord - How a word of the file may be shown.
 * @param shapeOf - Reads what a type is made of, for the types a name is given.
 * @returns The writing.
 * @example createTypeWriter(text, script, shownWord, shapeOf).write(node) // => { text: 'Row[]', names: [{ name: 'Row', at: 0, … }], binding: 4 }
 */
export function createTypeWriter(
  text: string,
  { placeOf }: PlacedScript,
  shownWord: ShownWords,
  shapeOf: (node: SyntaxNode) => TypeShape,
): TypeWriter {
  /** Notes the ends of members with nothing behind them, so `{ a: 1 ⏎ b: 2 }` stays readable on one line. */
  const noteStops = (
    members: readonly SyntaxNode[],
    facts: TypeFacts,
  ): void => {
    for (const member of members.slice(0, -1)) {
      const { end } = placeOf(member)
      if (!/[;,]/.test(text[end - 1] ?? '')) facts.stops.add(end)
    }
  }
  const noteName = (
    node: SyntaxNode,
    { binding, bound }: TypePlace,
    facts: TypeFacts,
  ): string | undefined => {
    const typeName = partOf(node, 'typeName')
    const name = typeNameOf(typeName)
    if (typeName && name !== undefined && !bound.has(name))
      facts.names.set(placeOf(typeName).start, {
        name,
        binding,
        list: typesGivenTo(node),
      })
    return name
  }
  const visitParts = (
    node: SyntaxNode,
    place: TypePlace,
    facts: TypeFacts,
  ): void => {
    const bound = new Set([...place.bound, ...namesBoundBy(node)])
    for (const [part, nodes] of typePartsOf(node))
      for (const nested of nodes)
        visit(
          nested,
          {
            bound,
            binding: PART_BINDING[`${node.type} ${part}`] ?? TYPE_BINDING.open,
            isKey:
              part === 'indexType' ||
              (place.isKey && node.type === 'TSUnionType'),
          },
          facts,
        )
  }
  const visit = (
    node: SyntaxNode,
    place: TypePlace,
    facts: TypeFacts,
  ): void => {
    if (node.type === 'TSTypeReference') {
      const name = noteName(node, place, facts)
      for (const [index, given] of typesGivenTo(node).entries())
        visit(
          given,
          {
            bound: place.bound,
            binding: TYPE_BINDING.open,
            isKey: index === 1 && KEYED_TYPES.has(name ?? ''),
          },
          facts,
        )
      return
    }
    if (node.type === 'TSTypeLiteral')
      noteStops(partsOf(node, 'members'), facts)
    if (node.type === 'TSLiteralType' && place.isKey)
      facts.keys.add(placeOf(node).start)
    visitParts(node, place, facts)
  }
  const factsOf = (nodes: readonly SyntaxNode[]): TypeFacts => {
    const facts: TypeFacts = {
      names: new Map(),
      keys: new Set(),
      stops: new Set(),
    }
    for (const node of nodes)
      visit(
        node,
        { bound: new Set(), binding: TYPE_BINDING.open, isKey: false },
        facts,
      )
    return facts
  }
  const roleAt = (
    at: number,
    [, , quoted, , number]: RegExpExecArray | RegExpMatchArray,
    { keys }: TypeFacts,
  ): 'name' | 'key' | 'value' => {
    if (keys.has(at)) return 'key'
    return quoted === undefined && number === undefined ? 'name' : 'value'
  }
  const writeRange = (
    { start, end }: TextRange,
    nodes: readonly SyntaxNode[],
  ): WrittenType => {
    const facts = factsOf(nodes)
    const names: WrittenType['names'][number][] = []
    let written = ''
    let gap = ''
    for (const word of text.slice(start, end).matchAll(TYPE_WORD)) {
      if (word[1] !== undefined) {
        gap = written && ' '
        continue
      }
      // The sign before the first of several lines joins nothing.
      if (!written && /^[|&]$/.test(word[0])) continue
      const at = start + word.index
      const wordEnd = at + word[0].length
      written += gap
      const found = facts.names.get(at)
      if (found)
        names.push({
          name: found.name,
          at: written.length,
          binding: found.binding,
          given: () => found.list.map(shapeOf),
        })
      written += shownWord(at, wordEnd, roleAt(at, word, facts))
      if (facts.stops.has(wordEnd)) written += ';'
      gap = ''
    }
    return {
      text: written.replace(/[;,]$/, ''),
      names,
      binding: TYPE_BINDING.single,
    }
  }
  return {
    writeRange,
    write: (node) => ({
      ...writeRange(placeOf(node), [node]),
      binding: OWN_BINDING[node.type] ?? TYPE_BINDING.single,
    }),
  }
}
