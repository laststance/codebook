import { decodeAnsiCString } from './decodeAnsiCString'

/** One word of a command. */
export type BashWord = {
  /** The word without its quotes, its expansions as they are written. */
  text: string
  /** The part of it that Bash expands: without what single quotes or a backslash protect. */
  expanded: string
  /** The word with every protected character marked, so that two words are the same exactly when their forms are. */
  form: string
}

/** One simple command, `[[ … ]]` or `(( … ))`; of a `for` or `case` the part before its first clause. */
export type BashCommand = {
  words: BashWord[]
  /** The form of its redirections, a here-document last, as Bash 3.2 prints them. */
  redirections: string
  /** Whether it stands inside a `$( … )`, backticks or `<( … )` of another command. */
  isNested: boolean
  /** Whether a `|` stands before it. */
  isPiped: boolean
}

/** Words that stand before a command of their own. */
const KEYWORDS: ReadonlySet<string> = new Set([
  'if',
  'then',
  'elif',
  'else',
  'while',
  'until',
  'do',
  'time',
  '!',
  '{',
])
const BLANK = /[ \t\r]/
const OPERATOR = /[\n;&|()]/
/** A word that is an assignment so far; a `(` behind it opens an array. */
const OPEN_ASSIGNMENT = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=$/
/** What may stand right before `<` or `>` to name the descriptor. */
const DESCRIPTOR = /^(?:\d+|\{[A-Za-z_]\w*\})$/
const REDIRECTION = /^(?:<<<|<<-|<<|<&|<>|<|>>|>&|>\||>)/
/** The operands of `[[ … ]]` after which a pattern stands, with brackets of its own. */
const PATTERN_OPERATOR = /^(?:=~|==|=|!=)$/

const ANSI_C_QUOTED = /\$'((?:[^'\\]|\\[\s\S])*)'/y

/** `${`, the name with its index, and an operator behind which a pattern stands. */
const PARAMETER = /\$\{[!#]?(?:\w+|[@*#?$!-])?(?:\[[^\]]*\])?([%#/^,]?)/y

const newWord = (): BashWord => ({ text: '', expanded: '', form: '' })

/** A word made by the reader itself, such as the `-n` Bash prints for `[[ $a ]]`. */
const plainWord = (text: string): BashWord => ({
  text,
  expanded: text,
  form: text,
})

/** Reads the commands of one piece of Bash; used by {@link readBashCommands} alone. */
class BashCommandReader {
  private position = 0
  private readonly commands: BashCommand[] = []
  private depth = 0
  private words: BashWord[] = []
  private word: BashWord | undefined
  /** The redirections of the command that is read, without the blanks Bash puts between them. */
  private redirections = ''
  /** Its here-documents, which Bash 3.2 prints behind the other redirections. */
  private hereRedirections = ''
  /** The forms of the commands and operators read since the current `$( … )` began. */
  private forms: string[] = []
  /** How many `case` are open in the current `$( … )`; the bracket behind a pattern does not end it. */
  private openCases = 0
  private hereDocuments: Array<{ end: string; isIndented: boolean }> = []
  /** Whether a `|` was read behind the last command. */
  private isPiped = false
  /** Whether a quote or a bracket was still open at the end. */
  isBroken = false

  constructor(private readonly text: string) {}

  read(): BashCommand[] {
    while (this.position < this.text.length) {
      this.readCommands(undefined)
      // A bracket that closes nothing: the piece begins inside a compound command.
      this.position += 1
    }
    return this.commands
  }

  private at(offset = 0): string {
    return this.text[this.position + offset] ?? ''
  }

  private startsWith(text: string): boolean {
    return this.text.startsWith(text, this.position)
  }

  /** Reads commands up to the character that ends a `$( … )` or a backtick pair, which stays unread, or to the end. */
  private readCommands(end: ')' | '`' | undefined): void {
    let depth = 0
    while (this.position < this.text.length) {
      const character = this.at()
      if (depth === 0 && this.isEndOf(character, end)) break
      if (character === ')') depth -= 1
      if (this.readOpened(character)) depth += 1
    }
    this.endCommand()
  }

  /** Whether the character ends what is read. Without an end a `)` closes nothing here; behind the pattern of an open `case` it ends no `$( … )`. */
  private isEndOf(character: string, end: ')' | '`' | undefined): boolean {
    return end === undefined
      ? character === ')'
      : character === end && this.openCases === 0
  }

  /** Reads one part; `true` when it was the `(` of a group, whose `)` comes later. `((1))` is read as a whole, with both of its ends. */
  private readOpened(character: string): boolean {
    const begin = this.position
    const isGroup = character === '(' && !this.word
    this.readPart(character)
    return isGroup && this.position === begin + 1
  }

  private readPart(character: string): void {
    if (this.skipContinuation()) return
    if (BLANK.test(character)) this.endWord()
    else if (character === '#' && !this.word) {
      this.skipComment()
      return
    } else if (this.readRedirection()) return
    else if (this.readCompound()) return
    else if (OPERATOR.test(character)) {
      this.readOperator(character)
      return
    } else {
      this.readWordPart(character)
      return
    }
    this.position += 1
  }

  /** A backslash before a line's end joins the next line; it is no part of a word. */
  private skipContinuation(): boolean {
    const isJoined = this.startsWith('\\\n')
    if (isJoined) this.position += 2
    return isJoined
  }

  private skipComment(): void {
    const end = this.text.indexOf('\n', this.position)
    this.position = end === -1 ? this.text.length : end
  }

  /** `;`, `|`, `&`, a bracket and a line's end divide commands. */
  private readOperator(character: string): void {
    if (character === '(' && this.readWordBracket()) return
    this.endCommand()
    const isDouble = character === this.at(1) && /[&|]/.test(character)
    const operator = isDouble ? character + character : character
    // `|&` is one sign, and the next command may stand on the next line.
    this.isPiped = operator === '|' || (this.isPiped && /[&\n]/.test(operator))
    if (!/[;\n]/.test(operator)) this.forms.push(operator)
    this.position += operator.length
    if (character === '\n') this.skipHereDocuments()
  }

  /** A `(` that belongs to the word before it: of an array, a pattern or a function's name. */
  private readWordBracket(): boolean {
    return (this.word && this.readOpenedBracket()) || this.isFunctionName()
  }

  /** The bracket of an array's elements, or of a pattern such as `@(a|b)`, belongs to the word before it. */
  private readOpenedBracket(): boolean {
    const word = this.word
    if (!word) return false
    if (OPEN_ASSIGNMENT.test(word.text)) {
      this.readArray(word)
      return true
    }
    if (!/[?*+@!]$/.test(word.expanded)) return false
    this.readBalanced()
    return true
  }

  /** `name ()`: the name of a function that is defined is no command. */
  private isFunctionName(): boolean {
    const rest = /^\(\s*\)/.exec(
      this.text.slice(this.position, this.position + 80),
    )
    this.endWord()
    if (!rest || this.words.length > 1) return false
    this.words = []
    this.position += rest[0].length
    return true
  }

  private readArray(word: BashWord): void {
    const { words } = this
    this.words = []
    this.word = undefined
    this.position += 1
    while (this.position < this.text.length && this.at() !== ')') {
      const character = this.at()
      if (character === '\n' || BLANK.test(character)) {
        this.takeWord()
        this.position += 1
      } else if (character === '#' && !this.word) this.skipComment()
      else if (character === '(') this.readBalanced()
      else this.readWordPart(character)
    }
    this.close()
    this.takeWord()
    const elements = this.words
    this.words = words
    this.word = word
    this.add('(', '(', '(')
    for (const element of elements)
      this.add(`${element.text} `, `${element.expanded} `, `${element.form} `)
    this.add(')', ')', ')')
  }

  /** Takes a bracket and everything up to its partner into the word, as it is written. */
  private readBalanced(): void {
    let depth = 0
    while (this.position < this.text.length) {
      const character = this.at()
      if (character === '(') depth += 1
      if (character === ')') depth -= 1
      if (/["'\\$`]/.test(character)) this.readWordPart(character)
      else {
        this.add(character, character, character)
        this.position += 1
      }
      if (depth === 0) return
    }
    this.isBroken = true
  }

  /** Steps over the character that closes what was opened. */
  private close(): void {
    if (this.position >= this.text.length) this.isBroken = true
    this.position += 1
  }

  /** `2>/dev/null`, `<<E`, `&>log`: neither the operator nor its operand is a word of the command. */
  private readRedirection(): boolean {
    const operator = this.redirectionHere()
    if (!operator) return false
    const descriptor = this.takeDescriptor(operator)
    this.endWord()
    this.position += operator.length
    while (BLANK.test(this.at())) this.position += 1
    const { text: end, form } = this.readOperand()
    if (operator === '<<' || operator === '<<-') {
      this.hereRedirections += descriptor + operator + form
      this.hereDocuments.push({ end, isIndented: operator === '<<-' })
      return true
    }
    // `>&file` is `&>file`, and Bash 3.2 prints it so; `>&2` copies a descriptor.
    const isForBoth =
      operator === '>&' && descriptor === '' && !/^(?:\d+|-)$/.test(end)
    this.redirections += (isForBoth ? '&>' : descriptor + operator) + form
    return true
  }

  /** Takes the number or name before a redirection's operator; empty for `1>out` and `0<in`, which Bash prints as `>out` and `<in`. */
  private takeDescriptor(operator: string): string {
    const form = this.word?.form ?? ''
    if (!DESCRIPTOR.test(form)) return ''
    this.word = undefined
    return form === (operator.startsWith('<') ? '0' : '1') ? '' : form
  }

  /** The operator of a redirection that begins here; `<( … )` is none. */
  private redirectionHere(): string | undefined {
    const next = this.text.slice(this.position, this.position + 3)
    const isProcess = /^[<>]\(/.test(next)
    return (
      /^&>>?/.exec(next)?.[0] ??
      (isProcess ? undefined : REDIRECTION.exec(next)?.[0])
    )
  }

  private readOperand(): BashWord {
    const { words } = this
    this.words = []
    while (this.position < this.text.length) {
      const character = this.at()
      if (BLANK.test(character) || OPERATOR.test(character)) break
      const isProcess = /[<>]/.test(character) && this.at(1) === '('
      if (/[<>]/.test(character) && !isProcess) break
      this.readWordPart(character)
    }
    const operand = this.word ?? newWord()
    this.word = undefined
    this.words = words
    return operand
  }

  /** Steps over the text of the here-documents that begin after this line. */
  private skipHereDocuments(): void {
    for (const { end, isIndented } of this.hereDocuments.splice(0))
      while (this.position < this.text.length) {
        const lineEnd = this.text.indexOf('\n', this.position)
        const last = lineEnd === -1 ? this.text.length : lineEnd
        const row = this.text.slice(this.position, last)
        this.position = last + 1
        if ((isIndented ? row.replace(/^\t+/, '') : row) === end) break
      }
  }

  /** `(( … ))` and `[[ … ]]` have a grammar of their own; both stand where a command begins. */
  private readCompound(): boolean {
    if (
      this.word ||
      !this.words.every(({ text }) => KEYWORDS.has(text) || text === 'for')
    )
      return false
    if (this.startsWith('((')) return this.readArithmeticCommand()
    if (!/^\[\[\s/.test(this.text.slice(this.position, this.position + 3)))
      return false
    this.position += 2
    this.readCondition()
    return true
  }

  /** Each part of a `for (( … ))` runs, and is printed, as a command. */
  private readArithmeticCommand(): boolean {
    const begin = this.position
    this.word = newWord()
    this.position += 2
    const isClosed = this.readArithmetic()
    const { word } = this
    this.word = undefined
    if (!isClosed) {
      // `( (a) )` written without the space.
      this.position = begin
      return false
    }
    const isLoop = this.words.at(-1)?.text === 'for'
    this.words = this.words.filter(({ text }) => text !== 'for')
    const keywords = this.words
    const parts = isLoop ? word.text.split(';') : [word.text]
    for (const part of parts) {
      const text = `((${part.replaceAll(/\s/g, '') || '1'}))`
      this.words = [
        ...keywords.splice(0),
        { ...plainWord(text), expanded: word.expanded },
      ]
      this.endCommand()
    }
    return true
  }

  /** Reads up to the `))` that closes; `false` when the brackets do not close that way. */
  private readArithmetic(): boolean {
    let depth = 0
    while (this.position < this.text.length) {
      const character = this.at()
      if (character === ')' && depth === 0) {
        if (this.at(1) !== ')') return false
        this.position += 2
        return true
      }
      if (character === '(') depth += 1
      if (character === ')') depth -= 1
      if (/[$`"'\\]/.test(character)) this.readWordPart(character)
      else {
        this.add(character, character, character)
        this.position += 1
      }
    }
    return false
  }

  /** Bash prints `[[ $a ]]` as `[[ -n $a ]]`, and every operand and operator apart. */
  private readCondition(): void {
    const parts: BashWord[] = []
    const outer = this.words
    while (this.position < this.text.length && !this.startsWith(']]')) {
      const character = this.at()
      if (character === '\n' || BLANK.test(character)) this.position += 1
      else parts.push(this.readConditionPart(parts.at(-1)))
    }
    if (this.position >= this.text.length) this.isBroken = true
    this.position += 2
    this.words = [
      ...outer,
      plainWord('[['),
      ...withTestOfText(parts),
      plainWord(']]'),
    ]
    this.endCommand()
  }

  /** One operator or operand of a condition; behind `==` and `=~` a pattern stands, with brackets of its own. */
  private readConditionPart(before: BashWord | undefined): BashWord {
    const isPattern = PATTERN_OPERATOR.test(before?.form ?? '')
    const operator = /^(?:&&|\|\||[()<>]|!(?=\s))/.exec(
      this.text.slice(this.position, this.position + 3),
    )?.[0]
    if (!operator || isPattern) return this.readConditionWord(isPattern)
    this.position += operator.length
    return plainWord(operator)
  }

  private readConditionWord(isPattern: boolean): BashWord {
    let depth = 0
    while (this.position < this.text.length) {
      const character = this.at()
      if (depth === 0 && this.isConditionWordEnd(character, isPattern)) break
      if (character === '(') depth += 1
      if (character === ')') depth -= 1
      this.readWordPart(character)
    }
    const word = this.word ?? newWord()
    this.word = undefined
    return word
  }

  private isConditionWordEnd(character: string, isPattern: boolean): boolean {
    if (character === '\n' || character === ')' || BLANK.test(character))
      return true
    const next = this.text.slice(this.position, this.position + 2)
    return !isPattern && /^(?:&&|\|\|)/.test(next)
  }

  /** One piece of a word: a quoted text, an expansion or a character. */
  private readWordPart(character: string): void {
    const protect = (text: string): void => this.protect(text)
    this.word ??= newWord()
    if (character === '\\') this.readEscaped()
    else if (character === "'") this.readSingleQuoted(protect)
    else if (character === '"') this.readDoubleQuoted()
    else if (!this.readExpansion(false)) {
      this.add(character, character, character)
      this.position += 1
    }
  }

  private readEscaped(): void {
    if (this.skipContinuation()) return
    this.protect(this.at(1))
    this.position += 2
  }

  /** Adds text that Bash leaves as it is; quoted in one way or another, it is the same text. */
  private protect(text: string): void {
    this.add(text, '', text.replaceAll(/[\s\S]/g, String.raw`\$&`))
  }

  private readSingleQuoted(take: (text: string) => void): void {
    const end = this.text.indexOf("'", this.position + 1)
    if (end === -1) this.isBroken = true
    const last = end === -1 ? this.text.length : end
    take(this.text.slice(this.position + 1, last))
    this.position = last + 1
  }

  private readDoubleQuoted(): void {
    this.position += 1
    this.add('', '', '"')
    while (this.position < this.text.length && this.at() !== '"') {
      const character = this.at()
      if (character === '\\' && /[$`"\\\n]/.test(this.at(1))) this.readEscaped()
      else if (!this.readExpansion(true)) {
        this.add(character, character, character)
        this.position += 1
      }
    }
    this.close()
    this.add('', '', '"')
  }

  /** Reads what begins with `$`, a backtick, or `<(`; `false` when it is only that character. */
  private readExpansion(isQuoted: boolean): boolean {
    if (this.startsWith('`')) this.readNested('`', '`')
    else if (this.startsWith('$((') && this.readArithmeticExpansion())
      return true
    else if (this.startsWith('$(')) this.readNested('$(', ')')
    else if (this.startsWith('${')) this.readParameter(isQuoted)
    else return !isQuoted && this.readUnquotedExpansion()
    return true
  }

  /** `<( … )`, `$'…'` and `$"…"`, which are plain characters between double quotes. */
  private readUnquotedExpansion(): boolean {
    if (this.startsWith('<(') || this.startsWith('>('))
      this.readNested(this.at() + this.at(1), ')')
    else if (this.startsWith("$'"))
      this.readAnsiCQuoted((text) => this.protect(text))
    // A text to translate is printed without its `$`.
    else if (this.startsWith('$"')) this.position += 1
    else return false
    return true
  }

  private readAnsiCQuoted(take: (text: string) => void): void {
    ANSI_C_QUOTED.lastIndex = this.position
    const quoted = ANSI_C_QUOTED.exec(this.text)
    if (!quoted) {
      this.isBroken = true
      this.position = this.text.length
      return
    }
    take(decodeAnsiCString(quoted[1] ?? ''))
    this.position += quoted[0].length
  }

  private readArithmeticExpansion(): boolean {
    const begin = this.position
    const word = this.word
    this.word = newWord()
    this.position += 3
    const isClosed = this.readArithmetic()
    const inner = this.word
    this.word = word
    if (!isClosed) {
      this.position = begin
      return false
    }
    this.add(
      `$((${inner.text}))`,
      `$((${inner.expanded}))`,
      `$((${inner.form}))`,
    )
    return true
  }

  /** `${ … }`: one part of the word, up to its own bracket. */
  private readParameter(isQuoted: boolean): void {
    PARAMETER.lastIndex = this.position
    const [opening = '${', operator = ''] = PARAMETER.exec(this.text) ?? []
    this.add(opening, opening, opening)
    this.position += opening.length
    // In "${name:-it's}" the quote is a character, in "${name%'x'}" it quotes.
    const hasPlainQuotes = isQuoted && operator === ''
    // Between double quotes, one version of Bash prints such a text with its quotes and another without.
    const takeQuoted = (text: string): void =>
      isQuoted ? this.add(text, '', text) : this.protect(text)
    while (this.position < this.text.length && this.at() !== '}')
      if (!this.skipContinuation())
        this.readParameterPart(hasPlainQuotes, takeQuoted)
    this.close()
    this.add('}', '}', '}')
  }

  /** One piece of the text behind the name in `${ … }`. */
  private readParameterPart(
    hasPlainQuotes: boolean,
    takeQuoted: (text: string) => void,
  ): void {
    const character = this.at()
    if (character === '\\') {
      const pair = character + this.at(1)
      this.add(pair, pair, pair)
      this.position += 2
    } else if (character === '"') this.readDoubleQuoted()
    else if (character === "'" && !hasPlainQuotes)
      this.readSingleQuoted(takeQuoted)
    else if (this.startsWith("$'")) this.readAnsiCQuoted(takeQuoted)
    else if (!this.readExpansion(hasPlainQuotes)) {
      this.add(character, character, character)
      this.position += 1
    }
  }

  /** `$( … )`, backticks and `<( … )` hold commands of their own. */
  private readNested(opening: string, end: ')' | '`'): void {
    const { words, word, forms, openCases, redirections, hereRedirections } =
      this
    const { isPiped } = this
    this.isPiped = false
    this.words = []
    this.redirections = ''
    this.hereRedirections = ''
    this.word = undefined
    this.forms = []
    this.openCases = 0
    this.depth += 1
    this.position += opening.length
    this.readCommands(end)
    this.close()
    this.depth -= 1
    const inner = this.forms.join(';')
    this.words = words
    this.word = word
    this.redirections = redirections
    this.hereRedirections = hereRedirections
    this.forms = forms
    this.openCases = openCases
    this.isPiped = isPiped
    // Newer versions of Bash print these commands their own way, so their form counts, not their spelling.
    this.add('$()', '', `${opening}${inner}${end}`)
  }

  private add(text: string, expanded: string, form: string): void {
    this.word ??= newWord()
    this.word.text += text
    this.word.expanded += expanded
    this.word.form += form
  }

  private takeWord(): void {
    if (this.word) this.words.push(this.word)
    this.word = undefined
  }

  /** Ends a word of a command; behind some of them something else begins. */
  private endWord(): void {
    const last = this.word?.form
    this.takeWord()
    // `function name`: the function's body follows.
    if (this.words.length === 2 && this.words[0]?.form === 'function')
      this.words = []
    // `case x in`: the first pattern follows.
    if (last === 'in' && ownWords(this.words)[0]?.form === 'case')
      this.endCommand()
  }

  private endCommand(): void {
    this.takeWord()
    const { words } = this
    const redirections = this.redirections + this.hereRedirections
    this.words = []
    this.redirections = ''
    this.hereRedirections = ''
    if (words.length === 0 && redirections === '') return
    const { isPiped } = this
    this.isPiped = false
    this.commands.push({
      words,
      redirections,
      isNested: this.depth > 0,
      isPiped,
    })
    const own = ownWords(words)
    const keywords = words.slice(0, words.length - own.length)
    this.forms.push(...keywords.map(({ form }) => form))
    if (own.length === 0) return
    if (own[0]?.form === 'case') this.openCases += 1
    if (own[0]?.form === 'esac' && this.openCases > 0) this.openCases -= 1
    this.forms.push(formOf(own))
  }
}

/** Puts the `-n` before every operand that stands alone. */
function withTestOfText(parts: readonly BashWord[]): BashWord[] {
  const isJoint = (word: BashWord | undefined): boolean =>
    word === undefined || /^(?:&&|\|\||[()!])$/.test(word.form)
  return parts.flatMap((part, index) =>
    !isJoint(part) && isJoint(parts[index - 1]) && isJoint(parts[index + 1])
      ? [plainWord('-n'), part]
      : [part],
  )
}

/** The words behind `if`, `then`, `!`, `{` and the like. */
function ownWords(words: readonly BashWord[]): readonly BashWord[] {
  const start = words.findIndex(({ form }) => !KEYWORDS.has(form))
  return start === -1 ? [] : words.slice(start)
}

function formOf(words: readonly BashWord[]): string {
  const form = words.map((word) => word.form).join(' ')
  // A loop over the arguments is printed with them.
  return /^(?:for|select) \w+$/.test(form) ? `${form} in "$@"` : form
}

/**
 * Reads the simple commands of a piece of Bash, also those inside `$( … )`, as words without their quotes; redirections stand apart. Comments and the text of here-documents are left out.
 *
 * Why it exists: `trap … 'DEBUG'` names the signal as well as `trap … DEBUG` does, `2>/dev/null trap …` is a `trap` too, and `# set -x` or `echo "set -x"` do nothing. Only words tell them apart.
 * Called by {@link findBashDebugConflict}, {@link compareBashCommand} and {@link bashCommandReading}. It knows keywords only where a command's grammar depends on them: `then set` are two words of one command.
 *
 * @param text - The piece, from the beginning of a command.
 * @returns The commands, a nested one before the command it stands in, and whether a quote or a bracket was open at the end.
 * @example readBashCommands("2>x trap 'x; y' 'DEBUG' # why").commands[0]?.words.map(({ text }) => text) // => ['trap', 'x; y', 'DEBUG']
 */
export function readBashCommands(text: string): {
  commands: BashCommand[]
  isBroken: boolean
} {
  const reader = new BashCommandReader(text)
  const commands = reader.read()
  return { commands, isBroken: reader.isBroken }
}

/**
 * Gives the name of a command: its first word behind keywords such as `if` and `!`.
 * Called by {@link BashBreakpoints} to look for a command in a pipeline.
 * @param command - The command as {@link readBashCommands} gives it.
 * @returns The word as it is written; `undefined` for keywords or a redirection alone.
 * @example bashCommandName(readBashCommands('if grep -q x f').commands[0]) // => 'grep'
 */
export function bashCommandName({
  words,
}: Pick<BashCommand, 'words'>): string | undefined {
  return ownWords(words)[0]?.text
}

/**
 * Gives a command as one text that is the same however the command was spelled: without its keywords, spacing, redirections and kind of quotes.
 * Called by {@link compareBashCommand} for a line of a script and for the command Bash prints.
 * @param command - The command as {@link readBashCommands} gives it.
 * @returns The form; of a command that is only a redirection its operators and files; empty for keywords alone.
 * @example bashCommandForm(readBashCommands('if grep -q x f 2>&1').commands[0]) // => 'grep -q x f'
 */
export function bashCommandForm({
  words,
  redirections,
}: Pick<BashCommand, 'words' | 'redirections'>): string {
  const own = ownWords(words)
  return own.length > 0 ? formOf(own) : redirections
}
