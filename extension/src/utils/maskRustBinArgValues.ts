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

/** Ordinary short lowercase CLI subcommands/format keywords (`list`, `json`, `compact`, `human`) that should not mask innocent words in CLI output or Rust locals. */
const PLAIN_LOWERCASE_CLI_WORD = /^[a-z]{1,12}$/

/** Minimum character length for a non-secret-flagged positional/inline value to be treated as potentially opaque/sensitive. */
const MIN_OPAQUE_ARG_VALUE_CHARS = 5

/**
 * Checks whether a long flag name (without leading `--`) names a secret field via {@link isSecretName}.
 *
 * @param flagName - Flag name with leading `--` removed.
 * @returns `true` when values associated with this flag must always be masked.
 */
export function isRustBinSecretFlagName(flagName: string): boolean {
  return isSecretName(flagName)
}

/** Checks whether `value` resolves to an existing relative file or directory inside `workspace` (already part of repository paths, not an opaque secret). */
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

/** Decides whether a non-secret-flagged positional or inline argument value could carry an opaque identifier (customer ID, tenant slug, email, token) that must not be persisted in replay output or locals. */
function isOpaqueArgValue(
  value: string,
  workspace: string | undefined,
): boolean {
  if (value.length < MIN_OPAQUE_ARG_VALUE_CHARS) return false
  if (BARE_CLI_FLAG.test(value)) return false
  if (PLAIN_LOWERCASE_CLI_WORD.test(value)) return false
  if (isExistingWorkspaceRelativePath(value, workspace)) return false
  return true
}

/** Extracts the maskable value from an inline `--flag=value` or `--flag:value` argument, or `undefined` when not an inline flag or not sensitive. */
function inlineFlagMaskValue(
  arg: string,
  workspace: string | undefined,
): string | undefined {
  const inline = RUST_BIN_LONG_FLAG_ASSIGNMENT.exec(arg)
  if (!inline) return undefined
  const flagName = (inline[1] ?? '').slice(2)
  const rawValue = inline[3] ?? ''
  if (!rawValue) return undefined
  return isRustBinSecretFlagName(flagName) ||
    isOpaqueArgValue(rawValue, workspace)
    ? rawValue
    : undefined
}

/** Classifies one CLI argument into an optional sensitive value to mask and whether the following argument must be masked unconditionally. */
function classifyArgForMasking(
  arg: string,
  maskNext: boolean,
  workspace: string | undefined,
): { value?: string; maskNext: boolean } {
  if (maskNext) return { value: arg || undefined, maskNext: false }
  if (RUST_BIN_LONG_FLAG_ASSIGNMENT.test(arg))
    return { value: inlineFlagMaskValue(arg, workspace), maskNext: false }
  const standalone = RUST_BIN_STANDALONE_LONG_FLAG.exec(arg)
  if (standalone?.[1] && isRustBinSecretFlagName(standalone[1]))
    return { maskNext: true }
  return {
    value: isOpaqueArgValue(arg, workspace) ? arg : undefined,
    maskNext: false,
  }
}

/**
 * Extracts all sensitive or opaque CLI argument values from a `rust-bin` `args` array so they are masked in recorded stdout/stderr, live output tails, and captured debugger locals (`events.jsonl`).
 *
 * Why it exists: `rust-bin` omits raw positional CLI arguments from `header.json` and `manifest`, so a binary echoing a secret-flag value or opaque customer identifier to stdout/stderr or holding it in a local must not persist that value unmasked in replay storage while ordinary flags (`--format`), short subcommands (`list`, `json`), and checked-out workspace paths stay readable.
 * Called by {@link OwnedRustBinRun} and `StudyService.beginRustBinHistory`.
 *
 * @param args - Confirmed `rust-bin` CLI arguments.
 * @param workspace - Optional canonical workspace root used to avoid masking existing checked-out repository paths (e.g. `crates/types`).
 * @returns Non-empty set of sensitive/opaque argument values to mask.
 */
function extractSensitiveRustBinArgValues(
  args: readonly string[],
  workspace?: string,
): ReadonlySet<string> {
  const values = new Set<string>()
  let maskNext = false
  for (const arg of args) {
    const step = classifyArgForMasking(arg, maskNext, workspace)
    if (step.value !== undefined) values.add(step.value)
    maskNext = step.maskNext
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
