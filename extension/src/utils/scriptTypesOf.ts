import type { OneBasedLine } from '../domainTypes'

import type { ShownWords } from './createShownWords'
import {
  firstLineOf,
  isNode,
  lastLineOf,
  partOf,
  partsOf,
  wordOf,
  type SyntaxNode,
} from './parsedScriptOf'
import type { PlacedScript } from './placedScriptsOf'
import {
  createTypeWriter,
  parameterNodesOf,
  typeNameOf,
  typesGivenTo,
  type TypeWriter,
} from './scriptTypeWriter'
import {
  TYPE_BINDING,
  type SourceType,
  type TypeField,
  type TypeShape,
  type WrittenType,
} from './writtenType'

/** A declaration of a type, with the lines on which its name holds. */
type DeclaredType = {
  name: string
  /** The line of its name, and the first line of the declaration. */
  line: OneBasedLine
  firstLine: OneBasedLine
  /** The first and the last line of the block it stands in. */
  scope: { first: number; last: number }
  node: SyntaxNode
  reader: TypeReader
}
/** Reads the types of one script. */
type TypeReader = {
  shapeOf: (node: SyntaxNode) => TypeShape
  /** The fields an interface, a class or an enum has by itself. */
  ownFieldsOf: (node: SyntaxNode) => TypeField[]
  /** The types an interface or a class extends. */
  parentsOf: (node: SyntaxNode) => TypeShape[]
}

/** Reads what a member of a type gives, beside the others of its type. */
type MemberReader = (
  member: SyntaxNode,
  members: readonly SyntaxNode[],
) => TypeField[]
/** What a type is made of, beside the text it is written with. */
type ShapeForm = TypeShape extends infer Shape
  ? Shape extends TypeShape
    ? Omit<Shape, keyof WrittenType | 'line'>
    : never
  : never
type ShapeReader = (node: SyntaxNode) => ShapeForm

const NOTHING_WRITTEN: WrittenType = {
  text: '',
  names: [],
  binding: TYPE_BINDING.single,
}
/** The nodes that declare a type with a name. */
const DECLARING: ReadonlySet<string> = new Set([
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'ClassDeclaration',
  'TSEnumDeclaration',
])
/** Those whose declarations of one name are one type together. */
const MERGING: ReadonlySet<string> = new Set([
  'TSInterfaceDeclaration',
  'ClassDeclaration',
])
/** The nodes whose types nobody outside of them can name. */
const SCOPES: ReadonlySet<string> = new Set(['BlockStatement', 'TSModuleBlock'])

/** The type a node is said to have. Called by the readers of members. @example annotationOf(property)?.type // => 'TSStringKeyword' */
const annotationOf = (
  node: SyntaxNode | undefined,
  part = 'typeAnnotation',
): SyntaxNode | undefined => partOf(partOf(node, part), 'typeAnnotation')
/** The words before a member of a class that say whose it is. Called by {@link createTypeReader}. @example marksOf(property) // => ['private', 'static'] */
const marksOf = (member: SyntaxNode): string[] =>
  [
    wordOf(member, 'accessibility') ?? '',
    member['static'] === true ? 'static' : '',
  ].filter((mark) => mark !== '' && mark !== 'public')

/** Makes the reading of the types of one script. Called by {@link declaredTypesIn}. */
function createTypeReader(
  text: string,
  script: PlacedScript,
  shownWord: ShownWords,
): TypeReader {
  const { placeOf } = script
  const writer: TypeWriter = createTypeWriter(text, script, shownWord, (node) =>
    shapeOf(node),
  )
  /** The name of a member, as it may be shown. */
  const nameOf = (member: SyntaxNode): string => {
    const key = partOf(member, 'key') ?? partOf(member, 'id')
    if (!key) return ''
    const { start, end } = placeOf(key)
    if (member['computed'] === true)
      return `[${writer.writeRange({ start, end }, []).text}]`
    const isText = key.type === 'StringLiteral'
    const shown = shownWord(start, end, isText ? 'key' : 'name')
    return isText ? shown.replace(/^(['"])([^]*)\1$/, '$2') : shown
  }
  const fieldOf = (
    member: SyntaxNode,
    more: Partial<TypeField>,
  ): TypeField => ({
    name: nameOf(member),
    marks: marksOf(member),
    isOptional: member['optional'] === true,
    isReadonly: member['readonly'] === true,
    isMethod: false,
    hasColon: false,
    type: NOTHING_WRITTEN,
    line: firstLineOf(partOf(member, 'key') ?? member),
    ...more,
  })
  /** A member with a type behind a colon. */
  const typedField = (
    member: SyntaxNode,
    type: SyntaxNode | undefined,
    more: Partial<TypeField> = {},
  ): TypeField =>
    fieldOf(member, {
      hasColon: type !== undefined,
      type: type ? writer.write(type) : NOTHING_WRITTEN,
      ...more,
    })
  /** The brackets and the result of a function, from its own types or its first bracket on. */
  const calledType = (member: SyntaxNode): WrittenType => {
    const { start, end } = placeOf(member)
    const key = partOf(member, 'key')
    const list = partOf(member, 'typeParameters')
    const from = key ? placeOf(key).end : start
    const open = list ? placeOf(list).start : text.indexOf('(', from)
    const body = partOf(member, 'body')
    const range = { start: open, end: body ? placeOf(body).start : end }
    return writer.writeRange(range, [member])
  }
  const accessorField: MemberReader = (member, members) => {
    const kind = wordOf(member, 'kind')
    const name = nameOf(member)
    const hasOther = members.some(
      (other) =>
        other !== member &&
        nameOf(other) === name &&
        wordOf(other, 'kind') === (kind === 'get' ? 'set' : 'get'),
    )
    if (kind === 'get')
      return [
        typedField(member, annotationOf(member, 'returnType'), {
          isReadonly: !hasOther,
        }),
      ]
    // One that is read and written stands in the list once.
    return hasOther
      ? []
      : [typedField(member, annotationOf(partsOf(member, 'params')[0]))]
  }
  /** The name in a parameter of a constructor that is a field, `db` of `private readonly db: Db = open()`; a plain parameter is none. */
  const fieldNameIn = (parameter: SyntaxNode): SyntaxNode | undefined => {
    if (parameter.type !== 'TSParameterProperty') return undefined
    const written = partOf(parameter, 'parameter')
    return partOf(written, 'left') ?? written
  }
  /** The parameters of a constructor that are fields: `private readonly db: Db`. */
  const constructorFields = (member: SyntaxNode): TypeField[] =>
    partsOf(member, 'params').flatMap((parameter) => {
      const named = fieldNameIn(parameter)
      if (!named) return []
      const { start } = placeOf(named)
      const word = wordOf(named, 'name') ?? ''
      return [
        typedField(parameter, annotationOf(named), {
          name: shownWord(start, start + word.length, 'name'),
          isOptional: named['optional'] === true,
          line: firstLineOf(named),
        }),
      ]
    })
  const functionField: MemberReader = (member, members) => {
    const kind = wordOf(member, 'kind')
    if (kind === 'constructor') return constructorFields(member)
    if (kind === 'get' || kind === 'set') return accessorField(member, members)
    const isOfClass = member.type !== 'TSMethodSignature'
    return [fieldOf(member, { isMethod: isOfClass, type: calledType(member) })]
  }
  const indexField = (member: SyntaxNode): TypeField => {
    const { start } = placeOf(member)
    const open = text.indexOf('[', start)
    const annotation = partOf(member, 'typeAnnotation')
    const end = annotation ? placeOf(annotation).start : placeOf(member).end
    return typedField(member, annotationOf(member), {
      name: writer.writeRange({ start: open, end }, []).text,
    })
  }
  const caseField = (member: SyntaxNode): TypeField => {
    const name = partOf(member, 'id')
    const { end } = placeOf(member)
    const range = { start: name ? placeOf(name).end : end, end }
    return fieldOf(member, {
      type: partOf(member, 'initializer')
        ? writer.writeRange(range, [])
        : NOTHING_WRITTEN,
    })
  }
  const propertyField: MemberReader = (member) => [
    typedField(member, annotationOf(member)),
  ]
  /** What is called itself, `(state): S`, or made with `new`. */
  const calledField: MemberReader = (member) => [
    fieldOf(member, { type: writer.writeRange(placeOf(member), [member]) }),
  ]
  /** What each kind of member gives; a block of a class gives nothing. */
  const memberReaders: Readonly<Record<string, MemberReader>> = {
    TSPropertySignature: propertyField,
    ClassProperty: propertyField,
    ClassPrivateProperty: propertyField,
    ClassAccessorProperty: propertyField,
    TSMethodSignature: functionField,
    ClassMethod: functionField,
    ClassPrivateMethod: functionField,
    TSDeclareMethod: functionField,
    TSCallSignatureDeclaration: calledField,
    TSConstructSignatureDeclaration: calledField,
    TSIndexSignature: (member) => [indexField(member)],
    TSEnumMember: (member) => [caseField(member)],
  }
  const fieldsIn = (members: readonly SyntaxNode[]): TypeField[] =>
    members.flatMap(
      (member) => memberReaders[member.type]?.(member, members) ?? [],
    )
  const literalShape: ShapeReader = (node) => {
    const literal = partOf(node, 'literal')
    if (literal?.type !== 'StringLiteral') return { form: 'text' }
    const { start, end } = placeOf(literal)
    const isShown = shownWord(start, end, 'key') === text.slice(start, end)
    return {
      form: 'literal',
      value: isShown ? wordOf(literal, 'value') : undefined,
    }
  }
  const partShapes = (node: SyntaxNode): TypeShape[] =>
    partsOf(node, 'types').map(shapeOf)
  /** A name with the types it is given; one that is calculated has none. */
  const namedShape: ShapeReader = (node) => {
    const name = typeNameOf(partOf(node, 'typeName'))
    return name === undefined
      ? { form: 'text' }
      : { form: 'name', name, given: typesGivenTo(node).map(shapeOf) }
  }
  const operatedShape: ShapeReader = (node) => {
    const of = partOf(node, 'typeAnnotation')
    return wordOf(node, 'operator') === 'keyof' && of
      ? { form: 'keys', of: shapeOf(of) }
      : { form: 'text' }
  }
  /** What a node is made of, beside the text it is written with; every other node is a text. */
  const shapeReaders: Readonly<Record<string, ShapeReader>> = {
    TSTypeLiteral: (node) => ({
      form: 'fields',
      fields: fieldsIn(partsOf(node, 'members')),
    }),
    TSIntersectionType: (node) => ({
      form: 'all',
      parts: partShapes(node),
      doesOwnWin: false,
    }),
    TSUnionType: (node) => ({ form: 'one', parts: partShapes(node) }),
    TSTypeReference: namedShape,
    TSLiteralType: literalShape,
    TSTypeOperator: operatedShape,
  }
  const shapeOf = (node: SyntaxNode): TypeShape => ({
    ...writer.write(node),
    line: firstLineOf(node),
    ...(shapeReaders[node.type]?.(node) ?? { form: 'text' }),
  })
  /** A type behind `extends`: `types.Row<string>`, or a call whose result nobody can read here. */
  const parentShape = (
    named: SyntaxNode,
    list: SyntaxNode | undefined,
  ): TypeShape => {
    const { start, end } = placeOf(named)
    const range = { start, end: list ? placeOf(list).end : end }
    const name = typeNameOf(named)
    const given = partsOf(list, 'params')
    const written = writer.writeRange(range, given)
    const line = firstLineOf(named)
    if (name === undefined) return { ...written, line, form: 'text' }
    const own = {
      name,
      at: 0,
      binding: TYPE_BINDING.open,
      given: () => given.map(shapeOf),
    }
    return {
      ...written,
      names: [own, ...written.names],
      line,
      form: 'name',
      name,
      given: given.map(shapeOf),
    }
  }
  return {
    shapeOf,
    ownFieldsOf: (node) => {
      const body = partOf(node, 'body')
      return fieldsIn([...partsOf(body, 'body'), ...partsOf(body, 'members')])
    },
    parentsOf: (node) => {
      const superClass = partOf(node, 'superClass')
      const heritage = partsOf(node, 'extends').flatMap((parent) => {
        const named = partOf(parent, 'expression')
        return named
          ? [parentShape(named, partOf(parent, 'typeArguments'))]
          : []
      })
      return superClass
        ? [
            parentShape(superClass, partOf(node, 'superTypeArguments')),
            ...heritage,
          ]
        : heritage
    },
  }
}

/** Lists the types a script declares, in every block of it. Called by {@link scriptTypesOf}. @param end - The last line of the file. */
function declaredTypesIn(
  { program }: PlacedScript,
  reader: TypeReader,
  end: number,
): DeclaredType[] {
  const declared: DeclaredType[] = []
  const visit = (node: SyntaxNode, scope: DeclaredType['scope']): void => {
    const id = partOf(node, 'id')
    const name = wordOf(id, 'name')
    if (DECLARING.has(node.type) && id && name !== undefined)
      declared.push({
        name,
        line: firstLineOf(id),
        firstLine: firstLineOf(node),
        scope,
        node,
        reader,
      })
    const inside = SCOPES.has(node.type)
      ? { first: firstLineOf(node), last: lastLineOf(node) }
      : scope
    for (const value of Object.values(node))
      for (const nested of [value].flat())
        if (isNode(nested)) visit(nested, inside)
  }
  visit(program, { first: 1, last: end })
  return declared
}

/** The types a declaration is given, each with what stands for one that is left out. Called by {@link typeOf}. */
const parametersOf = ({
  node,
  reader,
}: DeclaredType): SourceType['parameters'] =>
  parameterNodesOf(node).map((parameter) => {
    const given = partOf(parameter, 'default')
    return {
      name: typeNameOf(partOf(parameter, 'name')) ?? '',
      default: given && reader.shapeOf(given),
    }
  })
/** Reads what a declaration is made of, together with those that belong to it: two interfaces of one name are one. Called by {@link scriptTypesOf}. */
function typeOf(own: DeclaredType, all: readonly DeclaredType[]): SourceType {
  const { name, line, node, reader } = own
  const parameters = parametersOf(own)
  const alias = partOf(node, 'typeAnnotation')
  if (node.type === 'TSTypeAliasDeclaration' && alias)
    return { name, line, parameters, shape: reader.shapeOf(alias) }
  const fields = all.flatMap((part) => part.reader.ownFieldsOf(part.node))
  const written = { ...NOTHING_WRITTEN, line }
  if (node.type === 'TSEnumDeclaration')
    return {
      name,
      line,
      parameters,
      shape: { ...written, form: 'cases', fields },
    }
  const parents = all.flatMap((part) => part.reader.parentsOf(part.node))
  const body: TypeShape = { ...written, form: 'fields', fields }
  return {
    name,
    line,
    parameters,
    shape: parents.length
      ? { ...written, form: 'all', doesOwnWin: true, parts: [...parents, body] }
      : body,
  }
}

/** The types the scripts of a file declare. */
type ScriptTypes = {
  lines: readonly number[]
  at: (line: OneBasedLine) => SourceType | undefined
  named: (name: string, line: OneBasedLine) => SourceType | undefined
}

/**
 * Reads the types JavaScript and TypeScript declare: interfaces, aliases, classes and enums, in every block.
 *
 * Why from the syntax tree of the source as it is: a comment that is hidden for its words has an end, a `<` can compare, and the members of a class stand in its constructor too; only a parser tells. What can be a secret is hidden word by word when a text is written.
 * What is calculated from another type (`{ [K in Keys]: … }`, `A extends B ? C : D`) stays the text it is written with.
 * Called by {@link sourceTypesOf}.
 *
 * @param text - The file's lines joined by line feeds.
 * @param scripts - Its parsed scripts.
 * @param shownWord - How a word of the file may be shown.
 * @returns The types by line and by name.
 * @example
 * scriptTypesOf('type A = B[]', scripts, shownWord).named('A', 1)?.shape.text // => 'B[]'
 */
export function scriptTypesOf(
  text: string,
  scripts: readonly PlacedScript[],
  shownWord: ShownWords,
): ScriptTypes {
  const end = text.split('\n').length
  const declared = scripts.flatMap((script) =>
    declaredTypesIn(script, createTypeReader(text, script, shownWord), end),
  )
  const read = new Map<DeclaredType, SourceType>()
  /** All declarations that make one type with one of them. */
  const partsOfOne = (own: DeclaredType): DeclaredType[] =>
    declared.filter(
      (other) =>
        other.name === own.name &&
        other.scope.first === own.scope.first &&
        other.scope.last === own.scope.last,
    )
  const readOf = (own: DeclaredType): SourceType => {
    const known = read.get(own)
    if (known) return known
    const parts = partsOfOne(own)
    const isOne = parts.every(({ node }) => MERGING.has(node.type))
    const type = typeOf(own, isOne ? parts : [own])
    read.set(own, type)
    return type
  }
  return {
    lines: declared.map(({ line }) => line),
    at: (line) => {
      const own = declared.find(
        ({ firstLine, line: last }) => firstLine <= line && line <= last,
      )
      return own && readOf(own)
    },
    named: (name, line) => {
      const [nearest] = declared
        .filter(
          ({ name: other, scope }) =>
            other === name && scope.first <= line && line <= scope.last,
        )
        .toSorted((one, other) => other.scope.first - one.scope.first)
      if (!nearest) return undefined
      const parts = partsOfOne(nearest)
      const isOne =
        parts.length === 1 || parts.every(({ node }) => MERGING.has(node.type))
      return isOne ? readOf(nearest) : undefined
    },
  }
}
