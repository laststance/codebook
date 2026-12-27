import type { KnownValueMask } from './captureProcessOutput'
import { expandLearnerSecretForms } from './expandLearnerSecretForms'
import { hasSecretShape } from './hasSecretShape'
import { isSecretArgumentName } from './isSecretArgumentName'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { maskRunSecrets } from './maskRunSecrets'
import { redactSecretText } from './redactSecretText'
import { splitAtOptionNames } from './splitAtOptionNames'

/** The name of a flag or of a value: `token`, `api-key`, `db.password`. One grammar for every form below, so a flag that is known with `=` is known without it too. */
const NAME = '[A-Za-z0-9_][\\w.-]*'

/** Matches a name with the sign that gives it a value, anywhere in an argument: `--token=abc`, `--env=API_KEY=abc`, `X-Api-Key: abc`, `{"token":"abc"}`, `password[]=abc`. In front, it keeps the sign of a flag, or that before a parameter of an address. */
const NAMED_VALUE = new RegExp(
  `((?<![\\w.-])(?:--?|/)|[?&])?(${NAME})[^\\w\\s=:]{0,4}[ \\t]*(=|:+)`,
  'g',
)

/** Matches a flag and the blank before its value inside one argument, which holds a whole command: `run -- --token abc`. */
const FLAG_BEFORE_VALUE = new RegExp(
  `(?<![\\w.-])--?(?!no-)(${NAME})\\s+(?=\\S)`,
  'g',
)

/** Matches a flag that can take the next argument as its value: `--token`, `-password`. One that begins with `no-` switches something off and takes none. */
const STANDALONE_FLAG = new RegExp(`^--?(?!no-)(${NAME})$`)

/** Matches a one-letter flag with its value attached: `-kVALUE`. */
const ATTACHED_VALUE = /^-[A-Za-z](\S+)/

/** Matches the value of an address's parameter, which its next parameter or its fragment ends. */
const PARAMETER_VALUE = /^[^&#\s]*/

/** Matches a value that begins with a quote and ends with its closing one, which an outer command can have escaped (`\"a b\"`). */
const QUOTED_VALUE = /^\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|\\(["']).*?\\\1)(?!\w)/s

/** Matches a word as a shell reads it: up to the first blank that is neither escaped nor in quotes. Quotes around an option are those of the command around it. */
const SHELL_WORD = /^(?:\\.|"(?:\\.|(?!\s-)[^"\\])*"|'(?:(?!\s-)[^'])*'|\S)+/s

/** What stands between the signs that divide names from values in an argument: `Bearer` and `abc` in `Bearer abc`, the password an address holds before its `@`. */
const PIECE = /[^\s=:,;&?"'`{}()[\]<>@]+/g

/** A shorter piece says too little to be masked by itself, and would blank ordinary words all over the output. */
const SECRET_PIECE_MIN_CHARS = 4

/** Lists the pieces of a text that are long enough to be masked alone. @example piecesOf('Bearer abcd') // => ['Bearer', 'abcd'] */
function piecesOf(text: string): string[] {
  return (text.match(PIECE) ?? []).filter(
    (piece) => piece.length >= SECRET_PIECE_MIN_CHARS,
  )
}

/** Says whether a name counts secrets instead of holding one: its last word stands in the plural, and its value begins with a whole number. @example countsSecrets('max-tokens', '4096') // => true */
function countsSecrets(name: string, value: string): boolean {
  return (
    /^\d+(?!\S)/.test(value) &&
    /s$/i.test(name) &&
    isSecretArgumentName(name.slice(0, -1))
  )
}

/** Says whether a name with the sign before it announces a secret, also behind the letter of a flag it is attached to (`-Dpassword`). */
function isSecretBeforeSign(name: string, mark: string): boolean {
  return (
    isSecretArgumentName(name) ||
    (mark === '-' && isSecretArgumentName(name.slice(1)))
  )
}

/** Says whether two colons divide the parts of a Rust path (`session::restores`). Behind the sign of a flag, or a name no Rust item can have, they begin a value (`--password::abc`). */
function isRustPath(name: string, mark: string, sign: string): boolean {
  return sign.length > 1 && mark === '' && /^\w+$/.test(name)
}

/** Gives the word a command goes on with, its quotes included; empty where a blank stands first. @example wordOf('"a b" --fast') // => '"a b"' */
function wordOf(rest: string): string {
  return (QUOTED_VALUE.exec(rest) ?? SHELL_WORD.exec(rest))?.[0] ?? ''
}

/**
 * Gives the value that begins in an argument, up to where its end is certain: its closing quote, the next parameter of an address, or, in an argument that holds a whole command, the end of the word. Elsewhere only the program knows the end, and the value goes on to the end of the argument.
 * @param rest - What follows the sign of the name.
 * @param mark - What stands before the name.
 * @param before - What stands before that; a word there says that the argument is a command.
 * @example valueIn('abc --fast', '--', 'run ') // => 'abc'
 */
function valueIn(rest: string, mark: string, before: string): string {
  if (/[?&]/.test(mark)) return PARAMETER_VALUE.exec(rest)?.[0] ?? ''
  const isCommand = /\S\s/.test(before)
  const word = isCommand || QUOTED_VALUE.test(rest) ? wordOf(rest) : ''
  return word || rest
}

/** Lists the texts a value is known by: as it stands, as a shell hands it on, without the signs around it, and its longer pieces. @example formsOf('"a b";') // => ['"a b";', 'a b;', 'a b'] */
function formsOf(text: string): string[] {
  const value = text.trim()
  return [
    value,
    value.replace(/\\(.)|["']/gs, '$1'),
    value.replace(/^["'`([{]+|["'`)\]};,]+$/g, ''),
    ...piecesOf(value),
  ]
}

/** Lists the texts to mask of a value that may hold more than the secret: every word but the names of options, which the learner must see. @example textsOfValue('=abcd --delete-all src/lib') // => ['abcd', 'abcd', 'abcd', 'abcd', '', 'src/lib'] */
function textsOfValue(text: string): string[] {
  const [first = '', ...rest] = splitAtOptionNames(text)
  const behindOptions = rest.filter((_, index) => index % 2 === 1)
  const value = first.replace(/^[=:]/, '')
  return [
    // Quotes and commas right before an option belong to the command.
    ...formsOf(rest.length > 0 ? value.replace(/["'`([{,\s]+$/, '') : value),
    ...behindOptions.flatMap((part) => [
      /^[=:]+(\S+)/.exec(part)?.[1] ?? '',
      ...piecesOf(part),
    ]),
  ]
}

/** Lists what follows each secret name in an argument. @example textsAfterNames('run --token=abc --fast') // => ['abc', 'abc', 'abc'] */
function textsAfterNames(arg: string): string[] {
  return [...arg.matchAll(NAMED_VALUE)].flatMap((match) => {
    const [matched, mark = '', name = '', sign = ''] = match
    if (isRustPath(name, mark, sign) || !isSecretBeforeSign(name, mark))
      return []
    const rest = arg.slice(match.index + matched.length)
    const value = valueIn(rest, mark, arg.slice(0, match.index))
    return countsSecrets(name, value) ? [] : textsOfValue(`=${value}`)
  })
}

/** Lists what follows each secret flag of a command that is one argument: the next word. @example textsAfterFlags('run --token abc --fast') // => ['abc', 'abc', 'abc'] */
function textsAfterFlags(arg: string): string[] {
  return [...arg.matchAll(FLAG_BEFORE_VALUE)].flatMap((match) => {
    const [matched, name = ''] = match
    const word = wordOf(arg.slice(match.index + matched.length))
    if (!isSecretArgumentName(name) || countsSecrets(name, word)) return []
    return textsOfValue(word)
  })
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
 * Lists every text of one argument that must not be shown: the argument itself when a secret flag stands before it, and each secret in it by itself, because a program takes it out of the argument (`--env=API_KEY=abc`, `Authorization: Bearer abc`). What stands around a secret stays readable, such as the host of a database address or the options of a command: the learner agrees to it.
 * Called by {@link secretArgumentValues}.
 * @param arg - The argument.
 * @param secretFlag - The name of the secret flag before it; empty without one.
 * @example secretTextsOf('--token=abcd', '') // => ['abcd', 'abcd', 'abcd', 'abcd']
 */
function secretTextsOf(arg: string, secretFlag: string): string[] {
  const texts = [...textsAfterNames(arg), ...textsAfterFlags(arg)]
  if (hasSecretShape(arg)) {
    const pieces = shapedPieces(arg)
    // A whole word only when no piece says by itself where the secret is.
    texts.push(
      ...(pieces.length > 0
        ? pieces
        : arg.split(/\s+/).filter((word) => hasSecretShape(word))),
    )
  }
  // After `--token`, the program may take `ada:abc` whole, or what follows its sign.
  if (secretFlag && !countsSecrets(secretFlag, arg)) {
    const [first = ''] = splitAtOptionNames(arg)
    const behindSign = first.slice(first.search(/[=:]/) + 1).trim()
    texts.push(...textsOfValue(arg), behindSign)
  }
  return texts
}

/** Gives the name of a flag whose value, the next argument, is a secret; empty for every other argument. @example secretFlagOf('--token') // => 'token' */
function secretFlagOf(arg: string): string {
  const name = STANDALONE_FLAG.exec(arg)?.[1] ?? ''
  return isSecretArgumentName(name) ? name : ''
}

/**
 * Picks the values among a program's arguments that are secrets by the name of their flag (`--token abc`, `--password=abc`, `API_KEY=abc`), also inside an argument (`--env=API_KEY=abc`, `run -- --token abc`), or by their shape ({@link hasSecretShape}).
 *
 * Why only these: what a program does depends on its arguments, and an argument is often what the learner asks about (`nub run gret`), so every other one stays readable in the confirmation, in values, output and replay. A value that is only an ordinary word, given in an ordinary place, cannot be told from a secret; the learner sees it in the confirmation.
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
  let secretFlag = ''
  for (const arg of args) {
    // Whether `--` ends the wait of a secret flag depends on the program's parser: the argument after it is masked in either case.
    if (arg === '--') continue
    for (const text of secretTextsOf(arg, secretFlag)) values.add(text)
    secretFlag = secretFlagOf(arg)
  }
  values.delete('')
  return values
}

/** Bare root replacement tokens produced by `createRootHider` that must never themselves be added to the sensitive-value mask set. */
const ROOT_PLACEHOLDERS = new Set(['<workspace>', '~', '<storage>'])

/**
 * Adds to secret values what they read as once private roots are hidden (`<workspace>/...`, `~/...`), and keeps bare root placeholders out.
 *
 * Why it exists: output pipelines hide private roots before known-value masking runs, so a sensitive path-like value (e.g. `/repo/secret-arg`) must be masked in both raw and `<workspace>/secret-arg` forms.
 * Called by {@link expandCliArgMaskValues} for arguments and by {@link PhpRunSecrets} for the settings of a project.
 *
 * @param hideRoots - Existing private-root sanitizer for the run.
 * @param values - The secret values.
 * @returns The values and their root-hidden forms.
 * @example withRootHiddenForms((t) => t.replace('/repo', '<workspace>'), new Set(['/repo/secret'])) // => Set { '/repo/secret', '<workspace>/secret' }
 */
export function withRootHiddenForms(
  hideRoots: (text: string) => string,
  values: ReadonlySet<string>,
): Set<string> {
  const expanded = new Set(values)
  for (const value of values) {
    const hidden = hideRoots(value)
    // Add root-hidden variants (e.g. `/repo/secret` -> `<workspace>/secret`) without ever masking bare root placeholders themselves.
    if (hidden && hidden !== value && !ROOT_PLACEHOLDERS.has(hidden))
      expanded.add(hidden)
  }
  return expanded
}

/**
 * Expands sensitive CLI argument values with their root-hidden forms ({@link withRootHiddenForms}).
 *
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
  return withRootHiddenForms(hideRoots, combined)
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
 * Why it exists: shared by the history sinks, the run sanitizers and the confirmation of `rust-bin`, `bash-script` and `node-script`, so one rule about arguments governs every profile and every surface.
 * Called by {@link createRustBinArgSanitizer}, {@link formatCliArgsForModal}, {@link OwnedBashScriptRun}, and the history of `bash-script` and `node-script`.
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
