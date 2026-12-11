#!/usr/bin/env node
/**
 * PreToolUse hook that refuses bare `node --test` shell invocations missing a positive `--test-timeout`.
 *
 * Supports both Antigravity (`PreToolUse` on `run_command`, JSON `{ decision: "deny", reason }` on stdout)
 * and Claude Code (`PreToolUse` on `Bash`, reason on stderr with exit code 2).
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const REFUSAL_REASON =
  'Refused bare `node --test` without a positive `--test-timeout` (for example `--test-timeout=60000`). Add `--test-timeout=<ms>` or run `pnpm --dir extension test` / `test-shard.mjs` so a hung test fails fast instead of stalling.'

/**
 * Splits a shell command line into command segments on unquoted operators (`&&`, `||`, `;`, `|`, newlines).
 * @param command - Raw shell command string.
 * @returns Token arrays for each segment.
 */
function splitShellSegments(command) {
  const segments = []
  let tokens = []
  let current = ''
  let quote = ''
  let escaped = false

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
    // Outside quotes, `#` at token start comments out the rest of the line.
    if (ch === '#' && current.length === 0) {
      while (i < command.length && command[i] !== '\n') i++
      flushSegment()
      continue
    }
    if (ch === '\n' || ch === ';') {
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
 * Checks whether a single tokenized shell segment invokes `node --test` without a positive `--test-timeout`.
 * @param tokens - Tokenized command segment.
 * @returns `true` if the segment is a bare `node --test` invocation missing a positive `--test-timeout`.
 */
function segmentNeedsTestTimeout(tokens) {
  let index = 0
  // Skip leading env assignments (`FOO=bar`) and wrapper executables (`env`, `c8`, `command`, `time`).
  while (index < tokens.length) {
    const token = tokens[index]
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      index++
      continue
    }
    if (
      token === 'env' ||
      token === 'command' ||
      token === 'time' ||
      token === 'exec'
    ) {
      index++
      continue
    }
    if (basename(token) === 'c8') {
      index++
      while (index < tokens.length && tokens[index].startsWith('-')) index++
      continue
    }
    if (token === 'pnpm' && tokens[index + 1] === 'exec') {
      index += 2
      continue
    }
    break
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
      if (Number.isFinite(value) && value > 0) hasPositiveTimeout = true
      continue
    }
    if (arg === '--test-timeout') {
      const value = Number(tokens[i + 1])
      if (Number.isFinite(value) && value > 0) hasPositiveTimeout = true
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

/**
 * Runs the hook CLI against stdin JSON from Antigravity or Claude Code.
 */
function main() {
  const raw = readFileSync(0, 'utf8').trim()
  if (!raw) process.exit(0)
  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    process.exit(0)
  }
  const isAntigravity = Boolean(payload && typeof payload.toolCall === 'object')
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
