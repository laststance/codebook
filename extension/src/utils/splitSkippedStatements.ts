/** Shell commands that change the folder, the variables or the shell itself of the statements after them, or that run another command as their argument, so a start without them would not be the script's own. */
const SHELL_STATE_COMMANDS: ReadonlySet<string> = new Set([
  '!',
  '.',
  'alias',
  'builtin',
  'cd',
  'command',
  'eval',
  'exec',
  'exit',
  'export',
  'popd',
  'pushd',
  'set',
  'source',
  'time',
  'trap',
  'ulimit',
  'umask',
  'unset',
])

/** A leading `NAME=value` word of a statement. */
const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/

/**
 * One piece of a script as `sh` reads it, tried in this order: blanks, a line break, a redirection (`2>&1` holds no operator), an operator, a grouping or command substitution, a quoted part, an escaped character, plain text. Any other character (an open quote, a substitution inside double quotes, an escaped line break) cannot be read.
 * Every alternative begins with a different character or consumes one at a time, so a long script cannot make it slow.
 */
const SHELL_PIECE =
  /(?<blank>[ \t]+)|(?<lineBreak>[\r\n]+)|(?<redirection>\d*[<>]+&?)|(?<operator>&&|\|\||[;&|])|(?<group>[()`])|'(?<single>[^']*)'|"(?<double>(?:[^"\\`$]|\\[^\r\n]|\$(?!\())*)"|\\(?<escaped>[^\r\n])|(?<plain>[^\s;&|()`'"\\<>]+)|(?<unread>[^])/g

/** One statement of a script and what stands before the operator that ends it. */
type ShellStatement = {
  /** The statement's words with their quotes removed; the target of a redirection is none of them. */
  words: string[]
  /** What of the statement cannot be read, by grammar word. */
  unread?: string
}

/** What {@link splitSkippedStatements} read of a start script. */
type SkippedStatementsReading =
  | {
      accepted: true
      /** The text of the last statement, the one Codebook starts itself; the whole script when nothing is skipped. */
      statement: string
      /** How many statements stand before it. */
      skippedStatements: number
    }
  | { accepted: false; refused: string[] }

/** Reads a script into the statements that end at a `&&` outside quotes and comments; made by {@link splitSkippedStatements} for one script. */
class StatementScan {
  /** The statements that ended, in order. */
  readonly ended: ShellStatement[] = []
  /** Where the text after the last `&&` begins. */
  lastStart = 0
  private open: ShellStatement = { words: [] }
  private word: string | undefined
  /** Whether the next word is the file of a redirection and no word of the command. */
  private isTarget = false

  /**
   * Reads the script up to its end or to a comment, which the shell ignores.
   * @param script - The script's text.
   * @example new StatementScan().read('node a.js && vite') // ended: [{ words: ['node', 'a.js'] }]
   */
  read(script: string): void {
    for (const { 0: text, index, groups = {} } of script.matchAll(
      SHELL_PIECE,
    )) {
      // A # begins a comment only where a word would begin.
      if (this.word === undefined && groups.plain?.startsWith('#')) return
      const literal =
        groups.plain ?? groups.single ?? groups.double ?? groups.escaped
      if (literal !== undefined) this.word = (this.word ?? '') + literal
      else this.separate(text, groups, index + text.length)
    }
  }

  /** Ends the open word at a piece that is no part of one, and the open statement at a `&&`. */
  private separate(
    text: string,
    groups: Record<string, string | undefined>,
    end: number,
  ): void {
    this.endWord()
    if (groups.redirection !== undefined) this.isTarget = true
    else if (text === '&&') this.endStatement(end)
    else if (groups.blank === undefined)
      this.open.unread ??= describeUnread(text, groups)
  }

  private endWord(): void {
    if (this.word === undefined) return
    if (!this.isTarget) this.open.words.push(this.word)
    this.isTarget = false
    this.word = undefined
  }

  private endStatement(end: number): void {
    this.ended.push(this.open)
    this.open = { words: [] }
    this.isTarget = false
    this.lastStart = end
  }
}

/** Names a piece that ends or groups commands in a way Codebook does not read, by its grammar word only. @example describeUnread(';', { operator: ';' }) // => 'the operator ;' */
function describeUnread(
  text: string,
  groups: Record<string, string | undefined>,
): string {
  if (groups.operator !== undefined) return `the operator ${text}`
  if (groups.lineBreak !== undefined) return 'a line break'
  return 'a group, a command substitution or an open quote'
}

/**
 * Describes why a statement before the last `&&` cannot be left out, by grammar words only.
 * Called by {@link splitSkippedStatements} for each of them.
 * @param statement - The statement.
 * @returns The refused element, or `undefined` when the statement can be skipped.
 * @example describeUnskippable({ words: ['cd', 'apps/web'] }) // => 'the shell command cd before &&'
 */
function describeUnskippable({
  words,
  unread,
}: ShellStatement): string | undefined {
  if (unread !== undefined) return `${unread} before &&`
  if (words.length === 0) return 'an empty statement before &&'
  const command = commandWordOf(words)
  // `A=1 &&` alone sets a variable of the shell, which an exported one of that name hands to the server.
  if (command === undefined) return 'an assignment without a command before &&'
  if (command.includes('$')) return 'a command named by a variable before &&'
  return SHELL_STATE_COMMANDS.has(command)
    ? `the shell command ${command} before &&`
    : undefined
}

/** The first word of a statement that is no `NAME=value` assignment. @example commandWordOf(['A=1', 'vp', 'dev']) // => 'vp' */
function commandWordOf(words: readonly string[]): string | undefined {
  return words.find((word) => !ASSIGNMENT_WORD.test(word))
}

/**
 * Splits a start script at its last `&&` when the statement after it starts the server: that statement is what Codebook starts itself, the ones before it are preparation that Codebook skips and counts.
 *
 * Why it exists: Codebook starts the server itself and runs no script, so `node scripts/refresh.mjs && vp dev` can start as `vp dev` when the learner is told that the part before `&&` was skipped. Called by {@link parseViteDevScript} and {@link parseReactScriptsStartScript}.
 * The script is read as `sh` reads it (quotes, escapes, comments, operators with or without blanks around them), never run. A statement that changes what the last one runs in (`cd`, `export`), another operator (`;`, `|`, `||`, `&`), a group or a command substitution before the last `&&` is refused instead of skipped, since the start would then differ from the script's own.
 *
 * @param script - The script's text.
 * @param serverCommands - The command words that start the adapter's server (`vite`, `vp`).
 * @returns
 * - the last statement's text and `skippedStatements`
 * - the whole script and 0 when it has no such `&&` or its last statement starts no such server, so the adapter's own grammar names what it refuses
 * - every refused element otherwise, by grammar word, never by the script's own text
 * @example
 * splitSkippedStatements('node prepare.mjs && vp dev', new Set(['vp'])) // => { accepted: true, statement: ' vp dev', skippedStatements: 1 }
 * splitSkippedStatements('node a.js;cd web && vite', new Set(['vite'])) // => { accepted: false, refused: ['the operator ; before &&'] }
 */
export function splitSkippedStatements(
  script: string,
  serverCommands: ReadonlySet<string>,
): SkippedStatementsReading {
  const scan = new StatementScan()
  scan.read(script)
  const statement = script.slice(scan.lastStart)
  const command = commandWordOf(statement.split(/\s+/).filter(Boolean))
  if (scan.ended.length === 0 || !serverCommands.has(command ?? ''))
    return { accepted: true, statement: script, skippedStatements: 0 }
  const refused = scan.ended
    .map(describeUnskippable)
    .filter((description) => description !== undefined)
  return refused.length > 0
    ? { accepted: false, refused: [...new Set(refused)] }
    : { accepted: true, statement, skippedStatements: scan.ended.length }
}
