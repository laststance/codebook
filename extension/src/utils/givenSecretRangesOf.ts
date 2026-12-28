import { withoutQuoteMarks } from './hiddenValuesOf'
import { isPlainlyNoSecret } from './isPlainlyNoSecret'
import { looksLikeCredential } from './looksLikeCredential'
import type { TextRange } from './maskedSource'
import {
  COMPLETING_CALL,
  CONVERTING_CALL,
  DESCRIBING_KEY,
  EXPRESSION_START,
  FUNCTION_START,
  HEAD_START,
  NAME_KEY,
  PAIR_CALL,
  PASSED_WORD,
  SETTING_CALL,
  SIGNING_CALL,
  TEXT_TYPE,
  VALUE_KEY,
} from './secretGivingWords'
import {
  secretNameStrength,
  type SecretNameStrength,
} from './secretNameStrength'
import { sourceTokensOf, tokenTextOf, type SourceTokens } from './sourceTokens'
import {
  JAVASCRIPT_PATH,
  textRegionsOf,
  type NonCodeRegion,
} from './textRegionsOf'

/** The name that gives a value, with how surely it says that this is a secret. */
type Giver = { name: string; strength: SecretNameStrength | 'other' }
/** A text of the code with its quote marks, and what stands between them. */
type WrittenText = TextRange & { content: string }

/** What is known inside one pair of brackets, or of the source itself, at the token that is read. */
type Level = {
  bracket: '(' | '[' | '{' | ''
  /** Whether it holds statements, and no values. */
  isBlock: boolean
  /** Who gives the values in it that have no name of their own. */
  inherited?: Giver
  /** Whether a secret is named where it stands, so a text in it that looks like one is hidden. */
  isNearSecret: boolean
  /** Whether it holds the name and the value of a {@link PAIR_CALL}. */
  isPair: boolean
  /** Who gives the value that is read. */
  given?: Giver
  /** The same for one operand alone: `token` of `token === 'x'` and `token ?? 'x'`. */
  compared?: Giver
  /** The name that was read last, with the word before its dot. */
  operand?: string
  /** Whether a call goes on from the value of a secret: `env::var("API_KEY").unwrap_or("x")`. */
  isFromSecret: boolean
  /** The surest name of a secret in it, for several that get their values at once. */
  surest?: Giver
  /** Whether several names stand before the sign: `user, password = 'a', 'b'`. */
  isSeveral: boolean
  /** How many `?` still wait for their `:`. */
  choices: number
  /** Whether a statement was begun whose head ends with `:`: `if token:`, `case 'token':`. */
  isHead: boolean
  /** Who gives what a function returns here: the function, or what it is written into. */
  returned?: Giver
  /** The name of the function whose head is read: `getToken` of `function getToken() {`. */
  headName?: string
  /** Where the `:` behind a name ends; a type can stand between it and `=`. */
  colonAt?: number
  /** Who gives the next argument of a call. */
  next?: Giver
  /** Texts that look like a secret, until a name behind them tells: `login('k3J9…', token)`. */
  waiting: WrittenText[]
  /** The text before `==`. */
  left?: WrittenText
  /** The name an entry carries as a text (`name: 'API_KEY'`), and its value when that came first. */
  entryName?: Giver
  entryValue?: WrittenText
  /** The first text in the brackets: `API_KEY` of `getenv('API_KEY')`. */
  first?: string
  /** What a tag of markup interrupts. */
  outsideTag?: { given: Giver | undefined }
}

/** A key in quotes: a word, or the two of `api key`. */
const KEY_TEXT = /^[\w$.:/#-]+(?: keys?)?$/i
/** The name of a constant. */
const CONSTANT = /^[A-Z][A-Z\d_]*$/
/** What stands before a password in SQL. */
const SQL_PASSWORD = /\bidentified\s+by\s*$/i
/** Signs that compare, give a value, stand in for a missing one or lead to a member. */
const COMPARING = /^(?:[=!]==?|=~)/
const GIVING = /^(?:\?\?=|\|\|=|&&=|:=|[-+*%&|^.~]?=(?!=))/
const STANDING_IN = /^(?:\?\?|\|\|)/
const MEMBER = /^(?:\?\.|!\.|::|->|\.)/
/** Files that hold markup: an attribute can stand without quote marks, and ends with its value. */
const MARKUP_PATH = /\.(?:[jt]sx|js|mjs|vue|svelte|astro|html?|xml|svg|plist)$/i
/** Files in which `=>` stands between a key and its value also behind a word. */
const ARROW_GIVES_PATH = /\.(?:php|rb|pl|pm)$/i
/** Commands, in files without an extension, too. */
const SHELL_PATH = /\.(?:sh|bash|zsh|fish)$|(?:^|\/)[^./]+$/i
/** Code between the braces of a template that holds a text of its own. */
const TEMPLATE_CODE = /\$\{([^{}]*["'][^{}]*)\}/g
/** A whole number with the sign of its type, if it has one: `4711`, `1_000n`, `123456u128`. */
const WHOLE_NUMBER = /^[\d_]+(?:n|_?[iu]\d+)?$/
/** A number of so many digits is a secret where a certain name gives it: `password = 123456`. */
const SECRET_NUMBER_DIGITS = 6
/** A name longer than this is a list of words. */
const NAME_MAX_CHARS = 80

/**
 * Whether a number is long enough to be a secret.
 * Why the digits are counted one by one: a pattern that asks for so many digits with signs between them tries every way to share a long number out, and a number can have any length.
 * Called by {@link SecretTextReader}.
 * @example isSecretNumber('1_234_567n') // => true
 */
function isSecretNumber(text: string): boolean {
  if (!WHOLE_NUMBER.test(text)) return false
  const [digits = ''] = /^[\d_]+/.exec(text) ?? []
  return digits.replaceAll('_', '').length >= SECRET_NUMBER_DIGITS
}

/** Whether what a giver gives is hidden whatever it looks like. */
const isSure = (giver: Giver | undefined): giver is Giver =>
  giver?.strength === 'certain' || giver?.strength === 'each'
/** Whether a giver is the name of a secret, of any strength. */
const isNamed = (giver: Giver | undefined): boolean =>
  giver !== undefined && giver.strength !== 'other'
/** The same giver, as the certain one of what stands in for its value. */
const certainOf = (name: string): Giver => ({ name, strength: 'certain' })

/** The constant that alone stands in the brackets of an index: `API_KEY` of `env[API_KEY]`; an empty text for none. Called by {@link SecretTextReader}. */
const constantIn = ({ bracket, operand = '' }: Level): string =>
  bracket === '[' && CONSTANT.test(operand) ? operand : ''

/** Whether a text names what its entry holds: under a key for names, or as the kind of a field, `<input type="password" value="x">`. Called by {@link SecretTextReader}. */
const isNameOfEntry = (
  key: string,
  content: string,
  { outsideTag }: Level,
): boolean =>
  NAME_KEY.test(key) ||
  (outsideTag !== undefined && key === 'type' && /^password$/i.test(content))

/** The state at the beginning of brackets. Called by {@link SecretTextReader}. */
const levelOf = (
  bracket: Level['bracket'],
  given: Partial<Level> = {},
): Level => ({
  bracket,
  isBlock: false,
  isNearSecret: false,
  isPair: false,
  isFromSecret: false,
  isSeveral: false,
  choices: 0,
  isHead: false,
  waiting: [],
  ...given,
})

/** Reads the texts of one source in order and notes those that the name of a secret gives. Made by {@link givenSecretRangesOf}. */
class SecretTextReader {
  private readonly found: TextRange[] = []
  private readonly tokens: SourceTokens
  private readonly levels: Level[] = [levelOf('', { isBlock: true })]
  private readonly isJavaScript: boolean
  private readonly hasMarkup: boolean
  private readonly doesArrowGive: boolean
  private readonly isShell: boolean
  /** The token that is read next. */
  private index = 0

  constructor(
    private readonly text: string,
    private readonly path: string,
    regions: readonly NonCodeRegion[],
  ) {
    this.tokens = sourceTokensOf(text, regions)
    this.isJavaScript = JAVASCRIPT_PATH.test(path)
    this.hasMarkup = MARKUP_PATH.test(path)
    this.doesArrowGive = ARROW_GIVES_PATH.test(path)
    this.isShell = SHELL_PATH.test(path)
  }

  read(): TextRange[] {
    while (this.index < this.tokens.kinds.length) {
      const at = this.index
      this.index += 1
      this.beginLine(at)
      this.readToken(at)
    }
    return this.found
  }

  private get level(): Level {
    return this.levels.at(-1)!
  }

  private textOf(index: number): string {
    return tokenTextOf(this.text, this.tokens, index)
  }

  /** What stands between a token and the one before it. */
  private gapBefore(index: number): string {
    return this.text.slice(
      this.tokens.ends[index - 1],
      this.tokens.starts[index],
    )
  }

  private isAttached(index: number): boolean {
    return this.tokens.ends[index - 1] === this.tokens.starts[index]
  }

  /** Whether a token is a text in quotes that holds something. */
  private isText(index: number): boolean {
    const { kinds, starts, ends } = this.tokens
    return (
      kinds[index] === 'opaque' &&
      ends[index]! - starts[index]! > 1 &&
      this.text[starts[index]!] !== '/'
    )
  }

  /** The giver a name is; `undefined` for a name of no secret. */
  private giverNamed(name: string | undefined): Giver | undefined {
    if (name === undefined) return undefined
    const strength = secretNameStrength(name, this.path)
    return strength && { name, strength }
  }

  private giverIn(level: Level): Giver | undefined {
    return level.compared ?? level.given ?? level.inherited
  }

  private readToken(at: number): void {
    const kind = this.tokens.kinds[at]!
    if (this.isText(at)) this.readText(at)
    else if (kind === 'word') this.readWord(at)
    else if (kind === 'number') this.readNumber(at)
    else if (kind === 'open') this.open(at)
    else if (kind === 'close') this.close(at)
    else this.readSeparator(at, kind)
  }

  /** Reads what stands between names and values; a comment and an empty text say nothing. */
  private readSeparator(at: number, kind: SourceTokens['kinds'][number]): void {
    if (kind === 'comma') this.passComma()
    else if (kind === 'semicolon') this.endStatement(this.level)
    else if (kind === 'sign' || kind === 'opaque') this.readSign(at)
  }

  // ---- Statements ----

  /** Whether a token begins a line on which a statement can begin: outside of a list and of the brackets of a call. */
  private isOnNewLine(at: number): boolean {
    const isInList = /[([]/.test(this.level.bracket)
    if (at === 0 || isInList || this.tokens.kinds[at] === 'comment')
      return false
    return this.gapBefore(at).includes('\n')
  }

  /** Whether a sign on either side of a line's end carries the statement on, or a text goes on with the one above it. */
  private isCarried(at: number): boolean {
    const before = this.tokens.kinds[at - 1]
    const isBesideSign = before === 'sign' || this.tokens.kinds[at] === 'sign'
    return (
      isBesideSign ||
      before === 'open' ||
      (this.isText(at) && this.isText(at - 1))
    )
  }

  /** Ends a statement at the end of its line, unless it is carried on. */
  private beginLine(at: number): void {
    if (!this.isOnNewLine(at) || this.isCarried(at)) return
    const { level } = this
    // Ruby answers with the first line of a function, without a word.
    const isAnswer = level.isHead && level.headName !== undefined
    this.endStatement(level)
    if (isAnswer && this.isText(at)) level.given = level.returned
  }

  private endStatement(level: Level): void {
    this.endOperand(level)
    level.given = undefined
    level.surest = undefined
    level.isSeveral = false
    level.isHead = false
    level.headName = undefined
    level.choices = 0
    level.colonAt = undefined
    level.waiting = []
  }

  private endOperand(level: Level): void {
    level.compared = undefined
    level.operand = undefined
    level.left = undefined
    level.isFromSecret = false
  }

  // ---- Names ----

  private readWord(at: number): void {
    const word = this.textOf(at)
    const level = this.level
    // The letters before a text belong to it: `b"…"`, `f'…'`.
    if (word.length <= 3 && this.isText(at + 1) && this.isAttached(at + 1))
      return
    // Behind a dot a word of the language is a name, too: `Buffer.from`.
    const isMember = /^[.>:]$/.test(this.textOf(at - 1)) && this.isAttached(at)
    if (!isMember && this.readLanguageWord(at, word, level)) return
    level.operand = this.nameAt(at, word, level.operand)
    const giver = this.giverNamed(level.operand)
    if (giver) this.noteSecretName(giver, level)
  }

  /** Reads a word of a language. @returns Whether it was one, and no name. */
  private readLanguageWord(at: number, word: string, level: Level): boolean {
    if (HEAD_START.test(word)) this.beginHead(at, word, level)
    else if (EXPRESSION_START.test(word)) {
      if (word === 'return') level.given = level.returned
      this.endOperand(level)
    } else if (word === 'or') this.standIn(level)
    else if (word === 'and') this.endOperand(level)
    else return this.isPassedWord(at, word, level)
    return true
  }

  /** Whether a word only stands beside a name: `const`, or a type in front of `=`. */
  private isPassedWord(at: number, word: string, level: Level): boolean {
    if (TEXT_TYPE.test(word)) return level.surest !== undefined
    // `define('API_KEY', …)` is a call.
    return PASSED_WORD.test(word) && this.textOf(at + 1) !== '('
  }

  /** Begins the head of a statement or of a function. */
  private beginHead(at: number, word: string, level: Level): void {
    this.endOperand(level)
    level.isHead = true
    if (FUNCTION_START.test(word)) this.noteFunction(at, level)
  }

  /** Notes the name of a function, and that it gives what is returned below it, also without braces around its body. */
  private noteFunction(at: number, level: Level): void {
    level.headName = this.textOf(at + 1)
    level.returned = this.giverNamed(level.headName)
  }

  /** A name with the word before its dot, or with all that dashes join to it. */
  private nameAt(at: number, word: string, before = ''): string {
    const sign = this.textOf(at - 1)
    const isJoined = this.isAttached(at) && this.isAttached(at - 1)
    if (sign === '-' && isJoined)
      return `${before}-${word}`.slice(-NAME_MAX_CHARS)
    const owner = /[\w$]+$/.exec(before)?.[0]
    return /^[.:>]$/.test(sign) && owner ? `${owner}.${word}` : word
  }

  /** Notes the name of a secret for what stands beside it. */
  private noteSecretName(giver: Giver, level: Level): void {
    if (isSure(giver)) level.surest = giver
    if (level.left && isSure(giver)) this.hideUnlessPlain(level.left, giver)
    if (level.isBlock || level.bracket === '{') return
    level.isNearSecret = true
    for (const written of level.waiting) this.found.push(written)
    level.waiting = []
  }

  // ---- Values ----

  private writtenAt(at: number): WrittenText {
    const start = this.tokens.starts[at]!
    const end = this.tokens.ends[at]!
    return {
      start,
      end,
      content: withoutQuoteMarks(this.text.slice(start, end)),
    }
  }

  private readText(at: number): void {
    const level = this.level
    const written = this.writtenAt(at)
    this.readTemplateCode(at)
    if (this.isKey(at, level)) {
      level.operand = written.content
      if (level.bracket === '[') level.first = written.content
      return
    }
    this.judge(at, written, level)
    this.noteEntry(at, written, level)
    level.operand = undefined
    level.isFromSecret = false
  }

  /** Reads the code in a template that holds texts of its own: `${token ?? 'plum'}`. */
  private readTemplateCode(at: number): void {
    const start = this.tokens.starts[at]!
    if (this.text[start] !== '`') return
    const template = this.text.slice(start, this.tokens.ends[at])
    for (const { index, 1: code = '' } of template.matchAll(TEMPLATE_CODE)) {
      const from = start + index + 2
      for (const range of givenSecretRangesOf(code, this.path))
        this.found.push({ start: from + range.start, end: from + range.end })
    }
  }

  /** Whether a text is the name of what follows: `'token': …`, `'token' => …`, `['token'] = …`. */
  private isKey(at: number, level: Level): boolean {
    const next = this.textOf(at + 1)
    if (next === '=>' || (level.bracket === '[' && level.isBlock)) return true
    const isColon = next === ':' && this.textOf(at + 2) !== ':'
    return isColon && level.choices === 0 && level.compared === undefined
  }

  /** Decides on a text by who gives it. */
  private judge(at: number, written: WrittenText, level: Level): void {
    const giver = this.giverRightBefore(at, level) ?? this.giverIn(level)
    if (isSure(giver) && !this.isInUnion(at))
      this.hideUnlessPlain(written, giver)
    else if (looksLikeCredential(written.content))
      this.judgeByLook(written, giver, level)
  }

  /** Hides a text that looks like a credential when a secret is named beside it, or keeps it until one is. */
  private judgeByLook(
    written: WrittenText,
    giver: Giver | undefined,
    level: Level,
  ): void {
    // The `id` of a session or a key names it.
    const isLabel = !isNamed(giver) && DESCRIBING_KEY.test(giver?.name ?? '')
    if (isLabel) return
    if (level.isNearSecret || isNamed(giver)) this.found.push(written)
    else level.waiting.push(written)
  }

  private hideUnlessPlain(written: WrittenText, giver: Giver): void {
    if (!isPlainlyNoSecret(written.content, giver.name))
      this.found.push(written)
  }

  /** Whether a text is one of the words a type allows: `token: 'a' | 'b'`. */
  private isInUnion(at: number): boolean {
    const isBar = (index: number): boolean =>
      this.textOf(index) === '|' &&
      this.textOf(index - 1) !== '|' &&
      this.textOf(index + 1) !== '|'
    return this.isJavaScript && (isBar(at - 1) || isBar(at + 1))
  }

  /** The name that stands right before a text without a sign: `#define API_KEY "x"`, `password "x"`, `IDENTIFIED BY 'x'`. */
  private giverRightBefore(at: number, level: Level): Giver | undefined {
    const start = this.tokens.starts[at]!
    if (SQL_PASSWORD.test(this.text.slice(Math.max(0, start - 20), start)))
      return certainOf('password')
    const isBeside =
      level.operand?.endsWith(this.textOf(at - 1)) === true &&
      this.tokens.kinds[at - 1] === 'word' &&
      /^[ \t]+$/.test(this.gapBefore(at))
    const giver = isBeside ? this.giverNamed(level.operand) : undefined
    return isSure(giver) ? giver : undefined
  }

  /** Notes a text that names a secret, for the argument or the value beside it. */
  private noteEntry(at: number, written: WrittenText, level: Level): void {
    const { content } = written
    const giver = KEY_TEXT.test(content) ? this.giverNamed(content) : undefined
    if (this.tokens.kinds[at - 1] === 'open') {
      level.first = content
      if (level.isPair && isSure(giver)) level.next = giver
    }
    this.notePartOfEntry(written, giver, level)
    if (giver) this.noteSecretName(giver, level)
  }

  /** Notes the name or the value of an entry: `{ name: 'API_KEY', value: 'x' }` or `<input type="password" value="x">`, in either order. */
  private notePartOfEntry(
    written: WrittenText,
    giver: Giver | undefined,
    level: Level,
  ): void {
    const key = level.given?.name ?? ''
    if (VALUE_KEY.test(key)) level.entryValue = written
    else if (isSure(giver) && isNameOfEntry(key, written.content, level)) {
      level.entryName = giver
      if (level.entryValue) this.hideUnlessPlain(level.entryValue, giver)
    }
  }

  private readNumber(at: number): void {
    const giver = this.giverIn(this.level)
    const isSecret =
      giver?.strength === 'certain' && isSecretNumber(this.textOf(at))
    if (isSecret)
      this.found.push({
        start: this.tokens.starts[at]!,
        end: this.tokens.ends[at]!,
      })
  }

  // ---- Signs ----

  /** The signs that stand together from a place on, three at most. */
  private signsAt(at: number): string {
    let end = at + 1
    while (
      end < at + 3 &&
      this.isAttached(end) &&
      /^(?:sign|opaque)$/.test(this.tokens.kinds[end] ?? '') &&
      !this.isText(end)
    )
      end++
    return this.text.slice(this.tokens.starts[at], this.tokens.ends[end - 1])
  }

  private readSign(at: number): void {
    const level = this.level
    const signs = this.signsAt(at)
    if (signs.startsWith('=>')) return this.passArrow(at, level)
    const handlers: [RegExp, () => void][] = [
      [COMPARING, (): void => this.passComparison(at, level)],
      [GIVING, (): void => this.passGiving(at, level)],
      [STANDING_IN, (): void => this.standIn(level)],
      [/^&&/, (): void => this.endOperand(level)],
      [MEMBER, (): void => this.passMember(level)],
      [/^\?\s*:/, (): void => this.passOptional(at, level)],
      [/^\?/, (): void => this.passQuestion(level)],
      [/^:/, (): void => this.passColon(at, level)],
    ]
    for (const [pattern, pass] of handlers) {
      const found = pattern.exec(signs)?.[0]
      if (found === undefined) continue
      this.index = at + found.length
      return pass()
    }
    this.passOther(at, level)
  }

  private passArrow(at: number, level: Level): void {
    const isEntry =
      !this.isJavaScript && (this.doesArrowGive || this.isText(at - 1))
    if (isEntry) this.giveTo(level, this.giverNamed(level.operand))
    else if (level.bracket === '(') level.given ??= level.returned
    this.endOperand(level)
  }

  /** Notes who gives the value behind a sign: the name before it, or for one that says nothing what it stands in. */
  private giveTo(level: Level, giver: Giver | undefined): void {
    const name = level.operand ?? ''
    level.given =
      giver ??
      (this.isGivenByEntry(name, level)
        ? certainOf(name)
        : { name, strength: 'other' })
  }

  /** Whether a name that says nothing stands for a secret where it is: in `apiKeys = { … }`, and as the `value` of `{ name: 'API_KEY', value: 'x' }`. */
  private isGivenByEntry(name: string, level: Level): boolean {
    const isOfMany = level.inherited?.strength === 'each'
    if (VALUE_KEY.test(name))
      return level.entryName !== undefined || isSure(level.inherited)
    return isOfMany && !DESCRIBING_KEY.test(name)
  }

  /** The giver named before a sign that gives: `password.value = 'x'` gives it to the password, `user, password = 'a', 'x'` to the surest of several. */
  private giverBefore(at: number, level: Level): Giver | undefined {
    const owner = /^(.+)\.value$/.exec(level.operand ?? '')?.[1]
    const isSeveral = level.isSeveral || this.tokens.kinds[at - 1] === 'close'
    return (
      this.giverNamed(owner ?? level.operand) ??
      (isSeveral ? level.surest : undefined)
    )
  }

  /** Whether a type stands between the name and its sign: `token: string = 'x'`. */
  private isBehindType(at: number, { colonAt, outsideTag }: Level): boolean {
    if (colonAt === undefined || outsideTag) return false
    return !this.text.slice(colonAt, this.tokens.starts[at]).includes('\n')
  }

  private passGiving(at: number, level: Level): void {
    if (!this.isBehindType(at, level))
      this.giveTo(level, this.giverBefore(at, level))
    this.endOperand(level)
    level.choices = 0
    level.colonAt = undefined
    level.isHead = false
    if (this.hasMarkup && level.outsideTag) this.readBareAttribute(level)
  }

  /** Reads the value of an attribute that has no quote marks: `password=plum`. */
  private readBareAttribute(level: Level): void {
    const start = this.tokens.starts[this.index] ?? this.text.length
    const bare = /[^\s"'`{}<>()[\]]+/y
    bare.lastIndex = start
    const content = bare.exec(this.text)?.[0]
    if (content === undefined) return
    const written = { start, end: start + content.length, content }
    this.judge(this.index, written, level)
    this.noteEntry(this.index, written, level)
    while ((this.tokens.starts[this.index] ?? Infinity) < written.end)
      this.index += 1
  }

  private passComparison(at: number, level: Level): void {
    const { operand } = level
    const left = this.isText(at - 1) ? this.writtenAt(at - 1) : undefined
    this.endOperand(level)
    level.left = left
    level.compared = left
      ? undefined
      : (this.giverNamed(operand) ?? {
          name: operand ?? '',
          strength: 'other',
        })
  }

  /** `token ?? 'x'`: the text stands in for the value of the name before the sign. */
  private standIn(level: Level): void {
    const giver = this.giverNamed(level.operand)
    const isSecret = isSure(giver) || level.isFromSecret
    const name = level.operand ?? ''
    this.endOperand(level)
    if (isSecret) level.compared = certainOf(name)
  }

  private passMember(level: Level): void {
    level.isFromSecret ||= isSure(this.giverNamed(level.operand))
  }

  /** `token?: string` in TypeScript, and `token ?: 'x'` in PHP and Kotlin. */
  private passOptional(at: number, level: Level): void {
    if (this.isJavaScript) this.passColon(at + 1, level)
    else this.standIn(level)
  }

  private passQuestion(level: Level): void {
    level.choices += 1
    level.compared = undefined
  }

  private passColon(at: number, level: Level): void {
    // In a command a colon is a sign like any other.
    if (this.isShell) return this.passOther(at, level)
    if (level.choices > 0) {
      level.choices -= 1
      // `env.TOKEN ? env.TOKEN : 'x'` says the same as `env.TOKEN ?? 'x'`.
      return this.standIn(level)
    }
    // Behind the head of a function on the same line stands its type.
    const isType =
      level.headName !== undefined && !this.gapBefore(at + 1).includes('\n')
    if (level.isHead && !isType) return this.endStatement(level)
    const giver = this.giverNamed(level.operand)
    this.giveTo(level, level.isHead ? level.returned : giver)
    level.colonAt = this.tokens.ends[at]!
    this.endOperand(level)
  }

  /** Reads any other sign: the edges of a tag, and what joins two operands. */
  private passOther(at: number, level: Level): void {
    const sign = this.textOf(at)
    // The dash inside a name: `x-api-key`.
    if (sign === '-' && this.isAttached(at + 1)) return
    if (sign === '<' && this.isTagAt(at)) this.beginTag(level)
    else if (sign === '>' && level.outsideTag) {
      level.given = level.outsideTag.given
      level.outsideTag = undefined
    }
    level.operand = undefined
  }

  private beginTag(level: Level): void {
    level.outsideTag ??= { given: level.given }
    level.given = undefined
    level.entryName = undefined
    level.entryValue = undefined
  }

  private isTagAt(at: number): boolean {
    const isBehindName =
      this.tokens.kinds[at - 1] === 'word' && this.isAttached(at)
    const start = this.tokens.starts[at]!
    return (
      this.hasMarkup &&
      !isBehindName &&
      /^<[A-Za-z/!]/.test(this.text.slice(start, start + 2))
    )
  }

  private passComma(): void {
    const level = this.level
    this.endOperand(level)
    level.choices = 0
    level.colonAt = undefined
    if (level.isBlock && !level.given) level.isSeveral = true
    if (level.isBlock && level.isSeveral) return
    level.given = level.next
    level.next = undefined
  }

  // ---- Brackets ----

  private open(at: number): void {
    // A bracket nobody closes holds nothing.
    if (this.tokens.pairs[at] === -1) return
    const level = this.level
    const bracket = this.textOf(at)
    if (bracket === '(') this.levels.push(this.callAt(at, level))
    else if (bracket === '[') this.levels.push(this.listAt(at, level))
    else this.levels.push(this.entriesAt(at, level))
  }

  /** What the brackets of a call, or around a part of an expression, begin with. */
  private callAt(at: number, level: Level): Level {
    const giver = this.giverIn(level)
    if (!level.isHead) level.headName ??= level.operand
    const isCall =
      this.tokens.kinds[at - 1] === 'word' || /[>!?]/.test(this.textOf(at - 1))
    if (isCall && !level.isHead && level.operand !== undefined)
      return this.callOf(level.operand, giver, level)
    return levelOf('(', {
      inherited: giver,
      returned: giver,
      isNearSecret: isNamed(giver),
    })
  }

  private callOf(name: string, giver: Giver | undefined, level: Level): Level {
    const callee = /[\w$]*$/.exec(name)![0]
    const called = this.giverNamed(name)
    const isSetting = SETTING_CALL.test(callee) && isSure(called)
    const isBesideName = isNamed(giver) || called !== undefined
    return levelOf('(', {
      inherited: isSetting ? called : this.passedOn(callee, giver, level),
      returned: giver,
      isPair: PAIR_CALL.test(callee),
      next: SIGNING_CALL.test(name) ? certainOf('key') : undefined,
      isNearSecret: level.isNearSecret || level.isFromSecret || isBesideName,
    })
  }

  /** Who gives what stands in a call that only passes it on. */
  private passedOn(
    callee: string,
    giver: Giver | undefined,
    level: Level,
  ): Giver | undefined {
    if (COMPLETING_CALL.test(callee))
      return level.isFromSecret ? certainOf(level.operand!) : giver
    return CONVERTING_CALL.test(callee) ? giver : undefined
  }

  /** What a list, or the brackets of `headers['x']`, begin with. */
  private listAt(at: number, level: Level): Level {
    const isIndex =
      this.isAttached(at) &&
      /^(?:word|close)$/.test(this.tokens.kinds[at - 1] ?? '')
    return isIndex ? levelOf('[', { isBlock: true }) : this.valuesOf('[', level)
  }

  /** What the braces of an object or of a block begin with. */
  private entriesAt(at: number, level: Level): Level {
    const isBehindName =
      this.tokens.kinds[at - 1] === 'word' && !this.giverIn(level)
    const isBlock =
      level.isHead || isBehindName || /^(?:\)|=>)$/.test(this.textOf(at - 1))
    if (!isBlock) return this.valuesOf('{', level)
    const returned = this.returnedIn(at, level)
    // In Rust and Swift a function can answer without a word: `{ "x" }`.
    const given =
      !this.isJavaScript && this.isText(at + 1) ? returned : undefined
    return levelOf('{', { isBlock: true, returned, given })
  }

  /** Who gives what is returned in a block: the name a function has or is given to; around the block of an `if` still the function outside. */
  private returnedIn(at: number, level: Level): Giver | undefined {
    if (this.textOf(at - 1) === '=>')
      return this.giverIn(level) ?? level.returned
    if (level.isHead || level.headName === undefined) return level.returned
    return this.giverNamed(level.headName)
  }

  private valuesOf(bracket: '[' | '{', level: Level): Level {
    const giver = this.giverIn(level)
    return levelOf(bracket, {
      inherited: giver,
      isNearSecret: level.isNearSecret || isNamed(giver),
    })
  }

  private close(at: number): void {
    if (this.tokens.pairs[at] === -1 || this.levels.length === 1) return
    const closed = this.levels.pop()!
    const level = this.level
    if (closed.bracket !== '{') this.noteNameIn(closed, level)
    else if (closed.isBlock) this.endStatement(level)
  }

  /** Notes a name that stands in brackets for what is behind them: `getenv('API_KEY') ?? 'x'`, `headers['x-api-key'] = 'x'`, `env[API_KEY]`. */
  private noteNameIn(closed: Level, level: Level): void {
    level.surest ??= closed.surest
    const name = closed.first ?? constantIn(closed)
    const giver = KEY_TEXT.test(name) ? this.giverNamed(name) : undefined
    if (!giver) return
    level.operand = name
    level.isFromSecret ||= isSure(giver)
  }
}

/**
 * Finds the texts of code that the name of a secret gives, wherever a language writes the two: `password = 'x'`, `apiKey: 'x'`, `token ?? 'x'`, `secret === 'x'`, `headers['x-api-key'] = 'x'`, `getenv('API_KEY') ?: 'x'`, `setPassword('x')`, `'password' => 'x'`.
 *
 * Why it reads forward, once: a value is judged by the name before it, however far that is, and a source of a megabyte in one line costs one walk.
 * A text a certain name gives is hidden unless it is plainly no secret ({@link isPlainlyNoSecret}). One that only stands beside such a name, as another argument of the call, is hidden when it looks like a credential ({@link looksLikeCredential}).
 * Called by {@link secretRangesOf} for code, and by itself for the code inside a template.
 *
 * @param text - The source.
 * @param path - Its path, whose extension names the language.
 * @param regions - Its comments and texts, for a caller that has read them.
 * @returns The texts with their quote marks; two can overlap.
 * @example givenSecretRangesOf("login(user, { password: 'plum' })", 'a.ts') // => [{ start: 24, end: 30 }]
 */
export function givenSecretRangesOf(
  text: string,
  path: string,
  regions: readonly NonCodeRegion[] = textRegionsOf(text, path),
): TextRange[] {
  return new SecretTextReader(text, path, regions).read()
}
