import { RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS } from '../constants'

import { cutTextToLength } from './cutTextToLength'
import { isSecretName } from './isSecretName'
import { redactSecretText } from './redactSecretText'

/** Matches a long CLI flag with an inline value (`--api-key=secret` or `--token:secret`). */
const LONG_FLAG_ASSIGNMENT = /^(--[A-Za-z0-9][A-Za-z0-9_-]*)([=:])(.*)$/

/** Matches a standalone long CLI flag (`--api-key`, `--password`). */
const STANDALONE_LONG_FLAG = /^--([A-Za-z0-9][A-Za-z0-9_-]*)$/

/**
 * Checks whether a long flag name (without leading `--`) names a secret field via {@link isSecretName}.
 *
 * @param flagName - Flag name with leading `--` removed.
 * @returns `true` when values associated with this flag must be masked.
 */
function isSecretFlagName(flagName: string): boolean {
  return isSecretName(flagName)
}

/** Formats an inline `--flag=value` or `--flag:value` token, masking the value when the flag names a secret. */
function formatInlineFlagAssignment(
  arg: string,
  hideRoots: (text: string) => string,
): string | undefined {
  const assignment = LONG_FLAG_ASSIGNMENT.exec(arg)
  if (!assignment) return undefined
  const [, flag = '', separator = '', rawValue = ''] = assignment
  const safeValue = isSecretFlagName(flag.slice(2))
    ? '[masked]'
    : redactSecretText(hideRoots(rawValue))
  return JSON.stringify(`${flag}${separator}${safeValue}`)
}

/**
 * Formats one CLI argument for the confirmation modal, masking inline secret-flag values, secret patterns, and private root paths, and quoting each argument as a JSON literal so boundaries stay visible.
 *
 * @param arg - Raw CLI argument.
 * @param maskValue - Whether the previous standalone flag requires masking this entire argument.
 * @param hideRoots - Private root hider for the run.
 * @returns Redacted argument display token plus whether the next argument should be masked.
 */
function formatOneModalArg(
  arg: string,
  maskValue: boolean,
  hideRoots: (text: string) => string,
): { display: string; maskNext: boolean } {
  if (maskValue) return { display: '[masked]', maskNext: false }
  const inlineDisplay = formatInlineFlagAssignment(arg, hideRoots)
  if (inlineDisplay !== undefined)
    return { display: inlineDisplay, maskNext: false }
  const standalone = STANDALONE_LONG_FLAG.exec(arg)
  if (standalone?.[1] && isSecretFlagName(standalone[1]))
    return { display: JSON.stringify(arg), maskNext: true }
  return {
    display: JSON.stringify(redactSecretText(hideRoots(arg))),
    maskNext: false,
  }
}

/**
 * Formats a `rust-bin` run's CLI arguments into a bounded, boundary-preserving, secret-redacted preview clause for the learner confirmation modal.
 *
 * Why it exists: the learner needs to see what arguments will be passed before clicking `Run once`, while secret flag values, credential patterns, and private folder paths must stay redacted and argument boundaries stay unambiguous.
 * Called by {@link createRustBinRunAsker}.
 *
 * @param args - Declared CLI arguments.
 * @param hideRoots - Private root hider for the run.
 * @returns
 * - Empty string when `args` is empty
 * - A `, arguments [...]` clause bounded to {@link RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS}
 * @example
 * formatRustBinArgsForModal(['list', '--format', 'json'], (t) => t)
 * // => ', arguments ["list", "--format", "json"]'
 * formatRustBinArgsForModal(['--token', 'abc'], (t) => t)
 * // => ', arguments ["--token", [masked]]'
 */
export function formatRustBinArgsForModal(
  args: readonly string[],
  hideRoots: (text: string) => string,
): string {
  if (args.length === 0) return ''
  const tokens: string[] = []
  let maskNext = false
  for (const arg of args) {
    const formatted = formatOneModalArg(arg, maskNext, hideRoots)
    tokens.push(formatted.display)
    maskNext = formatted.maskNext
  }
  const joined = `[${tokens.join(', ')}]`
  const preview = cutTextToLength(joined, RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS)
  return `, ${args.length} argument${args.length === 1 ? '' : 's'} ${preview}`
}
