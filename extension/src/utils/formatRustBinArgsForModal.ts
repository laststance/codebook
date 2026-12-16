import { RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS } from '../constants'
import { StudyError } from '../errors'

import {
  isRustBinSecretFlagName,
  RUST_BIN_LONG_FLAG_ASSIGNMENT,
  RUST_BIN_STANDALONE_LONG_FLAG,
} from './maskRustBinArgValues'
import { redactSecretText } from './redactSecretText'

/** Formats an inline `--flag=value` or `--flag:value` token, masking the value when the flag names a secret. */
function formatInlineFlagAssignment(
  arg: string,
  hideRoots: (text: string) => string,
): string | undefined {
  const assignment = RUST_BIN_LONG_FLAG_ASSIGNMENT.exec(arg)
  if (!assignment) return undefined
  const [, flag = '', separator = '', rawValue = ''] = assignment
  const safeValue = isRustBinSecretFlagName(flag.slice(2))
    ? '[masked]'
    : redactSecretText(hideRoots(rawValue))
  return JSON.stringify(`${flag}${separator}${safeValue}`)
}

/**
 * Formats one CLI argument for the confirmation modal, masking inline secret-flag values, secret patterns, and private root paths, and quoting each argument as a JSON literal so boundaries stay visible.
 * Once `--` (end-of-options) is seen, subsequent tokens are treated as positional values and never arm `maskNext` for a secret-looking flag name, while ordinary secret-pattern redaction and private-root hiding still apply.
 *
 * @param arg - Raw CLI argument.
 * @param maskValue - Whether the previous standalone flag requires masking this entire argument.
 * @param afterEndOfOptions - Whether a bare `--` separator already ended option parsing.
 * @param hideRoots - Private root hider for the run.
 * @returns Redacted argument display token plus next parser flags.
 */
function formatOneModalArg(
  arg: string,
  maskValue: boolean,
  afterEndOfOptions: boolean,
  hideRoots: (text: string) => string,
): { display: string; maskNext: boolean; afterEndOfOptions: boolean } {
  if (maskValue)
    return {
      display: '[masked]',
      maskNext: false,
      afterEndOfOptions: afterEndOfOptions || arg === '--',
    }
  if (afterEndOfOptions)
    return {
      display: JSON.stringify(redactSecretText(hideRoots(arg))),
      maskNext: false,
      afterEndOfOptions: true,
    }
  if (arg === '--')
    return {
      display: JSON.stringify(arg),
      maskNext: false,
      afterEndOfOptions: true,
    }
  const inlineDisplay = formatInlineFlagAssignment(arg, hideRoots)
  if (inlineDisplay !== undefined)
    return {
      display: inlineDisplay,
      maskNext: false,
      afterEndOfOptions: false,
    }
  const standalone = RUST_BIN_STANDALONE_LONG_FLAG.exec(arg)
  if (standalone?.[1] && isRustBinSecretFlagName(standalone[1]))
    return {
      display: JSON.stringify(arg),
      maskNext: true,
      afterEndOfOptions: false,
    }
  return {
    display: JSON.stringify(redactSecretText(hideRoots(arg))),
    maskNext: false,
    afterEndOfOptions: false,
  }
}

/**
 * Formats EVERY declared CLI argument of a `rust-bin` run into a complete, boundary-preserving, secret-redacted preview clause for the learner confirmation modal, refusing declarations whose redacted preview cannot be displayed in full.
 *
 * Why it exists: the learner must inspect every argument they authorize before clicking `Run once`; silently truncating an argument list would let an early long argument hide a trailing option that changes what the binary does.
 * Called by {@link planRustBinExecution} and {@link OwnedRustBinRun}.
 *
 * @param args - Declared CLI arguments.
 * @param hideRoots - Private root hider for the run.
 * @returns
 * - Empty string when `args` is empty
 * - A `, N argument(s) [...]` clause showing every redacted argument in full
 * @throws `RUST_BIN_SOURCE_REFUSED` (`reason: 'args-preview-too-long'`, `sideEffects: 'none'`) when the redacted preview exceeds {@link RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS}
 * @example
 * formatRustBinArgsForModal(['list', '--format', 'json'], (t) => t)
 * // => ', 3 arguments ["list", "--format", "json"]'
 * formatRustBinArgsForModal(['--token', 'abc'], (t) => t)
 * // => ', 2 arguments ["--token", [masked]]'
 */
export function formatRustBinArgsForModal(
  args: readonly string[],
  hideRoots: (text: string) => string,
): string {
  if (args.length === 0) return ''
  const tokens: string[] = []
  let maskNext = false
  let afterEndOfOptions = false
  for (const arg of args) {
    const formatted = formatOneModalArg(
      arg,
      maskNext,
      afterEndOfOptions,
      hideRoots,
    )
    tokens.push(formatted.display)
    maskNext = formatted.maskNext
    afterEndOfOptions = formatted.afterEndOfOptions
  }
  const joined = `[${tokens.join(', ')}]`
  if (joined.length > RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS)
    throw new StudyError(
      'RUST_BIN_SOURCE_REFUSED',
      `The redacted CLI arguments preview (${joined.length} characters) exceeds the ${RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS}-character confirmation dialog limit; shorten the arguments so the learner can inspect every argument in full before confirming. Nothing was built or run.`,
      undefined,
      undefined,
      undefined,
      {
        reason: 'args-preview-too-long',
        sideEffects: 'none',
        maxChars: RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS,
      },
    )
  return `, ${args.length} argument${args.length === 1 ? '' : 's'} ${joined}`
}
