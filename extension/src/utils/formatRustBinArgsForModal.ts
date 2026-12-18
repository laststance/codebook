import { RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS } from '../constants'
import { StudyError, type ErrorCode } from '../errors'

import {
  isRustBinSecretFlagName,
  RUST_BIN_LONG_FLAG_ASSIGNMENT,
  RUST_BIN_STANDALONE_LONG_FLAG,
} from './maskRustBinArgValues'
import { redactSecretText } from './redactSecretText'

/** DEL, C1 controls (`U+007F`–`U+009F`), and Unicode bidirectional formatting controls (`U+061C`, `U+200E`–`U+200F`, `U+202A`–`U+202E`, `U+2066`–`U+2069`) that `JSON.stringify` leaves unescaped. */
const MODAL_ESCAPED_CONTROLS =
  /[\u{7F}-\u{9F}\u{61C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu

/** Base and padded width for JSON `\uXXXX` escapes. */
const HEXADECIMAL_RADIX = 16
const UNICODE_ESCAPE_HEX_WIDTH = 4

/**
 * Serializes one modal CLI argument as a JSON string literal and escapes C1 and Unicode bidirectional control characters as `\uXXXX` so hostile arguments cannot visually reorder the confirmation dialog.
 *
 * @param text - Already-redacted argument text.
 * @returns JSON string literal with C1 and bidi controls escaped as lowercase `\uXXXX`.
 * @example formatModalJsonLiteral('safe\u{202e}txt') // => '"safe\\u202etxt"'
 */
function formatModalJsonLiteral(text: string): string {
  return JSON.stringify(text).replace(
    MODAL_ESCAPED_CONTROLS,
    (character) =>
      `\\u${character.charCodeAt(0).toString(HEXADECIMAL_RADIX).padStart(UNICODE_ESCAPE_HEX_WIDTH, '0')}`,
  )
}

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
  return formatModalJsonLiteral(`${flag}${separator}${safeValue}`)
}

/** Formats one positional or post-`--` modal CLI argument, masking inline secret-flag assignments (`--token=value`) as well as general secret patterns and private root paths. */
function formatPositionalModalArg(
  arg: string,
  hideRoots: (text: string) => string,
): string {
  return (
    formatInlineFlagAssignment(arg, hideRoots) ??
    formatModalJsonLiteral(redactSecretText(hideRoots(arg)))
  )
}

/**
 * Formats one CLI argument for the confirmation modal, masking inline secret-flag values, secret patterns, and private root paths, and quoting each argument as a JSON literal so boundaries stay visible.
 * Once `--` (end-of-options) is seen, subsequent tokens are treated as positional values and never arm `maskNext` for a standalone secret-looking flag name, while inline secret-flag assignments (`--token=value`), ordinary secret-pattern redaction, and private-root hiding still apply.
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
      display: formatPositionalModalArg(arg, hideRoots),
      maskNext: false,
      afterEndOfOptions: true,
    }
  if (arg === '--')
    return {
      display: formatModalJsonLiteral(arg),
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
      display: formatModalJsonLiteral(arg),
      maskNext: true,
      afterEndOfOptions: false,
    }
  return {
    display: formatModalJsonLiteral(redactSecretText(hideRoots(arg))),
    maskNext: false,
    afterEndOfOptions: false,
  }
}

/** Options customizing the refusal error code, preview bound, and closing sentence of {@link formatCliArgsForModal}. */
type FormatCliArgsModalOptions = {
  /** Maximum character length of the redacted `[...]` preview; defaults to {@link RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS}. */
  maxChars?: number
  /** Error code thrown when the redacted preview exceeds `maxChars`; defaults to `'RUST_BIN_SOURCE_REFUSED'`. */
  errorCode?: ErrorCode
  /** Closing sentence describing that nothing started; defaults to `'Nothing was built or run.'`. */
  nothingDoneMessage?: string
}

/**
 * Formats EVERY declared CLI argument of a `rust-bin` or `node-script` run into a complete, boundary-preserving, secret-redacted preview clause for the learner confirmation modal, refusing declarations whose redacted preview cannot be displayed in full.
 *
 * Why it exists: the learner must inspect every argument they authorize before clicking `Run once`; silently truncating an argument list would let an early long argument hide a trailing option that changes what the script or binary does.
 * Called by {@link formatRustBinArgsForModal} and `OwnedNodeScriptRun`.
 *
 * @param args - Declared CLI arguments.
 * @param hideRoots - Private root hider for the run.
 * @param options - Optional profile-specific error code, preview limit, and closing sentence.
 * @returns
 * - Empty string when `args` is empty
 * - A `, N argument(s) [...]` clause showing every redacted argument in full
 * @throws `StudyError` with `options.errorCode` (`reason: 'args-preview-too-long'`, `sideEffects: 'none'`) when the redacted preview exceeds `maxChars`
 * @example
 * ```ts
 * formatCliArgsForModal(['--check', '--token', 'abc'], (t) => t, { errorCode: 'NODE_SCRIPT_SOURCE_REFUSED' })
 * // => ', 3 arguments ["--check", "--token", [masked]]'
 * ```
 */
export function formatCliArgsForModal(
  args: readonly string[],
  hideRoots: (text: string) => string,
  options: FormatCliArgsModalOptions = {},
): string {
  if (args.length === 0) return ''
  const maxChars = options.maxChars ?? RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS
  const errorCode = options.errorCode ?? 'RUST_BIN_SOURCE_REFUSED'
  const nothingDoneMessage =
    options.nothingDoneMessage ?? 'Nothing was built or run.'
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
  if (joined.length > maxChars)
    throw new StudyError(
      errorCode,
      `The redacted CLI arguments preview (${joined.length} characters) exceeds the ${maxChars}-character confirmation dialog limit; shorten the arguments so the learner can inspect every argument in full before confirming. ${nothingDoneMessage}`,
      undefined,
      undefined,
      undefined,
      {
        reason: 'args-preview-too-long',
        sideEffects: 'none',
        maxChars,
      },
    )
  return `, ${args.length} argument${args.length === 1 ? '' : 's'} ${joined}`
}

/**
 * Formats EVERY declared CLI argument of a `rust-bin` run into a complete, boundary-preserving, secret-redacted preview clause for the learner confirmation modal, refusing declarations whose redacted preview cannot be displayed in full.
 *
 * Why it exists: preserves the `rust-bin` helper signature and `RUST_BIN_SOURCE_REFUSED` contract on top of {@link formatCliArgsForModal}.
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
  return formatCliArgsForModal(args, hideRoots, {
    maxChars: RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS,
    errorCode: 'RUST_BIN_SOURCE_REFUSED',
    nothingDoneMessage: 'Nothing was built or run.',
  })
}
