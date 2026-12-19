import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import type { KnownValueMask } from './captureProcessOutput'
import { expandLearnerSecretForms } from './expandLearnerSecretForms'
import { isInsideFolder } from './isInsideFolder'
import { isSecretName } from './isSecretName'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { maskRunSecrets } from './maskRunSecrets'

/** Matches a long CLI flag with an inline value (`--api-key=secret` or `--token:secret`), using `/s` so Unicode line separators (U+2028/U+2029) stay matched. */
export const RUST_BIN_LONG_FLAG_ASSIGNMENT =
  /^(--[A-Za-z0-9][A-Za-z0-9_-]*)([=:])(.*)$/s

/** Matches a standalone long CLI flag (`--api-key`, `--password`). */
export const RUST_BIN_STANDALONE_LONG_FLAG = /^--([A-Za-z0-9][A-Za-z0-9_-]*)$/

/** Matches a bare CLI flag carrying no attached value: single-letter short flag (`-v`, `-q`) or long flag (`--format`, `--no-color`). Multi-char single-dash tokens like `-ksecret` fail closed as values. */
const BARE_CLI_FLAG = /^(?:-[A-Za-z]|--[A-Za-z0-9][A-Za-z0-9_-]*)$/

/** Matches the two-character prefix of a short option (`-k`) without backtracking on `=`/`:` or stopping at Unicode line separators. */
const SHORT_OPTION_PREFIX = /^-[A-Za-z]/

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

/**
 * Checks whether a long flag name (without leading `--`) names a secret field via {@link isSecretName}.
 *
 * @param flagName - Flag name with leading `--` removed.
 * @returns `true` when values associated with this flag must always be masked.
 */
export function isRustBinSecretFlagName(flagName: string): boolean {
  return isSecretName(flagName)
}

/** Checks whether `value` resolves to an existing workspace-relative file or directory inside `workspace` (matching the existing-workspace-path exemption; untracked paths in the workspace still qualify synchronously). */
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

/** Extracts every maskable value from an inline `--flag=value` / `--flag:value` token. When `mustMaskWhole` is true (after `--` or after a secret flag), masks BOTH the full token and its non-empty value so downstream parsers cannot unbox the value unmasked. */
function inlineFlagMaskValues(
  arg: string,
  mustMaskWhole: boolean,
  workspace: string | undefined,
): string[] {
  const inline = RUST_BIN_LONG_FLAG_ASSIGNMENT.exec(arg)
  if (!inline) return []
  const flagName = (inline[1] ?? '').slice(2)
  const rawValue = inline[3] ?? ''
  if (mustMaskWhole) return rawValue ? [arg, rawValue] : [arg]
  if (!rawValue) return []
  if (isRustBinSecretFlagName(flagName)) return [rawValue]
  if (isKnownPublicFlagValue(flagName, rawValue)) return []
  if (isExistingWorkspaceRelativePath(rawValue, workspace)) return []
  return [rawValue]
}

/** Parser state across CLI arguments: `afterEndOfOptions` is monotonic (any `--` anywhere ends flag exemptions for all following tokens). */
type ArgMaskState = {
  maskNext: boolean
  afterEndOfOptions: boolean
  pendingFlag?: string
}

/** Classifies a bare flag token (`--token`, `--format`, `-v`) into next-arg masking or public-flag context. */
function classifyBareFlag(arg: string): ArgMaskState {
  const standalone = RUST_BIN_STANDALONE_LONG_FLAG.exec(arg)
  const flagName = standalone?.[1]
  if (!flagName) return { maskNext: false, afterEndOfOptions: false }
  if (isRustBinSecretFlagName(flagName))
    return { maskNext: true, afterEndOfOptions: false }
  return {
    maskNext: false,
    afterEndOfOptions: false,
    ...(PUBLIC_VALUE_FLAGS.has(flagName.toLowerCase())
      ? { pendingFlag: flagName }
      : {}),
  }
}

/** Returns `[arg]` plus the parsed attached value when `arg` has the shape `-kVALUE`, `-k=VALUE`, or `-k:VALUE` (never adding lone `=`/`:` on empty `-p=` and matching Unicode line separators). */
function maskableTokenWithAttachedShortValue(arg: string): string[] {
  if (arg.length <= 2 || !SHORT_OPTION_PREFIX.test(arg)) return [arg]
  const rest = arg.slice(2)
  const parsed =
    rest.startsWith('=') || rest.startsWith(':') ? rest.slice(1) : rest
  return parsed ? [arg, parsed] : [arg]
}

/** Classifies a non-flag positional or flag-value argument fail-closed with no length cutoff: exempts only explicit context keywords, existing workspace-relative paths, or a known CLI subcommand at index 0. */
function classifyValueArg(
  arg: string,
  index: number,
  pendingFlag: string | undefined,
  workspace: string | undefined,
): string[] {
  if (!arg) return []
  if (pendingFlag && isKnownPublicFlagValue(pendingFlag, arg)) return []
  if (isExistingWorkspaceRelativePath(arg, workspace)) return []
  if (index === 0 && PUBLIC_CLI_SUBCOMMANDS.has(arg)) return []
  return maskableTokenWithAttachedShortValue(arg)
}

/** Masks one CLI argument when forced masking (`maskNext`) or post-`--` mode (`afterEndOfOptions`) is active. */
function classifyForcedMaskedArg(
  arg: string,
  maskNext: boolean,
  enteredEndOfOptions: boolean,
  workspace: string | undefined,
): { values: string[]; nextState: ArgMaskState } {
  const nextState: ArgMaskState = {
    maskNext: false,
    afterEndOfOptions: enteredEndOfOptions,
  }
  if (RUST_BIN_LONG_FLAG_ASSIGNMENT.test(arg))
    return { values: inlineFlagMaskValues(arg, true, workspace), nextState }
  const keepUnmasked =
    !maskNext && isExistingWorkspaceRelativePath(arg, workspace)
  return {
    values:
      arg && !keepUnmasked ? maskableTokenWithAttachedShortValue(arg) : [],
    nextState,
  }
}

/** Over-approximates sensitive tokens for one CLI argument: any `--` (even after a secret flag) permanently ends flag exemptions, and inline `--flag=val` or attached `-kval` masks both the full token and the parsed value. */
function classifyArgForMasking(
  arg: string,
  index: number,
  state: ArgMaskState,
  workspace: string | undefined,
): { values: string[]; nextState: ArgMaskState } {
  if (state.maskNext || state.afterEndOfOptions) {
    return classifyForcedMaskedArg(
      arg,
      state.maskNext,
      state.afterEndOfOptions || arg === '--',
      workspace,
    )
  }
  if (arg === '--')
    return {
      values: [],
      nextState: { maskNext: false, afterEndOfOptions: true },
    }
  // A token immediately following a public value flag (e.g. `--format --sample-id`) is consumed as that flag's value rather than exempted by bare-flag shape.
  if (state.pendingFlag) {
    const values = RUST_BIN_LONG_FLAG_ASSIGNMENT.test(arg)
      ? inlineFlagMaskValues(arg, true, workspace)
      : classifyValueArg(arg, index, state.pendingFlag, workspace)
    return {
      values,
      nextState: { maskNext: false, afterEndOfOptions: false },
    }
  }
  if (RUST_BIN_LONG_FLAG_ASSIGNMENT.test(arg))
    return {
      values: inlineFlagMaskValues(arg, false, workspace),
      nextState: { maskNext: false, afterEndOfOptions: false },
    }
  if (BARE_CLI_FLAG.test(arg))
    return { values: [], nextState: classifyBareFlag(arg) }
  return {
    values: classifyValueArg(arg, index, state.pendingFlag, workspace),
    nextState: { maskNext: false, afterEndOfOptions: false },
  }
}

/**
 * Extracts sensitive and positional CLI argument values fail-closed (over-approximating across flag/separator ambiguities) from a `rust-bin` or `node-script` `args` array so they are masked in recorded stdout/stderr, live output tails, events, errors, and captured debugger locals (`events.jsonl`).
 *
 * Why it exists: both `rust-bin` and `node-script` omit raw positional CLI arguments from `header.json` and `manifest`, so any non-empty positional identifier (of any length, including attached short-flag values, tokens after `--`, and unboxed values inside `--flag=val` after `--` or a secret flag) or secret-flag value echoed to stdout/stderr or held in a local is masked by default while bare flags before `--`, explicit formatting keywords paired with display flags before `--`, leading known CLI subcommands (`list`), and checked-out workspace paths stay readable.
 * Called by {@link expandCliArgMaskValues}, {@link createCliArgSanitizer}, and {@link createCliArgKnownValueMask}.
 *
 * @param args - Declared CLI arguments.
 * @param workspace - Optional canonical workspace root used to avoid masking existing checked-out repository paths (e.g. `crates/types`).
 * @returns Set of argument values to mask.
 * @example
 * ```ts
 * extractSensitiveCliArgValues(['--token', 'tok-123', '--fast']) // => Set { 'tok-123' }
 * ```
 */
function extractSensitiveCliArgValues(
  args: readonly string[],
  workspace?: string,
): ReadonlySet<string> {
  const values = new Set<string>()
  let state: ArgMaskState = { maskNext: false, afterEndOfOptions: false }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ''
    const step = classifyArgForMasking(arg, index, state, workspace)
    for (const value of step.values) values.add(value)
    state = step.nextState
  }
  return values
}

/** Bare root replacement tokens produced by `createRootHider` that must never themselves be added to the sensitive-value mask set. */
const ROOT_PLACEHOLDERS = new Set(['<workspace>', '~', '<storage>'])

/**
 * Expands sensitive CLI argument values with their root-hidden forms (`<workspace>/...`, `~/...`) while keeping bare root placeholders out of the mask set.
 *
 * Why it exists: output pipelines hide private roots before known-value masking runs, so a sensitive path-like CLI argument (e.g. `/repo/secret-arg`) must be masked in both raw and `<workspace>/secret-arg` forms.
 * Called by {@link createCliArgSanitizer} and {@link createCliArgKnownValueMask}.
 *
 * @param hideRoots - Existing private-root sanitizer for the run.
 * @param args - Declared CLI arguments.
 * @param workspace - Optional canonical workspace root.
 * @returns Expanded set of raw and root-hidden sensitive argument values.
 * @example
 * ```ts
 * expandCliArgMaskValues((t) => t.replace('/repo', '<workspace>'), ['/repo/secret'])
 * // => Set { '/repo/secret', '<workspace>/secret' }
 * ```
 */
function expandCliArgMaskValues(
  hideRoots: (text: string) => string,
  args: readonly string[],
  workspace?: string,
  extraValues: readonly string[] = [],
): ReadonlySet<string> {
  const sensitiveValues = extractSensitiveCliArgValues(args, workspace)
  const combined = new Set(sensitiveValues)
  for (const extra of extraValues) if (extra) combined.add(extra)
  if (combined.size === 0) return combined
  const expanded = new Set(combined)
  for (const value of combined) {
    const hidden = hideRoots(value)
    // Add root-hidden variants (e.g. `/repo/secret` -> `<workspace>/secret`) without ever masking bare root placeholders themselves.
    if (hidden && hidden !== value && !ROOT_PLACEHOLDERS.has(hidden))
      expanded.add(hidden)
  }
  return expanded
}

/** Pre-spawn CLI argument mask bundle shared across streaming stdout/stderr (`KnownValueMask`), debugger captures, run views, errors, and journal events. */
export type CliArgKnownValueMask = {
  /** Expanded sensitive argument values (raw + non-placeholder root-hidden forms) for structured object masking (`maskLearnerSecretData`). */
  readonly values: ReadonlySet<string>
  /** Masks every sensitive argument form in a string. */
  readonly maskText: (text: string) => string
  /** Streaming chunk-boundary masker forwarded to `captureProcessOutput` (`knownValues`) before spawn. */
  readonly knownValues: KnownValueMask
}

/**
 * Builds a pre-spawn streaming and text masking bundle for bounded CLI arguments (`node-script` and other owned CLI runs).
 *
 * Why it exists: establishing the mask before spawn lets `captureProcessOutput` hold back across chunk boundaries and truncation while the same expanded set masks debugger locals, run views, error messages, and journal events.
 * Called by `OwnedNodeScriptRun` in its constructor before preparation or spawn.
 *
 * @param hideRoots - Frozen private-root hider for the run.
 * @param args - Declared CLI arguments.
 * @param workspace - Optional canonical workspace root.
 * @param onWithheld - Callback invoked if streaming output holdback discards bytes.
 * @returns Pre-spawn mask bundle, or `undefined` when no argument values require masking.
 * @example
 * ```ts
 * const mask = createCliArgKnownValueMask((t) => t, ['--token', 'tok-99'], '/repo', () => {})
 * mask?.maskText('echo tok-99') // => 'echo [masked]'
 * ```
 */
export function createCliArgKnownValueMask(
  hideRoots: (text: string) => string,
  args: readonly string[],
  workspace: string | undefined,
  onWithheld: (bytes: number) => void,
  extraValues: readonly string[] = [],
): CliArgKnownValueMask | undefined {
  const values = expandCliArgMaskValues(hideRoots, args, workspace, extraValues)
  if (values.size === 0) return undefined
  const forms = expandLearnerSecretForms(values, true)
  const formList = [...forms]
  const longestChars = formList.reduce(
    (max, form) => Math.max(max, form.length),
    0,
  )
  const maskText = (text: string): string => maskRunSecrets(text, forms)
  return {
    values,
    maskText,
    knownValues: {
      mask: maskText,
      holdback: () => longestChars,
      forms: () => formList,
      onWithheld,
    },
  }
}

/**
 * Creates a text sanitizer that hides private roots and masks every extracted sensitive/opaque CLI argument value — including both raw and root-hidden forms, plus JSON-, URL-, and HTML-escaped forms via {@link maskLearnerSecretText}.
 *
 * Why it exists: shared by `rust-bin` and `node-script` history sinks and run sanitizers so one fail-closed CLI arg masking policy governs every profile.
 * Called by {@link createRustBinArgSanitizer} and `node-script` history sanitization.
 *
 * @param hideRoots - Existing private-root sanitizer for the run.
 * @param args - Confirmed CLI arguments.
 * @param workspace - Optional canonical workspace root.
 * @returns Combined idempotent text sanitizer.
 * @example
 * ```ts
 * const sanitize = createCliArgSanitizer((t) => t, ['lookup', 'cust-482910'])
 * sanitize('id=cust-482910') // => 'id=[masked]'
 * ```
 */
export function createCliArgSanitizer(
  hideRoots: (text: string) => string,
  args: readonly string[],
  workspace?: string,
): (text: string) => string {
  const expanded = expandCliArgMaskValues(hideRoots, args, workspace)
  if (expanded.size === 0) return hideRoots
  return (text: string): string =>
    maskLearnerSecretText(hideRoots(text), expanded)
}

/**
 * Creates a text sanitizer that hides private roots and masks every extracted sensitive/opaque `rust-bin` CLI argument value — including both raw and root-hidden forms, plus JSON-, URL-, and HTML-escaped forms via {@link maskLearnerSecretText}.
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
  return createCliArgSanitizer(hideRoots, args, workspace)
}
