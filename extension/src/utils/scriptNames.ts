import { partOf, wordOf, type SyntaxNode } from './parsedScriptOf'

/** What code writes to name a thing: `load`, `db.query`, `this.store.load`, `db.select().from`. */
export type WrittenName = {
  /** The whole name; a call inside it ends with `()`, a place that is calculated reads `[]`. */
  name: string
  /** The node its first word stands in: an identifier, `this` or `super`. */
  root: SyntaxNode
}

/** What stands around a value without changing it: a type, brackets, or the wait for it. */
const WRAPPERS: ReadonlySet<string> = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'TypeCastExpression',
  'ParenthesizedExpression',
  'AwaitExpression',
])
const MEMBERS: ReadonlySet<string> = new Set([
  'MemberExpression',
  'OptionalMemberExpression',
  'JSXMemberExpression',
])
const CALLS: ReadonlySet<string> = new Set([
  'CallExpression',
  'OptionalCallExpression',
])
/** The words a name can begin with that are no identifier. */
const ROOT_WORDS: Readonly<Record<string, string>> = {
  ThisExpression: 'this',
  Super: 'super',
}

/** Whether a node names a part of something: `a.b`. Called by {@link scriptSyntaxOf}. @example isMember(node) // => true */
export const isMember = (node: SyntaxNode): boolean => MEMBERS.has(node.type)
/** Whether a node calls something with brackets. Called by {@link scriptSyntaxOf}. @example isCall(node) // => true */
export const isCall = (node: SyntaxNode): boolean => CALLS.has(node.type)
/** Whether a node only stands around a value. Called by {@link scriptSyntaxOf}. @example isWrapper(node) // => true for `value as Row` */
export const isWrapper = (node: SyntaxNode): boolean => WRAPPERS.has(node.type)

/** Takes off what stands around a value: `(await load()) as Row` is `load()`. Called by {@link writtenNameOf} and by {@link scriptSyntaxOf}. @example unwrapped(node).type // => 'CallExpression' */
export function unwrapped(node: SyntaxNode): SyntaxNode {
  let value = node
  while (WRAPPERS.has(value.type)) {
    const inner = partOf(value, 'expression') ?? partOf(value, 'argument')
    if (!inner) break
    value = inner
  }
  return value
}

/** The name behind the last dot of a member; `[]` for one that is calculated. Called by {@link writtenNameOf}. @example memberWordOf(member) // => 'query' */
export function memberWordOf(member: SyntaxNode): string {
  const property = partOf(member, 'property')
  if (member['computed'] === true)
    return property?.type === 'StringLiteral'
      ? (wordOf(property, 'value') ?? '[]')
      : '[]'
  if (property?.type === 'PrivateName')
    return `#${wordOf(partOf(property, 'id'), 'name') ?? ''}`
  return wordOf(property, 'name') ?? '[]'
}

/**
 * Reads what code writes to name a thing, from its first word to its last.
 * Called by {@link scriptSyntaxOf} for what is called, drawn or read.
 * @param node - The expression.
 * @returns The name with its first word, or `undefined` for an expression that begins with no name (`[1].map`).
 * @example
 * writtenNameOf(calleeOf('db.query(1)'))?.name        // => 'db.query'
 * writtenNameOf(calleeOf('db.select().from(a)'))?.name // => 'db.select().from'
 */
export function writtenNameOf(node: SyntaxNode): WrittenName | undefined {
  const words: string[] = []
  let at = unwrapped(node)
  for (;;) {
    if (isMember(at)) words.unshift(memberWordOf(at))
    else if (isCall(at)) words.unshift('()')
    else break
    const inner = partOf(at, 'object') ?? partOf(at, 'callee')
    if (!inner) return undefined
    at = unwrapped(inner)
  }
  const first = wordOf(at, 'name') ?? ROOT_WORDS[at.type]
  if (first === undefined) return undefined
  // `db.select().from`, `rows[]`: a call and a calculated place stand right behind what they belong to.
  const name = [first, ...words].join('.').replace(/\.(?=\(\)|\[\])/g, '')
  return { name, root: at }
}
