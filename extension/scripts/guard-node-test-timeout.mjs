#!/usr/bin/env node
/**
 * PreToolUse hook that refuses bare `node --test` shell invocations missing a positive `--test-timeout`.
 *
 * Supports both Antigravity (`PreToolUse` on `run_command`, JSON `{ decision: "deny", reason }` on stdout)
 * and Claude Code (`PreToolUse` on `Bash`, reason on stderr with exit code 2).
 */
import { readSync, realpathSync } from 'node:fs'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const REFUSAL_REASON =
  'Refused bare `node --test` without a positive `--test-timeout` (for example `--test-timeout=60000`). Add `--test-timeout=<ms>` or run `pnpm --dir extension test` / `test-shard.mjs` so a hung test fails fast instead of stalling.'
const MAX_STDIN_BYTES = 2 * 1024 * 1024

const SHELL_CONTROL_WORDS = new Set(['do', 'then', 'else', 'elif', '!', '{'])
const ENV_VALUE_FLAGS = new Set([
  '-u',
  '--unset',
  '-C',
  '--chdir',
  '-S',
  '--split-string',
])
const PNPM_VALUE_FLAGS = new Set([
  '--dir',
  '-C',
  '--filter',
  '-F',
  '--workspace-root',
])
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
 * @returns Heredoc delimiter metadata and end index, or `undefined` when not a heredoc (e.g. `<<<` here-string).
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
 * Skips pending heredoc bodies starting right after a newline.
 * @param command - Raw shell command string.
 * @param startIndex - First character index on the line after `\n`.
 * @param queue - Pending heredoc descriptors declared on the preceding line.
 * @returns Character index of the newline closing the final heredoc (or end of string).
 */
function skipHeredocBodies(command, startIndex, queue) {
  let cursor = startIndex
  for (const heredoc of queue) {
    while (cursor <= command.length) {
      const nl = command.indexOf('\n', cursor)
      const end = nl === -1 ? command.length : nl
      let line = command.slice(cursor, end)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      const candidate = heredoc.stripTabs ? line.replace(/^\t+/, '') : line
      cursor = nl === -1 ? command.length + 1 : nl + 1
      if (candidate === heredoc.delimiter) break
    }
  }
  return cursor - 1
}

/**
 * Splits a shell command line into command segments on unquoted operators (`&&`, `||`, `;`, `|`, subshells, newlines),
 * properly discarding POSIX line continuations (`\\\n`) and skipping heredoc bodies.
 * @param command - Raw shell command string.
 * @returns Token arrays for each segment.
 */
function splitShellSegments(command) {
  const segments = []
  let tokens = []
  let current = ''
  let quote = ''
  let escaped = false
  let pendingHeredocs = []

  const flushToken = () => {
    if (current.length > 0) {
      tokens.push(current)
      current = ''
    }
  }
  const flushSegment = () => {
    flushToken()
    if (tokens.length > 0) {
      segments.push(tokens)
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
      continue
    }
    // Outside quotes, `#` at token start comments out the rest of the line (keep `\n` for heredoc handling).
    if (ch === '#' && current.length === 0) {
      while (i < command.length && command[i] !== '\n') i++
      if (i < command.length && command[i] === '\n') i--
      flushSegment()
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
        const queue = pendingHeredocs
        pendingHeredocs = []
        i = skipHeredocBodies(command, i + 1, queue)
      }
      continue
    }
    if (ch === ';' || ch === '(' || ch === ')' || ch === '{' || ch === '}') {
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
  }
  flushSegment()
  return segments
}

/**
 * Advances past leading shell keywords, env assignments, and wrapper commands (`env`, `c8`, `pnpm [--dir ...] exec`, `command`, `time`).
 * @param tokens - Tokenized command segment.
 * @returns Index of the underlying command executable.
 */
function skipCommandWrappers(tokens) {
  let index = 0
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
    if (token === 'env') {
      index++
      while (index < tokens.length) {
        const arg = tokens[index]
        if (arg === '--') {
          index++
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
        index = cursor + 1
        continue
      }
      break
    }
    break
  }
  return index
}

/**
 * Checks whether a single tokenized shell segment invokes `node --test` without a positive `--test-timeout`.
 * @param tokens - Tokenized command segment.
 * @returns `true` if the segment is a bare `node --test` invocation missing a positive `--test-timeout`.
 */
function segmentNeedsTestTimeout(tokens) {
  const index = skipCommandWrappers(tokens)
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
    // Positional script file before `--test` means `--test` belongs to that script, not `node`.
    if (!arg.startsWith('-') && !hasTestFlag) return false
  }
  return hasTestFlag && !hasPositiveTimeout
}

/**
 * Inspects a shell command string and decides whether it violates the `--test-timeout` rule.
 * @param command - Raw command string executed by the agent.
 * @returns `{ blocked: boolean, reason?: string }`.
 * @example inspectCommandLine('node --test a.test.js') // => { blocked: true, reason: '...' }
 */
export function inspectCommandLine(command) {
  if (typeof command !== 'string' || command.trim().length === 0)
    return { blocked: false }
  for (const segment of splitShellSegments(command)) {
    if (segmentNeedsTestTimeout(segment))
      return { blocked: true, reason: REFUSAL_REASON }
  }
  return { blocked: false }
}

/** Reads up to {@link MAX_STDIN_BYTES} from stdin so a malformed huge hook payload cannot exhaust memory. */
function readBoundedStdin() {
  const chunks = []
  const chunk = Buffer.alloc(65536)
  let total = 0
  while (total < MAX_STDIN_BYTES) {
    let bytesRead = 0
    try {
      bytesRead = readSync(
        0,
        chunk,
        0,
        Math.min(chunk.length, MAX_STDIN_BYTES - total),
        null,
      )
    } catch (error) {
      if (error && error.code === 'EAGAIN') continue
      break
    }
    if (bytesRead <= 0) break
    chunks.push(Buffer.from(chunk.subarray(0, bytesRead)))
    total += bytesRead
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

/**
 * Runs the hook CLI against stdin JSON from Antigravity or Claude Code.
 */
function main() {
  const raw = readBoundedStdin()
  if (!raw) process.exit(0)
  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    process.exit(0)
  }
  const isAntigravity = Boolean(
    payload &&
    payload.toolCall !== null &&
    typeof payload.toolCall === 'object',
  )
  const command = isAntigravity
    ? payload.toolCall?.args?.CommandLine
    : payload?.tool_input?.command
  const verdict = inspectCommandLine(command)
  if (!verdict.blocked) {
    if (isAntigravity) process.stdout.write('{"decision":"allow"}\n')
    process.exit(0)
  }
  if (isAntigravity) {
    process.stdout.write(
      `${JSON.stringify({ decision: 'deny', reason: verdict.reason })}\n`,
    )
    process.exit(0)
  }
  process.stderr.write(`${verdict.reason}\n`)
  process.exit(2)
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
  main()
}
