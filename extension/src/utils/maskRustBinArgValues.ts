import type { KnownValueMask } from './captureProcessOutput'
import { expandLearnerSecretForms } from './expandLearnerSecretForms'
import { hasSecretShape } from './hasSecretShape'
import { isSecretName } from './isSecretName'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { maskRunSecrets } from './maskRunSecrets'
import { redactSecretText } from './redactSecretText'

/** The name of a flag or of a value: `token`, `api-key`, `db.password`. One grammar for every form below, so a flag that is known with `=` is known without it too. */
const NAME = '[A-Za-z0-9_][\\w.-]*'

/** Matches a long CLI flag with an inline value (`--api-key=secret` or `--token:secret`), using `/s` so Unicode line separators (U+2028/U+2029) stay matched. */
export const RUST_BIN_LONG_FLAG_ASSIGNMENT = new RegExp(
  `^(--${NAME})([=:])(.*)$`,
  's',
)

/** Matches a standalone long CLI flag (`--api-key`, `--db.password`). */
export const RUST_BIN_STANDALONE_LONG_FLAG = new RegExp(`^--(${NAME})$`)

/** Matches a name with the sign that gives it a value, anywhere in an argument: `--token=abc`, `--env=API_KEY=abc`, `X-Api-Key: abc`, `{"token":"abc"}`. The two colons of a Rust path (`session::restores`) give none. */
const NAMED_VALUE = new RegExp(`(${NAME})["']?[ \\t]*(?:=|:(?!:))[ \\t]*`, 'g')

/** Matches a flag that can take the next argument as its value: `--token`, `-password`. */
const STANDALONE_FLAG = new RegExp(`^--?(${NAME})$`)

/** Matches a one-letter flag with its value attached: `-kVALUE`. */
const ATTACHED_VALUE = /^-[A-Za-z](.+)$/s

/** What stands between the signs that divide names from values in an argument: `Bearer` and `abc` in `Bearer abc`, the password an address holds before its `@`. */
const PIECE = /[^\s=:,;&?"'`{}()[\]<>@]+/g

/** A shorter piece says too little to be masked by itself, and would blank ordinary words all over the output. */
const SECRET_PIECE_MIN_CHARS = 4

/**
 * Checks whether a long flag name (without leading `--`) names a secret field via {@link isSecretName}.
 *
 * @param flagName - Flag name with leading `--` removed.
 * @returns `true` when values associated with this flag must always be masked.
 */
export function isRustBinSecretFlagName(flagName: string): boolean {
  return isSecretName(flagName)
}

/** Lists the pieces of a text that are long enough to be masked alone. @example piecesOf('Bearer abcd') // => ['Bearer', 'abcd'] */
function piecesOf(text: string): string[] {
  return (text.match(PIECE) ?? []).filter(
    (piece) => piece.length >= SECRET_PIECE_MIN_CHARS,
  )
}

/** Gives what follows the first secret name in an argument, up to its end: where the value ends depends on the program. @example textAfterSecretName('--env=API_KEY=abc') // => 'abc' */
function textAfterSecretName(arg: string): string {
  for (const match of arg.matchAll(NAMED_VALUE))
    if (isSecretName(match[1] ?? ''))
      return arg.slice(match.index + match[0].length)
  return ''
}

/** Lists the pieces of an argument that look like a credential, or that {@link redactSecretText} takes out of it, with the value attached to a one-letter flag. @example shapedPieces(`https://ada:${word}@host`) // => ['plain-word'] */
function shapedPieces(arg: string): string[] {
  const redacted = redactSecretText(arg)
  const [, attached = ''] = ATTACHED_VALUE.exec(arg) ?? []
  return [
    ...piecesOf(arg).filter(
      (piece) => hasSecretShape(piece) || !redacted.includes(piece),
    ),
    ...(hasSecretShape(attached) ? [attached] : []),
  ]
}

/**
 * Lists every text of one argument that must not be shown: the argument itself when a secret flag stands before it or its shape says secret, and each secret in it by itself, because a program takes it out of the argument (`--env=API_KEY=abc`, `Authorization: Bearer abc`).
 * Called by {@link secretArgumentValues}.
 * @param arg - The argument.
 * @param isSecretWhole - Whether the argument before it is a secret flag.
 * @example secretTextsOf('Authorization: Bearer abcd', false) // => ['Bearer abcd', 'Bearer', 'abcd']
 */
function secretTextsOf(arg: string, isSecretWhole: boolean): string[] {
  const named = textAfterSecretName(arg)
  const texts = [named, ...piecesOf(named)]
  if (hasSecretShape(arg)) texts.push(arg, ...shapedPieces(arg))
  // After `--token`, even `--key=abc` is a value: the program may take it whole, or what follows its sign.
  if (isSecretWhole)
    texts.push(arg, arg.slice(arg.search(/[=:]/) + 1), ...piecesOf(arg))
  return texts
}

/** Says whether an argument is a flag whose value, the next argument, is a secret. @example announcesSecret('--token') // => true */
function announcesSecret(arg: string): boolean {
  return isSecretName(STANDALONE_FLAG.exec(arg)?.[1] ?? '')
}

/**
 * Picks the values among a program's arguments that are secrets by the name of their flag (`--token abc`, `--password=abc`, `API_KEY=abc`), also inside an argument (`--env=API_KEY=abc`), or by their shape ({@link hasSecretShape}).
 *
 * Why only these: what a program does depends on its arguments, and an argument is often what the learner asks about (`nub run gret`), so every other one stays readable in values, output and replay. A value that is only an ordinary word, given in an ordinary place, cannot be told from a secret; the learner sees it in the confirmation.
 * Called by {@link expandCliArgMaskValues} for the runs of `rust-bin`, `node-script` and `bash-script`.
 *
 * @param args - The declared arguments.
 * @returns The values to mask.
 * @example
 * ```ts
 * secretArgumentValues(['run', 'gret', '--token', 'tok-123', '--fast']) // => Set { 'tok-123' }
 * ```
 */
function secretArgumentValues(args: readonly string[]): ReadonlySet<string> {
  const values = new Set<string>()
  let isSecretNext = false
  for (const arg of args) {
    // Whether `--` ends the wait of a secret flag depends on the program's parser: the argument after it is masked in either case.
    if (arg === '--') continue
    for (const text of secretTextsOf(arg, isSecretNext)) values.add(text)
    isSecretNext = announcesSecret(arg)
  }
  values.delete('')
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
 * @returns Expanded set of raw and root-hidden sensitive argument values.
 * @example
 * ```ts
 * expandCliArgMaskValues((t) => t.replace('/repo', '<workspace>'), ['--token', '/repo/secret'])
 * // => Set { '/repo/secret', '<workspace>/secret' }
 * ```
 */
function expandCliArgMaskValues(
  hideRoots: (text: string) => string,
  args: readonly string[],
  extraValues: readonly string[] = [],
): ReadonlySet<string> {
  const combined = new Set(secretArgumentValues(args))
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
 * @param onWithheld - Callback invoked if streaming output holdback discards bytes.
 * @returns Pre-spawn mask bundle, or `undefined` when no argument values require masking.
 * @example
 * ```ts
 * const mask = createCliArgKnownValueMask((t) => t, ['--token', 'tok-99'], () => {})
 * mask?.maskText('echo tok-99') // => 'echo [masked]'
 * ```
 */
export function createCliArgKnownValueMask(
  hideRoots: (text: string) => string,
  args: readonly string[],
  onWithheld: (bytes: number) => void,
  extraValues: readonly string[] = [],
): CliArgKnownValueMask | undefined {
  const values = expandCliArgMaskValues(hideRoots, args, extraValues)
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
 * Creates a text sanitizer that hides private roots and masks every secret CLI argument value ({@link secretArgumentValues}) — including both raw and root-hidden forms, plus JSON-, URL-, and HTML-escaped forms via {@link maskLearnerSecretText}.
 *
 * Why it exists: shared by the history sinks and run sanitizers of `rust-bin`, `bash-script` and `node-script`, so one rule about arguments governs every profile.
 * Called by {@link createRustBinArgSanitizer}, {@link OwnedBashScriptRun}, and the history of `bash-script` and `node-script`.
 *
 * @param hideRoots - Existing private-root sanitizer for the run.
 * @param args - Confirmed CLI arguments.
 * @returns Combined idempotent text sanitizer.
 * @example
 * ```ts
 * const sanitize = createCliArgSanitizer((t) => t, ['lookup', '--token', 'tok-482910'])
 * sanitize('lookup with tok-482910') // => 'lookup with [masked]'
 * ```
 */
export function createCliArgSanitizer(
  hideRoots: (text: string) => string,
  args: readonly string[],
): (text: string) => string {
  const expanded = expandCliArgMaskValues(hideRoots, args)
  if (expanded.size === 0) return hideRoots
  return (text: string): string =>
    maskLearnerSecretText(hideRoots(text), expanded)
}

/**
 * Creates a text sanitizer that hides private roots and masks every secret `rust-bin` CLI argument value ({@link secretArgumentValues}) — including both raw and root-hidden forms, plus JSON-, URL-, and HTML-escaped forms via {@link maskLearnerSecretText}.
 *
 * @param hideRoots - Existing private-root sanitizer for the run.
 * @param args - Confirmed `rust-bin` CLI arguments.
 * @returns Combined idempotent text sanitizer.
 * @example
 * const sanitize = createRustBinArgSanitizer((t) => t, ['lookup', '--token', 'tok-482910'])
 * sanitize('lookup with tok-482910') // => 'lookup with [masked]'
 */
export function createRustBinArgSanitizer(
  hideRoots: (text: string) => string,
  args: readonly string[],
): (text: string) => string {
  return createCliArgSanitizer(hideRoots, args)
}
