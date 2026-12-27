import type { OneBasedLine } from '../domainTypes'

/** Why no command begins on a line: nothing is there for a pause. */
type NoCommandReason =
  'blank' | 'comment' | 'keyword' | 'function-name' | 'case-pattern'

/** What one line of a Bash file is to a debugger. */
export type BashLine =
  | {
      kind: 'command'
      /** The last line of the command that begins here; Bash 3.2 reports a command of several lines there, Bash 5 on its first line. */
      lastLine: OneBasedLine
    }
  | { kind: 'none'; reason: NoCommandReason }
  | {
      kind: 'inside'
      /** What the line belongs to: a command, a here-document, or the commands of a `$( … )` of several lines, which Bash numbers wrongly. */
      part: 'command' | 'here-document' | 'substitution'
      /** The line the enclosing command begins on. */
      firstLine: OneBasedLine
    }

/** An open construct while a file is read. `group` is a subshell and `case` a case command: commands inside them stand on their own lines. */
type OpenConstruct =
  | 'single-quote'
  | 'ansi-quote'
  | 'double-quote'
  | 'backtick'
  | 'substitution'
  | 'arithmetic'
  | 'arithmetic-group'
  | 'parameter'
  | 'parameter-text'
  | 'array'
  | 'condition'
  | 'group'
  | 'case'

/** Constructs whose inner lines hold commands of their own. */
const COMMAND_HOLDERS: ReadonlySet<OpenConstruct | undefined> = new Set([
  undefined,
  'group',
  'case',
  'substitution',
  'backtick',
])
/** How a construct of words ends; every other one ends with one round bracket. */
const WORD_PART_ENDS: ReadonlyMap<OpenConstruct | undefined, string> = new Map([
  ['parameter', '}'],
  ['parameter-text', '}'],
  ['arithmetic', '))'],
  ['condition', ']]'],
])
/** Constructs that leave their inner lines numbered as they stand. */
const TRANSPARENT: ReadonlySet<OpenConstruct> = new Set(['group', 'case'])
/** Words after which another command may begin on the same line. */
const COMMAND_LEADERS: ReadonlySet<string> = new Set([
  'if',
  'then',
  'elif',
  'else',
  'do',
  'while',
  'until',
  'time',
])
const FUNCTION_NAME_LINE =
  /^(?:function\s+[^\s()]+(?:\s*\(\s*\))?|[^\s()=$'"]+\s*\(\s*\))\s*[{(]?$/
/** A keyword at the start of a line that holds no command itself; Bash runs what stands behind `coproc`, or `coproc NAME {`, as a command of its own. */
const LEADING_KEYWORD =
  /^(?:then|do|else|if|elif|while|until|time|coproc(?:\s+\w+(?=\s+[{(]))?|in|!|\{|\(|;;&|;;|;&|;)(?=[\s;(]|$)\s*/
const CLOSING_KEYWORD = /^(?:fi|done|esac|\}|\))(?=[\s;)&|<>]|$)/
/** `>&2` and `&>`, whose `&` joins no command. */
const DESCRIPTOR_COPY = /[<>]&[\d-]+|&>/g
/** A case pattern up to its bracket, quoted parts skipped. */
const LEADING_PATTERN = /^\(?(?:[^()'"\\]|\\.|'[^']*'|"[^"]*")*\)\s*/

/**
 * Says whether a line that begins outside every quote holds a command, or why not.
 * Called by {@link BashFileReader} once per line.
 * @param code - The line without its comment.
 * @param isInCase - Whether the line stands directly in a case command, where a pattern may come first.
 * @returns The reason no command begins there, or `undefined` for a command.
 * @example noCommandReason('fi', false) // => 'keyword'
 * @example noCommandReason('} | sort', false) // => undefined
 */
function noCommandReason(
  code: string,
  isInCase: boolean,
): Exclude<NoCommandReason, 'blank' | 'comment'> | undefined {
  if (FUNCTION_NAME_LINE.test(code)) return 'function-name'
  const pattern = isInCase ? LEADING_PATTERN.exec(code) : null
  if (hasCommandBehindKeywords(code.slice(pattern?.[0].length ?? 0)))
    return undefined
  return pattern ? 'case-pattern' : 'keyword'
}

/** Whether a command stands behind the keywords and brackets a line begins with. */
function hasCommandBehindKeywords(code: string): boolean {
  let rest = code
  while (rest !== '') {
    const leading = LEADING_KEYWORD.exec(rest)
    if (leading) {
      rest = rest.slice(leading[0].length)
      continue
    }
    // After `done` or `}` only an operator, or a process substitution, brings another command.
    if (!CLOSING_KEYWORD.test(rest) || /[<>]\(/.test(rest)) return true
    const next = /[;|&]+\s*(.*)$/s.exec(rest.replaceAll(DESCRIPTOR_COPY, ''))
    rest = next?.[1] ?? ''
  }
  return false
}

/** Reads one Bash file from its first character to its last, keeping what is open, so that each line can be judged where it begins. Used by {@link scanBashLines} alone. */
class BashFileReader {
  private position = 0
  private readonly open: OpenConstruct[] = []
  private readonly lines: BashLine[] = []
  private readonly waitingDocuments: { end: string; stripsTabs: boolean }[] = []
  /** The line the current command began on, outside every construct but {@link TRANSPARENT}. */
  private commandLine = 1
  private lineStart = 0
  private commentStart: number | undefined
  private isInCaseAtLineStart = false
  private isContinued = false
  private isWordStart = true
  private isCommandPosition = true

  constructor(private readonly text: string) {}

  read(): BashLine[] | undefined {
    while (this.position < this.text.length) this.readCharacter()
    this.finishLine(this.text.length)
    const isComplete =
      this.open.length === 0 && this.waitingDocuments.length === 0
    return isComplete ? this.lines : undefined
  }

  private get top(): OpenConstruct | undefined {
    return this.open.at(-1)
  }

  private get lineNumber(): number {
    return this.lines.length + 1
  }

  private readCharacter(): void {
    const character = this.text[this.position]
    if (character === '\n') {
      this.endLine()
      return
    }
    const { top } = this
    if (top === 'single-quote') this.readQuoted(character, "'")
    else if (character === '\\') this.readEscape()
    else if (top === 'ansi-quote') this.readQuoted(character, "'")
    else if (top === 'double-quote') this.readDoubleQuoted(character)
    else if (COMMAND_HOLDERS.has(top)) this.readCode(character)
    else this.readWordPart(character)
  }

  /** A backslash takes the next character with it; before a line's end it joins the next line to the command. */
  private readEscape(): void {
    if (this.text[this.position + 1] === '\n') {
      this.position += 1
      this.isContinued = true
      this.endLine()
      return
    }
    this.position += 2
    this.takeWordCharacter()
  }

  private readQuoted(character: string | undefined, end: string): void {
    this.position += 1
    if (character === end) this.close()
  }

  private readDoubleQuoted(character: string | undefined): void {
    if (character === '"') {
      this.position += 1
      this.close()
    } else if (!this.readExpansion(character)) this.position += 1
  }

  /** `$…` and backticks, which open the same constructs inside and outside double quotes. */
  private readExpansion(character: string | undefined): boolean {
    if (character === '`') {
      if (this.top === 'backtick') this.close()
      else this.openConstruct('backtick')
      this.position += 1
      return true
    }
    if (character !== '$') return false
    const rest = this.text.slice(this.position + 1, this.position + 3)
    if (rest === '((') this.openAfter('arithmetic', 3)
    else if (rest.startsWith('(')) this.openAfter('substitution', 2)
    else if (rest.startsWith('{')) this.openParameter()
    else if (rest.startsWith("'") && this.top !== 'double-quote')
      this.openAfter('ansi-quote', 2)
    else this.position += 1
    this.takeWordCharacter()
    return true
  }

  /** Inside double quotes a single quote in `${name:-text}` is a plain character; in `${name#pattern}`, and outside quotes, it quotes. */
  private openParameter(): void {
    const isQuoted =
      this.top === 'double-quote' || this.top === 'parameter-text'
    const operator = /^\$\{[!#]?[\w@*?$!-]*(?:\[[^\]]*\])?(:?[-+=?])?/.exec(
      this.text.slice(this.position, this.position + 200),
    )?.[1]
    this.openAfter(isQuoted && operator ? 'parameter-text' : 'parameter', 2)
  }

  /** The inside of a parameter, an array, a condition or an arithmetic expression: words, quotes and brackets, no commands. */
  private readWordPart(character: string | undefined): void {
    if (this.readExpansion(character) || this.closeWordPart()) return
    this.position += 1
    this.openInWordPart(character)
    this.isWordStart = character === ' ' || character === '\t'
  }

  private openInWordPart(character: string | undefined): void {
    switch (character) {
      case '"':
        this.openConstruct('double-quote')
        return
      case "'":
        if (this.top !== 'parameter-text') this.openConstruct('single-quote')
        return
      case '(':
        this.openInnerBracket()
        return
      case '#':
        if (this.top === 'array' && this.isWordStart) this.readComment()
    }
  }

  private openInnerBracket(): void {
    if (this.top === 'arithmetic' || this.top === 'arithmetic-group')
      this.openConstruct('arithmetic-group')
    else if (this.top === 'condition') this.openConstruct('array')
  }

  /** Closes the construct on top when its own end stands here. */
  private closeWordPart(): boolean {
    const end = WORD_PART_ENDS.get(this.top) ?? ')'
    if (!this.text.startsWith(end, this.position)) return false
    // `[[:space:]]` ends with the same two brackets; the end of a condition stands after a space.
    if (this.top === 'condition' && !this.isWordStart) return false
    this.position += end.length
    this.close()
    this.isWordStart = false
    return true
  }

  /** Text where commands stand: the file itself, a subshell, a case command, a substitution. */
  private readCode(character: string | undefined): void {
    if (this.readExpansion(character) || this.readRedirection(character)) return
    const start = this.position
    this.position += 1
    const read = this.codeReaders.get(character)
    if (read) read(start)
    else this.readWord(start)
  }

  /** What each character that is no part of a word does where commands stand; it gets its own position. */
  private readonly codeReaders: ReadonlyMap<
    string | undefined,
    (start: number) => void
  > = new Map([
    [' ', (): void => this.startWord()],
    ['\t', (): void => this.startWord()],
    ['\r', (): void => this.startWord()],
    ['#', (): void => this.readPossibleComment()],
    ['"', (): void => this.openQuote('double-quote')],
    ["'", (): void => this.openQuote('single-quote')],
    ['(', (start: number): void => this.readOpeningBracket(start)],
    [')', (): void => this.readClosingBracket()],
    [';', (): void => this.expectCommand()],
    ['&', (): void => this.expectCommand()],
    ['|', (): void => this.expectCommand()],
  ])

  private startWord(): void {
    this.isWordStart = true
  }

  private readPossibleComment(): void {
    if (this.isWordStart) this.readComment()
  }

  private openQuote(quote: 'double-quote' | 'single-quote'): void {
    this.openConstruct(quote)
    this.takeWordCharacter()
  }

  /** `<<word` announces a here-document, `<( … )` holds commands; `<<<` and the rest are plain. */
  private readRedirection(character: string | undefined): boolean {
    if (character !== '<' && character !== '>') return false
    const rest = this.text.slice(this.position, this.position + 3)
    if (rest === '<<<') this.position += 3
    else if (rest.startsWith('<<')) this.readDocumentStart()
    else if (rest[1] === '(') this.openAfter('substitution', 2)
    else this.position += 1
    this.isWordStart = true
    return true
  }

  private readDocumentStart(): void {
    const match =
      /^<<(-?)[ \t]*((?:\\.|'[^'\n]*'|"[^"\n]*"|[^\s;&|<>()'"\\])+)/.exec(
        this.text.slice(this.position, this.position + 200),
      )
    this.position += match ? match[0].length : 2
    if (!match) return
    this.waitingDocuments.push({
      end: (match[2] ?? '').replaceAll(/\\(.)|['"]/g, '$1'),
      stripsTabs: match[1] === '-',
    })
  }

  private readOpeningBracket(start: number): void {
    const before = this.text[start - 1]
    if (before === '=') this.openConstruct('array')
    else if (this.text[start + 1] === '(' && this.isWordStart) {
      this.position += 1
      this.openConstruct('arithmetic')
    } else this.openConstruct('group')
    this.expectCommand()
  }

  private readClosingBracket(): void {
    // In a case command it ends a pattern, and the pattern's commands follow.
    if (this.top === 'case') {
      this.expectCommand()
      return
    }
    this.close()
    this.takeWordCharacter()
  }

  private readWord(start: number): void {
    const word = /^[^\s;&|<>()'"`$\\]+/.exec(
      this.text.slice(start, start + 200),
    )?.[0]
    if (word === undefined) return
    this.position = start + word.length
    if (this.isWordStart && this.isCommandPosition) this.takeCommandWord(word)
    else this.takeWordCharacter()
  }

  private takeCommandWord(word: string): void {
    this.takeWordCharacter()
    if (word === 'case') this.openConstruct('case')
    else if (word === '[[') this.openConstruct('condition')
    else if (word === 'esac' && this.top === 'case') this.close()
    else if (COMMAND_LEADERS.has(word) || word === '{' || word === '!')
      this.isCommandPosition = true
  }

  private readComment(): void {
    this.commentStart = this.position - 1
    const end = this.text.indexOf('\n', this.position)
    this.position = end === -1 ? this.text.length : end
  }

  private takeWordCharacter(): void {
    this.isWordStart = false
    this.isCommandPosition = false
  }

  private expectCommand(): void {
    this.isWordStart = true
    this.isCommandPosition = true
  }

  private openAfter(construct: OpenConstruct, width: number): void {
    this.position += width
    this.openConstruct(construct)
    if (construct === 'substitution') this.expectCommand()
  }

  private openConstruct(construct: OpenConstruct): void {
    this.open.push(construct)
  }

  private close(): void {
    this.open.pop()
  }

  private endLine(): void {
    this.finishLine(this.position)
    this.position += 1
    this.startLine()
    this.readDocuments()
  }

  private startLine(): void {
    this.lineStart = this.position
    this.commentStart = undefined
    this.isInCaseAtLineStart = this.top === 'case'
    if (this.isContinued) return
    this.isWordStart = true
    this.isCommandPosition = true
  }

  /** Judges the line that ends here by what was open where it began. */
  private finishLine(end: number): void {
    const part = this.partAtLineStart
    this.partAtLineStart = this.partOfNextLine()
    if (part) {
      this.addInnerLine(part)
      return
    }
    this.commandLine = this.lineNumber
    const code = this.text
      .slice(this.lineStart, Math.min(end, this.commentStart ?? end))
      .trim()
    this.lines.push(this.lineOf(code))
  }

  private partAtLineStart: 'command' | 'substitution' | undefined

  /** What the next line will stand in, from what is open now. */
  private partOfNextLine(): 'command' | 'substitution' | undefined {
    const isContinued = this.isContinued
    this.isContinued = false
    if (this.open.includes('substitution') || this.open.includes('backtick'))
      return 'substitution'
    const isEnclosed = this.open.some(
      (construct) => !TRANSPARENT.has(construct),
    )
    return isEnclosed || isContinued ? 'command' : undefined
  }

  private lineOf(code: string): BashLine {
    if (code === '') {
      const reason = this.commentStart === undefined ? 'blank' : 'comment'
      return { kind: 'none', reason }
    }
    const reason = noCommandReason(code, this.isInCaseAtLineStart)
    if (reason) return { kind: 'none', reason }
    return {
      kind: 'command',
      lastLine: this.lineNumber,
    }
  }

  private addInnerLine(
    part: Extract<BashLine, { kind: 'inside' }>['part'],
  ): void {
    const first = this.lines[this.commandLine - 1]
    if (first?.kind === 'command') first.lastLine = this.lineNumber
    this.lines.push({ kind: 'inside', part, firstLine: this.commandLine })
  }

  /** Takes the lines of each here-document the last line announced. */
  private readDocuments(): void {
    while (this.waitingDocuments.length > 0) {
      const { end, stripsTabs } = this.waitingDocuments[0]!
      if (this.position >= this.text.length) return
      const lineEnd = this.text.indexOf('\n', this.position)
      const line = this.text.slice(
        this.position,
        lineEnd === -1 ? this.text.length : lineEnd,
      )
      this.addInnerLine('here-document')
      this.position = lineEnd === -1 ? this.text.length : lineEnd + 1
      this.lineStart = this.position
      if ((stripsTabs ? line.replace(/^\t+/, '') : line) === end)
        this.waitingDocuments.shift()
    }
  }
}

/**
 * Tells what each line of a Bash file is to a debugger: the start of a command, a line with none, or a part of something that began above.
 *
 * Why it exists: Bash's `DEBUG` trap names one line per command. A stop declared on a comment, a `fi`, the second line of a long command or a here-document would never be reached, and Bash numbers the commands of a `$( … )` of several lines wrongly.
 * Called by {@link BashSourceLines} for each file with a breakpoint.
 *
 * @param text - The file's text.
 * @returns One entry per line, or `undefined` when something was still open at the file's end: then this reading is not to be trusted, and only the run can tell.
 * @example scanBashLines('echo "a\nb"')
 * // => [{ kind: 'command', lastLine: 2 }, { kind: 'inside', part: 'command', firstLine: 1 }]
 */
export function scanBashLines(text: string): BashLine[] | undefined {
  return new BashFileReader(text.replaceAll('\r\n', '\n')).read()
}
