import type { OneBasedLine } from '../domainTypes'

import {
  extractComponentScriptBlocks,
  type ComponentScriptBlock,
} from './componentScriptLines'
import {
  firstLineOf,
  isNode,
  isScriptPath,
  lastLineOf,
  parsedScriptOf,
  partOf,
  partsOf,
  wordOf,
  type SyntaxNode,
} from './parsedScriptOf'
import {
  isCall,
  isMember,
  isWrapper,
  memberWordOf,
  unwrapped,
  writtenNameOf,
  type WrittenName,
} from './scriptNames'
import { boundIn, scopeIn, varScopeOf, type Scope } from './scriptScope'

/** What a script declares: a function, a class, a value, a type, or a member of one of them. */
export type ScriptDeclaration = {
  /** Its one name; `undefined` for a function without a name, and for `const { a, b } = …`, whose names stand in {@link names}. */
  name: string | undefined
  /** Each name it gives, with the line the name stands on, and where in the value it is taken from. */
  names: readonly { name: string; line: OneBasedLine; taken?: TakenFrom }[]
  /** Whether its names are parts of the value and not the value itself: `const { a, b } = …`. */
  isPattern: boolean
  /** `method` is a function of a class or an object, `property` any other member of one, `signature` a head without a body. */
  kind:
    | 'function'
    | 'class'
    | 'method'
    | 'property'
    | 'value'
    | 'type'
    | 'enum'
    | 'namespace'
    | 'signature'
  /** Its first line, `export` and `const` included, and its last one, both counted from 1. */
  firstLine: OneBasedLine
  endLine: OneBasedLine
  /** The declaration it stands in; `undefined` at the top of the file. */
  within: ScriptDeclaration | undefined
  /** Where its value comes from: the type it is said to have, the class or the function that makes it, or the class it extends. */
  origin: ScriptOrigin | undefined
  /** Whether it is declared without a value, so what it is given later is all it ever holds. */
  isEmpty: boolean
  /** Whether it belongs to its class itself and not to what the class makes. */
  isStatic: boolean
  /** Where it goes, for a function or a member of an object that is written as a value. */
  way: ScriptWay | undefined
}
/** The names behind which a part of a value stands, the outer one first: `['store', 'load']` in `{ store: { load } }`; none for the whole value, `undefined` where the code does not tell: a calculated name, a place in a list. */
export type TakenFrom = readonly string[] | undefined
/** Where a value goes from the place it is written at. */
export type ScriptWay = {
  /** What it is of what goes there: all of it, one of two that can (`a ? b : c`), or a part, as in an object or a list. */
  as: 'whole' | 'choice' | 'part'
} &
  /** Into a call, as its argument number `index`; `then` is the way of what that call gives back. */
  (
    | {
        to: 'call'
        /** The last word of the called name; `undefined` for a function without one. */
        name: string | undefined
        callee: ScriptReference | undefined
        index: number
        then: ScriptWay | undefined
      }
    /** Called where it is written, `(() => load())()`; `then` is the way of what it gives back. */
    | { to: 'called'; then: ScriptWay | undefined }
    /** Into an element: `onClick={save}`; without a name for `{...props}`. */
    | { to: 'property'; name: string | undefined }
    /** To whoever calls the function around it. */
    | { to: 'result' }
    /** Under a name: a declaration, or a name that is given a value again. */
    | { to: 'name'; holder: ScriptHolder }
  )
/** What keeps a value under a name. */
export type ScriptHolder = ScriptDeclaration | ScriptWrite
/** What a name means where it stands; `undefined` stands for a name nothing in the file binds, as `fetch`. */
export type ScriptBinding =
  /** `imported` is the name in the other module: `default`, `*` for the whole of it. */
  | {
      kind: 'import'
      specifier: string
      imported: string
      isTypeOnly: boolean
    }
  | { kind: 'local'; declaration: ScriptDeclaration }
  /** `of` is the function it belongs to and `index` its place there, for one that is taken as a whole. */
  | {
      kind: 'parameter'
      origin: ScriptOrigin | undefined
      of?: ScriptDeclaration
      index?: number
    }
  /** `this` and `super`, with the class they stand in where the code shows one, and whether they mean the class itself there. */
  | {
      kind: 'self'
      declaration: ScriptDeclaration | undefined
      isStatic: boolean
    }
/** A name as code writes it (`db.query`, `this.load`, `db.select().from`) with what its first word means there. */
export type ScriptReference = {
  name: string
  binding: ScriptBinding | undefined
}
type ScriptOrigin = ScriptReference & {
  how: 'type' | 'new' | 'call' | 'value' | 'extends'
}
/** A call: `load()`, `new Store()`, `load?.()`, `` sql`…` ``, or `load.call(…)` and `load.apply(…)`, which stand in the list a second time under the function they run. */
export type ScriptCall = ScriptReference & {
  how: 'call' | 'new' | 'optional' | 'template' | 'apply'
  /** The line its last word stands on. */
  line: OneBasedLine
  within: ScriptDeclaration | undefined
}
/** An element of JSX; one of the page itself (`div`) has a name without a capital and no binding. */
type ScriptElement = ScriptReference & {
  line: OneBasedLine
  endLine: OneBasedLine
  within: ScriptDeclaration | undefined
  /** The element it stands in; one it is given to in an attribute counts too. */
  around: ScriptElement | undefined
  /** The names given to it, each with its line. */
  given: { name: string; line: OneBasedLine }[]
  /** Whether it is given more in `{...props}`. */
  hasSpread: boolean
}
/** A name that is read as a value. */
export type ScriptUse = ScriptReference & {
  line: OneBasedLine
  within: ScriptDeclaration | undefined
  /** Whether the thing itself goes on from here: as an argument, an attribute, a part of an object or a list, or what a function returns. False for `n < load` and `load + 1`. */
  isHandedOn: boolean
  /** Where it goes. */
  way: ScriptWay | undefined
  /** Whether it is a member of an object under its own name: `{ load }`. */
  isMember: boolean
}
/** A name, or a member of one, that is given another value: `load = other`, `store.load = other`, `[load] = list`. */
export type ScriptWrite = ScriptReference & {
  within: ScriptDeclaration | undefined
  /** Where the value comes from; `undefined` where the code does not name it. */
  origin: ScriptOrigin | undefined
  /** The function or the class it is given, where that is written there. */
  value: ScriptDeclaration | undefined
}
/** A module a script loads, with the line that names it. */
type ScriptImport = {
  specifier: string
  line: OneBasedLine
  /** `type` is `import('./a').Row` in a type. */
  how: 'import' | 'export' | 'require' | 'dynamic' | 'type'
  isTypeOnly: boolean
  /** What is taken from it: the name there, and the one here. */
  names: { imported: string; local: string | undefined }[]
  within: ScriptDeclaration | undefined
}
/** A name a script gives to others: `default`, `*` for all of another module, `=` for `module.exports = …`. */
type ScriptExport = {
  exported: string
  line: OneBasedLine
  /** What stands behind it in this file. */
  declaration: ScriptDeclaration | undefined
  local: ScriptReference | undefined
  /** The module it is handed on from. */
  from: { specifier: string; imported: string } | undefined
}
/** What a script says, as plain facts in the order of the file, each with its line in the file. */
export type ScriptSyntax = {
  declarations: readonly ScriptDeclaration[]
  calls: readonly ScriptCall[]
  elements: readonly ScriptElement[]
  uses: readonly ScriptUse[]
  /** The names that are given a value after their declaration; one that is only emptied (`= null`) is left out. */
  writes: readonly ScriptWrite[]
  imports: readonly ScriptImport[]
  exports: readonly ScriptExport[]
  /** What the file says at its top: `use client`. */
  directives: readonly string[]
  /** What a name means at the top of the file, and in the template of a component. */
  topBinding: (name: string) => ScriptBinding | undefined
}

/** Where the walk stands. */
type Place = {
  scope: Scope<ScriptBinding>
  within: ScriptDeclaration | undefined
  element: ScriptElement | undefined
  /** The class `this` means, and whether it means the class itself, as in a static method. */
  self: { declaration: ScriptDeclaration; isStatic: boolean } | undefined
  isHandedOn: boolean
  way: ScriptWay | undefined
}
type Kind = ScriptDeclaration['kind']
/** A name a pattern binds. */
type BoundName = { name: string; line: OneBasedLine; taken: TakenFrom }

const setOf = (words: string): ReadonlySet<string> => new Set(words.split(' '))
const FUNCTIONS = setOf('FunctionExpression ArrowFunctionExpression')
/** Parts of a node that hold no code: places and comments. */
const NO_CODE = setOf(
  'loc extra errors leadingComments trailingComments innerComments',
)
/** Parts that hold types, in which no name is a value. */
const TYPE_PARTS = setOf(
  'typeAnnotation typeParameters typeArguments returnType implements predicate superTypeParameters superTypeArguments variance',
)
/** The parts of a node whose value goes on from there. */
const HANDING: Readonly<Record<string, ReadonlySet<string>>> = {
  ArrayExpression: setOf('elements'),
  ArrowFunctionExpression: setOf('body'),
  AssignmentExpression: setOf('right'),
  AssignmentPattern: setOf('right'),
  JSXExpressionContainer: setOf('expression'),
  ReturnStatement: setOf('argument'),
  YieldExpression: setOf('argument'),
}
/** The nodes whose value is that of a part of them. */
const PASSING: Readonly<Record<string, ReadonlySet<string>>> = {
  ConditionalExpression: setOf('consequent alternate'),
  LogicalExpression: setOf('left right'),
  SequenceExpression: setOf('expressions'),
}
/** The parts of a node that go where the node goes, together with others. */
const HOLDING: Readonly<Record<string, ReadonlySet<string>>> = {
  ArrayExpression: setOf('elements'),
  ObjectExpression: setOf('properties'),
  SpreadElement: setOf('argument'),
  TemplateLiteral: setOf('expressions'),
}
/** The signs that give a name the value behind them; `+=` makes another one of it. */
const GIVING_OPERATOR = /^(?:\|\||&&|\?\?)?=$/

/** Lists the nodes a part of a node holds. Called by the walk. @example nodesIn([a, null, b]) // => [a, b] */
const nodesIn = (value: unknown): SyntaxNode[] => {
  if (Array.isArray(value)) return value.filter(isNode)
  return isNode(value) ? [value] : []
}
/** Whether what stands in a part of a node goes on as a value. Called by the walk. @example goesOnFrom(call, 'arguments', false) // => true */
function goesOnFrom(node: SyntaxNode, part: string, isOn: boolean): boolean {
  if (HANDING[node.type]?.has(part)) return true
  return isOn && (isWrapper(node) || PASSING[node.type]?.has(part) === true)
}
/** Where what stands in a part of a node goes. Called by the walk. @param way - The way of the node itself. @example wayFrom(returned, 'argument', undefined) // => { to: 'result', as: 'whole' } */
function wayFrom(
  node: SyntaxNode,
  part: string,
  way: ScriptWay | undefined,
): ScriptWay | undefined {
  if (/^(?:Return|Yield)/.test(node.type)) return { to: 'result', as: 'whole' }
  const isAround = isWrapper(node) || node.type === 'JSXExpressionContainer'
  if (!way || isAround) return way
  const isIn = (parts: typeof HOLDING): boolean =>
    parts[node.type]?.has(part) === true
  if (isIn(HOLDING)) return { ...way, as: 'part' }
  if (!isIn(PASSING)) return undefined
  return way.as === 'whole' ? { ...way, as: 'choice' } : way
}
/** The last word of what is called, for a sentence. Called by the walk. @example calledWordOf(callee) // => 'map' of `rows.map(…)` */
function calledWordOf(callee: SyntaxNode | undefined): string | undefined {
  const value = callee && unwrapped(callee)
  const word =
    value && (isMember(value) ? memberWordOf(value) : wordOf(value, 'name'))
  return word === '[]' ? undefined : word
}
/** Whether a value is nothing: a name that is emptied keeps what it means wherever it can be called. Called by the walk. @example isNothing(partOf(node, 'right')) // => true for `store = null` */
const isNothing = (value: SyntaxNode | undefined): boolean =>
  value?.type === 'NullLiteral' || wordOf(value, 'name') === 'undefined'
/** The text of a string that is written out, also between backticks. Called where a module is named. @example staticTextOf(node) // => './a' */
function staticTextOf(node: SyntaxNode | undefined): string | undefined {
  if (node?.type === 'StringLiteral') return wordOf(node, 'value')
  const [only, second] = partsOf(node, 'quasis')
  if (node?.type !== 'TemplateLiteral' || second) return undefined
  const { cooked } = (only?.['value'] ?? {}) as { cooked?: unknown }
  return typeof cooked === 'string' ? cooked : undefined
}
/** The name of a member of a class or an object; `undefined` for one that is calculated. Called by the walk. @example keyNameOf(method) // => 'load' */
function keyNameOf(member: SyntaxNode): string | undefined {
  const key = partOf(member, 'key')
  if (member['computed'] === true) return undefined
  if (key?.type === 'PrivateName')
    return `#${wordOf(partOf(key, 'id'), 'name') ?? ''}`
  return wordOf(key, 'name') ?? wordOf(key, 'value')
}
/** The line the last word of a name stands on, where a reader finds the call. Called by the walk. @example wordLineOf(callee) // => 4 */
function wordLineOf(node: SyntaxNode): number {
  const value = unwrapped(node)
  return firstLineOf(
    (isMember(value) ? partOf(value, 'property') : undefined) ?? value,
  )
}
/** The kind of what a value declares under its name: a function and a class are more than a value. Called by the walk. @example kindOfValue(arrow, 'value') // => 'function' */
function kindOfValue(node: SyntaxNode | undefined, kind: Kind): Kind {
  const type = node && unwrapped(node).type
  if (type === 'ClassExpression') return 'class'
  if (type === undefined || !FUNCTIONS.has(type)) return kind
  return kind === 'property' ? 'method' : 'function'
}
/** The one type of a union that is no `null` and no `undefined`: `Store | null` is a Store. Called by {@link typeNameOf}. */
function presentType(type: SyntaxNode | undefined): SyntaxNode | undefined {
  if (type?.type !== 'TSUnionType') return type
  const [only, second] = partsOf(type, 'types').filter(
    (part) => !/^TS(?:Null|Undefined)Keyword$/.test(part.type),
  )
  return second ? undefined : only
}
/** The name of the type a name is said to have: `store: Store`. Called by the walk. @example typeNameOf(identifier) // => { name: 'Store', root } */
function typeNameOf(node: SyntaxNode): WrittenName | undefined {
  let at = partOf(
    presentType(partOf(partOf(node, 'typeAnnotation'), 'typeAnnotation')),
    'typeName',
  )
  const words: string[] = []
  while (at?.type === 'TSQualifiedName') {
    words.unshift(wordOf(partOf(at, 'right'), 'name') ?? '')
    at = partOf(at, 'left')
  }
  const first = wordOf(at, 'name')
  return at && first !== undefined
    ? { name: [first, ...words].join('.'), root: at }
    : undefined
}

/** Reads one file: walks its scripts once and fills the lists of {@link ScriptSyntax}. Called by {@link scriptSyntaxOf}. */
class ScriptReader {
  readonly declarations: ScriptDeclaration[] = []
  readonly calls: ScriptCall[] = []
  readonly elements: ScriptElement[] = []
  readonly uses: ScriptUse[] = []
  readonly writes: ScriptWrite[] = []
  readonly imports: ScriptImport[] = []
  readonly exports: ScriptExport[] = []
  readonly directives: string[] = []
  /** The names whose meaning is looked up once the whole file is read. */
  private readonly waiting: {
    reference: ScriptReference
    word: string
    scope: Scope<ScriptBinding>
  }[] = []

  /** Reads a parsed script whose names are bound in a scope. */
  read(program: SyntaxNode, scope: Scope<ScriptBinding>): void {
    for (const directive of partsOf(program, 'directives'))
      this.directives.push(wordOf(partOf(directive, 'value'), 'value') ?? '')
    this.visitAll(partsOf(program, 'body'), {
      scope,
      within: undefined,
      element: undefined,
      self: undefined,
      isHandedOn: false,
      way: undefined,
    })
  }

  /** Gives each name its meaning, and each export what stands behind it. */
  finish(): void {
    for (const { reference, word, scope } of this.waiting)
      reference.binding = boundIn(scope, word)
    for (const entry of this.exports) {
      const binding = entry.local?.binding
      if (binding?.kind === 'local') entry.declaration = binding.declaration
    }
  }

  // ---- The walk ----

  private visitAll(nodes: readonly SyntaxNode[], place: Place): void {
    for (const node of nodes) this.visit(node, place)
  }

  private visit(node: SyntaxNode | undefined, place: Place): void {
    if (!node) return
    const read = this.readers[node.type]
    if (read) read(node, place)
    else this.visitParts(node, place)
  }

  private visitParts(node: SyntaxNode, place: Place): void {
    for (const [name, value] of Object.entries(node)) {
      if (NO_CODE.has(name)) continue
      if (TYPE_PARTS.has(name)) this.visitTypes(value, place)
      else
        this.visitAll(nodesIn(value), {
          ...place,
          isHandedOn: goesOnFrom(node, name, place.isHandedOn),
          way: wayFrom(node, name, place.way),
        })
    }
  }

  /** Looks through types for the modules they name. */
  private visitTypes(value: unknown, place: Place): void {
    for (const node of nodesIn(value)) {
      if (node.type === 'TSImportType')
        this.addImport(partOf(node, 'source'), 'type', place)
      for (const [name, part] of Object.entries(node))
        if (!NO_CODE.has(name)) this.visitTypes(part, place)
    }
  }

  /** What each type of node says; every other one only holds its parts. */
  private readonly readers: Readonly<
    Record<string, (node: SyntaxNode, place: Place) => void>
  > = {
    ...this.namesAndCalls(),
    ...this.functionsAndClasses(),
    ...this.valuesAndTypes(),
    ...this.stretches(),
    ...this.modules(),
    JSXElement: (node, place) => {
      this.readElement(node, place)
    },
  }

  // ---- Names and calls ----

  private namesAndCalls(): ScriptReader['readers'] {
    const named = (node: SyntaxNode, place: Place): void => {
      this.addUse(node, place)
      this.visitInside(node, place)
    }
    const called = (node: SyntaxNode, place: Place): void => {
      this.readCall(node, place)
    }
    return {
      Identifier: named,
      MemberExpression: named,
      OptionalMemberExpression: named,
      CallExpression: called,
      OptionalCallExpression: called,
      NewExpression: called,
      TaggedTemplateExpression: (node, place): void => {
        const tag = partOf(node, 'tag')
        const callee = this.addCall(tag, 'template', place)
        this.visitTypes(node['typeArguments'], place)
        this.visitInside(tag, place)
        this.visit(partOf(node, 'quasi'), {
          ...place,
          isHandedOn: false,
          way: wayIntoCall(tag, callee, place.way),
        })
      },
      ImportExpression: (node, place): void => {
        this.addImport(partOf(node, 'source'), 'dynamic', place)
        this.visit(partOf(node, 'source'), {
          ...place,
          isHandedOn: false,
          way: undefined,
        })
      },
      // Names of these are no values.
      MetaProperty: (): void => {},
      BreakStatement: (): void => {},
      ContinueStatement: (): void => {},
      LabeledStatement: (node, place): void => {
        this.visit(partOf(node, 'body'), place)
      },
      AssignmentExpression: (node, place): void => {
        this.readAssignment(node, place)
      },
    }
  }

  /** Makes the reference of a written name and notes its first word for {@link finish}. */
  private referenceTo(
    { name, root }: WrittenName,
    { scope, self }: Place,
  ): ScriptReference {
    const word = wordOf(root, 'name')
    const reference: ScriptReference = { name, binding: undefined }
    if (word === undefined || word === 'this')
      reference.binding = {
        kind: 'self',
        declaration: self?.declaration,
        isStatic: self?.isStatic === true,
      }
    else this.waiting.push({ reference, word, scope })
    return reference
  }

  private addUse(node: SyntaxNode, place: Place, isMember = false): void {
    const written = writtenNameOf(node)
    if (!written) return
    this.uses.push(
      Object.assign(this.referenceTo(written, place), {
        line: wordLineOf(node),
        within: place.within,
        isHandedOn: place.isHandedOn,
        way: place.way,
        isMember,
      }),
    )
  }

  private addCall(
    callee: SyntaxNode | undefined,
    how: ScriptCall['how'],
    place: Place,
  ): ScriptCall | undefined {
    const written = callee && writtenNameOf(callee)
    if (!written) return undefined
    const call: ScriptCall = Object.assign(this.referenceTo(written, place), {
      how,
      line: wordLineOf(callee),
      within: place.within,
    })
    this.calls.push(call)
    return call
  }

  /** Visits what stands inside a written name: the arguments of a call in it, a calculated place, and the function that is called where it is written (`way`). */
  private visitInside(
    node: SyntaxNode | undefined,
    place: Place,
    way?: ScriptWay,
  ): void {
    const value = node && unwrapped(node)
    if (!value || value.type === 'Identifier') return
    const inner = { ...place, isHandedOn: false, way: undefined }
    if (!isMember(value)) {
      this.visit(value, { ...inner, way })
      return
    }
    if (value['computed'] === true) this.visit(partOf(value, 'property'), inner)
    this.visitInside(partOf(value, 'object'), place, way)
  }

  private readCall(node: SyntaxNode, place: Place): void {
    const callee = partOf(node, 'callee')
    const call = this.addCall(callee, howCalled(node), place)
    this.addBorrowed(callee, place)
    this.addRequire(node, place)
    this.visitTypes(node['typeArguments'], place)
    this.visitInside(callee, place, wayOfCallee(callee, place.way))
    for (const [index, argument] of partsOf(node, 'arguments').entries())
      this.visit(argument, {
        ...place,
        isHandedOn: true,
        way: wayIntoCall(callee, call, place.way, index),
      })
  }

  /** Notes the function that `load.call(…)`, `load.apply(…)` and `load.bind(…)` speak of. */
  private addBorrowed(callee: SyntaxNode | undefined, place: Place): void {
    const member = callee && unwrapped(callee)
    if (!member || !isMember(member)) return
    const word = memberWordOf(member)
    const lent = partOf(member, 'object')
    if (word === 'call' || word === 'apply') this.addCall(lent, 'apply', place)
    if (word === 'bind' && lent) this.addUse(lent, place)
  }

  // ---- Functions and classes ----

  private declare(
    node: SyntaxNode,
    kind: Kind,
    place: Place,
    names: ScriptDeclaration['names'],
  ): ScriptDeclaration {
    const [only, second] = names
    const declaration: ScriptDeclaration = {
      name: second ? undefined : only?.name,
      names,
      isPattern: false,
      kind,
      firstLine: firstLineOf(node),
      endLine: lastLineOf(node),
      within: place.within,
      origin: undefined,
      isEmpty: false,
      isStatic: node['static'] === true,
      way: place.way,
    }
    this.declarations.push(declaration)
    return declaration
  }

  private functionsAndClasses(): ScriptReader['readers'] {
    const plain = (node: SyntaxNode, place: Place): void => {
      this.readFunction(node, place, undefined)
    }
    const method = (node: SyntaxNode, place: Place): void => {
      const isSignature = node.type === 'TSDeclareMethod'
      const declaration = this.declare(
        node,
        isSignature ? 'signature' : 'method',
        place,
        this.keyOf(node, place),
      )
      this.visitAll(partsOf(node, 'decorators'), place)
      this.readFunction(node, place, declaration)
    }
    const property = (node: SyntaxNode, place: Place): void => {
      const value = partOf(node, 'value')
      const declaration = this.declare(
        node,
        kindOfValue(value, 'property'),
        place,
        this.keyOf(node, place),
      )
      declaration.origin = this.originOf(node, value, place)
      this.visitAll(partsOf(node, 'decorators'), place)
      this.visitTypes(node['typeAnnotation'], place)
      this.readValue(
        value,
        {
          ...place,
          self: selfOfMember(node, place),
          // A member of an object goes where the object goes.
          way: place.way ?? wayUnder(declaration),
        },
        declaration,
      )
    }
    return {
      FunctionDeclaration: (node, place): void => {
        const declaration = this.declareNamed(node, 'function', place)
        this.readFunction(node, place, declaration)
      },
      TSDeclareFunction: (node, place): void => {
        this.readFunction(
          node,
          place,
          this.declareNamed(node, 'signature', place),
        )
      },
      FunctionExpression: plain,
      ArrowFunctionExpression: plain,
      ObjectMethod: method,
      ClassMethod: method,
      ClassPrivateMethod: method,
      TSDeclareMethod: method,
      ClassProperty: property,
      ClassPrivateProperty: property,
      ClassAccessorProperty: property,
      ObjectProperty: (node, place): void => {
        const value = partOf(node, 'value')
        if (node['shorthand'] === true && value)
          this.addUse(value, { ...place, isHandedOn: true }, true)
        else property(node, place)
      },
      ClassDeclaration: (node, place): void => {
        this.readClass(node, place, this.declareNamed(node, 'class', place))
      },
      ClassExpression: (node, place): void => {
        this.readClass(node, place, this.declare(node, 'class', place, []))
      },
    }
  }

  /** Declares what carries its name as its `id` and binds the name where it stands. */
  private declareNamed(
    node: SyntaxNode,
    kind: Kind,
    place: Place,
  ): ScriptDeclaration {
    const id = partOf(node, 'id')
    const name = wordOf(id, 'name')
    const declaration = this.declare(
      node,
      kind,
      place,
      id && name !== undefined ? [{ name, line: firstLineOf(id) }] : [],
    )
    if (name !== undefined) this.bind(name, declaration, place.scope)
    return declaration
  }

  /** Binds a name to its declaration. A type and a head without a body leave the name to the value that carries it too. */
  private bind(
    name: string,
    declaration: ScriptDeclaration,
    scope: Scope<ScriptBinding>,
  ): void {
    const isWeak =
      declaration.kind === 'type' || declaration.kind === 'signature'
    if (!isWeak || !scope.names.has(name))
      scope.names.set(name, { kind: 'local', declaration })
  }

  /** The name of a member with its line, after a calculated one was read. */
  private keyOf(
    member: SyntaxNode,
    place: Place,
  ): { name: string; line: OneBasedLine }[] {
    const key = partOf(member, 'key')
    const name = keyNameOf(member)
    if (key && name !== undefined) return [{ name, line: firstLineOf(key) }]
    this.visit(key, { ...place, isHandedOn: false, way: undefined })
    return []
  }

  private readFunction(
    node: SyntaxNode,
    place: Place,
    declared: ScriptDeclaration | undefined,
  ): void {
    const id =
      node.type === 'FunctionExpression' ? partOf(node, 'id') : undefined
    const ownName = wordOf(id, 'name')
    const names =
      id && ownName !== undefined
        ? [{ name: ownName, line: firstLineOf(id) }]
        : []
    const declaration = declared ?? this.declare(node, 'function', place, names)
    const scope = scopeIn(place.scope, true)
    if (ownName !== undefined) this.bind(ownName, declaration, scope)
    const inner: Place = {
      ...place,
      scope,
      within: declaration,
      self: selfIn(node, place),
      isHandedOn: false,
      way: undefined,
    }
    for (const [index, parameter] of partsOf(node, 'params').entries())
      this.readParameter(parameter, inner, { of: declaration, index })
    this.visitTypes(
      [node['typeParameters'], node['returnType']].filter(isNode),
      inner,
    )
    const body = partOf(node, 'body')
    if (body?.type === 'BlockStatement')
      this.visitAll(partsOf(body, 'body'), inner)
    else
      this.visit(body, {
        ...inner,
        isHandedOn: true,
        way: { to: 'result', as: 'whole' },
      })
  }

  private readParameter(
    node: SyntaxNode,
    place: Place,
    whose: { of: ScriptDeclaration; index: number },
  ): void {
    const parameter = partOf(node, 'parameter') ?? node
    const named =
      parameter.type === 'AssignmentPattern'
        ? (partOf(parameter, 'left') ?? parameter)
        : parameter
    // The type of `{ rows }: Props` is that of the whole, not of `rows`.
    const binding: ScriptBinding =
      named.type === 'Identifier'
        ? {
            kind: 'parameter',
            origin: this.originOf(named, undefined, place),
            ...whose,
          }
        : { kind: 'parameter', origin: undefined }
    for (const { name } of this.namesOf(parameter, place))
      place.scope.names.set(name, binding)
    this.visitAll(partsOf(node, 'decorators'), place)
    // `constructor(private store: Store)` declares a property as well.
    const name = wordOf(named, 'name')
    if (node.type === 'TSParameterProperty' && name !== undefined)
      this.declare(
        node,
        'property',
        { ...place, within: place.self?.declaration },
        [{ name, line: firstLineOf(named) }],
      ).origin = binding.origin
  }

  private readClass(
    node: SyntaxNode,
    place: Place,
    declaration: ScriptDeclaration,
  ): void {
    const parent = partOf(node, 'superClass')
    const written = parent && writtenNameOf(parent)
    if (written)
      declaration.origin = Object.assign(this.referenceTo(written, place), {
        how: 'extends' as const,
      })
    this.visitAll(partsOf(node, 'decorators'), place)
    this.visit(parent, { ...place, isHandedOn: false, way: undefined })
    this.visitTypes(
      [node['typeParameters'], node['superTypeArguments']].filter(isNode),
      place,
    )
    this.visitTypes(node['implements'], place)
    this.visit(partOf(node, 'body'), {
      ...place,
      scope: scopeIn(place.scope),
      within: declaration,
      self: { declaration, isStatic: false },
      isHandedOn: false,
      way: undefined,
    })
  }

  // ---- Values and types ----

  private valuesAndTypes(): ScriptReader['readers'] {
    const type = (node: SyntaxNode, place: Place): void => {
      this.declareNamed(node, 'type', place)
      this.visitTypes(node, place)
    }
    return {
      ObjectExpression: (node, place): void => {
        this.visitParts(node, place)
        this.noteOverlaid(node, place)
      },
      VariableDeclaration: (node, place): void => {
        for (const declarator of partsOf(node, 'declarations'))
          this.readDeclarator(declarator, node, place)
      },
      TSInterfaceDeclaration: type,
      TSTypeAliasDeclaration: type,
      TypeAlias: type,
      OpaqueType: type,
      InterfaceDeclaration: type,
      TSEnumDeclaration: (node, place): void => {
        const declaration = this.declareNamed(node, 'enum', place)
        this.visit(partOf(node, 'body'), { ...place, within: declaration })
      },
      TSEnumMember: (node, place): void => {
        this.visit(partOf(node, 'initializer'), { ...place, isHandedOn: false })
      },
      TSModuleDeclaration: (node, place): void => {
        const declaration = this.declareNamed(node, 'namespace', place)
        this.visit(partOf(node, 'body'), {
          ...place,
          scope: scopeIn(place.scope, true),
          within: declaration,
        })
      },
      // The pages' own words and types that stand alone.
      TSIndexSignature: (): void => {},
      TSNamespaceExportDeclaration: (): void => {},
    }
  }

  /** Notes each member of an object that a spread behind it can give another value: `{ load, ...more }`. */
  private noteOverlaid(node: SyntaxNode, { within }: Place): void {
    const members = partsOf(node, 'properties')
    const last = members.findLastIndex(({ type }) => type === 'SpreadElement')
    if (!within) return
    for (const name of members.slice(0, Math.max(0, last)).map(keyNameOf))
      if (name !== undefined)
        this.writes.push({
          name: `${within.name ?? ''}.${name}`,
          binding: { kind: 'local', declaration: within },
          within,
          origin: undefined,
          value: undefined,
        })
  }

  /** Reads one `name = value` of `const`, `let` or `var`. */
  private readDeclarator(
    declarator: SyntaxNode,
    statement: SyntaxNode,
    place: Place,
  ): void {
    const id = partOf(declarator, 'id')
    const init = partOf(declarator, 'init')
    if (!id) return
    const names = this.namesOf(id, place)
    const declaration = this.declare(
      declarator,
      kindOfValue(init, 'value'),
      place,
      names,
    )
    declaration.isPattern = id.type !== 'Identifier'
    declaration.isEmpty = !init || isNothing(init)
    // The first of a statement begins with its `const`.
    if (partsOf(statement, 'declarations')[0] === declarator)
      declaration.firstLine = firstLineOf(statement)
    declaration.origin = this.originOf(id, init, place)
    const scope =
      statement['kind'] === 'var' ? varScopeOf(place.scope) : place.scope
    const specifier = loadedBy(init, scope)
    for (const { name, taken } of names) {
      this.noteSecond(name, declaration, scope)
      scope.names.set(
        name,
        loadedBinding(specifier, taken) ?? { kind: 'local', declaration },
      )
    }
    this.readValue(init, { ...place, way: wayUnder(declaration) }, declaration)
  }

  /** Notes that a `var` is declared a second time, so its name holds one of two values. */
  private noteSecond(
    name: string,
    declaration: ScriptDeclaration,
    scope: Scope<ScriptBinding>,
  ): void {
    const before = scope.names.get(name)
    if (before?.kind !== 'local' || before.declaration.kind === 'type') return
    const { kind, origin, within } = before.declaration
    this.writes.push({
      name,
      binding: { kind: 'local', declaration },
      within,
      origin,
      value: /^(?:function|class)$/.test(kind) ? before.declaration : undefined,
    })
  }

  /** Reads the value of a declaration; a function or a class is what the name declares. */
  private readValue(
    node: SyntaxNode | undefined,
    place: Place,
    declaration: ScriptDeclaration,
  ): void {
    const value = node && unwrapped(node)
    if (value && FUNCTIONS.has(value.type))
      this.readFunction(value, place, declaration)
    else if (value?.type === 'ClassExpression')
      this.readClass(value, place, declaration)
    else this.visit(node, { ...place, within: declaration, isHandedOn: true })
  }

  /** Lists the names a pattern binds, and visits what runs in it: a calculated name, and the values it falls back to. Visits and notes a member it gives a value to (`[store.load] = list`), which binds no name. */
  private namesOf(
    pattern: SyntaxNode | undefined,
    place: Place,
    taken: TakenFrom = [],
  ): BoundName[] {
    if (!pattern) return []
    this.visitTypes(pattern['typeAnnotation'], place)
    const name = wordOf(pattern, 'name')
    if (pattern.type === 'Identifier' && name !== undefined)
      return [{ name, line: firstLineOf(pattern), taken }]
    if (isMember(unwrapped(pattern))) {
      this.visitInside(pattern, place)
      this.addWrite(pattern, place)
      return []
    }
    if (pattern.type === 'AssignmentPattern')
      this.visit(partOf(pattern, 'right'), {
        ...place,
        isHandedOn: true,
        way: undefined,
      })
    return this.partsOfPattern(pattern, place, taken).flatMap(
      ({ part, from }) => this.namesOf(part, place, from),
    )
  }

  /** Lists the patterns in a pattern, each with where in the value it is taken from, and visits a calculated name. */
  private partsOfPattern(
    pattern: SyntaxNode,
    place: Place,
    taken: TakenFrom,
  ): { part: SyntaxNode | undefined; from: TakenFrom }[] {
    if (pattern.type === 'AssignmentPattern')
      return [{ part: partOf(pattern, 'left'), from: taken }]
    // `...rest` holds the same names as the value it is left of.
    if (pattern.type === 'RestElement')
      return [{ part: partOf(pattern, 'argument'), from: taken }]
    if (pattern.type === 'ObjectProperty') {
      const [key] = this.keyOf(pattern, place)
      const from = key && taken ? [...taken, key.name] : undefined
      return [{ part: partOf(pattern, 'value'), from }]
    }
    return [
      ...partsOf(pattern, 'elements').map((part) => ({
        part,
        from: undefined,
      })),
      ...partsOf(pattern, 'properties').map((part) => ({ part, from: taken })),
    ]
  }

  /** Where a value comes from: the type it is said to have, or what makes it. */
  private originOf(
    typed: SyntaxNode,
    value: SyntaxNode | undefined,
    place: Place,
  ): ScriptOrigin | undefined {
    const type = typeNameOf(typed)
    if (type)
      return Object.assign(this.referenceTo(type, place), {
        how: 'type' as const,
      })
    const made = value && unwrapped(value)
    if (!made) return undefined
    const how = howMade(made)
    const maker = how === 'value' ? made : partOf(made, 'callee')
    const written = maker && writtenNameOf(maker)
    return written && Object.assign(this.referenceTo(written, place), { how })
  }

  /** Reads `a.b = value`: a function that is given to a name is declared by it, and one given to `exports` is handed out. */
  private readAssignment(node: SyntaxNode, place: Place): void {
    const left = partOf(node, 'left')
    const right = partOf(node, 'right')
    if (!left) return
    const write = this.readTarget(left, place, isNothing(right))
    if (write && GIVING_OPERATOR.test(wordOf(node, 'operator')!))
      write.origin = this.originOf(left, right, place)
    const exported = exportedBy(left)
    const inner = { ...place, way: write && wayUnder(write) }
    const isDeclaring = kindOfValue(right, 'property') !== 'property'
    if (exported === undefined && !isDeclaring) {
      this.visit(right, { ...inner, isHandedOn: true })
      return
    }
    const declaration = this.declareAssigned(node, left, exported, inner)
    if (write && isDeclaring) write.value = declaration
  }

  /** Declares the function, the class or the export an assignment gives a name to. */
  private declareAssigned(
    node: SyntaxNode,
    left: SyntaxNode,
    exported: string | undefined,
    place: Place,
  ): ScriptDeclaration {
    const value = partOf(node, 'right')
    const names = exported === '=' ? [] : assignedNamesOf(left)
    const kind = kindOfValue(value, 'property')
    const declaration = this.declare(node, kind, place, names)
    declaration.origin = this.originOf(left, value, place)
    this.readValue(value, place, declaration)
    if (exported !== undefined)
      this.addExport(exported, node, { declaration, value }, place)
    if (exported === '=') this.exportMembersOf(declaration, value, place)
    return declaration
  }

  /** Reads what stands left of a `=`, where a name is written and not read, and notes each name that gets another value. @returns What was noted for a single name. */
  private readTarget(
    left: SyntaxNode,
    place: Place,
    isEmptied = false,
  ): ScriptWrite | undefined {
    const target = unwrapped(left)
    if (isMember(target)) this.visitInside(target, place)
    if (isMember(target) || target.type === 'Identifier')
      return isEmptied ? undefined : this.addWrite(target, place)
    for (const { name } of this.namesOf(target, place))
      this.addWrite({ type: 'Identifier', name }, place)
    return undefined
  }

  /** Notes that a name is given another value, which is not known yet. */
  private addWrite(target: SyntaxNode, place: Place): ScriptWrite | undefined {
    const written = writtenNameOf(target)
    if (!written) return undefined
    const write: ScriptWrite = Object.assign(this.referenceTo(written, place), {
      within: place.within,
      origin: undefined,
      value: undefined,
    })
    this.writes.push(write)
    return write
  }

  // ---- Blocks ----

  private stretches(): ScriptReader['readers'] {
    const block = (node: SyntaxNode, place: Place): void => {
      this.visitParts(node, {
        ...place,
        scope: scopeIn(place.scope),
        isHandedOn: false,
        way: undefined,
      })
    }
    const loop = (node: SyntaxNode, place: Place): void => {
      const left = partOf(node, 'left')
      // `for (load of list)` gives a name that stands outside another value.
      if (left && left.type !== 'VariableDeclaration')
        this.readTarget(left, place)
      const known = this.declarations.length
      block(node, place)
      const [declared] = this.declarations.slice(known, known + 1)
      if (declared) declared.isEmpty = false
    }
    return {
      BlockStatement: block,
      StaticBlock: (node, place): void => {
        const { self } = place
        block(node, { ...place, self: self && { ...self, isStatic: true } })
      },
      ForStatement: block,
      ForInStatement: loop,
      ForOfStatement: loop,
      SwitchStatement: block,
      TSModuleBlock: block,
      CatchClause: (node, place): void => {
        const inner = { ...place, scope: scopeIn(place.scope) }
        for (const { name } of this.namesOf(partOf(node, 'param'), inner))
          inner.scope.names.set(name, { kind: 'parameter', origin: undefined })
        this.visit(partOf(node, 'body'), inner)
      },
    }
  }

  // ---- Elements ----

  private readElement(node: SyntaxNode, place: Place): void {
    const opening = partOf(node, 'openingElement')
    const tag = partOf(opening, 'name')
    if (!opening || !tag) return
    const attributes = partsOf(opening, 'attributes')
    const element: ScriptElement = Object.assign(
      this.referenceToTag(tag, place),
      {
        line: firstLineOf(node),
        endLine: lastLineOf(node),
        within: place.within,
        around: place.element,
        given: attributes.flatMap((attribute) => {
          const name = tagNameOf(partOf(attribute, 'name'))
          return name === undefined
            ? []
            : [{ name, line: firstLineOf(attribute) }]
        }),
        hasSpread: attributes.some(({ type }) => type === 'JSXSpreadAttribute'),
      },
    )
    this.elements.push(element)
    const inner = { ...place, element, isHandedOn: false }
    this.visitTypes(opening['typeArguments'], place)
    for (const attribute of attributes)
      this.visit(partOf(attribute, 'value') ?? partOf(attribute, 'argument'), {
        ...inner,
        way: {
          to: 'property',
          name: tagNameOf(partOf(attribute, 'name')),
          as: attribute.type === 'JSXSpreadAttribute' ? 'part' : 'whole',
        },
      })
    this.visitAll(partsOf(node, 'children'), {
      ...inner,
      way: { to: 'property', name: 'children', as: 'whole' },
    })
  }

  /** The reference of a tag; one without a capital or a dot is an element of the page and means nothing of the file. */
  private referenceToTag(tag: SyntaxNode, place: Place): ScriptReference {
    const written = writtenNameOf(tag)
    return written && /^[^a-z]|\./.test(written.name)
      ? this.referenceTo(written, place)
      : { name: tagNameOf(tag) ?? '', binding: undefined }
  }

  // ---- Modules ----

  private modules(): ScriptReader['readers'] {
    return {
      ImportDeclaration: (node, place): void => {
        this.readImport(node, place)
      },
      TSImportEqualsDeclaration: (node, place): void => {
        const module = partOf(node, 'moduleReference')
        const source = partOf(module, 'expression')
        const local = wordOf(partOf(node, 'id'), 'name')
        const entry = this.addImport(source, 'require', place)
        if (!entry || local === undefined) return
        entry.names.push({ imported: '*', local })
        place.scope.names.set(local, importBinding(entry.specifier, '*'))
      },
      ExportNamedDeclaration: (node, place): void => {
        this.readNamedExport(node, place)
      },
      ExportAllDeclaration: (node, place): void => {
        const entry = this.addImport(partOf(node, 'source'), 'export', place)
        if (!entry) return
        entry.isTypeOnly = node['exportKind'] === 'type'
        entry.names.push({ imported: '*', local: undefined })
        this.addHandedOn('*', '*', entry)
      },
      ExportDefaultDeclaration: (node, place): void => {
        this.readDefaultExport(
          node,
          'default',
          partOf(node, 'declaration'),
          place,
        )
      },
      TSExportAssignment: (node, place): void => {
        this.readDefaultExport(node, '=', partOf(node, 'expression'), place)
      },
    }
  }

  /** Notes a module that is loaded; nothing for one whose name is calculated. */
  private addImport(
    source: SyntaxNode | undefined,
    how: ScriptImport['how'],
    { within }: Place,
  ): ScriptImport | undefined {
    const specifier = staticTextOf(source)
    if (!source || specifier === undefined) return undefined
    const entry: ScriptImport = {
      specifier,
      line: firstLineOf(source),
      how,
      isTypeOnly: how === 'type',
      names: [],
      within,
    }
    this.imports.push(entry)
    return entry
  }

  private addRequire(node: SyntaxNode, place: Place): void {
    const specifier = requiredBy(node, place.scope)
    if (specifier !== undefined)
      this.addImport(partsOf(node, 'arguments')[0], 'require', place)
  }

  private readImport(node: SyntaxNode, place: Place): void {
    const entry = this.addImport(partOf(node, 'source'), 'import', place)
    if (!entry) return
    entry.isTypeOnly = isOfTypes(node)
    for (const specifier of partsOf(node, 'specifiers')) {
      const local = wordOf(partOf(specifier, 'local'), 'name')
      const imported = importedNameOf(specifier)
      if (local === undefined) continue
      entry.names.push({ imported, local })
      place.scope.names.set(local, {
        ...importBinding(entry.specifier, imported),
        isTypeOnly: entry.isTypeOnly || isOfTypes(specifier),
      })
    }
  }

  private addHandedOn(
    exported: string,
    imported: string,
    { specifier, line, within }: ScriptImport,
  ): void {
    // What a namespace exports is no export of the file.
    if (within) return
    this.exports.push({
      exported,
      line,
      declaration: undefined,
      local: undefined,
      from: { specifier, imported },
    })
  }

  private readNamedExport(node: SyntaxNode, place: Place): void {
    const from = this.addImport(partOf(node, 'source'), 'export', place)
    if (from) from.isTypeOnly = node['exportKind'] === 'type'
    for (const specifier of partsOf(node, 'specifiers')) {
      const exported = exportedNameOf(specifier)
      const local = partOf(specifier, 'local')
      if (from) {
        const imported = importedNameOf(specifier)
        from.names.push({ imported, local: undefined })
        this.addHandedOn(exported, imported, from)
      } else this.addExport(exported, specifier, { value: local }, place)
    }
    const known = this.declarations.length
    this.visit(partOf(node, 'declaration'), place)
    for (const declaration of this.declarations.slice(known))
      if (declaration.within === place.within) {
        declaration.firstLine = Math.min(
          declaration.firstLine,
          firstLineOf(node),
        )
        for (const { name } of declaration.names)
          this.addExport(name, node, { declaration }, place)
      }
  }

  private readDefaultExport(
    node: SyntaxNode,
    exported: string,
    value: SyntaxNode | undefined,
    place: Place,
  ): void {
    if (!value) return
    const known = this.declarations.length
    if (/Declaration$|^TSDeclareFunction$/.test(value.type)) {
      this.visit(value, place)
      const declaration = this.declarations[known]
      if (declaration) declaration.firstLine = firstLineOf(node)
      this.addExport(exported, node, { declaration }, place)
      return
    }
    const declaration = this.declare(
      node,
      kindOfValue(value, 'value'),
      place,
      [],
    )
    declaration.origin = this.originOf(node, value, place)
    this.readValue(value, { ...place, way: wayUnder(declaration) }, declaration)
    this.addExport(exported, node, { declaration, value }, place)
    if (exported === '=') this.exportMembersOf(declaration, value, place)
  }

  /** Notes an export of this file; `value` is the name or the expression that is handed out. */
  private addExport(
    exported: string,
    node: SyntaxNode,
    given: {
      declaration?: ScriptDeclaration | undefined
      value?: SyntaxNode | undefined
    },
    place: Place,
  ): void {
    // What a namespace exports is no export of the file.
    if (place.within) return
    const value = given.value && unwrapped(given.value)
    const written =
      value && (value.type === 'Identifier' || isMember(value))
        ? writtenNameOf(value)
        : undefined
    this.exports.push({
      exported,
      line: firstLineOf(node),
      declaration: given.declaration,
      local: written && this.referenceTo(written, place),
      from: undefined,
    })
  }

  /** Notes each member of `module.exports = { load, save: … }` as an export. */
  private exportMembersOf(
    declaration: ScriptDeclaration,
    value: SyntaxNode | undefined,
    place: Place,
  ): void {
    if (!value || unwrapped(value).type !== 'ObjectExpression') return
    for (const member of partsOf(unwrapped(value), 'properties')) {
      const name = keyNameOf(member)
      if (name === undefined) continue
      const declared = this.declarations.find(
        (known) => known.within === declaration && known.name === name,
      )
      this.addExport(
        name,
        member,
        { declaration: declared, value: partOf(member, 'value') },
        place,
      )
    }
  }
}

/** The name an assignment gives its value: the last word left of the `=`. Called by the walk. @example assignedNamesOf(left) // => [{ name: 'load', line: 3 }] for `store.load = …` */
function assignedNamesOf(left: SyntaxNode): ScriptDeclaration['names'] {
  const name = writtenNameOf(left)?.name.split('.').at(-1)
  return name === undefined ? [] : [{ name, line: wordLineOf(left) }]
}
/** How a call is written. Called by the walk. @example howCalled(node) // => 'new' */
function howCalled(node: SyntaxNode): ScriptCall['how'] {
  if (node.type === 'NewExpression') return 'new'
  return node['optional'] === true ? 'optional' : 'call'
}
/** How a value is made. Called by the walk. @example howMade(node) // => 'call' */
function howMade(node: SyntaxNode): 'new' | 'call' | 'value' {
  if (node.type === 'NewExpression') return 'new'
  return isCall(node) ? 'call' : 'value'
}
/** The class `this` means in a function: an arrow leaves it as it was, a method means its class or what that makes, and any other function has its own. Called by the walk. */
function selfIn(node: SyntaxNode, place: Place): Place['self'] {
  if (node.type === 'ArrowFunctionExpression') return place.self
  return /^Class|^TS/.test(node.type) ? selfOfMember(node, place) : undefined
}
/** The class `this` means in a member of a class; a member of an object leaves it as it was. Called by the walk. */
const selfOfMember = (node: SyntaxNode, { self }: Place): Place['self'] =>
  self && /^Class|^TS/.test(node.type)
    ? { ...self, isStatic: node['static'] === true }
    : self
/** The way of a value that is kept under a name. Called by the walk. @example wayUnder(declaration).to // => 'name' */
const wayUnder = (holder: ScriptHolder): ScriptWay => ({
  to: 'name',
  holder,
  as: 'whole',
})
/** The way of an argument, and of what stands in a tagged template. Called by the walk. @param then - The way of the call itself. @example wayIntoCall(callee, call, undefined, 0).name // => 'map' */
const wayIntoCall = (
  callee: SyntaxNode | undefined,
  call: ScriptReference | undefined,
  then: ScriptWay | undefined,
  index = 0,
): ScriptWay => ({
  to: 'call',
  name: calledWordOf(callee),
  callee: call,
  index,
  then,
  as: 'whole',
})
/** The way of a function that is called where it is written, also with `.call(this)`; none for what stands before any other dot. Called by the walk. @example wayOfCallee(callee, undefined)?.to // => 'called' for `(() => load())()` */
function wayOfCallee(
  callee: SyntaxNode | undefined,
  then: ScriptWay | undefined,
): ScriptWay | undefined {
  const value = callee && unwrapped(callee)
  const isCalled =
    value && (!isMember(value) || /^(?:call|apply)$/.test(memberWordOf(value)))
  return isCalled ? { to: 'called', then, as: 'whole' } : undefined
}
/** The binding of a name that another module declares. Called by the walk. @example importBinding('./a', 'default') */
const importBinding = (
  specifier: string,
  imported: string,
): Extract<ScriptBinding, { kind: 'import' }> => ({
  kind: 'import',
  specifier,
  imported,
  isTypeOnly: false,
})
/** The binding of a name that is taken out of a module as it is loaded; `undefined` where nothing is loaded, and for a part of a part of it or one with a calculated name, which is no name of the module. Called by the walk. @example loadedBinding('./a', ['load']) // => { kind: 'import', specifier: './a', imported: 'load', … } */
const loadedBinding = (
  specifier: string | undefined,
  taken: TakenFrom,
): ScriptBinding | undefined =>
  specifier === undefined || !taken || taken.length > 1
    ? undefined
    : importBinding(specifier, taken[0] ?? '*')
/** Whether an import or one name of it is of types alone. Called by the walk. @example isOfTypes(node) // => true for `import type { Row }` */
const isOfTypes = (node: SyntaxNode): boolean =>
  node['importKind'] === 'type' || node['importKind'] === 'typeof'
/** The name something has in the module it is imported from. Called by the walk. @example importedNameOf(specifier) // => 'default' */
function importedNameOf(specifier: SyntaxNode): string {
  if (/NamespaceSpecifier$/.test(specifier.type)) return '*'
  if (/DefaultSpecifier$/.test(specifier.type)) return 'default'
  const named = partOf(specifier, 'imported') ?? partOf(specifier, 'local')
  return wordOf(named, 'name') ?? wordOf(named, 'value') ?? ''
}
/** The name something is exported under. Called by the walk. @example exportedNameOf(specifier) // => 'load' */
function exportedNameOf(specifier: SyntaxNode): string {
  const named = partOf(specifier, 'exported')
  return wordOf(named, 'name') ?? wordOf(named, 'value') ?? ''
}
/** The name of a tag or an attribute; one with a namespace is `xlink:href`. Called by the walk. @example tagNameOf(name) // => 'aria-label' */
function tagNameOf(node: SyntaxNode | undefined): string | undefined {
  if (node?.type === 'JSXNamespacedName')
    return `${wordOf(partOf(node, 'namespace'), 'name') ?? ''}:${wordOf(partOf(node, 'name'), 'name') ?? ''}`
  return node && (wordOf(node, 'name') ?? writtenNameOf(node)?.name)
}
/** Whether a name is the `require` of Node: nothing in the file binds it, or `createRequire` made it. Called by {@link requiredBy}. @example isNodeRequire(undefined) // => true */
const isNodeRequire = (binding: ScriptBinding | undefined): boolean =>
  binding === undefined ||
  (binding.kind === 'local' &&
    /(?:^|\.)createRequire$/.test(binding.declaration.origin?.name ?? ''))
/** The module a call of `require` loads; nothing where the file has a function of its own by that name. Called by the walk. @example requiredBy(call, scope) // => './a' */
function requiredBy(
  node: SyntaxNode,
  scope: Scope<ScriptBinding>,
): string | undefined {
  const callee = partOf(node, 'callee')
  const isRequire =
    callee?.type === 'Identifier' &&
    wordOf(callee, 'name') === 'require' &&
    isNodeRequire(boundIn(scope, 'require'))
  return isRequire ? staticTextOf(partsOf(node, 'arguments')[0]) : undefined
}
/** The module whose names a value holds: `require('./a')`, `await import('./a')`. Called by the walk. @example loadedBy(init, scope) // => './a' */
function loadedBy(
  value: SyntaxNode | undefined,
  scope: Scope<ScriptBinding>,
): string | undefined {
  const made = value && unwrapped(value)
  if (value?.type === 'AwaitExpression' && made?.type === 'ImportExpression')
    return staticTextOf(partOf(made, 'source'))
  return made && isCall(made) ? requiredBy(made, scope) : undefined
}
/** The name an assignment hands out: `exports.load = …`, `module.exports = …` as `=`. Called by the walk. @example exportedBy(left) // => 'load' for `module.exports.load = …` */
function exportedBy(left: SyntaxNode): string | undefined {
  const target = writtenNameOf(left)?.name
  const found = /^(?:module\.)?exports(?:\.([^.]+))?$/.exec(target ?? '')
  if (!found || (target === 'exports' && found[1] === undefined))
    return undefined
  return found[1] ?? '='
}

/** The scope the names of a script are bound in: the scripts of a component share one, but one that Astro sends to the browser stands alone. Called by {@link scriptSyntaxOf}. */
const scopeOfBlock = (
  block: ComponentScriptBlock,
  shared: Scope<ScriptBinding>,
  isAstro: boolean,
): Scope<ScriptBinding> =>
  isAstro && block.kind !== 'frontmatter' ? scopeIn(undefined, true) : shared

/**
 * Reads what a script of JavaScript or TypeScript says: what it declares, calls, draws, imports, exports and reads, each with its line and with what the name means there.
 *
 * Why: a figure of a Wiki says by itself which line calls a function, which one draws a component and what a file imports. Words alone cannot tell a call from prose in a page, or a function from another one of the same name; a parser can.
 * A `.vue`, `.svelte` or `.astro` file is read by its scripts, at their own lines; its template is not read here.
 * Called by {@link readFigureSource}, once for a file.
 *
 * @param lines - The file's lines.
 * @param path - Its path, whose extension names the dialect.
 * @returns The facts, or `undefined` for a file of another language and for one that cannot be read without a guess.
 * @example
 * const syntax = scriptSyntaxOf(["import { load } from './a'", 'export const open = () => load(1)'], 'src/b.ts')
 * syntax?.calls[0]
 * // => { name: 'load', how: 'call', line: 2, within: <open>, binding: { kind: 'import', specifier: './a', imported: 'load', isTypeOnly: false } }
 */
export function scriptSyntaxOf(
  lines: readonly string[],
  path: string,
): ScriptSyntax | undefined {
  if (!isScriptPath(path)) return undefined
  const reader = new ScriptReader()
  const top = scopeIn<ScriptBinding>(undefined, true)
  const isAstro = /\.astro$/i.test(path)
  for (const block of extractComponentScriptBlocks(lines, path)) {
    const program = parsedScriptOf(
      block.lines.join('\n'),
      path,
      block.startLine,
    )
    if (!program) return undefined
    reader.read(program, scopeOfBlock(block, top, isAstro))
  }
  reader.finish()
  const { declarations, calls, elements, uses, writes } = reader
  const { imports, exports, directives } = reader
  return {
    declarations,
    calls,
    elements,
    uses,
    writes,
    imports,
    exports,
    directives,
    topBinding: (name) => boundIn(top, name),
  }
}

/**
 * Finds what a line declares under a name. A head without a body stands for the function behind it, as TypeScript writes one for each way to call it.
 * Called by the figures for a line a chat cites as a declaration.
 * @param syntax - The facts of the file.
 * @param line - The line the name stands on, counted from 1.
 * @param name - The name.
 * @returns The declaration, or `undefined` when the line declares no such name.
 * @example
 * declarationAt(syntax, 2, 'open')?.endLine // => 2
 */
export function declarationAt(
  { declarations }: Pick<ScriptSyntax, 'declarations'>,
  line: OneBasedLine,
  name: string,
): ScriptDeclaration | undefined {
  const declared = declarations.filter(({ names }) =>
    names.some((given) => given.name === name && given.line === line),
  )
  const found = declared.find(({ kind }) => kind !== 'signature') ?? declared[0]
  if (found?.kind !== 'signature') return found
  return (
    declarations
      .slice(declarations.indexOf(found))
      .find(
        (next) =>
          next.kind !== 'signature' &&
          next.name === name &&
          next.within === found.within,
      ) ?? found
  )
}
