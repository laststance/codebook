import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { isInsideFolder } from './isInsideFolder'
import { isSecretName } from './isSecretName'
import { maskLearnerSecretText } from './maskLearnerSecretText'

/** Matches a long CLI flag with an inline value (`--api-key=secret` or `--token:secret`). */
export const RUST_BIN_LONG_FLAG_ASSIGNMENT =
  /^(--[A-Za-z0-9][A-Za-z0-9_-]*)([=:])(.*)$/

/** Matches a standalone long CLI flag (`--api-key`, `--password`). */
export const RUST_BIN_STANDALONE_LONG_FLAG = /^--([A-Za-z0-9][A-Za-z0-9_-]*)$/

/** Matches a bare CLI flag (`-v`, `--format`, `--no-color`) carrying no inline value. */
const BARE_CLI_FLAG = /^--?[A-Za-z0-9][A-Za-z0-9_-]*$/

/** Explicit public CLI subcommands exempt only in the leading command position (`args[0]`). */
const PUBLIC_CLI_SUBCOMMANDS = new Set([
  'list',
  'check',
  'dead-code',
  'dupes',
  'health',
  'audit',
  'inspect',
  'search',
  'find',
  'run',
  'build',
  'test',
  'lint',
  'fmt',
  'format',
  'parse',
  'analyze',
  'show',
  'info',
  'version',
  'help',
  'status',
  'init',
  'export',
  'import',
  'diff',
  'verify',
  'validate',
  'watch',
  'serve',
  'start',
  'stop',
])

/** Non-secret display/formatting flags whose explicit public keyword values stay unmasked by context. */
const PUBLIC_VALUE_FLAGS = new Set([
  'format',
  'output-format',
  'json-style',
  'color',
  'sort',
  'mode',
  'style',
  'level',
  'log-level',
  'reporter',
])

/** Explicit public formatting/boolean keywords exempt only when paired with a flag in {@link PUBLIC_VALUE_FLAGS}. */
const PUBLIC_FLAG_VALUES = new Set([
  'json',
  'compact',
  'pretty',
  'human',
  'text',
  'plain',
  'table',
  'sarif',
  'markdown',
  'yaml',
  'toml',
  'csv',
  'xml',
  'auto',
  'always',
  'never',
  'true',
  'false',
  'none',
  'full',
  'short',
  'long',
  'debug',
  'info',
  'warn',
  'error',
  'trace',
  'quiet',
  'verbose',
  'asc',
  'desc',
])

/** Minimum length for a non-secret-flagged positional or inline argument value to be masked (secret-flagged values mask at any non-empty length). */
const MIN_POSITIONAL_MASK_CHARS = 3

/**
 * Checks whether a long flag name (without leading `--`) names a secret field via {@link isSecretName}.
 *
 * @param flagName - Flag name with leading `--` removed.
 * @returns `true` when values associated with this flag must always be masked.
 */
export function isRustBinSecretFlagName(flagName: string): boolean {
  return isSecretName(flagName)
}

/** Checks whether `value` resolves to an existing relative file or directory inside `workspace` (already part of repository paths, not a private argument). */
function isExistingWorkspaceRelativePath(
  value: string,
  workspace: string | undefined,
): boolean {
  if (!workspace || value.startsWith('/') || value.startsWith('..'))
    return false
  const resolved = resolve(workspace, value)
  if (resolved !== workspace && !isInsideFolder(workspace, resolved))
    return false
  return existsSync(resolved)
}

/** Checks whether a non-secret inline or flag-paired value is an explicitly allowed public formatting/mode keyword for `flagName`. */
function isKnownPublicFlagValue(flagName: string, value: string): boolean {
  return (
    PUBLIC_VALUE_FLAGS.has(flagName.toLowerCase()) &&
    PUBLIC_FLAG_VALUES.has(value.toLowerCase())
  )
}

/** Fails closed: masks every inline `--flag=value` / `--flag:value` value unless it is an existing workspace path or a known public keyword for a formatting flag. */
function inlineFlagMaskValue(
  arg: string,
  workspace: string | undefined,
): string | undefined {
  const inline = RUST_BIN_LONG_FLAG_ASSIGNMENT.exec(arg)
  if (!inline) return undefined
  const flagName = (inline[1] ?? '').slice(2)
  const rawValue = inline[3] ?? ''
  if (!rawValue) return undefined
  if (isRustBinSecretFlagName(flagName)) return rawValue
  if (rawValue.length < MIN_POSITIONAL_MASK_CHARS) return undefined
  if (isKnownPublicFlagValue(flagName, rawValue)) return undefined
  if (isExistingWorkspaceRelativePath(rawValue, workspace)) return undefined
  return rawValue
}

/** Classifies a bare flag token (`--token`, `--format`, `-v`) into next-arg masking or public-flag context. */
function classifyBareFlag(arg: string): {
  maskNext: boolean
  pendingFlag?: string
} {
  const standalone = RUST_BIN_STANDALONE_LONG_FLAG.exec(arg)
  const flagName = standalone?.[1]
  if (!flagName) return { maskNext: false }
  if (isRustBinSecretFlagName(flagName)) return { maskNext: true }
  return {
    maskNext: false,
    ...(PUBLIC_VALUE_FLAGS.has(flagName.toLowerCase())
      ? { pendingFlag: flagName }
      : {}),
  }
}

/** Classifies a non-flag positional or flag-value argument fail-closed: exempts only explicit context keywords, checked-out workspace paths, or a known CLI subcommand at index 0. */
function classifyValueArg(
  arg: string,
  index: number,
  pendingFlag: string | undefined,
  workspace: string | undefined,
): string | undefined {
  if (arg.length < MIN_POSITIONAL_MASK_CHARS) return undefined
  if (pendingFlag && isKnownPublicFlagValue(pendingFlag, arg)) return undefined
  if (isExistingWorkspaceRelativePath(arg, workspace)) return undefined
  if (index === 0 && PUBLIC_CLI_SUBCOMMANDS.has(arg)) return undefined
  return arg
}

/** Classifies one CLI argument into an optional sensitive value to mask and parser state for the following argument. */
function classifyArgForMasking(
  arg: string,
  index: number,
  state: { maskNext: boolean; pendingFlag?: string },
  workspace: string | undefined,
): { value?: string; maskNext: boolean; pendingFlag?: string } {
  if (state.maskNext) return { value: arg || undefined, maskNext: false }
  if (RUST_BIN_LONG_FLAG_ASSIGNMENT.test(arg))
    return { value: inlineFlagMaskValue(arg, workspace), maskNext: false }
  if (BARE_CLI_FLAG.test(arg)) return classifyBareFlag(arg)
  return {
    value: classifyValueArg(arg, index, state.pendingFlag, workspace),
    maskNext: false,
  }
}

/**
 * Extracts sensitive and positional CLI argument values fail-closed from a `rust-bin` `args` array so they are masked in recorded stdout/stderr, live output tails, and captured debugger locals (`events.jsonl`).
 *
 * Why it exists: `rust-bin` omits raw positional CLI arguments from `header.json` and `manifest`, so any positional identifier (including short lowercase names such as `northwind`) or secret-flag value echoed to stdout/stderr or held in a local is masked by default while bare flags (`--format`), explicit formatting keywords paired with display flags (`--format json`), leading known CLI subcommands (`list`), and checked-out workspace paths stay readable.
 * Called by {@link OwnedRustBinRun} and `StudyService.beginRustBinHistory`.
 *
 * @param args - Confirmed `rust-bin` CLI arguments.
 * @param workspace - Optional canonical workspace root used to avoid masking existing checked-out repository paths (e.g. `crates/types`).
 * @returns Set of argument values to mask.
 */
function extractSensitiveRustBinArgValues(
  args: readonly string[],
  workspace?: string,
): ReadonlySet<string> {
  const values = new Set<string>()
  let state: { maskNext: boolean; pendingFlag?: string } = { maskNext: false }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    const step = classifyArgForMasking(arg, index, state, workspace)
    if (step.value !== undefined) values.add(step.value)
    state = { maskNext: step.maskNext, pendingFlag: step.pendingFlag }
  }
  return values
}

/**
 * Creates a text sanitizer that hides private roots and masks every extracted sensitive/opaque `rust-bin` CLI argument value (including JSON-, URL-, and HTML-escaped forms via {@link maskLearnerSecretText}).
 *
 * @param hideRoots - Existing private-root sanitizer for the run.
 * @param args - Confirmed `rust-bin` CLI arguments.
 * @param workspace - Optional canonical workspace root.
 * @returns Combined idempotent text sanitizer.
 * @example
 * const sanitize = createRustBinArgSanitizer((t) => t, ['lookup', 'cust-482910'])
 * sanitize('id=cust-482910') // => 'id=[masked]'
 */
export function createRustBinArgSanitizer(
  hideRoots: (text: string) => string,
  args: readonly string[],
  workspace?: string,
): (text: string) => string {
  const sensitiveValues = extractSensitiveRustBinArgValues(args, workspace)
  if (sensitiveValues.size === 0) return hideRoots
  return (text: string): string =>
    maskLearnerSecretText(hideRoots(text), sensitiveValues)
}
