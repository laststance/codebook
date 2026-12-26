#!/usr/bin/env node
/**
 * PreToolUse hook that refuses bare `node --test` shell invocations missing a positive `--test-timeout`.
 *
 * Supports both Antigravity (`PreToolUse` on `run_command`, JSON `{ decision: "deny", reason }` on stdout)
 * and Claude Code (`PreToolUse` on `Bash`, reason on stderr with exit code 2).
 */
import { realpathSync } from 'node:fs'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const REFUSAL_REASON =
  'Refused bare `node --test` without a positive `--test-timeout` (for example `--test-timeout=60000`). Add `--test-timeout=<ms>` or run `pnpm --dir extension test` / `test-shard.mjs` so a hung test fails fast instead of stalling.'
const OVERFLOW_REFUSAL_REASON =
  'Refused hook payload exceeding 2 MiB limit: cannot verify `--test-timeout` guard safely.'
const UNREADABLE_REFUSAL_REASON =
  'Refused hook payload that is empty, unreadable or no JSON object: cannot verify `--test-timeout` guard safely.'
const MAX_STDIN_BYTES = 2 * 1024 * 1024
const MAX_RECURSION_DEPTH = 32

const SHELL_CONTROL_WORDS = new Set([
  'if',
  'then',
  'elif',
  'else',
  'fi',
  'do',
  'done',
  'while',
  'until',
  'for',
  'in',
  'case',
  'esac',
  '!',
  '{',
  '}',
])
/** The words that open a compound command, each with the word that closes it. */
const GROUP_CLOSERS = new Map([
  ['{', '}'],
  ['if', 'fi'],
  ['while', 'done'],
  ['until', 'done'],
  ['for', 'done'],
  ['case', 'esac'],
])
const SHELL_EXECUTABLES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])
const SHELL_VALUE_FLAGS = new Set(['--rcfile', '--init-file', '--emulate'])
/** `-o`, `+o` and `-O`, alone or in a cluster such as `-euo`, take the next word as their value. */
const SHELL_OPTION_NAME_FLAG = /^[-+][A-Za-z]*[oO][A-Za-z]*$/
const SHELL_COMMAND_FLAG = /^-[A-Za-z]*c[A-Za-z]*$/
/** `-n` reads the commands and runs none of them. */
const SHELL_CHECK_FLAG = /^-[A-Za-z]*n[A-Za-z]*$/
const SHELL_STDIN_FLAG = /^-[A-Za-z]*s[A-Za-z]*$/
const STDIN_PATHS = new Set(['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0'])
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/
const ENV_VALUE_FLAGS = new Set(['-u', '--unset', '-C', '--chdir'])
const PNPM_VALUE_FLAGS = new Set(['--dir', '-C', '--filter', '-F'])
const C8_VALUE_FLAGS = new Set([
  '-r',
  '--reporter',
  '-o',
  '--reports-dir',
  '--temp-directory',
  '-x',
  '--exclude',
  '-n',
  '--include',
  '--src',
  '--cwd',
  '--config',
  '--watermarks',
  '--lines',
  '--functions',
  '--branches',
  '--statements',
])
const NODE_VALUE_FLAGS = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '--env-file',
  '--env-file-if-exists',
  '-C',
  '--conditions',
  '--test-reporter',
  '--test-reporter-destination',
  '--test-name-pattern',
  '--test-skip-pattern',
  '--test-shard',
  '--test-concurrency',
  '--test-global-setup',
  '--test-rerun-failures',
  '--test-isolation',
  '--experimental-test-isolation',
  '--test-coverage-branches',
  '--test-coverage-functions',
  '--test-coverage-lines',
  '--test-coverage-include',
  '--test-coverage-exclude',
  '--disable-warning',
  '--inspect-port',
  '--heapsnapshot-signal',
  '--cpu-prof-dir',
  '--cpu-prof-name',
  '--heap-prof-dir',
  '--heap-prof-name',
  '--diagnostic-dir',
  '--redirect-warnings',
  '--title',
  '--max-http-header-size',
  '--v8-pool-size',
  '--openssl-config',
  '--icu-data-dir',
  '--input-type',
  '--watch-path',
])
const NODE_EVAL_FLAGS = new Set(['-e', '--eval', '-p', '--print'])
/** Node reads the timeout as a base-10 number of milliseconds: `0x10` is 0 and `60e3` is 60. */
const POSITIVE_DECIMAL = /^\d*[1-9]\d*$/

/** A run of characters that never ends a word and starts nothing. */
const PLAIN_TEXT = /[^\s\\'"`$#<>&|;()]+/y
const PLAIN_QUOTED_TEXT = /[^"\\`$]+/y
const LINE_CONTINUATION = /\\\r?\n/y
const BLANK = /[^\S\n]+/y
/** Longest first: `<<<` is no heredoc, and the `&` of `2>&1` or `&>log` separates no commands. */
const REDIRECTION = /&>>?\|?|<<<|<<-?|<[&>]?|>&|>>?\|?/y
const SEPARATOR = /&&|\|\||\|&?|[;&]/y
/** A heredoc delimiter with any quote in it, as in `<<'EOF'`: the shell then leaves the body as it is. */
const QUOTED_DELIMITER = /[^\S\n]*[^\s;&|<>()'"\\]*['"\\]/y
/** The descriptor written right before a redirection: `2` in `2>err.log`, `{log}` in `{log}>out.log`. */
const REDIRECTED_DESCRIPTOR = /^(\d+|\{\w+\})$/

/**
 * @typedef {object} Pipeline Commands joined by `|`, in a list or inside a compound command.
 * @property {Pipeline | undefined} parent - The pipeline the enclosing compound command stands in.
 * @property {number} parentStage - The compound command's stage in `parent`.
 * @property {string} closer - The word or `)` that ends the enclosing compound command; empty at the top.
 * @property {number} stage - The stage being read: 0 before the first `|`.
 * @property {boolean} isPiping - Whether a `|` still waits for its command, which may follow on the next line.
 */

/**
 * @typedef {object} ShellCommand One simple command.
 * @property {string[]} words - Its words without quotes and without redirections.
 * @property {{ body: string }[]} inputs - The here-strings and heredoc bodies redirected into it.
 * @property {Pipeline} pipeline - The pipeline it stands in.
 * @property {number} stage - Its stage there.
 */

/**
 * @typedef {object} ShellFindings What {@link parseShellCommand} collects, shared by every nested reader.
 * @property {ShellCommand[]} commands - Every simple command, those of substitutions included.
 * @property {string[]} scripts - The texts between backticks, to be read as commands of their own.
 * @property {boolean} isTooDeep - Whether substitutions nest deeper than {@link MAX_RECURSION_DEPTH}.
 */

/** Matches a sticky pattern at `index`. @returns The matched text, or an empty text. @example matchAt(SEPARATOR, 'a && b', 2) // => '&&' */
function matchAt(pattern, text, index) {
  pattern.lastIndex = index
  return pattern.exec(text)?.[0] ?? ''
}

/** Starts a reader of shell text at `index`; `isNested` for the commands of a substitution, which end at its `)`. */
function createShellReader(text, index, depth, found, isNested) {
  return {
    text,
    index,
    depth,
    found,
    isNested,
    isClosed: false,
    /** The word being read; `undefined` between words, so an empty quoted word still counts. */
    word: undefined,
    /** The redirection operator whose operand is being read. */
    redirection: '',
    /** Whether that operand is a quoted heredoc delimiter. */
    isDelimiterQuoted: false,
    words: [],
    inputs: [],
    /** Heredocs of the current line, whose bodies start after its line break. */
    heredocs: [],
    pipeline: createPipeline(undefined, 0, ''),
  }
}

/** Creates a {@link Pipeline} for {@link createShellReader}, {@link openGroup} and {@link startPipeline}. */
function createPipeline(parent, parentStage, closer) {
  return { parent, parentStage, closer, stage: 0, isPiping: false }
}

/** Enters a compound command (`(`, `{`, `if`, `while`, `for`, `case`) that ends at `closer`. */
function openGroup(reader, closer) {
  const { pipeline } = reader
  reader.pipeline = createPipeline(pipeline, pipeline.stage, closer)
}

/** Leaves the compound command that `group` is the pipeline of: what follows (`| bash`, `<<EOF`) belongs to the whole of it. */
function closeGroup(reader, group) {
  reader.pipeline = group.parent
  reader.pipeline.isPiping = false
}

/** Starts the next pipeline of the same list, after `;`, `&`, `&&`, `||` or a line break. */
function startPipeline(reader) {
  const { parent, parentStage, closer } = reader.pipeline
  reader.pipeline = createPipeline(parent, parentStage, closer)
}

/** Adds text to the word being read, starting one when none is. */
function addToWord(reader, text) {
  reader.word = (reader.word ?? '') + text
}

/** Ends the word being read: it is the operand of a pending redirection, or a word of the command. Called at every blank, redirection and command end. */
function endWord(reader) {
  const { word, redirection } = reader
  if (word === undefined) return
  reader.word = undefined
  reader.redirection = ''
  if (redirection === '') addCommandWord(reader, word)
  else if (redirection === '<<<') reader.inputs.push({ body: word })
  else if (redirection.startsWith('<<')) {
    const heredoc = {
      delimiter: word,
      stripTabs: redirection === '<<-',
      isQuoted: reader.isDelimiterQuoted,
      body: '',
    }
    reader.inputs.push(heredoc)
    reader.heredocs.push(heredoc)
  }
}

/** Adds a word to the command being read, and enters or leaves a compound command at its keyword. */
function addCommandWord(reader, word) {
  // Only a word in command position is a keyword: `echo done` closes no loop.
  if (reader.words.every((earlier) => SHELL_CONTROL_WORDS.has(earlier))) {
    if (GROUP_CLOSERS.has(word)) openGroup(reader, GROUP_CLOSERS.get(word))
    // The top list has no closer, and `''` is a word that closes nothing.
    else if (word !== '' && reader.pipeline.closer === word)
      closeGroup(reader, reader.pipeline)
  }
  reader.words.push(word)
}

/** Ends the command being read, when it holds anything. Called at every separator, parenthesis and line break and at the end of the text. */
function endCommand(reader) {
  endWord(reader)
  reader.redirection = ''
  const { words, inputs, pipeline } = reader
  if (words.length === 0 && inputs.length === 0) return
  reader.found.commands.push({
    words,
    inputs,
    pipeline,
    stage: pipeline.stage,
  })
  reader.words = []
  reader.inputs = []
  pipeline.isPiping = false
}

/** Reads a run of ordinary characters. */
function readPlainText(reader) {
  const text = matchAt(PLAIN_TEXT, reader.text, reader.index)
  if (!text) return false
  addToWord(reader, text)
  reader.index += text.length
  return true
}

/** Ends the word at blanks. */
function readBlank(reader) {
  const blank = matchAt(BLANK, reader.text, reader.index)
  if (!blank) return false
  endWord(reader)
  reader.index += blank.length
  return true
}

/** Reads a backslash with the character it quotes; before a line break it joins the two lines. */
function readEscape(reader) {
  if (reader.text[reader.index] !== '\\') return false
  const joined = matchAt(LINE_CONTINUATION, reader.text, reader.index)
  if (!joined) addToWord(reader, reader.text[reader.index + 1] ?? '')
  reader.index += joined.length || 2
  return true
}

/** Reads a single-quoted text, in which nothing is special. */
function readSingleQuoted(reader) {
  const { text, index } = reader
  if (text[index] !== "'") return false
  const closing = text.indexOf("'", index + 1)
  const end = closing === -1 ? text.length : closing
  addToWord(reader, text.slice(index + 1, end))
  reader.index = end + 1
  return true
}

/** Finds the quote that closes a text in which a backslash quotes the next character. @returns Its index, or the end of the text. */
function findClosingQuote(text, start, quote) {
  let end = start
  while (end < text.length && text[end] !== quote)
    end += text[end] === '\\' ? 2 : 1
  return Math.min(end, text.length)
}

/** The escapes of `$'...'` that separate words or commands. */
const ANSI_SEPARATORS = new Map([
  ['n', '\n'],
  ['t', '\t'],
])

/** Reads `$'...'`, in which `\'` is a quote of the text, `\n` a line break and `\t` a tab; numeric escapes stay undecoded. */
function readAnsiQuoted(reader) {
  const { text, index } = reader
  if (!text.startsWith("$'", index)) return false
  const end = findClosingQuote(text, index + 2, "'")
  addToWord(
    reader,
    text
      .slice(index + 2, end)
      .replace(/\\([\s\S])/g, (_, ch) => ANSI_SEPARATORS.get(ch) ?? ch),
  )
  reader.index = end + 1
  return true
}

/** Reads a double-quoted text, whose command substitutions still run. */
function readDoubleQuoted(reader) {
  const { text } = reader
  if (text[reader.index] !== '"') return false
  addToWord(reader, '')
  reader.index++
  while (reader.index < text.length && text[reader.index] !== '"')
    readExpandedText(reader)
  reader.index++
  return true
}

/** Reads the next piece of a text in which only backslashes and substitutions are special: a double-quoted one or the body of an unquoted heredoc. */
function readExpandedText(reader) {
  const isRead =
    readEscape(reader) ||
    readBackticks(reader) ||
    readArithmetic(reader, '$((') ||
    readCommandSubstitution(reader, '$(', true)
  if (isRead) return
  const plain =
    matchAt(PLAIN_QUOTED_TEXT, reader.text, reader.index) ||
    reader.text[reader.index]
  addToWord(reader, plain)
  reader.index += plain.length
}

/** Reads a backtick command substitution, whose text is inspected as commands of its own. */
function readBackticks(reader) {
  const { text, index } = reader
  if (text[index] !== '`') return false
  const end = findClosingQuote(text, index + 1, '`')
  if (end === text.length) return false
  reader.found.scripts.push(
    text.slice(index + 1, end).replace(/\\([`\\$])/g, '$1'),
  )
  addToWord(reader, text.slice(index, end + 1))
  reader.index = end + 1
  return true
}

/** Forgets what a nested reader found, for text that turned out to be something else. */
function forgetFindings(found, commandCount, scriptCount) {
  found.commands.length = commandCount
  found.scripts.length = scriptCount
}

/**
 * Reads the commands of `$(...)`, `<(...)` or `>(...)` with a reader of their own, so quotes, comments and heredoc bodies inside never end it early.
 * @param reader - The reader that met `opening`.
 * @param opening - The text that starts the substitution.
 * @param isQuoted - Whether it stands in double quotes, where a substitution without its `)` stays plain text.
 * @returns Whether the reader moved.
 */
function readCommandSubstitution(reader, opening, isQuoted = false) {
  const { text, index, found } = reader
  if (!text.startsWith(opening, index)) return false
  const commandCount = found.commands.length
  const scriptCount = found.scripts.length
  const inner = createShellReader(
    text,
    index + opening.length,
    reader.depth + 1,
    found,
    true,
  )
  readCommands(inner)
  // No `)` up to the end of the text: every substitution around it is unclosed too, so only the outermost quoted one reads on, and no text is read twice per level.
  if (!inner.isClosed && isQuoted && !reader.isNested && !found.isTooDeep) {
    forgetFindings(found, commandCount, scriptCount)
    return false
  }
  addToWord(reader, text.slice(index, inner.index))
  reader.index = inner.index
  return true
}

/**
 * Reads `$((...))` or `((...))` as one word, so a shift (`1 << 4`) in it is no heredoc and a comparison no redirection; substitutions inside still run.
 * @param reader - The reader that met `opening`.
 * @param opening - `$((` or `((`.
 * @returns `false` when the parentheses are nested subshells (`((a); b)`), which are read as commands then.
 */
function readArithmetic(reader, opening) {
  const { text, index, found } = reader
  if (!text.startsWith(opening, index)) return false
  const commandCount = found.commands.length
  const scriptCount = found.scripts.length
  const expression = createShellReader(
    text,
    index + opening.length,
    reader.depth,
    found,
    true,
  )
  if (!readArithmeticExpression(expression)) {
    forgetFindings(found, commandCount, scriptCount)
    return false
  }
  addToWord(reader, text.slice(index, expression.index))
  reader.index = expression.index
  return true
}

/** Moves behind the `))` of an arithmetic expression. @returns `false` at a single `)` or at the end of the text, where it was none. */
function readArithmeticExpression(expression) {
  const { text } = expression
  let openParentheses = 0
  while (expression.index < text.length) {
    const ch = text[expression.index]
    if (ch === ')' && openParentheses === 0) {
      expression.index += 2
      return text[expression.index - 1] === ')'
    }
    if (ch === '(') openParentheses++
    if (ch === ')') openParentheses--
    if (!readArithmeticPart(expression)) expression.index++
  }
  return false
}

/** Reads a quoted text or a substitution inside an arithmetic expression; the parentheses of a nested `$((` are counted by the caller. */
function readArithmeticPart(expression) {
  if (expression.text.startsWith('$((', expression.index)) return false
  return (
    readEscape(expression) ||
    readSingleQuoted(expression) ||
    readDoubleQuoted(expression) ||
    readBackticks(expression) ||
    readCommandSubstitution(expression, '$(')
  )
}

/** Reads a standalone `((...))`, which only the start of a word can be. */
function readArithmeticCommand(reader) {
  return reader.word === undefined && readArithmetic(reader, '((')
}

/** Skips a comment, which starts only where a word would, up to its line break. */
function readComment(reader) {
  if (reader.text[reader.index] !== '#' || reader.word !== undefined)
    return false
  const lineEnd = reader.text.indexOf('\n', reader.index)
  reader.index = lineEnd === -1 ? reader.text.length : lineEnd
  return true
}

/** Reads a redirection operator; {@link endWord} then takes the next word as its operand and not as an argument. */
function readRedirection(reader) {
  const operator = matchAt(REDIRECTION, reader.text, reader.index)
  if (!operator) return false
  // `2>err.log` redirects descriptor 2, while `a>out.log` passes `a`, and `&>` takes no descriptor.
  if (!operator.startsWith('&') && REDIRECTED_DESCRIPTOR.test(reader.word))
    reader.word = undefined
  else endWord(reader)
  reader.redirection = operator
  reader.index += operator.length
  reader.isDelimiterQuoted =
    matchAt(QUOTED_DELIMITER, reader.text, reader.index) !== ''
  return true
}

/** Ends the command at a line break, reads the heredoc bodies that start there, and starts the next pipeline unless the line ended with `|`. */
function readLineBreak(reader) {
  if (reader.text[reader.index] !== '\n') return false
  endCommand(reader)
  reader.index++
  for (const heredoc of reader.heredocs.splice(0))
    readHeredocBody(reader, heredoc)
  if (!reader.pipeline.isPiping) startPipeline(reader)
  return true
}

/** Reads one heredoc body up to its delimiter line, or up to the end of the text; the substitutions of an unquoted heredoc run whatever command reads it. */
function readHeredocBody(reader, heredoc) {
  const { text } = reader
  const lines = []
  while (reader.index < text.length) {
    const lineBreak = text.indexOf('\n', reader.index)
    const end = lineBreak === -1 ? text.length : lineBreak
    const raw = text.slice(reader.index, end).replace(/\r$/, '')
    const line = heredoc.stripTabs ? raw.replace(/^\t+/, '') : raw
    reader.index = Math.min(end + 1, text.length)
    if (line === heredoc.delimiter) break
    lines.push(line)
  }
  heredoc.body = lines.join('\n')
  if (heredoc.isQuoted) return
  const body = createShellReader(
    heredoc.body,
    0,
    reader.depth,
    reader.found,
    false,
  )
  while (body.index < body.text.length) readExpandedText(body)
}

/** Reads a parenthesis: a subshell, a function's `()`, the end of a `case` pattern, or the end of the substitution being read. */
function readParenthesis(reader) {
  const ch = reader.text[reader.index]
  if (ch !== '(' && ch !== ')') return false
  endCommand(reader)
  reader.index++
  if (ch === '(') openGroup(reader, ')')
  else closeParenthesis(reader)
  return true
}

/** Leaves the innermost open `(` at its `)`. */
function closeParenthesis(reader) {
  let group = reader.pipeline
  while (group && group.closer !== ')' && group.closer !== 'esac')
    group = group.parent
  // The `)` after a `case` pattern closes nothing.
  if (group?.closer === 'esac') startPipeline(reader)
  else if (group) closeGroup(reader, group)
  else reader.isClosed = reader.isNested
}

/** Ends the command at `|`, `|&`, `;`, `&`, `&&` or `||`. */
function readSeparator(reader) {
  const separator = matchAt(SEPARATOR, reader.text, reader.index)
  if (!separator) return false
  endCommand(reader)
  reader.index += separator.length
  if (separator === '|' || separator === '|&') {
    reader.pipeline.stage++
    reader.pipeline.isPiping = true
  } else startPipeline(reader)
  return true
}

/** What unquoted shell text can hold, each tried in turn by {@link readCommands}. */
const SHELL_TEXT_READERS = [
  readPlainText,
  readBlank,
  readLineBreak,
  readEscape,
  readSingleQuoted,
  readAnsiQuoted,
  readDoubleQuoted,
  readBackticks,
  readComment,
  (reader) => readArithmetic(reader, '$(('),
  readArithmeticCommand,
  (reader) => readCommandSubstitution(reader, '$('),
  (reader) => readCommandSubstitution(reader, '<('),
  (reader) => readCommandSubstitution(reader, '>('),
  readRedirection,
  readParenthesis,
  readSeparator,
]

/** Reads commands up to the end of the text, or up to the `)` of the substitution a nested reader stands in. */
function readCommands(reader) {
  if (reader.depth > MAX_RECURSION_DEPTH) {
    reader.found.isTooDeep = true
    reader.index = reader.text.length
  }
  while (!reader.isClosed && reader.index < reader.text.length) {
    if (SHELL_TEXT_READERS.some((read) => read(reader))) continue
    addToWord(reader, reader.text[reader.index])
    reader.index++
  }
  endCommand(reader)
}

/**
 * Splits a shell command line into its simple commands, for {@link inspectCommandLine}.
 * @param command - Raw shell command string.
 * @param depth - How deep the string is nested in other commands.
 * @returns The {@link ShellFindings}.
 * @example parseShellCommand('a 2>&1 | b', 0).commands.map(({ words }) => words) // => [['a'], ['b']]
 */
function parseShellCommand(command, depth) {
  const found = { commands: [], scripts: [], isTooDeep: false }
  readCommands(createShellReader(command, 0, depth, found, false))
  return found
}

/** The stage of `pipeline` that a command stands in, itself or inside a compound command. @returns `undefined` outside that pipeline. */
function stageWithin(command, pipeline) {
  let { pipeline: current, stage } = command
  while (current && current !== pipeline) {
    stage = current.parentStage
    current = current.parent
  }
  return current && stage
}

/**
 * Says whether what is redirected into `source` reaches the standard input of `shell`: they are one command, `shell` stands in the compound command the redirection follows, or a later stage of a shared pipeline holds it.
 * @param source - The command with the here-string or heredoc.
 * @param shell - A command that runs a shell on its standard input.
 * @returns `true` for `cat <<EOF | bash`; `false` for `cat <<EOF; bash`.
 */
function reachesShell(source, shell) {
  let { pipeline, stage } = source
  while (pipeline) {
    const shellStage = stageWithin(shell, pipeline)
    if (shellStage !== undefined)
      return (
        stage < shellStage ||
        (stage === shellStage && pipeline === source.pipeline)
      )
    stage = pipeline.parentStage
    pipeline = pipeline.parent
  }
  return false
}

/** Collects the here-strings and heredoc bodies that a shell runs as its commands. */
function scriptsFedToShells(commands) {
  const shells = commands.filter(({ words }) => runsStandardInput(words))
  if (shells.length === 0) return []
  return commands
    .filter(
      (source) =>
        source.inputs.length > 0 &&
        shells.some((shell) => reachesShell(source, shell)),
    )
    .flatMap(({ inputs }) => inputs.map(({ body }) => body))
}

/** Says whether a command is a shell that reads its commands from standard input: `bash`, `sh -s`, not `bash run.sh` or `bash -c true`. */
function runsStandardInput(words) {
  const { program, args } = findProgram(words)
  return SHELL_EXECUTABLES.has(program) && readShellArguments(args).readsInput
}

/** Tokenizes an `env -S` split-string payload using simple shell whitespace and quote rules. */
function splitEnvSplitString(text) {
  const out = []
  let current = ''
  let hasToken = false
  let quote = ''
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (escaped) {
      current += ch
      hasToken = true
      escaped = false
      continue
    }
    if (quote === "'") {
      if (ch === "'") quote = ''
      else current += ch
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (quote === '"') {
      if (ch === '"') quote = ''
      else current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken || current.length > 0) {
        out.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (hasToken || current.length > 0) out.push(current)
  return out
}

/** Moves past the options of a wrapper command and past the `--` that ends them. @param valueFlags - The options that take the next word. */
function skipOptions(words, start, valueFlags) {
  let index = start
  while (words[index]?.startsWith('-')) {
    if (words[index] === '--') return index + 1
    index += valueFlags.has(words[index]) ? 2 : 1
  }
  return index
}

/** The text that `env` splits into words, given after `-S` or `--split-string`. @returns `undefined` when the option at `index` is another one. */
function readEnvSplitString(words, index) {
  const option = words[index]
  if (option === '-S' || option === '--split-string')
    return { text: words[index + 1] ?? '', next: index + 2 }
  const joined = /^(?:--split-string=|-S)([\s\S]*)$/.exec(option)
  return joined ? { text: joined[1], next: index + 1 } : undefined
}

/** Moves past `env` with its options, and splits the text of `env -S` in place, so its words and the trailing arguments are one command. */
function unwrapEnv(words, start) {
  let index = start
  while (words[index]?.startsWith('-') && words[index] !== '--') {
    const split = readEnvSplitString(words, index)
    if (split)
      return {
        words: [...splitEnvSplitString(split.text), ...words.slice(split.next)],
        index: 0,
      }
    index += ENV_VALUE_FLAGS.has(words[index]) ? 2 : 1
  }
  return { words, index: words[index] === '--' ? index + 1 : index }
}

/** Moves past `pnpm [--dir <dir>] exec`. @returns `undefined` for every other pnpm command. */
function unwrapPnpmExec(words, start) {
  const index = skipOptions(words, start, PNPM_VALUE_FLAGS)
  if (words[index] !== 'exec') return undefined
  return { words, index: skipOptions(words, index + 1, PNPM_VALUE_FLAGS) }
}

/** Moves past a wrapper whose options take no value. */
const unwrapLauncher = (words, start) => ({
  words,
  index: skipOptions(words, start, new Set()),
})

/** The commands that run the command after them, each with how to move past it. */
const COMMAND_WRAPPERS = new Map([
  ['command', unwrapLauncher],
  ['time', unwrapLauncher],
  ['exec', unwrapLauncher],
  ['env', unwrapEnv],
  [
    'c8',
    (words, start) => ({
      words,
      index: skipOptions(words, start, C8_VALUE_FLAGS),
    }),
  ],
  ['pnpm', unwrapPnpmExec],
])

/**
 * Finds the program that a command runs, behind shell keywords, assignments and wrappers (`env`, `c8`, `pnpm [--dir ...] exec`, `command`, `time`).
 * @param commandWords - The words of a simple command.
 * @returns The program's name without its folder, empty when the command runs none, and its arguments.
 * @example findProgram(['FOO=1', 'c8', '/usr/bin/node', '--test']) // => { program: 'node', args: ['--test'] }
 */
function findProgram(commandWords) {
  let words = commandWords
  let index = 0
  while (index < words.length) {
    const word = words[index]
    if (SHELL_CONTROL_WORDS.has(word) || ASSIGNMENT.test(word)) {
      index++
      continue
    }
    const unwrapped = COMMAND_WRAPPERS.get(basename(word))?.(words, index + 1)
    if (!unwrapped) break
    words = unwrapped.words
    index = unwrapped.index
  }
  return { program: basename(words[index] ?? ''), args: words.slice(index + 1) }
}

/** Reads a shell's options, and the first word behind them: the script file, or the commands of `-c`. */
function readShellOptions(args) {
  const options = []
  let index = 0
  while (options.at(-1) !== '--' && /^[-+]./.test(args[index] ?? '')) {
    const option = args[index]
    options.push(option)
    const takesValue =
      SHELL_VALUE_FLAGS.has(option) || SHELL_OPTION_NAME_FLAG.test(option)
    index += takesValue ? 2 : 1
  }
  // A lone `-` ends the options too.
  return { options, operand: args[args[index] === '-' ? index + 1 : index] }
}

/**
 * Reads what a started shell runs.
 * @param args - The shell's arguments.
 * @returns `script`: the commands after `-c`; `readsInput`: whether it reads its commands from standard input, as a shell without `-c` and without a script file does. A shell that only checks the syntax (`-n`) runs neither.
 * @example readShellArguments(['-o', 'pipefail', '-c', 'ls']) // => { script: 'ls', readsInput: false }
 */
function readShellArguments(args) {
  const { options, operand } = readShellOptions(args)
  if (options.some((option) => SHELL_CHECK_FLAG.test(option)))
    return { readsInput: false }
  if (options.some((option) => SHELL_COMMAND_FLAG.test(option)))
    return { script: operand, readsInput: false }
  return {
    readsInput:
      operand === undefined ||
      STDIN_PATHS.has(operand) ||
      options.some((option) => SHELL_STDIN_FLAG.test(option)),
  }
}

/** Says whether a Node option without `=` takes the next word as its value. */
function takesNextWord(name) {
  return (
    name === '--test-timeout' ||
    NODE_VALUE_FLAGS.has(name) ||
    NODE_EVAL_FLAGS.has(name)
  )
}

/**
 * Reads one Node option the way Node does, with `_` read as `-` in its name.
 * @param args - Node's arguments.
 * @param index - The option's place.
 * @returns The name, the value after `=` or in the next word, and the place of the next option.
 * @example readNodeOption(['--test_timeout', '0'], 0) // => { name: '--test-timeout', value: '0', next: 2 }
 */
function readNodeOption(args, index) {
  const [, spelling, value] = /^([^=]*)(?:=([\s\S]*))?$/.exec(args[index])
  const name = spelling.startsWith('--')
    ? spelling.replaceAll('_', '-')
    : spelling
  return value === undefined && takesNextWord(name)
    ? { name, value: args[index + 1], next: index + 2 }
    : { name, value, next: index + 1 }
}

/**
 * Checks whether Node's arguments run its test runner without a positive `--test-timeout`.
 * @param args - Node's arguments.
 * @returns `true` for `--test a.test.js`; `false` with a positive timeout, for another script and for `node -e`.
 */
function runsTestsWithoutTimeout(args) {
  let runsTests = false
  let hasTimeout = false
  let index = 0
  // Node reads options up to the script (or `-`, the script on standard input) or `--`, even with `--test`.
  while (/^--?[^-]/.test(args[index] ?? '')) {
    const { name, value, next } = readNodeOption(args, index)
    // Code evaluation (`node -e ...`) runs no tests.
    if (NODE_EVAL_FLAGS.has(name) && !runsTests) return false
    if (name === '--test') runsTests = true
    // The last `--test-timeout` counts, as it does for Node.
    if (name === '--test-timeout') hasTimeout = POSITIVE_DECIMAL.test(value)
    index = next
  }
  return runsTests && !hasTimeout
}

/**
 * Checks whether one simple command runs `node --test` without a positive `--test-timeout`, itself or in the text of a shell's `-c`.
 * @param words - The words of the command.
 * @param depth - Current recursion depth.
 * @returns `true` when the command must be refused.
 */
function commandNeedsTestTimeout(words, depth) {
  const { program, args } = findProgram(words)
  if (SHELL_EXECUTABLES.has(program))
    return inspectCommandLine(readShellArguments(args).script, depth + 1)
      .blocked
  return (
    (program === 'node' || program === 'node.exe') &&
    runsTestsWithoutTimeout(args)
  )
}

/**
 * Inspects a shell command string and decides whether it violates the `--test-timeout` rule.
 * Fails closed when nested shell recursion exceeds {@link MAX_RECURSION_DEPTH}.
 * @param command - Raw command string executed by the agent.
 * @param depth - Internal recursion depth counter.
 * @returns `{ blocked: boolean, reason?: string }`.
 * @example inspectCommandLine('node --test a.test.js') // => { blocked: true, reason: '...' }
 */
export function inspectCommandLine(command, depth = 0) {
  if (typeof command !== 'string' || command.trim().length === 0)
    return { blocked: false }
  const { commands, scripts, isTooDeep } = parseShellCommand(command, depth)
  const isBlocked =
    isTooDeep ||
    commands.some(({ words }) => commandNeedsTestTimeout(words, depth)) ||
    [...scripts, ...scriptsFedToShells(commands)].some(
      (script) => inspectCommandLine(script, depth + 1).blocked,
    )
  return isBlocked
    ? { blocked: true, reason: REFUSAL_REASON }
    : { blocked: false }
}

/**
 * Reads up to {@link MAX_STDIN_BYTES} asynchronously from stdin and settles immediately on overflow without waiting for EOF.
 * @returns The text, and `failure` when it is not the whole payload: `overflow` past the limit, `unreadable` when the stream failed or closed before its end.
 */
function readBoundedStdin() {
  return new Promise((resolve) => {
    const chunks = []
    let total = 0
    let settled = false
    const finish = (failure) => {
      if (settled) return
      settled = true
      process.stdin.pause()
      process.stdin.removeAllListeners()
      resolve({ raw: Buffer.concat(chunks).toString('utf8').trim(), failure })
    }
    process.stdin.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (total < MAX_STDIN_BYTES) {
        const remaining = MAX_STDIN_BYTES - total
        chunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf)
      }
      total += buf.length
      if (total > MAX_STDIN_BYTES) finish('overflow')
    })
    process.stdin.on('end', () => finish())
    process.stdin.on('error', () => finish('unreadable'))
    process.stdin.on('close', () => finish('unreadable'))
  })
}

/** Reads explicit `--host=agy` or `--host=claude` CLI hint if supplied by hook registration. */
function resolveHostFlag() {
  const flag = process.argv.find((arg) => arg.startsWith('--host='))
  if (flag === '--host=agy') return 'agy'
  if (flag === '--host=claude') return 'claude'
  return undefined
}

/** Emits a refusal in the active host's hook protocol and terminates the process. */
function emitRefusal(isAntigravity, reason) {
  if (isAntigravity) {
    process.stdout.write(`${JSON.stringify({ decision: 'deny', reason })}\n`)
    process.exit(0)
  }
  process.stderr.write(`${reason}\n`)
  process.exit(2)
}

/** Parses the hook payload. @returns `undefined` for an empty text, for text that is no JSON, and for JSON that is no object. */
function parseHookPayload(raw) {
  try {
    const payload = JSON.parse(raw)
    const isObject =
      typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    return isObject ? payload : undefined
  } catch {
    return undefined
  }
}

/** Says whose protocol answers the payload: the registration's `--host` decides, else the payload's own shape, or its text when it could not be parsed. */
function isAntigravityHook(hostFlag, raw, payload) {
  if (hostFlag !== undefined) return hostFlag === 'agy'
  if (payload)
    return payload.toolCall !== null && typeof payload.toolCall === 'object'
  return /"toolCall"\s*:\s*\{/.test(raw) && !/"tool_name"\s*:/.test(raw)
}

/** Decides on the payload's command; a payload without one runs nothing, and a command the guard fails on is refused. */
function decideOnPayload(payload, isAntigravity) {
  const command = isAntigravity
    ? payload.toolCall?.args?.CommandLine
    : payload.tool_input?.command
  try {
    return inspectCommandLine(command)
  } catch {
    return { blocked: true, reason: REFUSAL_REASON }
  }
}

/**
 * Runs the hook CLI against stdin JSON from Antigravity or Claude Code; a payload it cannot read is refused, because the command in it stays unchecked.
 */
async function main() {
  const { raw, failure } = await readBoundedStdin()
  const payload = failure ? undefined : parseHookPayload(raw)
  const isAntigravity = isAntigravityHook(resolveHostFlag(), raw, payload)
  if (failure === 'overflow')
    emitRefusal(isAntigravity, OVERFLOW_REFUSAL_REASON)
  if (!payload) emitRefusal(isAntigravity, UNREADABLE_REFUSAL_REASON)
  const verdict = decideOnPayload(payload, isAntigravity)
  if (verdict.blocked) emitRefusal(isAntigravity, verdict.reason)
  if (isAntigravity) process.stdout.write('{"decision":"allow"}\n')
  process.exit(0)
}

function isDirectEntrypoint() {
  if (!process.argv[1]) return false
  try {
    return (
      realpathSync(fileURLToPath(import.meta.url)) ===
      realpathSync(process.argv[1])
    )
  } catch {
    return fileURLToPath(import.meta.url) === process.argv[1]
  }
}

if (isDirectEntrypoint()) {
  void main()
}
