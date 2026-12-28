/** What one line of code declares. */
type LineDeclaration = {
  name: string
  /** Whether it is a function, a method or a type, which has a body; `false` for a value. */
  isUnit: boolean
}

/** The longest beginning of a line that is read: a declaration names itself at its start, and a file written on one line must not be searched whole. */
const READ_CHARS = 1_000
/** The first character of a name and each one behind it, in any script: `größe`, `減らす`. */
const FIRST = '[\\p{ID_Start}_$]'
const NEXT = '[\\p{ID_Continue}$]'
/** A name, without the sign that lets Rust use a word of the language as one. */
const NAME = `(?:r#)?(${FIRST}${NEXT}*)`
/** Words of any language that may stand before the word of a declaration (`export default async function`, `pub(crate) const fn`, `public static final`), an annotation included. */
const MODIFIER = `(?:@[\\w.]+(?:\\([^)]*\\))?|(?:abstract|actual|annotation|async|case|class|companion|const|convenience|data|declare|default|dynamic|enum|expect|export|extern(?:\\s+"[^"]*")?|external|fileprivate|final|fun(?=\\s+interface\\b)|implicit|indirect|infix|inline|inner|internal|lateinit|lazy|mutating|native|nonisolated|nonmutating|open|operator|override|package|partial|private|protected|pub|public|readonly|required|sealed|static|suspend|synchronized|tailrec|typedef|unowned|unsafe|value|virtual|weak)(?:\\s*\\([^)]*\\))?)`
/** The declaration words of every language for what has a body: functions, methods and types. */
const UNIT_WORD =
  '(?:function|func|fun|fn|def|class|struct|enum|interface|trait|protocol|extension|actor|object|record|union|module|mod|namespace|type|typealias|macro_rules!)'
/** What a function or a type may be declared on, before its own name: `self.` of Ruby, `String.` of Kotlin, `Admin::` of Ruby and C++. */
const OWNER = `(?:${NEXT}+(?:\\.|::))*`
/** `class extends Base {` has no name. */
const UNIT_DECLARATION = new RegExp(
  `^(?:${MODIFIER}\\s+)*(?:function\\s*\\*\\s*|${UNIT_WORD}\\s+[&*]?)(?:<[^(]*?>\\s*)?${OWNER}(?!(?:extends|implements)\\b)${NAME}`,
  'u',
)
/** A method of Go, whose type stands in brackets before its name. */
const RECEIVER_DECLARATION = new RegExp(
  `^func\\s*\\([^)]*\\)\\s*${NAME}\\s*[([]`,
  'u',
)
/** A parameter list with one level of brackets inside (`(cb: (v: string) => void)`). */
const PARAMETER_LIST = '\\((?:[^()]|\\([^()]*\\))*\\)'
/** A value that is a function: `function`, or an arrow behind its own parameters. The return type takes the blanks behind the parameters, so a long run of them is read once. */
const FUNCTION_VALUE = `(?:async\\s+)?(?:function\\b|(?:<[^>]*>\\s*)?${PARAMETER_LIST}\\s*(?::[^=]*?)?=>|${NEXT}+\\s*=>)`
/** A value behind a word: `const`, `let`, `var`, `val`, and the `static` of Rust, which a type follows. */
const VALUE_DECLARATION = new RegExp(
  `^(?:${MODIFIER}\\s+)*(?:(?:const|let|var|val)\\s+(?:mut\\s+)?${OWNER}${NAME}\\s*((?::[^=]*)?=\\s*${FUNCTION_VALUE})?|static\\s+(?:mut\\s+)?(${FIRST}${NEXT}*)\\s*:)`,
  'u',
)
/** A constant whose type stands between the word and the name: `const int MAX_SEATS = 7;`. Go writes the type behind the name. */
const TYPED_CONSTANT = new RegExp(
  `^(?:${MODIFIER}\\s+)*const\\s+(?:[^\\s:;=(){}]+\\s+)+${NAME}\\s*=`,
  'u',
)
const TYPE_LAST_FILE = /\.go$/i
/** A name that a preprocessor of C defines. */
const DEFINED_NAME = new RegExp(`^#\\s*define\\s+(${NEXT}+)`, 'u')
/** A value without a word before it, in the languages that have none for it: `ROWS = 5`, `rows: int = 5`, `export ROWS=5`; a comma at the end makes it the argument of a call. */
const ASSIGNED_NAME = new RegExp(
  `^(?:(?:readonly|export|declare|local)(?:\\s+-\\w+)*\\s+)?(${FIRST}${NEXT}*)\\s*(?::[^=]+)?=(?![=~>])(?!.*,$)`,
  'u',
)
/** A case that an enum declares, not one that a switch asks about. */
const ENUM_CASE = new RegExp(
  `^(?:indirect\\s+)?case\\s+(?!(?:let|var|is)\\b)(${NEXT}+)\\s*(?:[,(=;]|//|$)`,
  'u',
)

const SHELL_FILE = /(?:\.sh|(?:^|\/)[^./]+)$/i
const ASSIGNING_FILE = /(?:\.(?:py|rb|sh)|(?:^|\/)[^./]+)$/i
const ENUM_CASE_FILE = /\.(?:swift|php|scala)$/i
/** Files that write the type before the name of a function or a value and no word for it. */
const TYPE_FIRST_FILE = /\.(?:java|cs|c|cc|cpp|h|hpp)$/i
/** Files that write no word before the name of a method or a function. */
const BARE_HEAD_FILE =
  /(?:\.(?:[cm]?[jt]sx?|svelte|vue|astro|sh)|(?:^|\/)[^./]+)$/i
/** Words that begin a statement and are never a type before a name, nor the name of a function. */
const STATEMENT_WORDS: ReadonlySet<string> = new Set(
  'await break case catch continue defer delete do else fixed for foreach function go goto if import lock new package return sizeof switch throw try typeof using when while with yield'.split(
    ' ',
  ),
)
/** What may stand before the name of a function or a value that no word declares: words, types and their signs. What a dot stands before is a member of something else: a call. */
const TYPES_BEFORE_NAME =
  /^(?:[\p{ID_Continue}$\s:.<>,[\]*&?|~]*[\p{ID_Continue}$\s:<>,[\]*&?|~])?$/u
/** A type that is only announced; its body stands elsewhere. */
const ANNOUNCED_TYPE = /^(?:struct|class|enum|union)\s+\w+\s*;/

const NAME_CHARACTER = new RegExp(NEXT, 'u')
const NAME_START = new RegExp(`^${FIRST}`, 'u')

/** Takes the type parameters off the end of a text. Called by {@link lastNameOf}. @returns The same text where none close at its end, or where they are never opened. @example withoutTypeParameters('Map<A> load<T, U<V>>') // => 'Map<A> load' */
function withoutTypeParameters(text: string): string {
  if (!text.endsWith('>')) return text
  let depth = 0
  for (let index = text.length - 1; index >= 0; index--) {
    if (text[index] === '>') depth += 1
    else if (text[index] === '<' && --depth === 0)
      return text.slice(0, index).trimEnd()
  }
  return text
}

/** Finds where the last name of a text begins, from its end, character by character: a pattern would begin anew at each letter of a long word. Called by {@link lastNameOf}. @returns The text's length when no name ends it. @example lastNameStartOf('static refresh') // => 7 */
function lastNameStartOf(text: string): number {
  let start = text.length
  while (start > 0 && NAME_CHARACTER.test(text[start - 1]!)) start -= 1
  return start
}

/** Splits the last name off a text and checks that what stands before it can be modifiers and types. Called by {@link headDeclaration} and {@link typedValue}. @example lastNameOf('static async refresh') // => { before: 'static async ', name: 'refresh' } */
function lastNameOf(
  head: string,
): { before: string; name: string } | undefined {
  const text = withoutTypeParameters(head.trimEnd())
  const start = lastNameStartOf(text)
  const before = text.slice(0, start)
  const name = text.slice(start)
  const firstWord = /\p{ID_Continue}+/u.exec(before)?.[0] ?? ''
  const isDeclared =
    NAME_START.test(name) &&
    !STATEMENT_WORDS.has(name) &&
    !STATEMENT_WORDS.has(firstWord) &&
    TYPES_BEFORE_NAME.test(before)
  return isDeclared ? { before, name } : undefined
}

/** Finds the bracket that closes the parameters. Called by {@link headDeclaration}. @returns Its place, or `-1` when the line ends first. @example closingBracketAt('run(cb = () => {}) {', 3) // => 17 */
function closingBracketAt(text: string, open: number): number {
  let depth = 0
  for (let index = open; index < text.length; index++) {
    if (text[index] === '(') depth += 1
    else if (text[index] === ')' && --depth === 0) return index
  }
  return -1
}

/** Tells whether a body follows the closed parameters of a function: a `{` on the line or on the next one, or, behind empty ones, the `(` of a shell's own process. Called by {@link headDeclaration}. @example opensBody(': void {', false, '') // => true */
function opensBody(
  after: string,
  hasNoParameters: boolean,
  next: string,
): boolean {
  return (
    /^\s*(?::[^{]*|[^{;=]*)\{/.test(after) ||
    (hasNoParameters && /^\s+\(/.test(after)) ||
    (/^[^{;=(]*$/.test(after) && /^\s*\{/.test(next))
  )
}

/** Reads a function or a method that no word declares: `save(item: Item): Promise<void> {`, `public User loadUser(String id)` with its `{` on the next line, `print_usage() {`. A call opens no body behind its closed brackets. Called by {@link declarationOnLine}. */
function headDeclaration(text: string, next: string): string | undefined {
  const head = text.replace(/^(?:(?:@[\w.]+(?:\([^)]*\))?|\[[^\]]*\])\s*)+/, '')
  const open = head.indexOf('(')
  if (open < 1) return undefined
  const named = lastNameOf(head.slice(0, open))
  if (!named) return undefined
  const close = closingBracketAt(head, open)
  // Parameters that go on over the next lines belong to a function when a type or a modifier stands before the name.
  if (close < 0)
    return named.before.trim() && /[(,]\s*$/.test(head) ? named.name : undefined
  return opensBody(head.slice(close + 1), close === open + 1, next)
    ? named.name
    : undefined
}

/** Reads a value whose type stands before its name: `private static final int MAX_ROWS = 5;`, or one that a preprocessor defines. Called by {@link valueDeclaration}. */
function typedValue(text: string): string | undefined {
  const head = /^([^=;({]*)[=;]/.exec(text)?.[1]?.replace(/\[[^\]]*\]\s*$/, '')
  const named = head === undefined ? undefined : lastNameOf(head)
  return named && NAME_CHARACTER.test(named.before)
    ? named.name
    : DEFINED_NAME.exec(text)?.[1]
}

/** Reads a function or a type that a word declares. Called by {@link declarationOnLine}. @example unitDeclaration('def self.load(id)', 'user.rb') // => 'load' */
function unitDeclaration(text: string, path: string): string | undefined {
  const name =
    RECEIVER_DECLARATION.exec(text)?.[1] ?? UNIT_DECLARATION.exec(text)?.[1]
  const isNone =
    name === undefined ||
    ANNOUNCED_TYPE.test(text) ||
    // `type git` asks a shell about a command.
    (SHELL_FILE.test(path) && !text.startsWith('function'))
  return isNone ? undefined : name
}

/** Reads a value that no word declares, in the languages that write it so: a case of an enum, or a name with what it is set to. Called by {@link valueDeclaration}. @example wordlessValue('ROWS = 5', 'limits.py') // => 'ROWS' */
function wordlessValue(text: string, path: string): string | undefined {
  const enumCase = ENUM_CASE_FILE.test(path) ? ENUM_CASE.exec(text) : null
  const assigned = ASSIGNING_FILE.test(path) ? ASSIGNED_NAME.exec(text) : null
  return (enumCase ?? assigned)?.[1]
}

/** Reads a value that a word or its place at the start of the line declares. Called by {@link declarationOnLine}. */
function valueDeclaration(
  text: string,
  path: string,
): LineDeclaration | undefined {
  const typed = TYPE_LAST_FILE.test(path) ? null : TYPED_CONSTANT.exec(text)
  if (typed) return { name: typed[1]!, isUnit: false }
  const [, worded, functionValue, ofRust] = VALUE_DECLARATION.exec(text) ?? []
  const name = worded ?? ofRust ?? wordlessValue(text, path)
  return name === undefined || STATEMENT_WORDS.has(name)
    ? undefined
    : { name, isUnit: functionValue !== undefined }
}

/**
 * Reads the name that one line of code declares, by the same rules for every language a Wiki explains: a word that declares (`function`, `func`, `def`, `class`, `const` …) with the name behind it; else, where a language writes none, a name with its parameters and the body they open, or a type before the name.
 *
 * Why one table: a question about a function has to reach its declaration in any language, and a list for each language left out whichever was not thought of.
 * Called by {@link declaredNamesOf}, {@link declarationLinesOf} and {@link matchingLinesOf} for each line they look at. A comment declares nothing; a line that only announces a function (`int load(int id);`) does not either, for it shows no body.
 *
 * @param line - The line.
 * @param path - Its file, whose extension names the language.
 * @param next - The line below, where some write the `{` of a body.
 * @returns The first name the line declares, or `undefined`.
 * @example
 * ```ts
 * declarationOnLine('func (s *Server) Handle(w Writer) {', 'server.go') // => { name: 'Handle', isUnit: true }
 * declarationOnLine('  public User LoadUser(string id)', 'Users.cs', '  {') // => { name: 'LoadUser', isUnit: true }
 * declarationOnLine('MAX_ROWS = 5', 'limits.py')                       // => { name: 'MAX_ROWS', isUnit: false }
 * declarationOnLine('  await loadUser(id)', 'a.ts')                    // => undefined
 * ```
 */
export function declarationOnLine(
  line: string,
  path: string,
  next = '',
): LineDeclaration | undefined {
  const text = line.trim().slice(0, READ_CHARS)
  // A comment may quote a declaration.
  if (/^(?:\/[/*]|\*(?:\s|\/|$)|#(?!\s*define\b))/.test(text)) return undefined
  const below = next.slice(0, READ_CHARS)
  const asUnit = (name: string | undefined): LineDeclaration | undefined =>
    name === undefined ? undefined : { name, isUnit: true }
  if (TYPE_FIRST_FILE.test(path)) {
    // `struct user *load(int id) {` declares the function, not the type of its result.
    const name = headDeclaration(text, below)
    if (name !== undefined) return { name, isUnit: true }
    const value = typedValue(text)
    return value === undefined
      ? asUnit(unitDeclaration(text, path))
      : { name: value, isUnit: false }
  }
  return (
    asUnit(unitDeclaration(text, path)) ??
    valueDeclaration(text, path) ??
    asUnit(
      // `void save(` leaves a promise of JavaScript alone; it is no type there.
      BARE_HEAD_FILE.test(path) && !text.startsWith('void ')
        ? headDeclaration(text, below)
        : undefined,
    )
  )
}
