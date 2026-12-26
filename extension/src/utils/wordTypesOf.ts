import type { ShownWords } from './createShownWords'
import type { TokenizedSource } from './functionBodiesOf'
import { lineAt } from './sourcePlaces'
import {
  TYPE_BINDING,
  type SourceType,
  type TypeField,
  type TypeName,
  type TypeShape,
  type WrittenType,
} from './writtenType'

/** The tokens of a source without its comments, by their places from 0. */
type Words = {
  source: TokenizedSource
  language: Language
  shownWord: ShownWords
  /** The token of each place. */
  tokens: readonly number[]
  /** The place of the bracket a word stands in; -1 for one in none. */
  holderOf: (at: number) => number
  textAt: (at: number) => string
  lineOf: (at: number) => number
  /** Whether something stands between a place and the one before it. */
  isApart: (at: number) => boolean
  /** The place behind what begins at a place: behind the closing bracket of an opening one, and behind a whole list of types (`<Key, Row>`). */
  behind: (at: number) => number
}
/** Places from the first to the one after the last. */
type Span = { from: number; to: number }
type Language = 'rust' | 'swift' | 'go'
/** What stands before the name of a member, read away. */
type MemberHead = {
  at: number
  marks: string[]
  /** The word that says what the member is: `let`, `case`, `func`. */
  kind: string | undefined
}

const LANGUAGE_OF: Readonly<Record<string, Language>> = {
  rs: 'rust',
  swift: 'swift',
  go: 'go',
}
const NAME = /^[\p{L}_][\w\u0080-\uffff]*$/u
const DECLARING_WORD = /^(?:type|class|actor|struct|enum)$/
/** The words that can stand before a member and say nothing of its type. */
const MODIFIER =
  /^(?:pub|public|private|fileprivate|internal|open|package|static|class|final|override|lazy|weak|unowned|mutating|nonmutating|nonisolated|isolated|required|convenience|dynamic|indirect|async|unsafe)$/
/** The words before a member of Swift that say what it is. */
const SWIFT_KIND =
  /^(?:let|var|case|func|init|deinit|subscript|struct|class|actor|enum|protocol|extension|typealias|associatedtype|import)$/
/** Those a reader is told of beside the name. */
const MARK = /^(?:private|fileprivate|static)$/
/** The signs a statement goes on behind, over the end of a line, and those it goes on with on the next. */
const GOES_ON_BEHIND = /^(?:[-+*/%|&:=,.<]|where)$/
const GOES_ON_WITH = /^(?:[-+/%|&:=,.?]|where)$/
/** What can stand in a list of types; anything else means that its `<` compares. */
const IN_TYPE_LIST =
  /^(?:[\p{L}_$][\w$\u0080-\uffff]*|\d\w*|'.*|[-.,:?!&+=*>])$/u
/** The most words a list of types is looked for in, so a comparison costs one look. */
const TYPE_LIST_MAX_WORDS = 200

/** The language whose types are read by their words; `undefined` for every other one. Called by {@link sourceTypesOf} and {@link wordTypesOf}. @example wordLanguageOf('door.rs') // => 'rust' */
export const wordLanguageOf = (path: string): Language | undefined =>
  LANGUAGE_OF[/\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? '']

/** The place behind a list of types that a `<` opens; `undefined` where it compares or shifts. Called by {@link wordsOf} for each `<`. */
function endOfTypeList(
  textAt: (at: number) => string,
  behindBracket: (at: number) => number,
  from: number,
): number | undefined {
  let depth = 0
  const last = from + TYPE_LIST_MAX_WORDS
  for (let at = from; at < last; at = behindBracket(at)) {
    const word = textAt(at)
    if (word === '<') depth += 1
    // The `>` of `->` closes nothing.
    else if (word === '>' && textAt(at - 1) !== '-') depth -= 1
    else if (!/^[([]$/.test(word) && !IN_TYPE_LIST.test(word)) return undefined
    if (depth === 0) return at + 1
  }
  return undefined
}

/** Lists the places of a source's words. Called by {@link wordTypesOf}. */
function wordsOf(
  source: TokenizedSource,
  language: Language,
  shownWord: ShownWords,
): Words {
  const { kinds, starts, ends, pairs } = source.tokens
  const tokens = Array.from(kinds.keys()).filter(
    (index) => kinds[index] !== 'comment',
  )
  const placeOf = new Map(tokens.map((token, at) => [token, at]))
  const textAt = (at: number): string => {
    const token = tokens[at]
    return token === undefined
      ? ''
      : source.text.slice(starts[token], ends[token])
  }
  const behindBracket = (at: number): number => {
    const token = tokens[at] ?? -1
    const isOpen = kinds[token] === 'open' && pairs[token] !== -1
    return (isOpen ? placeOf.get(pairs[token]!)! : at) + 1
  }
  return {
    source,
    language,
    shownWord,
    tokens,
    holderOf: (at) => placeOf.get(source.tokens.parents[tokens[at]!]!) ?? -1,
    textAt,
    lineOf: (at) =>
      lineAt(source.lineStarts, starts[tokens[at] ?? -1] ?? 0) + 1,
    isApart: (at) => starts[tokens[at] ?? -1] !== ends[tokens[at - 1] ?? -1],
    behind: (at) =>
      (textAt(at) === '<' && language !== 'go'
        ? endOfTypeList(textAt, behindBracket, at)
        : undefined) ?? behindBracket(at),
  }
}

/** Cuts a span at each word that ends a part, outside every bracket and every list of types. Called by the readers below. @param isEnd - Whether a part ends at a place, and whether the next one begins behind it (`behind`) or with it (`before`). */
function cutAt(
  words: Words,
  { from, to }: Span,
  isEnd: (at: number) => 'behind' | 'before' | undefined,
): Span[] {
  const parts: Span[] = []
  let first = from
  for (let at = from; at < to; at = words.behind(at)) {
    const end = isEnd(at)
    if (!end) continue
    parts.push({ from: first, to: at })
    first = end === 'behind' ? at + 1 : at
  }
  parts.push({ from: first, to })
  return parts.filter((part) => part.to > part.from)
}
/** Cuts a span at its commas. Called by the readers below. */
const partsBetweenCommas = (words: Words, span: Span): Span[] =>
  cutAt(words, span, (at) => (words.textAt(at) === ',' ? 'behind' : undefined))

/** How a word of a type may be shown. Called by {@link writtenIn}. */
function shownAt({ source, tokens, shownWord }: Words, at: number): string {
  const { kinds, starts, ends } = source.tokens
  const token = tokens[at]!
  const isValue = /^(?:opaque|number)$/.test(kinds[token]!)
  return shownWord(starts[token]!, ends[token]!, isValue ? 'value' : 'name')
}
/** Whether a word names a type of its own: behind a dot or a `::` it is a part of another name, and before a colon the name of a value. Called by {@link writtenIn}. */
const isTypeNameAt = ({ source, tokens, textAt }: Words, at: number): boolean =>
  source.tokens.kinds[tokens[at]!] === 'word' &&
  !/^[.:]$/.test(
    textAt(at - 1) === ':' && textAt(at - 2) !== ':' ? '' : textAt(at - 1),
  ) &&
  !/^[.:]$/.test(textAt(at + 1))
/** Whether something beside a name binds closer than a choice or a sum of types does. Called by {@link writtenIn}. */
const bindingAt = ({ textAt, behind, language }: Words, at: number): number => {
  const next = textAt(
    behind(at + 1) > at + 2 && textAt(at + 1) === '<' ? behind(at + 1) : at + 1,
  )
  const isBound =
    /^[?![]$/.test(next) ||
    /^[&*]$/.test(textAt(at - 1)) ||
    (language === 'go' && textAt(at - 1) === ']')
  return isBound ? TYPE_BINDING.single : TYPE_BINDING.open
}

/** Writes a span on one line, without its comments, with the places of the names that can open. Called wherever a part of a type is kept. @example writtenIn(words, { from: 0, to: 3 }).text // => 'Vec<Row>' */
function writtenIn(words: Words, { from, to }: Span): WrittenType {
  const { source, tokens, textAt } = words
  const { starts, ends } = source.tokens
  const names: TypeName[] = []
  let text = ''
  for (let at = from; at < to; at++) {
    // Between two words without a comment stands what the source has.
    const between =
      at === from
        ? ''
        : source.text.slice(ends[tokens[at - 1]!], starts[tokens[at]!])
    text += /\S/.test(between) ? ' ' : between.replace(/\s+/g, ' ')
    if (isTypeNameAt(words, at))
      names.push({
        name: textAt(at),
        at: text.length,
        binding: bindingAt(words, at),
        given: () => givenBehind(words, at + 1),
      })
    text += shownAt(words, at)
  }
  const isOpen = /[+&|]|->/.test(text)
  return {
    text: text.replace(/[;,]$/, '').trim(),
    names,
    binding: isOpen ? TYPE_BINDING.open : TYPE_BINDING.single,
  }
}
/** The span between two brackets that begin at a place. Called by the readers below. */
const insideOf = (words: Words, open: number): Span => ({
  from: open + 1,
  to: Math.max(open + 1, words.behind(open) - 1),
})
/** The types that stand in a list behind a name: `<Row>`, in Go `[Row]`. Called by {@link writtenIn} and {@link shapeOf}. */
function givenBehind(words: Words, open: number): TypeShape[] {
  const sign = words.language === 'go' ? '[' : '<'
  if (words.textAt(open) !== sign || words.behind(open) === open + 1) return []
  return partsBetweenCommas(words, insideOf(words, open)).map((part) =>
    shapeOf(words, part),
  )
}
/** Reads what a written type is made of: a name with the types it is given, or a text. Called by {@link givenBehind} and {@link declaredShapeOf}. */
function shapeOf(words: Words, span: Span): TypeShape {
  const written = {
    ...writtenIn(words, span),
    line: words.lineOf(span.from),
  }
  const name = words.textAt(span.from)
  const isWhole =
    span.from + 1 === span.to || words.behind(span.from + 1) === span.to
  return NAME.test(name) && isWhole
    ? {
        ...written,
        form: 'name',
        name,
        given: givenBehind(words, span.from + 1),
      }
    : { ...written, form: 'text' }
}

/** Whether a line ends before a place, and with it a member. Called by {@link membersIn} and {@link declaredShapeOf}. */
const endsLineBefore = (words: Words, at: number, from: number): boolean =>
  at > from &&
  words.lineOf(at) > words.lineOf(at - 1) &&
  !GOES_ON_BEHIND.test(words.textAt(at - 1)) &&
  // A field of Go can be called `where`.
  (words.language === 'go' || !GOES_ON_WITH.test(words.textAt(at)))
/** Cuts what stands in the braces of a type into its members: Rust parts them with commas, Swift and Go with the ends of lines. Called by {@link readBody}. */
const membersIn = (words: Words, inside: Span): Span[] =>
  words.language === 'rust'
    ? partsBetweenCommas(words, inside)
    : cutAt(words, inside, (at) => {
        if (words.textAt(at) === ';') return 'behind'
        return endsLineBefore(words, at, inside.from) ? 'before' : undefined
      })
/** The place behind an attribute: `@Published`, `@Environment(\.dismiss)`, `#[serde(default)]`. Called by {@link memberHeadOf}. */
function behindAttribute(words: Words, at: number): number {
  let behind = words.behind(at + 1)
  while (words.textAt(behind) === '.') behind += 2
  const hasList = words.textAt(behind) === '(' && !words.isApart(behind)
  return hasList ? words.behind(behind) : behind
}
/** Whether a word of Swift says what a member is; the `class` of `class func` says whose it is. Called by {@link behindMemberWord} and {@link memberHeadOf}. */
const isKindAt = ({ textAt, language }: Words, at: number): boolean =>
  language === 'swift' &&
  SWIFT_KIND.test(textAt(at)) &&
  !(textAt(at) === 'class' && /^(?:func|var|let)$/.test(textAt(at + 1)))
/** The place behind an attribute or a word that stands before a member. Called by {@link memberHeadOf}. @returns The place itself where the member begins. */
function behindMemberWord(words: Words, at: number): number {
  const word = words.textAt(at)
  const next = words.textAt(at + 1)
  if (word === '@' || (word === '#' && next === '['))
    return behindAttribute(words, at)
  if (!MODIFIER.test(word) || next === ':') return at
  // `pub(crate)`, `private(set)`: who may write it.
  return next === '(' ? words.behind(at + 1) : at + 1
}
/** The word before a member a reader is told of; `private(set)` says only who may write it. Called by {@link memberHeadOf}. */
function markAt({ textAt }: Words, at: number): string[] {
  const word = textAt(at)
  if (word === 'class') return ['static']
  return MARK.test(word) && textAt(at + 1) !== '(' ? [word] : []
}
/** Reads what stands before the name of a member. Called by {@link fieldsOfMember}. @example memberHeadOf(words, spanOf('private let id: Int')) // => { at: 2, marks: ['private'], kind: 'let' } */
function memberHeadOf(words: Words, { from, to }: Span): MemberHead {
  const marks: string[] = []
  let at = from
  while (at < to && !isKindAt(words, at)) {
    const behind = behindMemberWord(words, at)
    if (behind === at) return { at, marks, kind: undefined }
    marks.push(...markAt(words, at))
    at = behind
  }
  return at < to
    ? { at: at + 1, marks, kind: words.textAt(at) }
    : { at, marks, kind: undefined }
}

const NO_FIELD = {
  marks: [],
  isOptional: false,
  isReadonly: false,
  isMethod: false,
  hasColon: false,
}
const nothing: WrittenType = {
  text: '',
  names: [],
  binding: TYPE_BINDING.single,
}
/** The place a type ends at: before the value, the body or, in Go, the tag behind it. Called by {@link typedField}. */
function endOfType(words: Words, { from, to }: Span): number {
  const isEnd = (at: number): boolean => {
    const word = words.textAt(at)
    if (word === '=') return true
    if (words.language === 'go') return /^["`]/.test(word)
    return word === '{' && words.language === 'swift'
  }
  for (let at = from; at < to; at = words.behind(at)) if (isEnd(at)) return at
  return to
}
/** The name at a place and the place behind it; Rust writes a word of the language as `r#type`. Called by the readers of members. */
function nameAt(words: Words, at: number): { name: string; behind: number } {
  const isRaw =
    words.textAt(at) === 'r' &&
    words.textAt(at + 1) === '#' &&
    !words.isApart(at + 1)
  return isRaw
    ? { name: `r#${words.textAt(at + 2)}`, behind: at + 3 }
    : { name: shownAt(words, at), behind: at + 1 }
}
/** Reads a name with the type behind it. Called by {@link fieldsOfMember}. */
function typedField(
  words: Words,
  { from, to }: Span,
  marks: readonly string[],
): TypeField {
  const { name, behind } = nameAt(words, from)
  const hasColon = words.textAt(behind) === ':'
  const start = hasColon ? behind + 1 : behind
  const type = { from: start, to: endOfType(words, { from: start, to }) }
  return {
    ...NO_FIELD,
    name,
    marks,
    hasColon,
    type: type.to > type.from ? writtenIn(words, type) : nothing,
    line: words.lineOf(from),
  }
}
/** Gives the names before the last one of a list its type: `X, Y int` of Go, `let a, b: Int` of Swift. Called by {@link fieldsOfMember}. */
function withSharedType(fields: readonly TypeField[]): TypeField[] {
  const shared: TypeField[] = []
  for (const field of fields.toReversed()) {
    const next = shared[0]
    const isWithout = field.type.text === '' && next !== undefined
    shared.unshift(
      isWithout
        ? { ...field, type: next.type, hasColon: next.hasColon }
        : field,
    )
  }
  return shared
}
/** Reads a case of an `enum`, with what it holds or stands for. Called by {@link fieldsOfMember}. */
function caseField(words: Words, { from, to }: Span): TypeField {
  const { name, behind } = nameAt(words, from)
  return {
    ...NO_FIELD,
    name,
    type: behind < to ? writtenIn(words, { from: behind, to }) : nothing,
    line: words.lineOf(from),
  }
}
/** Reads a member that is a function. Called by {@link fieldsOfMember}. */
const functionField = (
  words: Words,
  { from, to }: Span,
  marks: readonly string[],
): TypeField => ({
  ...typedField(words, { from, to }, marks),
  isMethod: true,
})

/** Reads a member that has no name of its own as the text it is written with. Called by {@link goFields} and {@link fieldsOfMember}. */
const wholeField = (words: Words, span: Span): TypeField => ({
  ...NO_FIELD,
  name: '',
  type: writtenIn(words, span),
  line: words.lineOf(span.from),
})
/** Whether a member of a type of Go is a type that stands in it whole: `*sql.DB`, `io.Reader`, `Cache[Key, Row]`, `~int | ~string`. Called by {@link goFields}. */
function isWholeMember(words: Words, { from, to }: Span): boolean {
  const next = words.textAt(from + 1)
  if (/^[*~]$/.test(words.textAt(from)) || from + 1 >= to) return true
  // `rows [4]Row` has a type behind its brackets.
  return next === '[' ? words.behind(from + 1) >= to : /^[."`|]/.test(next)
}
/** Reads a member of a struct or an interface of Go: names with their type, a function, or a type that stands in it whole. Called by {@link fieldsOfMember}. */
function goFields(words: Words, member: Span): TypeField[] {
  const { from } = member
  if (isWholeMember(words, member))
    return [wholeField(words, { from, to: endOfType(words, member) })]
  // `Get(id string) (Row, error)` of an interface has no colon and no comma between names.
  if (words.textAt(from + 1) === '(') return [typedField(words, member, [])]
  return withSharedType(
    partsBetweenCommas(words, member).map((part) =>
      typedField(words, part, []),
    ),
  )
}
/** Reads a member of a type of Swift. Called by {@link fieldsOfMember}. */
function swiftFields(
  words: Words,
  { to }: Span,
  { at, marks, kind }: MemberHead,
  isEnum: boolean,
): TypeField[] {
  const span = { from: at, to }
  if (kind === 'func') return isEnum ? [] : [functionField(words, span, marks)]
  if (kind === 'case')
    return partsBetweenCommas(words, span).map((part) => caseField(words, part))
  if (isEnum || !/^(?:let|var)$/.test(kind ?? '')) return []
  // A `let` is written once, which a reader has to know.
  const own = kind === 'let' ? [...marks, kind] : marks
  return withSharedType(
    partsBetweenCommas(words, span).map((part) => typedField(words, part, own)),
  )
}
/** Reads what a member gives; nothing for a type or a block inside another type. Called by {@link readBody}. */
function fieldsOfMember(
  words: Words,
  member: Span,
  isEnum: boolean,
): TypeField[] {
  if (words.language === 'go') return goFields(words, member)
  const head = memberHeadOf(words, member)
  if (words.language === 'swift')
    return swiftFields(words, member, head, isEnum)
  const span = { from: head.at, to: member.to }
  if (span.from >= span.to) return []
  // A macro writes its members with `$name`, which name nothing by themselves.
  if (!NAME.test(words.textAt(span.from))) return [wholeField(words, span)]
  return [isEnum ? caseField(words, span) : typedField(words, span, head.marks)]
}

/** The names of the types a declaration is given: `T` and `N` of `<'a, T: Clone, const N: usize>`. Called by {@link readDeclaration}. */
const parametersIn = (words: Words, open: number): SourceType['parameters'] =>
  words.behind(open) === open + 1
    ? []
    : partsBetweenCommas(words, insideOf(words, open)).flatMap(
        ({ from, to }) => {
          const names = Array.from(
            { length: Math.min(3, to - from) },
            (_no, index) => words.textAt(from + index),
          )
          const name = names.find((word) => NAME.test(word) && word !== 'const')
          const isLifetime = names[0]?.startsWith("'") === true
          return name === undefined || isLifetime
            ? []
            : [{ name, default: undefined }]
        },
      )

/** The place of the brace that opens the body of a declaration; `undefined` where a statement ends before one. Called by {@link readBody}. */
function bodyBraceOf(words: Words, from: number): number | undefined {
  for (let at = from; at < words.tokens.length; at = words.behind(at)) {
    const word = words.textAt(at)
    if (word === '{') return at
    if (/^[;}(=]$/.test(word)) return undefined
  }
  return undefined
}
/** The classes and protocols a class of Swift is made from; which of them is its superclass only their declarations say. Called by {@link readBody}. */
function parentsIn(words: Words, { from, to }: Span): TypeShape[] {
  if (words.textAt(from) !== ':') return []
  const [list] = cutAt(words, { from: from + 1, to }, (at) =>
    words.textAt(at) === 'where' ? 'before' : undefined,
  )
  return list
    ? partsBetweenCommas(words, list).map((part) => shapeOf(words, part))
    : []
}
/** Reads a declaration whose members stand in braces. Called by {@link declaredShapeOf}. */
function readBody(
  words: Words,
  from: number,
  word: string,
): TypeShape | undefined {
  const brace = bodyBraceOf(words, from)
  if (brace === undefined) return undefined
  const isEnum = word === 'enum'
  const body: TypeShape = {
    ...nothing,
    line: words.lineOf(brace),
    form: isEnum ? 'cases' : 'fields',
    fields: membersIn(words, insideOf(words, brace)).flatMap((member) =>
      fieldsOfMember(words, member, isEnum),
    ),
  }
  // A struct and an enum can only follow protocols, which give them no field.
  const isClass = words.language === 'swift' && /^(?:class|actor)$/.test(word)
  const parents = isClass ? parentsIn(words, { from, to: brace }) : []
  return parents.length
    ? { ...body, form: 'all', doesOwnWin: true, parts: [...parents, body] }
    : body
}
/** Reads the type an alias stands for, up to the end of its statement. Called by {@link declaredShapeOf}. */
function aliasShapeOf(words: Words, from: number): TypeShape {
  let to = from
  while (
    to < words.tokens.length &&
    words.textAt(to) !== ';' &&
    !endsLineBefore(words, to, from)
  )
    to = words.behind(to)
  return shapeOf(words, { from, to })
}
/** Reads what stands behind the name of a type of Go; `type Id int` has no members, and the next brace is another's. Called by {@link declaredShapeOf}. */
function goShapeOf(words: Words, from: number): TypeShape | undefined {
  const isAlias = words.textAt(from) === '='
  const body = isAlias ? from + 1 : from
  if (/^(?:struct|interface)$/.test(words.textAt(body)))
    return readBody(words, body + 1, 'type')
  return isAlias ? aliasShapeOf(words, body) : undefined
}
/** Reads what stands behind the name of a declaration. Called by {@link readDeclaration}. */
function declaredShapeOf(
  words: Words,
  from: number,
  word: string,
): TypeShape | undefined {
  if (words.language === 'go') return goShapeOf(words, from)
  if (word !== 'type') return readBody(words, from, word)
  return words.textAt(from) === '=' ? aliasShapeOf(words, from + 1) : undefined
}
/** Whether a word begins a declaration: `row.type` and `type: string` do not, while behind the colon of a `case` a new line does. Called by {@link declaredNameAt}. */
const isDeclaringAt = (words: Words, at: number): boolean =>
  DECLARING_WORD.test(words.textAt(at)) &&
  NAME.test(words.textAt(at + 1)) &&
  !(
    /^[.:]$/.test(words.textAt(at - 1)) &&
    words.lineOf(at) === words.lineOf(at - 1)
  )
/** Whether a name begins a line of `type ( … )`, where Go declares several. Called by {@link declaredNameAt}. */
function isListedAt(words: Words, at: number): boolean {
  if (words.language !== 'go' || !NAME.test(words.textAt(at))) return false
  const holder = words.holderOf(at)
  return (
    words.textAt(holder) === '(' &&
    words.textAt(holder - 1) === 'type' &&
    endsLineBefore(words, at, holder)
  )
}
/** The place of the name a word at a place declares. Called by {@link readDeclaration}. @returns `undefined` where nothing is declared. */
function declaredNameAt(words: Words, at: number): number | undefined {
  if (isDeclaringAt(words, at)) return at + 1
  return isListedAt(words, at) ? at : undefined
}
/** Whether the types a declaration is given begin at a place; in Go an array can stand there: `type Row [4]int`. Called by {@link readDeclaration}. */
const opensList = (words: Words, at: number): boolean =>
  words.language === 'go'
    ? words.textAt(at) === '[' &&
      words.behind(at) > at + 2 &&
      !words.isApart(at)
    : words.textAt(at) === '<'
/** Reads the declaration that begins with a word at a place; `undefined` where the word declares nothing. Called by {@link wordTypesOf} for each word. */
function readDeclaration(words: Words, at: number): SourceType | undefined {
  const named = declaredNameAt(words, at)
  if (named === undefined) return undefined
  const list = named + 1
  const hasList = opensList(words, list)
  const from = hasList ? words.behind(list) : list
  const shape = declaredShapeOf(words, from, words.textAt(at))
  return (
    shape && {
      name: words.textAt(named),
      line: words.lineOf(named),
      parameters: hasList ? parametersIn(words, list) : [],
      shape,
    }
  )
}

/**
 * Reads the types a source of Rust, Swift or Go declares, by its words and brackets.
 *
 * Why by words: Codebook has no parser for these languages. A brace in a text or a comment is none, a `<` opens a list only where a `>` closes it, and what is no field with a name keeps the text it is written with.
 * Called by {@link sourceTypesOf}.
 *
 * @param source - The source with its tokens.
 * @param language - Its language ({@link wordLanguageOf}).
 * @param shownWord - How a word of it may be shown.
 * @returns The types in the order of the source.
 * @example wordTypesOf(source, 'rust', shownWord)[0]?.name // => 'Door' for `struct Door { open: bool }`
 */
export function wordTypesOf(
  source: TokenizedSource,
  language: Language,
  shownWord: ShownWords,
): SourceType[] {
  const words = wordsOf(source, language, shownWord)
  return words.tokens.flatMap((_token, at) => readDeclaration(words, at) ?? [])
}
