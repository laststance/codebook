import {
  REDACTION_MASK,
  RUST_BIN_MODAL_ARGS_PREVIEW_MAX_CHARS,
} from '../constants'
import { StudyError, type ErrorCode } from '../errors'

import { hasSecretShape } from './hasSecretShape'
import { createCliArgSanitizer } from './maskRustBinArgValues'
import { redactSecretText } from './redactSecretText'
import { splitAtOptionNames } from './splitAtOptionNames'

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

/** Counts the words of a text. @example countWords('a b') // => 2 */
function countWords(text: string): number {
  return text.trim().split(/\s+/).length
}

/** Hides the secrets of a part of an argument, with one mask for each word that is gone: nothing disappears unseen from what the learner allows. @example hideWordByWord('=abc delete all', hide) // => '=[masked] [masked] [masked]' */
function hideWordByWord(
  part: string,
  hideSecrets: (text: string) => string,
): string {
  const shown = redactSecretText(hideSecrets(part))
  const goneWords = Math.max(0, countWords(part) - countWords(shown))
  return shown.replace(
    REDACTION_MASK,
    REDACTION_MASK + ` ${REDACTION_MASK}`.repeat(goneWords),
  )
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
 * Why it exists: the learner must inspect every argument they authorize before clicking `Run once`; silently truncating an argument list would let an early long argument hide a trailing option that changes what the script or binary does. Only what {@link createCliArgSanitizer} hides on every other surface is hidden here, and never the name of an option.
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
  // The rule of every other surface: what reads `[masked]` in the output and the replay reads so here.
  const hideSecrets = createCliArgSanitizer(hideRoots, args)
  const tokens = args.map((arg) => {
    const shown = splitAtOptionNames(arg)
      .map((part, index) =>
        // A short secret can also be a part of an option's name, which stays whole.
        index % 2 === 1 && !hasSecretShape(part)
          ? part
          : hideWordByWord(hideRoots(part), hideSecrets),
      )
      .join('')
    // Without quotation marks, a hidden argument is told from one that is the word itself.
    return shown === REDACTION_MASK && arg !== REDACTION_MASK
      ? shown
      : formatModalJsonLiteral(shown)
  })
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
