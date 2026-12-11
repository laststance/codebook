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
const SHELL_EXECUTABLES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])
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

/**
 * Parses a heredoc operator (`<<DELIM`, `<<-DELIM`, `<<'DELIM'`, `<<"DELIM"`) starting at `index`.
 * @param command - Raw shell command string.
 * @param index - Index of the first `<`.
 * @returns Heredoc delimiter metadata and end index, or `undefined` when not a heredoc.
 */
function parseHeredocOperator(command, index) {
  if (command[index] !== '<' || command[index + 1] !== '<') return undefined
  if (command[index + 2] === '<') return undefined
  let cursor = index + 2
  let stripTabs = false
  if (command[cursor] === '-') {
    stripTabs = true
    cursor++
  }
  while (
    cursor < command.length &&
    (command[cursor] === ' ' || command[cursor] === '\t')
  )
    cursor++
  let delimiter = ''
  let quote = ''
  while (cursor < command.length) {
    const ch = command[cursor]
    if (quote) {
      if (ch === quote) quote = ''
      else delimiter += ch
      cursor++
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      cursor++
      continue
    }
    if (ch === '\\' && cursor + 1 < command.length) {
      delimiter += command[cursor + 1]
      cursor += 2
      continue
    }
    if (/[\s;&|<>()]/.test(ch)) break
    delimiter += ch
    cursor++
  }
  if (!delimiter) return undefined
  return { delimiter, stripTabs, nextIndex: cursor - 1 }
}

/**
 * Reads pending heredoc bodies starting right after a newline and collects bodies fed into a shell executable.
 * @param command - Raw shell command string.
 * @param startIndex - First character index on the line after `\n`.
 * @param queue - Pending heredoc descriptors declared on the preceding line.
 * @param shellBodies - Output list receiving bodies routed into shell executables.
 * @returns Character index of the newline closing the final heredoc (or end of string).
 */
function consumeHeredocBodies(command, startIndex, queue, shellBodies) {
  let cursor = startIndex
  for (const heredoc of queue) {
    const lines = []
    while (cursor <= command.length) {
      const nl = command.indexOf('\n', cursor)
      const end = nl === -1 ? command.length : nl
      let line = command.slice(cursor, end)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      const candidate = heredoc.stripTabs ? line.replace(/^\t+/, '') : line
      cursor = nl === -1 ? command.length + 1 : nl + 1
      if (candidate === heredoc.delimiter) break
      if (heredoc.isShellInput) lines.push(candidate)
    }
    if (heredoc.isShellInput && lines.length > 0)
      shellBodies.push(lines.join('\n'))
  }
  return cursor - 1
}

/** Reports whether a tokenized command segment invokes a shell interpreter (e.g. `bash`, `sh`, `zsh`), including after leading redirections. */
function segmentTargetsShell(tokens) {
  const cleaned = stripRedirections(tokens)
  const { index } = skipCommandWrappers(cleaned)
  if (index >= cleaned.length) return false
  return SHELL_EXECUTABLES.has(basename(cleaned[index]))
}

/**
 * Extracts a balanced `$(...)` command substitution starting at `startIndex` (the `$`),
 * skipping quotes and unquoted `#...\n` comments.
 * @param command - Raw shell command string.
 * @param startIndex - Index of `$` in `$(`.
 * @returns Inner command text and closing `)` index, or `undefined` if unterminated.
 */
function extractDollarSubshell(command, startIndex) {
  if (command[startIndex] !== '$' || command[startIndex + 1] !== '(')
    return undefined
  let depth = 1
  let quote = ''
  let escaped = false
  let atTokenStart = true
  for (let i = startIndex + 2; i < command.length; i++) {
    const ch = command[i]
    if (escaped) {
      escaped = false
      atTokenStart = false
      continue
    }
    if (quote === "'") {
      if (ch === "'") quote = ''
      continue
    }
    if (ch === '\\') {
      escaped = true
      atTokenStart = false
      continue
    }
    if (quote === '"') {
      if (ch === '"') quote = ''
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      atTokenStart = false
      continue
    }
    if (ch === '#' && atTokenStart) {
      while (i < command.length && command[i] !== '\n') i++
      atTokenStart = true
      continue
    }
    if (ch === '(') {
      depth++
      atTokenStart = true
    } else if (ch === ')') {
      depth--
      if (depth === 0) {
        return { inner: command.slice(startIndex + 2, i), endIndex: i }
      }
      atTokenStart = true
    } else {
      atTokenStart = /[\s;|&]/.test(ch)
    }
  }
  return undefined
}

/**
 * Extracts a balanced arithmetic expression `$((...))` or standalone `((...))` starting at `openIndex` (the first `(`),
 * returning `undefined` when the parens instead represent nested subshells (e.g. `((echo a); node --test ...)`).
 * Any nested `$(...)` or backtick command substitutions inside the arithmetic expression are extracted into `nestedScripts`.
 * @param command - Raw shell command string.
 * @param openIndex - Index of the first `(` in `((`.
 * @returns `{ endIndex, nestedScripts }` or `undefined` when not balanced arithmetic.
 */
function extractBalancedArithmetic(command, openIndex) {
  if (command[openIndex] !== '(' || command[openIndex + 1] !== '(')
    return undefined
  let innerParens = 0
  let quote = ''
  let escaped = false
  const nestedScripts = []
  for (let i = openIndex + 2; i < command.length; i++) {
    const ch = command[i]
    if (escaped) {
      escaped = false
      continue
    }
    if (quote === "'") {
      if (ch === "'") quote = ''
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (quote === '"') {
      if (ch === '"') quote = ''
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '$' && command[i + 1] === '(' && command[i + 2] !== '(') {
      const sub = extractDollarSubshell(command, i)
      if (sub) {
        nestedScripts.push(sub.inner)
        i = sub.endIndex
        continue
      }
    }
    if (ch === '`') {
      const endTick = command.indexOf('`', i + 1)
      if (endTick !== -1) {
        nestedScripts.push(command.slice(i + 1, endTick))
        i = endTick
        continue
      }
    }
    if (ch === '(') {
      innerParens++
      continue
    }
    if (ch === ')') {
      if (innerParens > 0) {
        innerParens--
        continue
      }
      // At innerParens === 0, only `))` closes arithmetic; a single `)` means this was nested subshells `((a) && b)`.
      if (command[i + 1] === ')') {
        return { endIndex: i + 1, nestedScripts }
      }
      return undefined
    }
  }
  return undefined
}

/**
 * Splits a shell command line into command segments and nested command/shell-heredoc scripts,
 * handling POSIX line continuations (`\\\n`), empty quoted tokens, `<<<` here-strings, balanced arithmetic `$((...))` / `((...))`,
 * shell-fed heredocs (including leading redirections and pipes), and backtick / double-quoted `$(...)` command substitutions.
 * @param command - Raw shell command string.
 * @returns `{ segments, nestedScripts }`.
 */
function parseShellCommand(command) {
  const segments = []
  const nestedScripts = []
  let lineSegments = []
  let tokens = []
  let current = ''
  let hasToken = false
  let quote = ''
  let escaped = false
  let pendingHeredocs = []

  const flushToken = () => {
    if (hasToken || current.length > 0) {
      tokens.push(current)
      current = ''
      hasToken = false
    }
  }
  const flushSegment = () => {
    flushToken()
    if (tokens.length > 0) {
      segments.push(tokens)
      lineSegments.push(tokens)
      tokens = []
    }
  }

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (escaped) {
      // POSIX line continuation outside single quotes joins lines without emitting a newline token.
      if (ch === '\n') {
        escaped = false
        continue
      }
      if (ch === '\r' && command[i + 1] === '\n') {
        escaped = false
        i++
        continue
      }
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
      if (ch === '"') {
        quote = ''
        continue
      }
      if (ch === '$' && command[i + 1] === '(' && command[i + 2] !== '(') {
        const sub = extractDollarSubshell(command, i)
        if (sub) {
          nestedScripts.push(sub.inner)
          current += command.slice(i, sub.endIndex + 1)
          i = sub.endIndex
          continue
        }
      }
      if (ch === '`') {
        const endTick = command.indexOf('`', i + 1)
        if (endTick !== -1) {
          nestedScripts.push(command.slice(i + 1, endTick))
          current += command.slice(i, endTick + 1)
          i = endTick
          continue
        }
      }
      current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === '`') {
      const endTick = command.indexOf('`', i + 1)
      if (endTick !== -1) {
        nestedScripts.push(command.slice(i + 1, endTick))
        current += command.slice(i, endTick + 1)
        hasToken = true
        i = endTick
        continue
      }
    }
    // Balanced `$((...))` arithmetic expression: extract nested command substitutions and skip internal `<<` shifts.
    if (ch === '$' && command[i + 1] === '(' && command[i + 2] === '(') {
      const arith = extractBalancedArithmetic(command, i + 1)
      if (arith) {
        nestedScripts.push(...arith.nestedScripts)
        current += command.slice(i, arith.endIndex + 1)
        hasToken = true
        i = arith.endIndex
        continue
      }
    }
    // Standalone `((...))` arithmetic command: only consume when balanced with `))`, else treat `(` as nested subshells.
    if (
      ch === '(' &&
      command[i + 1] === '(' &&
      !hasToken &&
      current.length === 0
    ) {
      const arith = extractBalancedArithmetic(command, i)
      if (arith) {
        nestedScripts.push(...arith.nestedScripts)
        current += command.slice(i, arith.endIndex + 1)
        hasToken = true
        i = arith.endIndex
        continue
      }
    }
    // Unquoted `$(...)` command substitution: inspect inner commands without splitting the surrounding word.
    if (ch === '$' && command[i + 1] === '(') {
      const sub = extractDollarSubshell(command, i)
      if (sub) {
        nestedScripts.push(sub.inner)
        current += command.slice(i, sub.endIndex + 1)
        hasToken = true
        i = sub.endIndex
        continue
      }
    }
    // Outside quotes, `#` at token start comments out the rest of the line (keep `\n` for heredoc handling).
    if (ch === '#' && !hasToken && current.length === 0) {
      while (i < command.length && command[i] !== '\n') i++
      if (i < command.length && command[i] === '\n') i--
      flushSegment()
      continue
    }
    // Tokenize `<<<` here-string as one operator so the second/third `<` cannot start a bogus heredoc.
    if (ch === '<' && command[i + 1] === '<' && command[i + 2] === '<') {
      flushToken()
      tokens.push('<<<')
      i += 2
      continue
    }
    if (ch === '<' && command[i + 1] === '<') {
      const parsed = parseHeredocOperator(command, i)
      if (parsed) {
        flushToken()
        pendingHeredocs.push(parsed)
        i = parsed.nextIndex
        continue
      }
    }
    if (ch === '\n') {
      flushSegment()
      if (pendingHeredocs.length > 0) {
        const lineHasShell = lineSegments.some((seg) =>
          segmentTargetsShell(seg),
        )
        const queue = pendingHeredocs.map((heredoc) => ({
          ...heredoc,
          isShellInput: lineHasShell,
        }))
        pendingHeredocs = []
        lineSegments = []
        i = consumeHeredocBodies(command, i + 1, queue, nestedScripts)
      } else {
        lineSegments = []
      }
      continue
    }
    if (ch === ';' || ch === '(' || ch === ')') {
      flushSegment()
      continue
    }
    if (ch === '&' && command[i + 1] === '&') {
      flushSegment()
      i++
      continue
    }
    if (ch === '|' && command[i + 1] === '|') {
      flushSegment()
      i++
      continue
    }
    if (ch === '|' || ch === '&') {
      flushSegment()
      continue
    }
    if (/\s/.test(ch)) {
      flushToken()
      continue
    }
    current += ch
    hasToken = true
  }
  flushSegment()
  return { segments, nestedScripts }
}

/**
 * Strips POSIX shell redirections (`2>err.log`, `> out`, `2>&1`, `&>all.log`, `<<< text`, `< in`)
 * from a tokenized command segment so redirections are not mistaken for positional program arguments.
 * @param tokens - Raw segment tokens.
 * @returns Tokens with redirection operators and their operands removed.
 */
function stripRedirections(tokens) {
  const result = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '<<<' || /^(\d*[<>]{1,2}|&>{1,2}|<>)$/.test(token)) {
      i++
      continue
    }
    if (/^(\d*[<>]+|&>+)/.test(token)) {
      continue
    }
    result.push(token)
  }
  return result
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

/**
 * Advances past leading shell keywords, env assignments, and wrapper commands (`env`, `c8`, `pnpm [--dir ...] exec`, `command`, `time`, `sh/bash/zsh -c`).
 * Expands `env -S` into the active token array so combined split + trailing arguments are evaluated as one invocation.
 * @param rawTokens - Tokenized command segment.
 * @returns `{ tokens, index, nestedCommands }`.
 */
function skipCommandWrappers(rawTokens) {
  let tokens = rawTokens
  let index = 0
  const nestedCommands = []
  while (index < tokens.length) {
    const token = tokens[index]
    if (
      SHELL_CONTROL_WORDS.has(token) ||
      /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)
    ) {
      index++
      continue
    }
    if (token === 'command' || token === 'time' || token === 'exec') {
      index++
      while (index < tokens.length && tokens[index].startsWith('-')) index++
      continue
    }
    if (basename(token) === 'env') {
      index++
      let expandedSplit = false
      while (index < tokens.length) {
        const arg = tokens[index]
        if (arg === '--') {
          index++
          break
        }
        if (arg === '-S' || arg === '--split-string') {
          const splitArg = index + 1 < tokens.length ? tokens[index + 1] : ''
          const expanded = splitEnvSplitString(splitArg)
          tokens = [...expanded, ...tokens.slice(index + 2)]
          index = 0
          expandedSplit = true
          break
        }
        if (arg.startsWith('--split-string=')) {
          const expanded = splitEnvSplitString(
            arg.slice('--split-string='.length),
          )
          tokens = [...expanded, ...tokens.slice(index + 1)]
          index = 0
          expandedSplit = true
          break
        }
        if (arg.startsWith('-S') && arg.length > 2) {
          const expanded = splitEnvSplitString(arg.slice(2))
          tokens = [...expanded, ...tokens.slice(index + 1)]
          index = 0
          expandedSplit = true
          break
        }
        if (ENV_VALUE_FLAGS.has(arg)) {
          index += 2
          continue
        }
        if (arg.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
          index++
          continue
        }
        break
      }
      if (expandedSplit) continue
      continue
    }
    if (basename(token) === 'c8') {
      index++
      while (index < tokens.length) {
        const arg = tokens[index]
        if (arg === '--') {
          index++
          break
        }
        if (C8_VALUE_FLAGS.has(arg)) {
          index += 2
          continue
        }
        if (arg.startsWith('-')) {
          index++
          continue
        }
        break
      }
      continue
    }
    if (basename(token) === 'pnpm') {
      let cursor = index + 1
      while (cursor < tokens.length) {
        const arg = tokens[cursor]
        if (PNPM_VALUE_FLAGS.has(arg)) {
          cursor += 2
          continue
        }
        if (arg.startsWith('-')) {
          cursor++
          continue
        }
        break
      }
      if (tokens[cursor] === 'exec') {
        cursor++
        while (cursor < tokens.length) {
          const arg = tokens[cursor]
          if (arg === '--') {
            cursor++
            break
          }
          if (PNPM_VALUE_FLAGS.has(arg)) {
            cursor += 2
            continue
          }
          if (arg.startsWith('-')) {
            cursor++
            continue
          }
          break
        }
        index = cursor
        continue
      }
      break
    }
    if (SHELL_EXECUTABLES.has(basename(token))) {
      let cursor = index + 1
      while (cursor < tokens.length) {
        const arg = tokens[cursor]
        if (arg === '--') break
        if (arg === '-c' || /^-[A-Za-z]*c[A-Za-z]*$/.test(arg)) {
          if (cursor + 1 < tokens.length)
            nestedCommands.push(tokens[cursor + 1])
          break
        }
        if (!arg.startsWith('-')) break
        cursor++
      }
      break
    }
    break
  }
  return { tokens, index, nestedCommands }
}

/**
 * Checks whether a single tokenized shell segment invokes `node --test` without a positive `--test-timeout`.
 * @param rawTokens - Tokenized command segment.
 * @param depth - Current recursion depth.
 * @returns `true` if the segment is a bare `node --test` invocation missing a positive `--test-timeout`.
 */
function segmentNeedsTestTimeout(rawTokens, depth) {
  const cleaned = stripRedirections(rawTokens)
  const { tokens, index, nestedCommands } = skipCommandWrappers(cleaned)
  for (const nested of nestedCommands) {
    if (inspectCommandLine(nested, depth + 1).blocked) return true
  }
  if (index >= tokens.length) return false
  const executable = basename(tokens[index])
  if (executable !== 'node' && executable !== 'node.exe') return false

  let hasTestFlag = false
  let hasPositiveTimeout = false
  for (let i = index + 1; i < tokens.length; i++) {
    const arg = tokens[i]
    if (arg === '--') break
    if (arg === '-e' || arg === '--eval' || arg === '-p' || arg === '--print') {
      // Code evaluation (`node -e ...`) is not running `node --test`.
      if (!hasTestFlag) return false
      i++
      continue
    }
    if (arg === '--test') {
      hasTestFlag = true
      continue
    }
    if (arg.startsWith('--test-timeout=')) {
      const value = Number(arg.slice('--test-timeout='.length))
      // Track the last `--test-timeout` flag, matching Node's own CLI precedence.
      hasPositiveTimeout = Number.isFinite(value) && value > 0
      continue
    }
    if (arg === '--test-timeout') {
      const value = Number(tokens[i + 1])
      hasPositiveTimeout = Number.isFinite(value) && value > 0
      i++
      continue
    }
    if (NODE_VALUE_FLAGS.has(arg)) {
      i++
      continue
    }
    // Node stops parsing CLI flags at the first positional argument even with `--test`.
    if (!arg.startsWith('-')) {
      if (!hasTestFlag) return false
      break
    }
  }
  return hasTestFlag && !hasPositiveTimeout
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
  if (depth > MAX_RECURSION_DEPTH)
    return { blocked: true, reason: REFUSAL_REASON }
  const { segments, nestedScripts } = parseShellCommand(command)
  for (const segment of segments) {
    if (segmentNeedsTestTimeout(segment, depth))
      return { blocked: true, reason: REFUSAL_REASON }
  }
  for (const script of nestedScripts) {
    if (inspectCommandLine(script, depth + 1).blocked)
      return { blocked: true, reason: REFUSAL_REASON }
  }
  return { blocked: false }
}

/** Reads up to {@link MAX_STDIN_BYTES} asynchronously from stdin and settles immediately on overflow without waiting for EOF. */
function readBoundedStdin() {
  return new Promise((resolve) => {
    const chunks = []
    let total = 0
    let settled = false
    const finish = (overflow) => {
      if (settled) return
      settled = true
      process.stdin.pause()
      process.stdin.removeAllListeners()
      resolve({ raw: Buffer.concat(chunks).toString('utf8').trim(), overflow })
    }
    process.stdin.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (total < MAX_STDIN_BYTES) {
        const remaining = MAX_STDIN_BYTES - total
        chunks.push(buf.length > remaining ? buf.subarray(0, remaining) : buf)
      }
      total += buf.length
      if (total > MAX_STDIN_BYTES) finish(true)
    })
    process.stdin.on('end', () => finish(false))
    process.stdin.on('error', () => finish(false))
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

/**
 * Runs the hook CLI against stdin JSON from Antigravity or Claude Code.
 */
async function main() {
  const hostFlag = resolveHostFlag()
  const { raw, overflow } = await readBoundedStdin()
  if (overflow) {
    const isAntigravity =
      hostFlag === 'agy' ||
      (hostFlag === undefined &&
        /"toolCall"\s*:\s*\{/.test(raw) &&
        !/"tool_name"\s*:/.test(raw))
    emitRefusal(isAntigravity, OVERFLOW_REFUSAL_REASON)
  }
  if (!raw) process.exit(0)
  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    process.exit(0)
  }
  const isAntigravity =
    hostFlag === 'agy' ||
    (hostFlag === undefined &&
      Boolean(
        payload &&
        payload.toolCall !== null &&
        typeof payload.toolCall === 'object',
      ))
  const command = isAntigravity
    ? payload.toolCall?.args?.CommandLine
    : payload?.tool_input?.command
  let verdict
  try {
    verdict = inspectCommandLine(command)
  } catch {
    emitRefusal(isAntigravity, REFUSAL_REASON)
  }
  if (!verdict.blocked) {
    if (isAntigravity) process.stdout.write('{"decision":"allow"}\n')
    process.exit(0)
  }
  emitRefusal(isAntigravity, verdict.reason)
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
