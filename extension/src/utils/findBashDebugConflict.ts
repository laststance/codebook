import { constants as osConstants } from 'node:os'

import { BASH_DEBUG_MIN_OPEN_FILES } from '../constants'
import type { OneBasedLine } from '../domainTypes'

import { cutTextToLength } from './cutTextToLength'
import { type BashWord, readBashCommands } from './readBashCommands'
import type { BashLine } from './scanBashLines'

/** Something a script does that the debugger's own trap would change, or that would end it. */
type BashDebugConflict = { line: OneBasedLine; what: string }

/** A line that can hold one of the commands below; only such a line is worth reading. */
const NOTABLE =
  /\b(?:trap|set|shopt|builtin|enable|ulimit|SHELLOPTS)\b|\$-|\$\{-/
/** Words before a command's own name. */
const LEADERS: ReadonlySet<string> = new Set([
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
  'builtin',
  'command',
])
const ASSIGNMENT = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/
/** The signals whose traps the debugger needs or changes, as Bash takes their names: in any case, with or without SIG, or by number. */
const DEBUGGER_SIGNAL = /^(?:SIG)?(DEBUG|RETURN|CHLD)$/i
/** `$-`, but not the end of `$$-`, the process id before a hyphen. */
const SHELL_FLAGS = /(?<!\$)\$-|\$\{-|\$\{?SHELLOPTS\b/

const TRACE = 'turns on its own command trace (set -x)'
const VERBOSE = 'prints its own lines as it reads them (set -v)'
const FUNCTION_TRACE = 'changes which traps functions inherit (set -T)'
const KEYWORD =
  "takes assignments behind a command as its environment (set -k), also in the debugger's own commands"
/** What an option does to the debugger when it is turned on. */
const REFUSED_OPTIONS: Readonly<Record<string, string>> = {
  x: TRACE,
  xtrace: TRACE,
  v: VERBOSE,
  verbose: VERBOSE,
  T: FUNCTION_TRACE,
  functrace: FUNCTION_TRACE,
  k: KEYWORD,
  keyword: KEYWORD,
  posix: 'changes to POSIX mode',
}

const FLAGS_READ =
  'reads its own option letters ($-), which the debugger adds a letter to'
const DEBUGGER_MODE = "turns on Bash's own debugger mode (extdebug)"
const BUILTINS_OFF = 'turns off commands of Bash itself (enable -n)'
const BUILTIN_REPLACED =
  'defines a function with the name builtin, which the debugger calls its own commands through'
const FEW_FILES = `limits the open files to fewer than ${BASH_DEBUG_MIN_OPEN_FILES} (ulimit -n), too few for the debugger`
const trapOn = (signal: string): string => `sets or removes a trap on ${signal}`

/**
 * Texts that stand in every spelling a script normally uses for one of the refused commands. They are looked for in every row, also in a quoted text or a here-document, so a script {@link readBashCommands} misreads is still refused.
 * Measured on 4,572 scripts: every script the reading refuses is refused by these too, and 7 more, for a help text or for code of another language.
 * `set -k` and `ulimit -n` are left to the reading: there the debugger only prints an error, or the limit has to be read as a number.
 */
const REFUSED_TEXTS: ReadonlyArray<
  [text: RegExp, does: string | ((signal: string) => string)]
> = [
  // Perl's `$-[0]` is another thing, and Bash code never puts a `[` there.
  [/(?<!\$)\$-(?!\[)|\$\{-|SHELLOPTS/, FLAGS_READ],
  [
    /\btrap\b.{0,2000}?(?<![$\w{])(?:SIG)?(DEBUG|RETURN|CHLD)\b/,
    (signal) => trapOn(signal),
  ],
  [/(?<![-\w.$/])set(?:\s+["']?[-+]\w+["']?)*?\s+["']?-[a-zA-Z]*x\w*/, TRACE],
  [/(?<![-\w.$/])set(?:\s+["']?[-+]\w+["']?)*?\s+["']?-[a-zA-Z]*v\w*/, VERBOSE],
  [
    /(?<![-\w.$/])set(?:\s+["']?[-+]\w+["']?)*?\s+["']?[-+][a-zA-Z]*T\w*/,
    FUNCTION_TRACE,
  ],
  [/(?<![-\w.$/])(?:set|shopt)\b.{0,200}-\w*o\s.{0,200}\bxtrace\b/, TRACE],
  [/(?<![-\w.$/])(?:set|shopt)\b.{0,200}-\w*o\s.{0,200}\bverbose\b/, VERBOSE],
  [
    /(?<![-\w.$/])(?:set|shopt)\b.{0,200}[-+]\w*o\s.{0,200}\bfunctrace\b/,
    FUNCTION_TRACE,
  ],
  [
    /(?<![-\w.$/])(?:set|shopt)\b.{0,200}-\w*o\s.{0,200}\bposix\b/,
    'changes to POSIX mode',
  ],
  [/extdebug/, DEBUGGER_MODE],
  [
    /\b(?:declare|typeset|local)\s+-\w*n\w*\s+(?:LINENO|BASH_COMMAND)\b/,
    'makes a name reference of a variable the debugger reads before every command',
  ],
  [/\benable\s+(?:-\w+\s+)*-\w*n/, BUILTINS_OFF],
  [/\bfunction\s+builtin\b|\bbuiltin\s*\(\s*\)/, BUILTIN_REPLACED],
]
/** The end of a trap whose handler began on a row above: the closing quote, then the signals. */
const TRAP_END = /['"]\s[\w\s"'-]{0,80}\b(?:SIG)?(DEBUG|RETURN|CHLD)\b/
const SHOWN_TEXT_MAX_CHARS = 60

/** The debugger's signal a word names, in capitals without SIG; `undefined` for any other word. */
function debuggerSignalOf(word: string): string | undefined {
  if (Number(word) === osConstants.signals.SIGCHLD) return 'CHLD'
  return DEBUGGER_SIGNAL.exec(word)?.[1]?.toUpperCase()
}

/** What a `trap` command does to the debugger's trap. With one argument, or after `-p`, every argument is a signal; else the first is the handler. */
function trapConflict(args: readonly string[]): string | undefined {
  const own = args[0] === '--' ? args.slice(1) : args
  const isPrint = own[0]?.startsWith('-p') ?? false
  const signals = own.length > 1 && !isPrint ? own.slice(1) : own
  const signal = signals.map(debuggerSignalOf).find((name) => name)
  return signal && (isPrint ? `prints a trap on ${signal}` : trapOn(signal))
}

/** What a `set` command does to it; its options end at `--` or at the first word that is none. */
function setConflict(args: readonly string[]): string | undefined {
  for (const [index, arg] of args.entries()) {
    const flags = /^([-+])([a-zA-Z]+)$/.exec(arg)
    if (!flags) return undefined
    const [, sign, letters = ''] = flags
    const names = letters.endsWith('o') ? [args[index + 1] ?? ''] : []
    const what = [...letters, ...names]
      // Turned off, only the inheritance of traps matters to the debugger.
      .filter((name) => sign === '-' || name === 'T' || name === 'functrace')
      .map((name) => REFUSED_OPTIONS[name])
      .find((conflict) => conflict !== undefined)
    if (what) return what
    // The next word was this option's name.
    if (names.length > 0) return setConflict(args.slice(index + 2))
  }
  return undefined
}

function shoptConflict(args: readonly string[]): string | undefined {
  if (args.includes('extdebug')) return DEBUGGER_MODE
  const isSetOption = args.some((arg) => /^-\w*o/.test(arg))
  return isSetOption
    ? args.map((name) => REFUSED_OPTIONS[name]).find(Boolean)
    : undefined
}

/** What `ulimit -n 128`, `-Sn 128` or `-c 0 -n 128` does to it. A limit that a variable names is not known. */
function ulimitConflict(args: readonly string[]): string | undefined {
  const limits = args.flatMap((arg, index) => {
    const option = /^-[A-Za-z]*n(\d*)$/.exec(arg)
    return option ? [option[1] || (args[index + 1] ?? '')] : []
  })
  const isTooLow = limits.some(
    (limit) => /^\d+$/.test(limit) && Number(limit) < BASH_DEBUG_MIN_OPEN_FILES,
  )
  return isTooLow ? FEW_FILES : undefined
}

/** Checks one simple command. */
function commandConflict(words: readonly BashWord[]): string | undefined {
  if (words.some(({ expanded }) => SHELL_FLAGS.test(expanded)))
    return FLAGS_READ
  const start = words.findIndex(
    ({ text }) => !LEADERS.has(text) && !ASSIGNMENT.test(text),
  )
  if (start === -1) return undefined
  const [name = '', ...args] = words.slice(start).map(({ text }) => text)
  if (name === 'trap') return trapConflict(args)
  if (name === 'set') return setConflict(args)
  if (name === 'shopt') return shoptConflict(args)
  if (name === 'ulimit') return ulimitConflict(args)
  if (name === 'enable' && args.some((arg) => arg.startsWith('-n')))
    return BUILTINS_OFF
  return undefined
}

/** Checks one command of the file with everything inside it. */
function conflictOf(command: string): string | undefined {
  if (/(?:^|[\s;&|{])(?:function\s+builtin\b|builtin\s*\(\s*\))/.test(command))
    return BUILTIN_REPLACED
  for (const { words } of readBashCommands(command).commands) {
    const what = commandConflict(words)
    if (what) return what
  }
  return undefined
}

/** The first row of the command a line belongs to; the commands of a `$( … )` of several lines are read row by row, so each is its own. */
function firstLineAround(
  scanned: BashLine | undefined,
  line: OneBasedLine,
): number {
  return scanned?.kind === 'inside' && scanned.part !== 'substitution'
    ? scanned.firstLine
    : line
}

/** The last row of the command that begins on a line. */
function lastLineFrom(
  scanned: BashLine | undefined,
  line: OneBasedLine,
): number {
  return scanned?.kind === 'command' ? scanned.lastLine : line
}

/** What a row holds, whether or not Codebook can say that it is a command. */
function refusedTextOf(row: string, isTrapAbove: boolean): string | undefined {
  for (const [text, does] of REFUSED_TEXTS) {
    const found = text.exec(row)
    if (found) return mayDo(found, does)
  }
  const end = isTrapAbove ? TRAP_END.exec(row) : undefined
  return end ? mayDo(end, trapOn) : undefined
}

function mayDo(
  [found, signal = '']: RegExpExecArray,
  does: string | ((signal: string) => string),
): string {
  const shown = cutTextToLength(found.trim(), SHOWN_TEXT_MAX_CHARS)
  return `holds the text ${JSON.stringify(shown)}, and Codebook cannot rule out that it ${typeof does === 'string' ? does : does(signal)}`
}

/**
 * Finds the first command of a Bash file that cannot run under Codebook's debugger with an unchanged result.
 *
 * Why it exists: the debugger is a `DEBUG` trap that functions inherit. Measured on Bash 3.2 and 5.3, a script with a `DEBUG`, `RETURN` or `CHLD` trap of its own, with `set -x` or `set -v`, or that prints `$-`, gives another output under it.
 * Two checks look for them, and either one refuses: the commands as {@link readBashCommands} reads them, which knows every spelling and names what happens, and plain texts ({@link REFUSED_TEXTS}), which no misread quote or bracket can hide. A harmless text that is refused is named in the refusal.
 * Called by {@link planBashScriptExecution} for the script and for every cited file, before the learner is asked.
 *
 * @param text - The file's text.
 * @param lines - Its lines as {@link scanBashLines} reads them; `undefined` checks each line by itself.
 * @returns The line and what it does, or `undefined`.
 * @example findBashDebugConflict("trap 'echo x' 'DEBUG'", scanned) // => { line: 1, what: 'sets or removes a trap on DEBUG' }
 */
export function findBashDebugConflict(
  text: string,
  lines: readonly BashLine[] | undefined,
): BashDebugConflict | undefined {
  const rows = text.split(/\r?\n/)
  // A command of a thousand rows is read once, not again for each of them.
  const checked = new Set<number>()
  let isTrapAbove = false
  for (const [index, row] of rows.entries()) {
    const scanned = lines?.[index]
    const isComment = scanned
      ? scanned.kind === 'none' && scanned.reason === 'comment'
      : /^\s*#/.test(row)
    if (isComment) continue
    const first = firstLineAround(scanned, index + 1)
    if (NOTABLE.test(row) && !checked.has(first)) {
      checked.add(first)
      const last = lastLineFrom(lines?.[first - 1], first)
      const what = conflictOf(rows.slice(first - 1, last).join('\n'))
      if (what) return { line: index + 1, what }
    }
    const what = refusedTextOf(row, isTrapAbove)
    if (what) return { line: index + 1, what }
    isTrapAbove ||= /\btrap\b/.test(row)
  }
  return undefined
}
