import type { OneBasedLine, ZeroBasedColumn } from '../domainTypes'

import { extractComponentScriptBlocks } from './componentScriptLines'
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
import { isMember, memberWordOf } from './scriptNames'
import { boundIn, scopeIn, varScopeOf, type Scope } from './scriptScope'

/** What a name of a script is bound to, told from another one of the same letters. */
type NameBinding = {
  /** The function or the file it is bound in. */
  home: Scope<NameBinding>
  /** Whether it gets another value after its declaration. */
  isAssigned: boolean
  /** Whether a function inside its own one names it, so code that is called can see it. */
  isShared: boolean
}
/** A name a statement reads or writes, with the properties behind it. */
export type TouchedPlace = {
  /** Empty for something without a name: `(isOpen ? doors : windows).length = 0`. */
  name: string
  /** The properties from the name on, `[]` for one that is calculated; none for the whole. */
  path: readonly string[]
  isWritten: boolean
  /** Whether it is a field of `this` that only holds a value: the class extends no other one, and the file has no accessor of that name. */
  isPlainField: boolean
  binding: NameBinding | undefined
}
/** A function of a script with where it stands. */
export type ScriptFunction = {
  firstLine: OneBasedLine
  lastLine: OneBasedLine
  /** Where its text begins and ends in its script. */
  start: number
  end: number
  outer: ScriptFunction | undefined
}
/** A statement of a script with what it does. */
export type ScriptStatement = {
  firstLine: OneBasedLine
  lastLine: OneBasedLine
  /** Whether nothing stands before it on its first line. */
  isFirstOnLine: boolean
  isImport: boolean
  /** The statements it stands among, itself included, in their order. */
  list: readonly ScriptStatement[]
  /** The statement it stands in. */
  holder: ScriptStatement | undefined
  within: ScriptFunction | undefined
  touched: TouchedPlace[]
  /** What the functions it writes down touch, whenever they run. */
  touchedLater: TouchedPlace[]
  /** Whether it runs code that is not seen here, or waits. */
  isAsking: boolean
  /** Whether it reads something such code can change. */
  isLooking: boolean
  /** Whether it reads all a thing holds: `{ ...user }`, `const { name } = user`, `for (const row of rows)`. */
  isCopying: boolean
  /** Whether it changes something such code can see. */
  isChanging: boolean
  /** Whether it can end its function, or the turn of the loop it stands in. */
  isLeaving: boolean
}
/** The statements and functions of a file, and its calls. */
export type ScriptStatements = {
  statements: readonly ScriptStatement[]
  functions: readonly ScriptFunction[]
  calls: readonly ScriptCallRange[]
}
/** A call: where its text begins, where that of what it calls ends, and where each thing given to it begins. */
type ScriptCallRange = {
  start: number
  calleeEnd: number
  given: readonly number[]
}

/** Where the walk stands. */
type Place = {
  scope: Scope<NameBinding>
  within: ScriptFunction | undefined
  /** The statements around, the outermost first. */
  open: readonly OpenStatement[]
  /** How many statements around in this function a `break` can end, and how many a `continue` can. */
  breaks: number
  loops: number
  /** Whether `this` is an object of a class that extends no other one. */
  hasPlainThis: boolean
}
type OpenStatement = Pick<Place, 'within' | 'breaks' | 'loops'> & {
  statement: ScriptStatement
}

const setOf = (words: string): ReadonlySet<string> => new Set(words.split(' '))
/** Parts of a node that hold no code that runs: places, comments, types and the words of labels. */
const SILENT_PARTS = setOf(
  'loc extra errors leadingComments trailingComments innerComments typeAnnotation typeParameters typeArguments returnType implements predicate superTypeParameters superTypeArguments variance label',
)
/** Nodes that run nothing where they stand. */
const SILENT_NODES = setOf(
  'MetaProperty PrivateName JSXIdentifier JSXClosingElement TSInterfaceDeclaration TSTypeAliasDeclaration TSDeclareFunction TSDeclareMethod TypeAlias OpaqueType InterfaceDeclaration ExportAllDeclaration ExportSpecifier TSIndexSignature TSNamespaceExportDeclaration',
)
/** Nodes that do nothing but what their parts do. */
const PLAIN_NODES = setOf(
  'ExpressionStatement ExportDefaultDeclaration EmptyStatement DebuggerStatement TryStatement ClassBody BinaryExpression LogicalExpression ConditionalExpression SequenceExpression ArrayExpression ObjectExpression TemplateLiteral TemplateElement StringLiteral NumericLiteral BooleanLiteral NullLiteral BigIntLiteral RegExpLiteral ParenthesizedExpression TSAsExpression TSSatisfiesExpression TSNonNullExpression TSTypeAssertion TSInstantiationExpression TypeCastExpression JSXElement JSXFragment JSXOpeningFragment JSXClosingFragment JSXAttribute JSXExpressionContainer JSXEmptyExpression JSXText JSXNamespacedName',
)
/** Nodes that only stand around a value and change nothing of it: types and brackets. */
const CASTS = setOf(
  'ParenthesizedExpression TSAsExpression TSSatisfiesExpression TSNonNullExpression TSTypeAssertion TSInstantiationExpression TypeCastExpression',
)
/** What can stand in a pattern that gives values to several names. */
const PATTERN_PARTS = setOf(
  'ObjectPattern ArrayPattern AssignmentPattern RestElement ObjectProperty',
)
/** Functions with a `this` of their own that is no object of a class around them. */
const OWN_THIS = setOf('FunctionDeclaration FunctionExpression ObjectMethod')
/** The parts of a loop that are read before its body. */
const LOOP_HEAD = ['init', 'test', 'update', 'left', 'right'] as const

/** The place of a node in its script's text. Called by {@link StatementReader}. @example offsetOf(node, 'start') // => 14 */
const offsetOf = (node: SyntaxNode, side: 'start' | 'end'): number =>
  Number(node[side] ?? 0)
/** The column a node begins at, counted from 0 in its script's text: on the line of a component's opening tag, the tag before it is not counted. Called by {@link StatementReader}. @example columnOf(node) // => 2 */
const columnOf = (node: SyntaxNode): number => {
  const start: { line: OneBasedLine; column?: ZeroBasedColumn } | undefined =
    node.loc?.start
  return start?.column ?? 0
}

/** Walks the scripts of one file once and notes what each statement does. Called by {@link scriptStatementsOf}. */
class StatementReader {
  readonly statements: ScriptStatement[] = []
  readonly functions: ScriptFunction[] = []
  readonly calls: ScriptCallRange[] = []
  /** The names of properties that run code when they are read or written. */
  private readonly accessors = new Set<string>()
  /** The names whose binding is looked up once the whole file is read. */
  private readonly waiting: {
    place: TouchedPlace
    scope: Scope<NameBinding>
    isAssignment: boolean
  }[] = []

  constructor(private readonly lines: readonly string[]) {}

  read(program: SyntaxNode, scope: Scope<NameBinding>): void {
    this.visitList(partsOf(program, 'body'), {
      scope,
      within: undefined,
      open: [],
      breaks: 0,
      loops: 0,
      hasPlainThis: false,
    })
  }

  /** Tells each name what it is bound to, and each statement what that says about it. */
  finish(): void {
    for (const { place, scope, isAssignment } of this.waiting) {
      const binding = boundIn(scope, place.name)
      place.isPlainField &&= !this.accessors.has(place.path[0]!)
      place.binding = binding
      if (!binding) continue
      binding.isAssigned ||= isAssignment
      binding.isShared ||= varScopeOf(scope) !== binding.home
    }
    for (const statement of this.statements) {
      statement.isLooking ||=
        statement.isCopying || statement.touched.some(canChange)
      statement.isChanging = statement.touched.some(canBeSeen)
    }
  }

  // ---- What is noted ----

  private touch(
    { name, path = [] }: { name: string; path?: readonly string[] },
    at: Place,
    how: 'read' | 'declared' | 'assigned',
  ): void {
    // Outside strict mode a parameter changes with its place in `arguments`.
    if (name === 'arguments' && how === 'assigned')
      for (const parameter of varScopeOf(at.scope).names.keys())
        this.touch({ name: parameter }, at, how)
    const place: TouchedPlace = {
      name,
      path,
      isWritten: how !== 'read',
      isPlainField: name === 'this' && path.length === 1 && at.hasPlainThis,
      binding: undefined,
    }
    this.waiting.push({
      place,
      scope: at.scope,
      isAssignment: how === 'assigned' && !path.length,
    })
    for (const { statement, within } of at.open)
      (within === at.within ? statement.touched : statement.touchedLater).push(
        place,
      )
  }

  private note(what: 'isAsking' | 'isLooking' | 'isCopying', at: Place): void {
    for (const { statement, within } of at.open)
      if (within === at.within) statement[what] = true
  }

  /** Notes that the statements around are left: all of the function, or those inside the loop that `break` or `continue` speaks of. */
  private leave(at: Place, depth?: 'breaks' | 'loops'): void {
    for (const open of at.open)
      if (
        open.within === at.within &&
        (depth === undefined || open[depth] === at[depth])
      )
        open.statement.isLeaving = true
  }

  // ---- The walk ----

  private visitAll(nodes: readonly SyntaxNode[], at: Place): void {
    for (const node of nodes) this.visit(node, at)
  }

  private visit(node: SyntaxNode | undefined, at: Place): void {
    if (!node || isSilent(node)) return
    const read = this.readers[node.type]
    if (read) return read(node, at)
    // What this reader does not know can do anything.
    if (!PLAIN_NODES.has(node.type)) this.note('isAsking', at)
    this.visitParts(node, at)
  }

  private visitParts(node: SyntaxNode, at: Place): void {
    for (const [name, value] of Object.entries(node)) {
      if (SILENT_PARTS.has(name)) continue
      this.visitAll([value].flat().filter(isNode), at)
    }
  }

  /** Reads statements that stand one behind the other. */
  private visitList(nodes: readonly SyntaxNode[], at: Place): void {
    const list: ScriptStatement[] = []
    for (const node of nodes) {
      const firstLine = firstLineOf(node)
      const before = this.lines[firstLine - 1]?.slice(0, columnOf(node)) ?? ''
      const statement: ScriptStatement = {
        firstLine,
        lastLine: lastLineOf(node),
        isFirstOnLine: !before.trim(),
        isImport: node.type === 'ImportDeclaration',
        list,
        holder: at.open.at(-1)?.statement,
        within: at.within,
        touched: [],
        touchedLater: [],
        isAsking: false,
        isLooking: false,
        isCopying: false,
        isChanging: false,
        isLeaving: false,
      }
      list.push(statement)
      this.statements.push(statement)
      this.visit(node, { ...at, open: [...at.open, { ...at, statement }] })
    }
  }

  /** Reads what a condition or a loop runs: a block, or one statement alone. */
  private visitBody(node: SyntaxNode | undefined, at: Place): void {
    if (node?.type === 'BlockStatement') this.visit(node, at)
    else if (node) this.visitList([node], at)
  }

  /** What each type of node does; every other one only holds its parts. */
  private readonly readers: Readonly<
    Record<string, (node: SyntaxNode, at: Place) => void>
  > = {
    ...this.namesAndCalls(),
    ...this.assignments(),
    ...this.typeScriptValues(),
    ...this.functionsAndClasses(),
    ...this.blocks(),
    ...this.exits(),
  }

  // ---- Names and calls ----

  private namesAndCalls(): StatementReader['readers'] {
    const word = (node: SyntaxNode, at: Place): void => {
      this.readName(node, at)
    }
    const member = (node: SyntaxNode, at: Place): void => {
      this.note('isLooking', at)
      this.touchMember(node, at, 'read')
    }
    const asking = (node: SyntaxNode, at: Place): void => {
      this.note('isAsking', at)
      this.visitParts(node, at)
    }
    const call = (node: SyntaxNode, at: Place): void => {
      this.readCall(node, at)
    }
    const copying = (node: SyntaxNode, at: Place): void => {
      this.note('isCopying', at)
      this.visitParts(node, at)
    }
    return {
      Identifier: word,
      ThisExpression: word,
      Super: word,
      MemberExpression: member,
      OptionalMemberExpression: member,
      JSXMemberExpression: member,
      CallExpression: call,
      OptionalCallExpression: call,
      NewExpression: call,
      TaggedTemplateExpression: asking,
      ImportExpression: asking,
      AwaitExpression: asking,
      YieldExpression: asking,
      Decorator: asking,
      SpreadElement: copying,
      JSXSpreadAttribute: copying,
      JSXSpreadChild: copying,
      // `'name' in user` looks into the whole of it.
      BinaryExpression: (node, at): void => {
        if (node['operator'] === 'in') this.note('isCopying', at)
        this.visitParts(node, at)
      },
      JSXOpeningElement: (node, at): void => {
        const name = partOf(node, 'name')
        // A name without a capital is an element of the page.
        if (/^[A-Z_$]/.test(wordOf(name, 'name') ?? '')) this.readName(name, at)
        else if (name?.type === 'JSXMemberExpression') this.visit(name, at)
        this.visitAll(partsOf(node, 'attributes'), at)
      },
      ObjectProperty: (node, at): void => {
        this.visitKey(node, at)
        this.visit(partOf(node, 'value'), at)
      },
    }
  }

  private readName(node: SyntaxNode | undefined, at: Place): void {
    const name = rootWordOf(node)
    if (name !== undefined && name !== 'undefined')
      this.touch({ name }, at, 'read')
  }

  /** Notes what a member names (`house.isArmed`), and reads what is calculated in it. */
  private touchMember(
    member: SyntaxNode,
    at: Place,
    how: 'read' | 'assigned',
  ): void {
    const path: string[] = []
    let inner: SyntaxNode | undefined = member
    while (inner && isMember(inner)) {
      path.unshift(memberWordOf(inner))
      if (inner['computed'] === true) this.visit(partOf(inner, 'property'), at)
      inner = uncast(partOf(inner, 'object'))
    }
    const name = rootWordOf(inner) ?? ''
    if (!name) this.visit(inner, at)
    // Something without a name is changed all the same.
    if (name || how === 'assigned') this.touch({ name, path }, at, how)
  }

  private readCall(node: SyntaxNode, at: Place): void {
    const callee = uncast(partOf(node, 'callee'))
    this.note('isAsking', at)
    this.calls.push({
      start: offsetOf(node, 'start'),
      calleeEnd: callee ? offsetOf(callee, 'end') : 0,
      given: partsOf(node, 'arguments').map((given) =>
        offsetOf(given, 'start'),
      ),
    })
    this.visit(callee, at)
    // The function gets the thing it belongs to.
    if (callee && isMember(callee)) this.readName(rootOf(callee), at)
    this.visitAll(partsOf(node, 'arguments'), at)
  }

  /** Reads the name of a member of an object or a class where it is calculated. */
  private visitKey(node: SyntaxNode, at: Place): void {
    if (node['computed'] === true) this.visit(partOf(node, 'key'), at)
  }

  // ---- Values that are given ----

  private assignments(): StatementReader['readers'] {
    return {
      VariableDeclaration: (node, at): void => {
        const scope = node['kind'] === 'var' ? varScopeOf(at.scope) : at.scope
        // `using` closes what it names when the block ends, the last one first.
        if (/using$/.test(wordOf(node, 'kind') ?? '')) this.note('isAsking', at)
        for (const declarator of partsOf(node, 'declarations')) {
          this.visit(partOf(declarator, 'init'), at)
          this.give(partOf(declarator, 'id'), at, (name) => {
            this.bind(name, scope)
            this.touch({ name }, at, 'declared')
          })
        }
      },
      AssignmentExpression: (node, at): void => {
        const target = partOf(node, 'left')
        if (node['operator'] !== '=') this.visit(target, at)
        this.visit(partOf(node, 'right'), at)
        this.assign(target, at)
      },
      UpdateExpression: (node, at): void => {
        this.visit(partOf(node, 'argument'), at)
        this.assign(partOf(node, 'argument'), at)
      },
      UnaryExpression: (node, at): void => {
        const argument = partOf(node, 'argument')
        if (node['operator'] === 'delete') this.assign(argument, at)
        else this.visit(argument, at)
      },
      ImportDeclaration: (node, at): void => {
        // The other module can give the name another value.
        for (const specifier of partsOf(node, 'specifiers'))
          this.bind(wordOf(partOf(specifier, 'local'), 'name'), at.scope, true)
      },
      ExportNamedDeclaration: (node, at): void => {
        this.visit(partOf(node, 'declaration'), at)
      },
    }
  }

  private assign(target: SyntaxNode | undefined, at: Place): void {
    this.give(target, at, (name) => {
      this.touch({ name }, at, 'assigned')
    })
  }

  /** Goes through what gets a value: a name, a member, or a pattern with several of them. */
  private give(
    written: SyntaxNode | undefined,
    at: Place,
    toName: (name: string) => void,
  ): void {
    const target = uncast(written)
    if (!target) return
    const name = wordOf(target, 'name')
    if (target.type === 'Identifier' && name !== undefined) return toName(name)
    if (isMember(target)) return this.touchMember(target, at, 'assigned')
    if (/^(?:Object|Array)Pattern$/.test(target.type))
      this.note('isCopying', at)
    else if (!PATTERN_PARTS.has(target.type)) this.note('isAsking', at)
    // The value a name falls back to.
    if (target.type === 'AssignmentPattern')
      this.visit(partOf(target, 'right'), at)
    this.visitKey(target, at)
    for (const inner of givenIn(target)) this.give(inner, at, toName)
  }

  private bind(
    name: string | undefined,
    scope: Scope<NameBinding>,
    isAssigned = false,
  ): void {
    if (name !== undefined)
      scope.names.set(name, {
        home: varScopeOf(scope),
        isAssigned,
        isShared: false,
      })
  }

  /** Binds what carries its name as its `id`, such as a class or an enumeration, which cannot be used above its line. */
  private declareNamed(node: SyntaxNode, at: Place): void {
    const name = wordOf(firstOfName(partOf(node, 'id')), 'name')
    if (name === undefined) return
    this.bind(name, at.scope)
    this.touch({ name }, at, 'declared')
  }

  // ---- What only TypeScript writes and what runs all the same ----

  private typeScriptValues(): StatementReader['readers'] {
    return {
      TSEnumDeclaration: (node, at): void => {
        const members = partsOf(partOf(node, 'body') ?? node, 'members')
        const inner = { ...at, scope: scopeIn(at.scope) }
        // A member can name an earlier one: `enum Size { small = 1, large = small * 2 }`.
        for (const member of members)
          this.bind(wordOf(partOf(member, 'id'), 'name'), inner.scope)
        for (const member of members)
          this.visit(partOf(member, 'initializer'), inner)
        this.declareNamed(node, at)
      },
      TSModuleDeclaration: (node, at): void => {
        this.declareNamed(node, at)
        this.visit(partOf(node, 'body'), at)
      },
      TSModuleBlock: (node, at): void => {
        this.visitList(partsOf(node, 'body'), {
          ...at,
          scope: scopeIn(at.scope, true),
        })
      },
      TSImportEqualsDeclaration: (node, at): void => {
        const from = partOf(node, 'moduleReference')
        if (node['importKind'] === 'type') return
        if (from?.type === 'TSExternalModuleReference')
          this.note('isAsking', at)
        else {
          this.note('isLooking', at)
          this.readName(firstOfName(from), at)
        }
        this.declareNamed(node, at)
      },
      TSExportAssignment: (node, at): void => {
        this.visit(partOf(node, 'expression'), at)
        this.touch({ name: 'module', path: ['exports'] }, at, 'assigned')
      },
    }
  }

  // ---- Functions and classes ----

  private functionsAndClasses(): StatementReader['readers'] {
    const made = (node: SyntaxNode, at: Place): void => {
      this.readFunction(node, at)
    }
    const method = (node: SyntaxNode, at: Place): void => {
      this.readMember(node, at)
      this.readFunction(node, at)
    }
    const property = (node: SyntaxNode, at: Place): void => {
      this.readMember(node, at)
      this.visit(
        partOf(node, 'value'),
        node['static'] === true ? at : this.inside(node, at),
      )
    }
    return {
      // It can be called above its line as well, so its place changes nothing.
      FunctionDeclaration: (node, at): void => {
        this.bind(wordOf(partOf(node, 'id'), 'name'), at.scope)
        this.readFunction(node, at)
      },
      FunctionExpression: made,
      ArrowFunctionExpression: made,
      ObjectMethod: method,
      ClassMethod: method,
      ClassPrivateMethod: method,
      ClassProperty: property,
      ClassPrivateProperty: property,
      ClassAccessorProperty: property,
      ClassDeclaration: (node, at): void => {
        this.readClass(node, at)
        this.declareNamed(node, at)
      },
      ClassExpression: (node, at): void => {
        // Its name is known inside alone.
        const inner = { ...at, scope: scopeIn(at.scope) }
        this.bind(wordOf(partOf(node, 'id'), 'name'), inner.scope)
        this.readClass(node, inner)
      },
    }
  }

  private readClass(node: SyntaxNode, at: Place): void {
    const parent = partOf(node, 'superClass')
    this.visit(parent, at)
    this.visitAll(partsOf(node, 'decorators'), at)
    this.visit(partOf(node, 'body'), { ...at, hasPlainThis: !parent })
  }

  /** Reads of a member of an object or a class what runs where that stands: its name and its decorators. One that runs code when it is read or written (`get total() { … }`) is noted by its name. */
  private readMember(member: SyntaxNode, at: Place): void {
    this.visitKey(member, at)
    this.visitAll(partsOf(member, 'decorators'), at)
    const isAccessor =
      /^[gs]et$/.test(wordOf(member, 'kind') ?? '') ||
      member.type === 'ClassAccessorProperty'
    if (isAccessor) this.accessors.add(keyWordOf(member))
  }

  /** The place inside a function: what is touched there is touched later. */
  private inside(node: SyntaxNode, at: Place): Place {
    const within: ScriptFunction = {
      firstLine: firstLineOf(node),
      lastLine: lastLineOf(node),
      start: offsetOf(node, 'start'),
      end: offsetOf(node, 'end'),
      outer: at.within,
    }
    this.functions.push(within)
    return {
      ...at,
      within,
      scope: scopeIn(at.scope, true),
      breaks: 0,
      loops: 0,
      // An arrow function and the members of a class have the `this` around them.
      hasPlainThis: at.hasPlainThis && !OWN_THIS.has(node.type),
    }
  }

  private readFunction(node: SyntaxNode, at: Place): void {
    const inner = this.inside(node, at)
    const body = partOf(node, 'body')
    if (node.type === 'FunctionExpression')
      this.bind(wordOf(partOf(node, 'id'), 'name'), inner.scope)
    // A decorator of a parameter runs where the class stands.
    for (const parameter of partsOf(node, 'params'))
      this.visitAll(partsOf(parameter, 'decorators'), at)
    for (const parameter of partsOf(node, 'params'))
      this.give(partOf(parameter, 'parameter') ?? parameter, inner, (name) => {
        this.bind(name, inner.scope)
      })
    if (body?.type === 'BlockStatement')
      this.visitList(partsOf(body, 'body'), inner)
    else this.visit(body, inner)
  }

  // ---- Blocks and what ends them ----

  private blocks(): StatementReader['readers'] {
    const block = (node: SyntaxNode, at: Place): void => {
      this.visitList(partsOf(node, 'body'), {
        ...at,
        scope: scopeIn(at.scope),
      })
    }
    const loop = (node: SyntaxNode, at: Place): void => {
      this.readLoop(node, { ...at, scope: scopeIn(at.scope) })
    }
    return {
      BlockStatement: block,
      StaticBlock: block,
      ForStatement: loop,
      ForInStatement: loop,
      ForOfStatement: loop,
      WhileStatement: loop,
      DoWhileStatement: loop,
      IfStatement: (node, at): void => {
        this.visit(partOf(node, 'test'), at)
        this.visitBody(partOf(node, 'consequent'), at)
        this.visitBody(partOf(node, 'alternate'), at)
      },
      LabeledStatement: (node, at): void => {
        this.visitBody(partOf(node, 'body'), at)
      },
      SwitchStatement: (node, at): void => {
        const inner = {
          ...at,
          scope: scopeIn(at.scope),
          breaks: at.breaks + 1,
        }
        this.visit(partOf(node, 'discriminant'), at)
        for (const branch of partsOf(node, 'cases')) {
          this.visit(partOf(branch, 'test'), inner)
          this.visitList(partsOf(branch, 'consequent'), inner)
        }
      },
      CatchClause: (node, at): void => {
        const inner = { ...at, scope: scopeIn(at.scope) }
        this.give(partOf(node, 'param'), inner, (name) => {
          this.bind(name, inner.scope)
        })
        this.visit(partOf(node, 'body'), inner)
      },
    }
  }

  private readLoop(node: SyntaxNode, at: Place): void {
    if (node['await'] === true) this.note('isAsking', at)
    if (/^For(?:In|Of)/.test(node.type)) this.note('isCopying', at)
    for (const name of LOOP_HEAD) {
      const part = partOf(node, name)
      // A name that is there already gets a value at each turn.
      if (name === 'left' && part?.type !== 'VariableDeclaration')
        this.assign(part, at)
      else this.visit(part, at)
    }
    this.visitBody(partOf(node, 'body'), {
      ...at,
      breaks: at.breaks + 1,
      loops: at.loops + 1,
    })
  }

  private exits(): StatementReader['readers'] {
    const exit = (node: SyntaxNode, at: Place): void => {
      this.leave(at)
      this.visit(partOf(node, 'argument'), at)
    }
    return {
      ReturnStatement: exit,
      ThrowStatement: exit,
      BreakStatement: (node, at): void => {
        this.leave(at, partOf(node, 'label') ? undefined : 'breaks')
      },
      ContinueStatement: (node, at): void => {
        this.leave(at, partOf(node, 'label') ? undefined : 'loops')
      },
    }
  }
}

/** Whether a node runs nothing: a type, or what TypeScript or Flow only declares. Called by {@link StatementReader}. @example isSilent(node) // => true for `declare const VERSION: string` */
const isSilent = (node: SyntaxNode): boolean =>
  SILENT_NODES.has(node.type) ||
  node.type.startsWith('Declare') ||
  node['declare'] === true
/** Takes off the types and brackets around a value, which change nothing of it; an `await` stays. Called by {@link StatementReader}. @example uncast(node)?.type // => 'Identifier' for `(list as Row[])!` */
function uncast(node: SyntaxNode | undefined): SyntaxNode | undefined {
  let inner = node
  while (inner && CASTS.has(inner.type)) inner = partOf(inner, 'expression')
  return inner
}
/** The first node of a member: `house` of `house.doors.first`. Called by {@link StatementReader}. @example rootOf(member)?.type // => 'Identifier' */
function rootOf(member: SyntaxNode): SyntaxNode | undefined {
  let inner: SyntaxNode | undefined = member
  while (inner && isMember(inner)) inner = uncast(partOf(inner, 'object'))
  return inner
}
/** The first word of a name of TypeScript: `Shop` of `Shop.Cart`. Called by {@link StatementReader}. @example firstOfName(node)?.type // => 'Identifier' */
function firstOfName(node: SyntaxNode | undefined): SyntaxNode | undefined {
  let inner = node
  while (inner?.type === 'TSQualifiedName') inner = partOf(inner, 'left')
  return inner
}
/** The word of a node that is a name by itself. Called by {@link StatementReader}. @example rootWordOf(identifier) // => 'house' */
function rootWordOf(node: SyntaxNode | undefined): string | undefined {
  if (node?.type === 'ThisExpression') return 'this'
  if (node?.type === 'Super') return 'super'
  return node && /^(?:JSX)?Identifier$/.test(node.type)
    ? wordOf(node, 'name')
    : undefined
}
/** The name of a member of an object or a class, as a member of a value writes it; empty for one that is calculated. Called by {@link StatementReader}. @example keyWordOf(getter) // => 'total' */
function keyWordOf(member: SyntaxNode): string {
  const key = partOf(member, 'key')
  return key?.type === 'PrivateName'
    ? `#${wordOf(partOf(key, 'id'), 'name') ?? ''}`
    : (wordOf(key, 'name') ?? wordOf(key, 'value') ?? '')
}
/** The targets inside a pattern. Called by {@link StatementReader}. @example givenIn(pattern).length // => 2 for `{ a, b }` */
const givenIn = (pattern: SyntaxNode): SyntaxNode[] =>
  [
    partOf(pattern, 'left'),
    partOf(pattern, 'argument'),
    pattern.type === 'ObjectProperty' ? partOf(pattern, 'value') : undefined,
    ...partsOf(pattern, 'elements'),
    ...partsOf(pattern, 'properties'),
  ].filter((node) => node !== undefined)
/** Whether code that is not seen here can change what is read: a property, a name that gets another value, or one of no script here. Called by {@link StatementReader}. @example canChange({ name: 'rows', path: ['length'], isWritten: false, isPlainField: false, binding }) // => true */
const canChange = ({ path, isWritten, binding }: TouchedPlace): boolean =>
  !isWritten && (path.length > 0 || !binding || binding.isAssigned)
/** Whether code that is not seen here can see what is written: a property, or a name a function around or inside knows. Called by {@link StatementReader}. @example canBeSeen({ name: 'total', path: [], isWritten: true, isPlainField: false, binding }) // => false for a name of this function alone */
const canBeSeen = ({ path, isWritten, binding }: TouchedPlace): boolean =>
  isWritten && (path.length > 0 || !binding || binding.isShared)

/**
 * Reads the statements of a script of JavaScript or TypeScript: which names each one reads and writes, whether it runs code nobody sees here, and whether it leaves its function.
 *
 * Why: a Parsons Problem tells a learner which lines may change places, and only that shows it. A name is told from another one of the same letters by its scope, so the parameter of a callback is not the constant of the line before.
 * A component file is read by its scripts, at their own lines.
 * Called by {@link scriptLineOrder}, once for a file.
 *
 * @param lines - The file's lines.
 * @param path - Its path, whose extension names the dialect.
 * @returns The statements in the order they begin, or `undefined` for a file of another language and for one that cannot be read without a guess.
 * @example
 * scriptStatementsOf(['const a = load()', 'say(a)'], 'src/a.ts')?.statements[0]?.isAsking // => true
 */
export function scriptStatementsOf(
  lines: readonly string[],
  path: string,
): ScriptStatements | undefined {
  if (!isScriptPath(path)) return undefined
  const reader = new StatementReader(lines)
  const top = scopeIn<NameBinding>(undefined, true)
  const programs = extractComponentScriptBlocks(lines, path).map(
    ({ lines: script, startLine }) =>
      parsedScriptOf(script.join('\n'), path, startLine),
  )
  if (programs.includes(undefined)) return undefined
  for (const program of programs) reader.read(program!, top)
  reader.finish()
  const { statements, functions, calls } = reader
  return { statements, functions, calls }
}
