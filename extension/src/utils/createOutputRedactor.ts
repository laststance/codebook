import {
  OUTPUT_REDACTION_BEGIN_HEADER_LIMIT_CHARS,
  OUTPUT_REDACTION_BLOCK_DROP_LIMIT_CHARS,
  OUTPUT_REDACTION_CARRY_CHARS,
  OUTPUT_REDACTION_END_MARKER_TAIL_CHARS,
  OUTPUT_REDACTION_FIRST_WORD_HOLD_CHARS,
  OUTPUT_REDACTION_HOLD_LIMIT_CHARS,
  OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS,
  OUTPUT_REDACTION_TOKEN_DROP_TAIL_CHARS,
  REDACTION_MASK,
} from '../constants'

import { controlSequencesOf } from './controlSequencesOf'
import { isSecretName, type SecretNameTest } from './isSecretName'
import {
  maskSecretShapesInOutput,
  startsWithCredential,
} from './maskSecretShapesInOutput'
import { JSON_OR_PLAIN_SLASH, redactSecretText } from './redactSecretText'
import { maskShapedLiterals, type ShapedLiteralsCarry } from './secretShapes'
import { secretStartBoundary } from './secretStartBoundary'

/** One channel's streaming redactor: feed chunks to `write`, call `end` once at the stream's end. */
type OutputRedactor = {
  /** Returns the redacted text that is safe to release now. */
  write(text: string): string
  /** The text that waits to be judged, as written; none while the rest of a dropped token, line or key block is left out. */
  waiting(): string
  /** Releases whatever is still held, a possible secret masked. */
  end(): string
}

/** A private-key block's header and end markers; the label words are bounded, so a crafted run of labels cannot make the search backtrack quadratically. */
const PRIVATE_KEY_BEGIN =
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z0-9 ]{0,40}-----/
const PRIVATE_KEY_END =
  /-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z0-9 ]{0,40}-----/
/** A BEGIN marker whose label has not been closed yet, at the start of the held text. */
const UNFINISHED_BEGIN_AT_START = /^-----BEGIN(?![A-Z0-9 ]{0,100}-----)/
/** A BEGIN marker at the end of the held text whose label has not been closed yet: nothing after it, or a blank and label words only. */
const BEGIN_LABEL_OPEN_AT_END = /-----BEGIN(?: [A-Z0-9 ]{0,100})?$/
/** A complete BEGIN header, its label captured. */
const BEGIN_HEADER = /^-----BEGIN ([A-Z0-9 ]{0,100})-----/
/**
 * Where a secret this contract masks starts, anchored exactly as {@link redactSecretText} anchors it (a terminal escape sequence's end counts as a word's start, {@link secretStartBoundary}), or a URL whose authority has not ended (its password may still follow); the URL scheme is bounded to 32 characters so a long run cannot make the search quadratic.
 * A held run containing one is a possible secret: it fails closed when it outgrows the hold, and the stream's end masks it from that start on.
 */
const SECRET_START = new RegExp(
  `eyJ[A-Za-z0-9_-]|[Bb][Ee][Aa][Rr][Ee][Rr][ \\t]|[A-Za-z][A-Za-z0-9+.-]{0,31}:(?:${JSON_OR_PLAIN_SLASH}){2}[^\\s/@]*(?::|$)|${secretStartBoundary('[A-Za-z0-9]')}(?:sk-|[sr]k_|gh[pousr]_|github_pat_|xox[abprs]-|npm_|AIza)|${secretStartBoundary('[A-Z0-9]')}A(?:KI|SI)A|-----BEGIN`,
)

/** A complete terminal escape sequence anchored at both ends, matching {@link secretStartBoundary}: a control sequence ending in `[@-~]` or a two-part escape ending in `[0-~]`. */
const COMPLETE_SEQUENCE =
  /^(?:(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]|\u001B[ -/]*[0-~])$/

/** A terminal escape sequence that has not reached its final character: its introducer (`ESC [` or U+009B for a control sequence, `ESC` for a two-part escape), then only parameter and intermediate characters. A blank is an intermediate, so the word rule alone can cut such a sequence. */
const UNFINISHED_SEQUENCE = /^(?:(?:\u001B\[|\u009B)[0-?]*[ -/]*|\u001B[ -/]*)$/

/** What a trailing line without its break may still become once the rest of it arrives: a Cookie or Authorization value (an `=`, a `;`, a quote that opens a printed list element, the words themselves). Such a line waits for its break, so a pair or an element split over writes is judged whole. */
const PARTIAL_LINE_MAY_BE_SHAPED =
  /['"`=;]|authoriz|cookie|^\s*(?:basic|negotiate|ntlm|token|digest)\b/i

/** The Cookie and Authorization words that mark a line as a credential header, wherever they stand in it. */
const CREDENTIAL_LABEL_WORD = /cookie|authoriz/i

/** The header labels whose first letters a chunk boundary can cut (`Coo` + `kie:`), in lowercase; matched at a word start, which a hyphen also is (`X-Cookie`). */
const CREDENTIAL_LABEL_WORDS: readonly string[] = [
  'cookie',
  'set-cookie',
  'authorization',
  'proxy-authorization',
]

/** The Authorization schemes that start a line which is a credential by itself, in lowercase. `Bearer` is left out: as the last word it waits like any word, and its token waits by {@link precedingBearerStart}. */
const CREDENTIAL_SCHEME_WORDS: readonly string[] = [
  'basic',
  'negotiate',
  'ntlm',
  'token',
  'digest',
]

/** A line's trailing letters and hyphens are read back no further than the longest label. */
const LONGEST_LABEL_CHARS = Math.max(
  ...CREDENTIAL_LABEL_WORDS.map((label) => label.length),
)

/** A line no private-key body can be: it holds a character outside base64 and whitespace. */
const NOT_KEY_BODY = /[^A-Za-z0-9+/=\s]/

/**
 * Finds where the last line of a text starts: right after its last line break, a newline or a lone carriage return (a progress line rewrites itself with one and is complete at it).
 * @param text - The text seen so far.
 * @returns The index of the last line's first character; `0` without a break, `text.length` when the text ends in one.
 * @example
 * lastLineStart('a=1\nb=2') // => 4
 * lastLineStart('[==>  ] 40%\r') // => 12
 */
function lastLineStart(text: string): number {
  return Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r')) + 1
}

/**
 * Says whether a text is the first letters, or all, of one of the words.
 * Called by {@link endsInLabelStart} and {@link mayBecomeShapedLine}.
 * @param words - Lowercase words.
 * @param candidate - A text in lowercase.
 * @returns `true` for a non-empty text that is a prefix of one of the words.
 * @example startsAnyWord(['cookie'], 'coo') // => true
 */
function startsAnyWord(words: readonly string[], candidate: string): boolean {
  return candidate !== '' && words.some((word) => word.startsWith(candidate))
}

/**
 * Says whether a line ends in the first letters of a Cookie or Authorization label, so the next chunk may complete it.
 * Why: `[info] Coo` + `kie: sid=…` is one header; the line shows no quote, `=`, `;` or label word yet, so nothing else holds it. A single trailing letter holds the line only when it can begin a label (`c`, `a`, `s` or `p`, so `request headers -> C` waits and a leak of `ookie: sid=…` is closed, at the cost of a prompt such as `Option C` waiting for the next write); a letter that begins no label (`Type X`) is released at once. Called by {@link mayBecomeShapedLine}.
 * @param line - The text after the last line break.
 * @returns `true` when its trailing letters and hyphens, or what follows a hyphen in them, begin `cookie`, `set-cookie`, `authorization` or `proxy-authorization` in any letter case.
 * @example
 * endsInLabelStart('request headers -> C') // => true
 * endsInLabelStart('x-api-Authori') // => true
 * endsInLabelStart('Type X') // => false
 * endsInLabelStart('compiled 12 modules') // => false
 */
function endsInLabelStart(line: string): boolean {
  let runStart = line.length
  // Read back over the trailing letters and hyphens by hand, no further than the longest label: a long word is not rescanned from every letter.
  while (
    runStart > 0 &&
    line.length - runStart < LONGEST_LABEL_CHARS &&
    /[A-Za-z-]/.test(line.charAt(runStart - 1))
  )
    runStart--
  const words = line.slice(runStart).toLowerCase().split('-')
  // A label starts the run or follows a hyphen in it.
  return words.some((_word, position) =>
    startsAnyWord(CREDENTIAL_LABEL_WORDS, words.slice(position).join('-')),
  )
}

/**
 * Says whether a text is one word of at most {@link OUTPUT_REDACTION_FIRST_WORD_HOLD_CHARS} characters, with or without indentation.
 * Called by {@link mayBecomeShapedLine}.
 * @param partialLine - The text after the last line break.
 * @returns `true` for a short run of non-blank characters that nothing follows.
 * @example
 * isOneShortWord('  loading') // => true
 * isOneShortWord('server ready') // => false
 */
function isOneShortWord(partialLine: string): boolean {
  const word = partialLine.trimStart()
  return (
    word !== '' &&
    partialLine.length <= OUTPUT_REDACTION_FIRST_WORD_HOLD_CHARS &&
    !/\s/.test(word)
  )
}

/**
 * Says whether an unfinished line may still become a Cookie or Authorization line once the rest of it arrives.
 * Why: such a line waits as a whole for its break, so a pair, a label or an element split over writes is judged together; called by {@link shapedLineHoldStart}. Any other unfinished line is not held whole by this rule (its words up to the last blank release at once, and only its last word waits in {@link holdStart}).
 * @param partialLine - The text after the last line break.
 * @returns `true` when it holds a quote, `=` or `;`, a Cookie or Authorization word or scheme ({@link PARTIAL_LINE_MAY_BE_SHAPED}), when it ends in the first letters of a header label ({@link endsInLabelStart}), or when its only word begins an Authorization scheme or is a secret cookie name that an `=` may follow.
 * @example
 * mayBecomeShapedLine('port=3000') // => true
 * mayBecomeShapedLine('[info] Coo') // => true
 * mayBecomeShapedLine('Bas') // => true
 * mayBecomeShapedLine('sid') // => true
 * mayBecomeShapedLine('loading') // => false
 * mayBecomeShapedLine('server ready') // => false
 */
function mayBecomeShapedLine(
  partialLine: string,
  namesSecret: SecretNameTest,
): boolean {
  if (PARTIAL_LINE_MAY_BE_SHAPED.test(partialLine)) return true
  if (endsInLabelStart(partialLine)) return true
  if (!isOneShortWord(partialLine)) return false
  const word = partialLine.trimStart()
  return (
    startsAnyWord(CREDENTIAL_SCHEME_WORDS, word.toLowerCase()) ||
    namesSecret(word)
  )
}

/**
 * Finds where the non-whitespace word containing `cutIndex` begins: right after the nearest whitespace character before `cutIndex`, or `0` when none precedes it.
 * Why: a token, URL userinfo password or query value holds no whitespace, so walking back to its word start ensures a hold cut never splits a credential across two writes (`using g` + `hp_…`, a URL password holding `-----BEGIN`); called by {@link holdStart} and {@link expandToWholeToken}. Read back by hand so a long run is scanned once from `cutIndex`.
 * @param text - Held text plus the new chunk.
 * @param cutIndex - Candidate cut position in `text`.
 * @returns The index right after the nearest whitespace before `cutIndex`, `0` when none precedes it, or `cutIndex` when `text` has whitespace right before `cutIndex`.
 * @example
 * wordStartAt('using g', 7) // => 6
 * wordStartAt('Continue? ', 10) // => 10
 */
function wordStartAt(text: string, cutIndex: number): number {
  let index = cutIndex
  while (index > 0 && !/\s/.test(text.charAt(index - 1))) index--
  return index
}

/**
 * Finds where the unfinished last line starts when it may still become a Cookie or Authorization line ({@link mayBecomeShapedLine}), so the whole line waits for its break (at most the hold limit).
 * Called by {@link holdStart}.
 * @param text - Held text plus the new chunk.
 * @returns The last line's start, or `text.length` when that line may not become one or the text ends in a break.
 * @example
 * shapedLineHoldStart('ok\n[info] Coo') // => 3
 * shapedLineHoldStart('ok\nloading') // => 10
 */
function shapedLineHoldStart(
  text: string,
  namesSecret: SecretNameTest,
): number {
  const lineStart = lastLineStart(text)
  return lineStart < text.length &&
    mayBecomeShapedLine(text.slice(lineStart), namesSecret)
    ? lineStart
    : text.length
}

/**
 * Finds where a private-key block that has not ended starts: a BEGIN marker whose label is still unfinished, or a private-key header without its END marker yet.
 * Called by {@link holdStart}; the block waits from its BEGIN marker until its END marker arrived (an oversized one is dropped, see {@link dropBlockChunk}).
 * @param text - Held text plus the new chunk.
 * @returns The BEGIN marker's index, or `text.length` when no block is open.
 * @example
 * keyBlockHoldStart('ok -----BEGIN PRIV') // => 3
 * keyBlockHoldStart('ok -----BEGIN CERTIFICATE-----\nQUJD') // => 35
 */
function keyBlockHoldStart(text: string): number {
  const begin = text.lastIndexOf('-----BEGIN')
  if (begin === -1) return text.length
  const fromBegin = text.slice(begin)
  const header = BEGIN_HEADER.exec(fromBegin)
  if (header === null) return /\n/.test(fromBegin) ? text.length : begin
  const isOpenPrivateKey =
    (header[1] ?? '').includes('PRIVATE KEY') &&
    !PRIVATE_KEY_END.test(fromBegin)
  return isOpenPrivateKey ? begin : text.length
}

/**
 * Finds the last terminal escape sequence introducer (`ESC` or U+009B) strictly before `end`.
 * Called by {@link unfinishedSequenceStart} and {@link endsWithSequence}.
 * @param text - The text to inspect.
 * @param end - Exclusive upper index to search before.
 * @returns The introducer's index, or `-1` when none precedes `end`.
 * @example lastSequenceIntroducer('ok \u001b[32m', 8) // => 3
 */
function lastSequenceIntroducer(text: string, end: number): number {
  if (end <= 0) return -1
  return Math.max(
    text.lastIndexOf('\u001b', end - 1),
    text.lastIndexOf('\u009b', end - 1),
  )
}

/**
 * Finds where a terminal escape sequence that a text cuts off begins: from its last introducer up to `end` the text holds only the introducer, parameters and intermediates ({@link UNFINISHED_SEQUENCE}), so the final character is still to come.
 * Why: a token right after a sequence reads as starting a word only when the sequence is seen whole ({@link secretStartBoundary}); a blank inside the sequence would otherwise end the word there, and a cut inside it would leave the token after a bare letter. Called by {@link cutOutsideSequence} and {@link tokenDropSequenceFrom}.
 * @param text - The text.
 * @param end - Where the text is cut.
 * @returns The introducer's index, or `undefined` when no sequence is cut off at `end`.
 * @example
 * unfinishedSequenceStart('ok \u001b[ ', 6) // => 3
 * unfinishedSequenceStart('ok \u001b[2 q', 7) // => 3
 * unfinishedSequenceStart('ok \u001b[32m', 8) // => undefined
 */
function unfinishedSequenceStart(
  text: string,
  end: number,
): number | undefined {
  const introducer = lastSequenceIntroducer(text, end)
  if (introducer === -1) return undefined
  return UNFINISHED_SEQUENCE.test(text.slice(introducer, end))
    ? introducer
    : undefined
}

/**
 * Says whether `text.slice(0, end)` ends with a complete terminal escape sequence matching {@link COMPLETE_SEQUENCE}.
 * Called by {@link isBearerBoundary} so a colored `Bearer` word holds with its following blank and token.
 * @param text - The text to inspect.
 * @param end - Exclusive index right after the candidate sequence.
 * @returns `true` when the text ending at `end` closes a terminal escape sequence.
 * @example endsWithSequence('auth \u001b[1mBearer ', 9) // => true
 */
function endsWithSequence(text: string, end: number): boolean {
  const introducer = lastSequenceIntroducer(text, end)
  return (
    introducer !== -1 && COMPLETE_SEQUENCE.test(text.slice(introducer, end))
  )
}

/**
 * Says whether a character is a space or horizontal tab, the separator allowed between `Bearer` and its token.
 * Called by {@link precedingBearerStart}.
 * @param character - A single-character string.
 * @returns `true` for `' '` or `'\t'`.
 * @example isHorizontalBlank(' ') // => true
 */
function isHorizontalBlank(character: string): boolean {
  return character === ' ' || character === '\t'
}

/**
 * Says whether `index` is a valid left boundary for a `Bearer` scheme word, matching {@link secretStartBoundary} for `\\w`: start of text, preceded by a non-word character, or immediately after a complete terminal escape sequence.
 * Called by {@link precedingBearerStart}.
 * @param text - The text.
 * @param index - Start index of the candidate `Bearer` word.
 * @returns `true` when `Bearer` at `index` starts a word or follows a complete escape sequence.
 * @example isBearerBoundary('auth \u001b[1mBearer ', 9) // => true
 */
function isBearerBoundary(text: string, index: number): boolean {
  if (index === 0 || !/\w/.test(text.charAt(index - 1))) return true
  return endsWithSequence(text, index)
}

/**
 * Finds the start of a `Bearer[ \t]+` prefix ending right at `wordStart`, reading back only over the blanks and six letters before `wordStart`.
 * Why: `Bearer <token>` spans whitespace, so holding a word (or trailing blanks) without an immediately preceding `Bearer ` would judge the token alone; scanning backwards keeps the check O(1) on normal text. Called by {@link expandToWholeToken}.
 * @param text - Held text plus the new chunk.
 * @param wordStart - Index at a word boundary (start of a word or trailing blanks).
 * @returns The start index of `Bearer`, or `undefined` when no `Bearer[ \t]+` ends at `wordStart`.
 * @example precedingBearerStart('auth \u001b[1mBearer ', 16) // => 9
 */
function precedingBearerStart(
  text: string,
  wordStart: number,
): number | undefined {
  let end = wordStart
  while (end > 0 && isHorizontalBlank(text.charAt(end - 1))) end--
  if (end === wordStart || end < 6) return undefined
  const bearerStart = end - 6
  if (text.slice(bearerStart, end).toLowerCase() !== 'bearer') return undefined
  return isBearerBoundary(text, bearerStart) ? bearerStart : undefined
}

/**
 * Walks a candidate hold cut back over its enclosing non-whitespace word and any immediately preceding `Bearer[ \t]+` prefix.
 * Why: a hold trigger such as `-----BEGIN` or `Bearer ` can match in the middle of a URL password, provider key or Bearer token (`scheme://user:demo\u001b[-----BEGIN@host done`, `ok Bearer abcde-----BEGIN done`); rewinding to the whole token start ensures the released prefix never leaks half a credential. Called by {@link holdStart}.
 * @param text - Held text plus the new chunk.
 * @param cutIndex - Earliest candidate hold index.
 * @returns The token-safe hold index at or before `cutIndex`.
 * @example expandToWholeToken('ok Bearer abcde-----BEGIN done', 15) // => 3
 */
function expandToWholeToken(text: string, cutIndex: number): number {
  let start = cutIndex
  while (start > 0) {
    const wordStart = wordStartAt(text, start)
    const bearerStart = precedingBearerStart(text, wordStart)
    if (bearerStart === undefined) return wordStart
    start = bearerStart
  }
  return 0
}

/** A text cut in two: the part released now, and the part judged on its own from here (held, carried, or checked at stream end). */
type HeldCut = { released: string; held: string }

/**
 * Says whether a UTF-16 code unit is a leading (high) surrogate, so a cut right after it would split one Unicode scalar value.
 * Called by {@link cutOutsideSequence}.
 * @param code - UTF-16 code unit from `charCodeAt`.
 * @returns `true` for `0xD800`–`0xDBFF`.
 * @example isHighSurrogate('😀'.charCodeAt(0)) // => true
 */
function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

/**
 * Gives the code-unit length of an unfinished terminal escape sequence's introducer: `2` for `ESC [` and `1` for U+009B or `ESC`.
 * Called by {@link cutOutsideSequence} when capping an over-long sequence at {@link OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS}.
 * @param sequence - An unfinished escape sequence starting with `\u001b` or `\u009b`.
 * @returns `2` for `ESC [`, `1` otherwise.
 * @example introducerLength('\u001b[1;2') // => 2
 */
function introducerLength(sequence: string): number {
  return sequence.startsWith('\u001b[') ? 2 : 1
}

/**
 * Cuts a text where a piece the redactor judges on its own begins so the piece never starts between the two halves of a surrogate pair or inside a terminal escape sequence.
 * Why: a piece beginning inside a sequence loses the introducer, making the final letter read as part of a following token word ({@link secretStartBoundary}); capping the carried open sequence at {@link OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS} code units total (introducer included) guarantees the held carry shrinks well below {@link OUTPUT_REDACTION_HOLD_LIMIT_CHARS}. Called by {@link createOutputRedactor} for hold starts, overflow carries and {@link maskHeldStart}.
 * @param text - The text to cut.
 * @param cutIndex - Desired cut position in `text`.
 * @returns The prefix safe to release and the suffix judged on its own; characters right after the introducer are dropped when the unfinished sequence before the cut exceeds {@link OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS} code units total.
 * @example
 * cutOutsideSequence('ok \u001b[2 q', 7) // => { released: 'ok ', held: '\u001b[2 q' }
 * cutOutsideSequence('x'.repeat(20), 4) // => { released: 'xxxx', held: 'x'.repeat(16) }
 */
function cutOutsideSequence(text: string, cutIndex: number): HeldCut {
  // A high surrogate just before the cut means the cut falls between the two halves of one character.
  const safeCutIndex =
    cutIndex > 0 && isHighSurrogate(text.charCodeAt(cutIndex - 1))
      ? cutIndex - 1
      : cutIndex
  const introducer = unfinishedSequenceStart(text, safeCutIndex)
  if (introducer === undefined)
    return {
      released: text.slice(0, safeCutIndex),
      held: text.slice(safeCutIndex),
    }
  const open = text.slice(introducer, safeCutIndex)
  const prefixLength = introducerLength(open)
  // Keep at most OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS code units total (introducer included), dropping characters right after the introducer so the tail before the cut stays intact.
  const kept =
    open.length <= OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS
      ? open
      : open.slice(0, prefixLength) +
        open.slice(-(OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS - prefixLength))
  return {
    released: text.slice(0, introducer),
    held: kept + text.slice(safeCutIndex),
  }
}

/**
 * Finds where the text that may still grow into a secret begins; everything before it can be released (before {@link cutOutsideSequence} adjusts for any unfinished terminal escape sequence).
 * The earliest of: the last word, always (so every token, URL and query value is judged whole, whatever its shape); the unfinished last line while it may become a Cookie or Authorization line; an open private-key block; expanded back over any enclosing non-whitespace word and preceding `Bearer[ \t]+` prefix ({@link expandToWholeToken}). Called by {@link createOutputRedactor} for each write.
 * @param text - Held text plus the new chunk.
 * @returns The token-safe index of the earliest possibly incomplete secret, or `text.length` when the text ends in whitespace and nothing else needs holding.
 * @example
 * holdStart('ok ghp_abc') // => 3
 * holdStart('ok plain')   // => 3
 * holdStart('ok plain ')  // => 9
 * holdStart('ok Bearer abcde-----BEGIN done') // => 3
 */
function holdStart(text: string, namesSecret: SecretNameTest): number {
  const earliest = Math.min(
    wordStartAt(text, text.length),
    shapedLineHoldStart(text, namesSecret),
    keyBlockHoldStart(text),
  )
  return expandToWholeToken(text, earliest)
}

/** Where a token-drop scan sits inside a terminal escape sequence, or `'none'` outside one. */
type SequencePhase = 'none' | 'esc' | 'escInter' | 'csiParams' | 'csiInter'

/** One character transition of an open terminal escape sequence while dropping an oversized token. */
type SequenceStep = 'csiParams' | 'csiInter' | 'escInter' | 'complete' | 'abort'

/** Escape-sequence and multi-word credential opener state kept while dropping an oversized token so blank intermediates inside a sequence and multi-word openers (`Bearer`, `Basic`, `Authorization:`, `Cookie:`, `:`/`=` labels, `-----BEGIN`) arriving before horizontal whitespace never resume mid-credential; nothing in `tail` is ever emitted. */
type TokenDropSequence = {
  /** Current position in an escape sequence, or `'none'` outside one. */
  phase: SequencePhase
  /** True while an overflowing or dropped `Bearer` opener is waiting for its token body across horizontal blanks (`' '` / `'\t'`). */
  awaitingBearerToken: boolean
  /** Bounded non-sequence classification tail (at most {@link OUTPUT_REDACTION_TOKEN_DROP_TAIL_CHARS} units, with `\u0000` marking completed escape sequences as word boundaries), used solely to detect multi-word credential openers right before horizontal whitespace and never emitted. */
  tail: string
}

/** Outcome of stepping or scanning a chunk during token drop: keep dropping, resume normal release at `index`/`rest`, or upgrade to line drop (optionally seeded with `-----BEGIN` so {@link createOutputRedactor}'s line dropper promotes any private-key header to block drop). */
type TokenDropAction =
  | { kind: 'stay' }
  | { kind: 'resume'; index: number }
  | { kind: 'upgrade-line'; index: number; lineSeed: string }

/** Outcome of {@link dropTokenChunk} for one incoming chunk. */
type TokenDropChunkOutcome =
  | { kind: 'stay' }
  | { kind: 'resume'; rest: string }
  | { kind: 'upgrade-line'; rest: string; lineSeed: string }

/** Multi-word `Bearer` opener at the end of a dropped token's non-sequence tail. */
const TOKEN_DROP_BEARER_SUFFIX = /(?:^|[^A-Za-z0-9_])bearer$/i
/** Multi-word Authorization or Cookie scheme/label without a `:`/`=` delimiter at the end of a dropped token's non-sequence tail. */
const TOKEN_DROP_LINE_CREDENTIAL_SUFFIX =
  /(?:^|[^A-Za-z0-9_])(?:basic|digest|negotiate|ntlm|token|(?:proxy-)?authorization|(?:set-)?cookie)$/i
/** Private-key header opener at the end of a dropped token's non-sequence tail. */
const TOKEN_DROP_PRIVATE_KEY_SUFFIX = /-----begin$/i

/**
 * Says whether a character code is a CSI parameter byte (`0`–`?`, `0x30`–`0x3F`).
 * Called by {@link stepCsiSequence}.
 * @param code - UTF-16 code unit.
 * @returns `true` for parameter bytes.
 * @example isSequenceParam('1'.charCodeAt(0)) // => true
 */
function isSequenceParam(code: number): boolean {
  return code >= 0x30 && code <= 0x3f
}

/**
 * Says whether a character code is a terminal escape intermediate byte (space through `/`, `0x20`–`0x2F`).
 * Called by {@link tokenDropSequenceFrom}, {@link stepEscSequence} and {@link stepCsiSequence}.
 * @param code - UTF-16 code unit.
 * @returns `true` for intermediate bytes.
 * @example isSequenceIntermediate(' '.charCodeAt(0)) // => true
 */
function isSequenceIntermediate(code: number): boolean {
  return code >= 0x20 && code <= 0x2f
}

/**
 * Says whether a character code is a CSI final byte (`@`–`~`, `0x40`–`0x7E`).
 * Called by {@link stepCsiSequence}.
 * @param code - UTF-16 code unit.
 * @returns `true` for CSI final bytes.
 * @example isCsiFinal('q'.charCodeAt(0)) // => true
 */
function isCsiFinal(code: number): boolean {
  return code >= 0x40 && code <= 0x7e
}

/**
 * Says whether a character code is a two-part escape final byte (`0`–`~`, `0x30`–`0x7E`).
 * Called by {@link stepEscSequence}.
 * @param code - UTF-16 code unit.
 * @returns `true` for two-part escape final bytes.
 * @example isTwoPartFinal('F'.charCodeAt(0)) // => true
 */
function isTwoPartFinal(code: number): boolean {
  return code >= 0x30 && code <= 0x7e
}

/**
 * Advances a two-part escape (`ESC` or `ESC` + intermediates) by one character code during token drop.
 * Called by {@link stepSequence}.
 * @param phase - Current two-part escape phase.
 * @param code - Next UTF-16 code unit.
 * @returns Next open phase, `'complete'` on a final byte, or `'abort'` on any other character.
 * @example stepEscSequence('esc', '['.charCodeAt(0)) // => 'csiParams'
 */
function stepEscSequence(
  phase: 'esc' | 'escInter',
  code: number,
): SequenceStep {
  if (phase === 'esc' && code === 0x5b) return 'csiParams'
  if (isSequenceIntermediate(code)) return 'escInter'
  return isTwoPartFinal(code) ? 'complete' : 'abort'
}

/**
 * Advances a CSI sequence (`ESC [` or U+009B, parameters, intermediates) by one character code during token drop.
 * Called by {@link stepSequence}.
 * @param phase - Current CSI phase.
 * @param code - Next UTF-16 code unit.
 * @returns Next open phase, `'complete'` on a final byte, or `'abort'` on any other character.
 * @example stepCsiSequence('csiParams', ' '.charCodeAt(0)) // => 'csiInter'
 */
function stepCsiSequence(
  phase: 'csiParams' | 'csiInter',
  code: number,
): SequenceStep {
  if (phase === 'csiParams' && isSequenceParam(code)) return 'csiParams'
  if (isSequenceIntermediate(code)) return 'csiInter'
  return isCsiFinal(code) ? 'complete' : 'abort'
}

/**
 * Dispatches one character code to {@link stepEscSequence} or {@link stepCsiSequence} according to `phase`.
 * Called by {@link stepTokenDropChar}.
 * @param phase - Active non-`'none'` escape-sequence phase.
 * @param code - Next UTF-16 code unit.
 * @returns The transition step.
 * @example stepSequence('csiInter', 'q'.charCodeAt(0)) // => 'complete'
 */
function stepSequence(
  phase: Exclude<SequencePhase, 'none'>,
  code: number,
): SequenceStep {
  return phase === 'esc' || phase === 'escInter'
    ? stepEscSequence(phase, code)
    : stepCsiSequence(phase, code)
}

/**
 * Appends one unit to a {@link TokenDropSequence}'s bounded classification tail without exceeding {@link OUTPUT_REDACTION_TOKEN_DROP_TAIL_CHARS}.
 * Collapses consecutive `\u0000` sequence-boundary sentinels so repeated escape sequences cannot evict an immediately preceding credential opener. Called by {@link stepOutsideSequence} and {@link finishTokenDropSequence}.
 * @param state - Active token-drop parser state, mutated in place.
 * @param unit - Single non-sequence character or `\u0000` boundary sentinel.
 * @example appendTokenDropTail({ phase: 'none', awaitingBearerToken: false, tail: '' }, 'B')
 */
function appendTokenDropTail(state: TokenDropSequence, unit: string): void {
  if (unit === '\u0000' && state.tail.endsWith('\u0000')) return
  state.tail =
    state.tail.length >= OUTPUT_REDACTION_TOKEN_DROP_TAIL_CHARS
      ? state.tail.slice(
          state.tail.length - OUTPUT_REDACTION_TOKEN_DROP_TAIL_CHARS + 1,
        ) + unit
      : state.tail + unit
}

/**
 * Classifies whether a dropped token's bounded non-sequence tail ends in a multi-word credential opener (`-----BEGIN`, `Bearer`, Authorization/Cookie scheme, or any `:`/`=` key/header delimiter) right before horizontal whitespace.
 * Why: failing closed to line drop on any `:` or `=` right before horizontal whitespace covers arbitrarily long header/cookie/field names (`production_database_admin_password:`, `ASPSESSIONID…:`) without length limits or name heuristics, while the seven fixed space-separated openers stay exact. Called by {@link stepOverflowChar} and {@link classifyTokenDropWhitespace}.
 * @param tail - Bounded non-sequence tail with `\u0000` boundary sentinels.
 * @returns `'block'`, `'bearer'`, `'line'`, or `undefined` when normal output may resume at whitespace.
 * @example classifyTokenDropOpener('\u0000Bearer') // => 'bearer'
 */
function classifyTokenDropOpener(
  tail: string,
): 'bearer' | 'line' | 'block' | undefined {
  const clean = tail.replace(/\u0000+$/, '')
  if (TOKEN_DROP_PRIVATE_KEY_SUFFIX.test(clean)) return 'block'
  if (TOKEN_DROP_BEARER_SUFFIX.test(clean)) return 'bearer'
  if (clean.endsWith(':') || clean.endsWith('=')) return 'line'
  if (TOKEN_DROP_LINE_CREDENTIAL_SUFFIX.test(clean)) return 'line'
  return undefined
}

/** Mutable cursor used during the single linear forward pass of {@link tokenDropSequenceFrom}. */
type OverflowScanState = {
  tokenDrop: TokenDropSequence
  /** True only while trailing horizontal blanks at the end of `overflow` follow a line-scoped opener (`:`/`=` or Authorization/Cookie scheme). */
  trailingLineOpener: boolean
}

/**
 * Advances an open escape sequence inside {@link stepOverflowChar}; returns `true` when `character` was consumed by the sequence and `false` when an aborting character must also be evaluated outside the sequence.
 * Called by {@link stepOverflowChar}.
 * @param tokenDrop - Active parser state with `phase !== 'none'`.
 * @param code - UTF-16 code unit of the current character.
 * @returns `true` if the character was consumed inside the sequence.
 * @example advanceOverflowSequence({ phase: 'csiParams', awaitingBearerToken: false, tail: '' }, 0x6d) // => true
 */
function advanceOverflowSequence(
  tokenDrop: TokenDropSequence,
  code: number,
): boolean {
  if (tokenDrop.phase === 'none') return false
  const step = stepSequence(tokenDrop.phase, code)
  if (step !== 'complete' && step !== 'abort') {
    tokenDrop.phase = step
    return true
  }
  tokenDrop.phase = 'none'
  appendTokenDropTail(tokenDrop, '\u0000')
  return step === 'complete'
}

/**
 * Steps one character of the overflowing held text during the linear forward scan of {@link tokenDropSequenceFrom}, updating escape-sequence phase, bounded classification tail, and trailing horizontal-blank opener flags in O(1) time.
 * Called by {@link tokenDropSequenceFrom}.
 * @param scan - Forward-scan cursor mutated in place.
 * @param character - Single character of `overflow`.
 * @example stepOverflowChar({ tokenDrop: { phase: 'none', awaitingBearerToken: false, tail: '' }, trailingLineOpener: false }, 'B')
 */
function stepOverflowChar(scan: OverflowScanState, character: string): void {
  const { tokenDrop } = scan
  const code = character.charCodeAt(0)
  if (advanceOverflowSequence(tokenDrop, code)) return
  if (code === 0x1b || code === 0x9b) {
    scan.trailingLineOpener = false
    tokenDrop.phase = code === 0x1b ? 'esc' : 'csiParams'
    return
  }
  if (isHorizontalBlank(character)) {
    if (tokenDrop.awaitingBearerToken || scan.trailingLineOpener) return
    const opener = classifyTokenDropOpener(tokenDrop.tail)
    tokenDrop.tail = ''
    tokenDrop.awaitingBearerToken = opener === 'bearer'
    scan.trailingLineOpener = opener === 'line'
    return
  }
  scan.trailingLineOpener = false
  tokenDrop.awaitingBearerToken = false
  if (/\s/.test(character)) {
    tokenDrop.tail = ''
    return
  }
  appendTokenDropTail(tokenDrop, character)
}

/**
 * Reads the unfinished escape-sequence and multi-word opener state at the end of an overflowing token in one O(n) forward pass without retaining dropped bytes for output.
 * Why: a single forward pass handles arbitrary runs of consecutive escape sequences in linear time while tracking open sequences, split `Bearer` labels, and trailing `:`/`=` or `Bearer ` openers across the 8 KiB overflow cut. Called by {@link createOutputRedactor} in `failClosed`.
 * @param overflow - The held text that outgrew the hold and is being replaced by {@link REDACTION_MASK}.
 * @returns Initial {@link TokenDropSequence} and any immediate drop mode upgrade (`'line'`).
 * @example tokenDropSequenceFrom('ghp_xxx\u001b[123456') // => { mode: 'token', state: { phase: 'csiParams', awaitingBearerToken: false, tail: 'ghp_xxx' } }
 */
function tokenDropSequenceFrom(overflow: string): {
  mode: 'token' | 'line'
  state: TokenDropSequence
} {
  const scan: OverflowScanState = {
    tokenDrop: { phase: 'none', awaitingBearerToken: false, tail: '' },
    trailingLineOpener: false,
  }
  for (let index = 0; index < overflow.length; index++)
    stepOverflowChar(scan, overflow.charAt(index))
  if (scan.trailingLineOpener) {
    return {
      mode: 'line',
      state: { phase: 'none', awaitingBearerToken: false, tail: '' },
    }
  }
  return { mode: 'token', state: scan.tokenDrop }
}

/**
 * Decides what whitespace outside an escape sequence does during token drop: a horizontal blank after a multi-word opener stays in token drop (`Bearer`) or upgrades to line drop (`:`/`=`, Authorization/Cookie scheme, or `-----BEGIN` seeded so the line dropper promotes any private-key header to block drop); any other whitespace resumes normal output.
 * Called by {@link stepOutsideSequence}.
 * @param state - Active parser state, updated when entering `awaitingBearerToken` and cleared of `tail`.
 * @param character - Whitespace character at `index`.
 * @param index - Position of `character` in the current chunk.
 * @returns The {@link TokenDropAction} for this whitespace boundary.
 * @example classifyTokenDropWhitespace({ phase: 'none', awaitingBearerToken: false, tail: '\u0000Bearer' }, ' ', 7) // => { kind: 'stay' }
 */
function classifyTokenDropWhitespace(
  state: TokenDropSequence,
  character: string,
  index: number,
): TokenDropAction {
  const opener = isHorizontalBlank(character)
    ? classifyTokenDropOpener(state.tail)
    : undefined
  state.tail = ''
  if (opener === 'bearer') {
    state.awaitingBearerToken = true
    return { kind: 'stay' }
  }
  if (opener === 'line') return { kind: 'upgrade-line', index, lineSeed: '' }
  if (opener === 'block')
    return { kind: 'upgrade-line', index, lineSeed: '-----BEGIN' }
  return { kind: 'resume', index }
}

/**
 * Handles one character while outside any escape sequence during token drop: opens a new sequence on `ESC` or U+009B, keeps dropping horizontal blanks while awaiting a Bearer token body, classifies whitespace boundaries against multi-word credential openers, or records the character in the bounded tail.
 * Called by {@link stepTokenDropChar} and {@link finishTokenDropSequence}.
 * @param state - Active parser state, mutated in place.
 * @param character - Single-character string at `index`.
 * @param code - UTF-16 code unit of `character`.
 * @param index - Position of `character` in the current chunk.
 * @returns The {@link TokenDropAction} for this character.
 * @example stepOutsideSequence({ phase: 'none', awaitingBearerToken: false, tail: 'abc' }, ' ', 0x20, 3) // => { kind: 'resume', index: 3 }
 */
function stepOutsideSequence(
  state: TokenDropSequence,
  character: string,
  code: number,
  index: number,
): TokenDropAction {
  if (code === 0x1b) {
    state.phase = 'esc'
    return { kind: 'stay' }
  }
  if (code === 0x9b) {
    state.phase = 'csiParams'
    return { kind: 'stay' }
  }
  if (state.awaitingBearerToken) {
    if (isHorizontalBlank(character)) return { kind: 'stay' }
    state.awaitingBearerToken = false
    if (/\s/.test(character)) return { kind: 'resume', index }
    appendTokenDropTail(state, character)
    return { kind: 'stay' }
  }
  if (/\s/.test(character))
    return classifyTokenDropWhitespace(state, character, index)
  appendTokenDropTail(state, character)
  return { kind: 'stay' }
}

/**
 * Completes or aborts an open escape sequence during token drop, recording a `\u0000` word-boundary sentinel in `state.tail` without resuming mid-credential; an aborting byte is re-evaluated outside the sequence.
 * Why: an escape sequence inside an oversized credential (even one containing a blank intermediate such as `ESC[2 q`) neither ends the credential nor hides a following `Bearer` / `Authorization:` opener. Called by {@link stepTokenDropChar}.
 * @param state - Active parser state, reset to `'none'`.
 * @param step - `'complete'` or `'abort'`.
 * @param character - Single-character string at `index`.
 * @param code - UTF-16 code unit of `character`.
 * @param index - Position of `character` in the current chunk.
 * @returns The {@link TokenDropAction} for this step.
 * @example finishTokenDropSequence({ phase: 'csiInter', awaitingBearerToken: false, tail: '' }, 'complete', 'q', 0x71, 1) // => { kind: 'stay' }
 */
function finishTokenDropSequence(
  state: TokenDropSequence,
  step: 'complete' | 'abort',
  character: string,
  code: number,
  index: number,
): TokenDropAction {
  state.phase = 'none'
  appendTokenDropTail(state, '\u0000')
  return step === 'abort'
    ? stepOutsideSequence(state, character, code, index)
    : { kind: 'stay' }
}

/**
 * Advances token-drop escape-sequence and opener state by one character of a fresh chunk.
 * Called by {@link dropTokenChunk}.
 * @param state - Active parser state, mutated in place.
 * @param character - Single-character string at `index`.
 * @param index - Position of `character` in the current chunk.
 * @returns The {@link TokenDropAction} for this character.
 * @example stepTokenDropChar({ phase: 'csiParams', awaitingBearerToken: false, tail: '' }, ' ', 0) // => { kind: 'stay' }
 */
function stepTokenDropChar(
  state: TokenDropSequence,
  character: string,
  index: number,
): TokenDropAction {
  const code = character.charCodeAt(0)
  if (state.phase === 'none')
    return stepOutsideSequence(state, character, code, index)
  const step = stepSequence(state.phase, code)
  if (step === 'complete' || step === 'abort')
    return finishTokenDropSequence(state, step, character, code, index)
  state.phase = step
  return { kind: 'stay' }
}

/**
 * Drops continuing characters of an oversized token across one chunk until safe whitespace outside an escape sequence, staying in drop across multi-word `Bearer` tokens and upgrading to line or block drop when an Authorization, Cookie, secret-key or private-key opener precedes horizontal whitespace.
 * Why: keeps dropped bytes, credential suffixes and adjacent multi-word credentials out of output while skipping blank intermediates inside `ESC[2 q`. Called by {@link createOutputRedactor} while `dropping === 'token'`.
 * @param state - Parser state carried across chunks, mutated in place.
 * @param chunk - Fresh text arriving during token drop.
 * @returns Whether to stay in token drop, resume normal release with `rest`, or upgrade to line/block drop on `rest`.
 * @example dropTokenChunk({ phase: 'csiParams', awaitingBearerToken: false, tail: '' }, ' qSUFFIX next\n') // => { kind: 'resume', rest: ' next\n' }
 */
function dropTokenChunk(
  state: TokenDropSequence,
  chunk: string,
): TokenDropChunkOutcome {
  for (let index = 0; index < chunk.length; index++) {
    const action = stepTokenDropChar(state, chunk.charAt(index), index)
    if (action.kind === 'upgrade-line')
      return {
        kind: 'upgrade-line',
        rest: chunk.slice(action.index),
        lineSeed: action.lineSeed,
      }
    if (action.kind === 'resume')
      return { kind: 'resume', rest: chunk.slice(action.index) }
  }
  return { kind: 'stay' }
}

/** An oversized private-key block being dropped: how many of its characters were dropped, its last characters (kept only to find an END marker split across chunks, never released or counted again), and whether the dropped text ended at a line break. */
type DroppedBlock = { droppedChars: number; tail: string; atLineStart: boolean }

/**
 * Finds the first line of a chunk, from a given point, that no private-key body line can be (one with a character outside base64 and whitespace).
 * @param chunk - The fresh text.
 * @param from - Where the search may start: the drop limit inside this chunk, or `0`.
 * @param atLineStart - Whether `from` is the start of a line (the dropped text before it ended at a line break).
 * @returns The index where that line starts, or `undefined` when the chunk has none (an unfinished last line is judged by what it holds so far).
 * @example firstPlainLine('QUJD\nready: ok\n', 0, true) // => 5
 */
function firstPlainLine(
  chunk: string,
  from: number,
  atLineStart: boolean,
): number | undefined {
  let lineStart = atLineStart ? from : chunk.indexOf('\n', from) + 1
  // Without a line break after `from`, no line of this chunk starts past the limit.
  if (lineStart === 0 && !atLineStart) return undefined
  while (lineStart < chunk.length) {
    const lineEnd = chunk.indexOf('\n', lineStart)
    const line = chunk.slice(lineStart, lineEnd === -1 ? chunk.length : lineEnd)
    if (NOT_KEY_BODY.test(line)) return lineStart
    if (lineEnd === -1) return undefined
    lineStart = lineEnd + 1
  }
  return undefined
}

/**
 * Drops one more chunk of an oversized private-key block and finds where the output after it resumes: past its END marker, or, once {@link OUTPUT_REDACTION_BLOCK_DROP_LIMIT_CHARS} characters were dropped without one, at the first later line no key body can be.
 * Only fresh text is counted and searched for that line; the kept tail serves the END search alone. Padding a key with spaces or newlines therefore cannot release its body, and a channel whose header has no END resumes at its next punctuated line.
 * Why: called by {@link createOutputRedactor} while it drops an oversized block, starting with the overflowing text itself.
 * @param block - The block's drop state, updated in place while the chunk still belongs to it.
 * @param chunk - The new text.
 * @returns The text after the block, or `undefined` while the whole chunk still belongs to it.
 * @example dropBlockChunk({ droppedChars: 0, tail: '', atLineStart: false }, 'QUJD\n-----END PRIVATE KEY-----\nready\n') // => '\nready\n'
 */
function dropBlockChunk(
  block: DroppedBlock,
  chunk: string,
): string | undefined {
  const searched = block.tail + chunk
  const end = PRIVATE_KEY_END.exec(searched)
  if (end) return searched.slice(end.index + end[0].length)
  const remaining = OUTPUT_REDACTION_BLOCK_DROP_LIMIT_CHARS - block.droppedChars
  if (remaining < chunk.length) {
    const from = Math.max(0, remaining)
    const resumeAt = firstPlainLine(
      chunk,
      from,
      from === 0 && block.atLineStart,
    )
    if (resumeAt !== undefined) return chunk.slice(resumeAt)
  }
  block.droppedChars += chunk.length
  block.tail = searched.slice(-OUTPUT_REDACTION_END_MARKER_TAIL_CHARS)
  block.atLineStart = chunk.endsWith('\n')
  return undefined
}

/** A URL whose numeric port and a following path, query or fragment close its authority (`http://db.internal:5432/app`): no password can follow, so the stream's end releases it. */
const URL_CLOSED_BY_PORT =
  /^[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/(?:\[[\dA-Fa-f:.]+\]|[^\s/@:[]*):\d{1,5}(?=[/?#])/

/** A loopback or IP-literal URL whose numeric port ends the held run (`http://127.0.0.1:4100`): no user name is written as such a host, so the stream's end releases it. */
const URL_ENDING_IN_HOST_PORT =
  /^[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[\dA-Fa-f:.]+\]):\d{1,5}$/

/**
 * Masks a held run from its first secret start when the stream ends, so a token cut off by the end of output is never released in part; a URL whose port already closes its authority is complete, so it is released and only what follows it is judged again. The control sequences of the masked part (a color code that resets after a colored token) follow the mask, so the terminal's colors end as the test wrote them.
 * @param held - The text still held.
 * @returns The held text redacted, with any part from a secret start on replaced by {@link REDACTION_MASK} and that part's control sequences, except a complete host:port URL.
 * @example
 * maskHeldStart('token ghp_abc') // => 'token [masked]'
 * maskHeldStart('on http://127.0.0.1:4100') // => 'on http://127.0.0.1:4100'
 * maskHeldStart('on http://admin:1234') // => 'on [masked]'
 * maskHeldStart('\u001b[32mghp_abc\u001b[0m') // => '\u001b[32m[masked]\u001b[0m'
 */
function maskHeldStart(held: string): string {
  const start = SECRET_START.exec(held)
  if (!start) return redactSecretText(held)
  const fromStart = held.slice(start.index)
  const completeUrl =
    URL_CLOSED_BY_PORT.exec(fromStart) ??
    URL_ENDING_IN_HOST_PORT.exec(fromStart)
  // A URL that a port closes holds no password once no more output can come; only the rest may still be a cut secret, cut outside any sequence so a sequence inside the host keeps its introducer.
  if (completeUrl) {
    const cut = cutOutsideSequence(held, start.index + completeUrl[0].length)
    return redactSecretText(cut.released) + maskHeldStart(cut.held)
  }
  const cut = cutOutsideSequence(held, start.index)
  return (
    redactSecretText(cut.released) +
    REDACTION_MASK +
    controlSequencesOf(cut.held)
  )
}

/**
 * Says whether an overflowing held text opens a private-key block: it holds a complete private-key header, starts with a BEGIN marker whose label is not closed, or ends in a BEGIN marker whose label (a blank and label words, or nothing yet) may still read `PRIVATE KEY`.
 * Why: a held word can start long before its BEGIN marker (`…x-----BEGIN` + ` PRIVATE KEY-----`), and dropping it as a token would end at the label's blank and release the key's body; a marker that no label can follow any more (`-----BEGIN-CERT`) opens no block, so ordinary output after it is kept. Called by {@link createOutputRedactor} when a held text fails closed.
 * @param overflow - The held text that outgrew the hold.
 * @returns `true` when the rest must be dropped as a private-key block.
 * @example
 * opensPrivateKeyBlock('x'.repeat(9000) + '-----BEGIN') // => true
 * opensPrivateKeyBlock('ghp_' + 'x'.repeat(9000) + '-----BEGIN-CERT') // => false
 */
function opensPrivateKeyBlock(overflow: string): boolean {
  return (
    PRIVATE_KEY_BEGIN.test(overflow) ||
    UNFINISHED_BEGIN_AT_START.test(overflow) ||
    BEGIN_LABEL_OPEN_AT_END.test(overflow)
  )
}

/**
 * Makes the stateful redactor of one output channel (stdout or stderr), so a secret split over chunks is still masked before the output is cut, split or saved.
 * Each write releases its text up to and including the last whitespace character; the word after it waits for more text ({@link holdStart}), so every token, URL and query value is judged whole, also when a chunk ends right after its first character. A word shows once a blank, a line break or the stream's end completes it. An unfinished line that may still become a Cookie or Authorization line waits for its break, a `Bearer` word for its token, an unfinished terminal escape sequence for its end (capped at {@link OUTPUT_REDACTION_SEQUENCE_KEEP_CHARS} code units total, introducer included, when a write or the hold limit cuts it; a complete one that holds a blank waits with the word right after it) and a private-key block for its END marker. What waits is bounded by {@link OUTPUT_REDACTION_HOLD_LIMIT_CHARS}; past that, held text with a secret start, or a line that still looks like a credential, fails closed (released as {@link REDACTION_MASK}, the rest of that token, line or private-key block dropped) and any other run is released with a short carry cut outside any escape sequence ({@link cutOutsideSequence}). Called by {@link createStreamedOutput}, {@link ArrivalOrderedOutput}, the development server launcher, {@link maskSavedOutputEntries}, {@link createBuildOutputTail} and {@link OwnedRustTestRun} for each channel, before any truncation or event split.
 * @param namesSecret - Says which names hide a value: those of every language, unless the text is of a PHP program ({@link isSecretPhpName}).
 * @returns A fresh {@link OutputRedactor}; one per channel, never shared.
 * @example
 * const redactor = createOutputRedactor()
 * redactor.write('using g') // => 'using '
 * redactor.write('hp_abcdefghijklmnopqrstuvwxyz\n') // => '[masked]\n'
 * redactor.write('done') + redactor.end() // => 'done'
 */
export function createOutputRedactor(
  namesSecret: SecretNameTest = isSecretName,
): OutputRedactor {
  let held = ''
  // What the shape rules carry between two released runs: whether the output ended right after a quoted secret header name (a printed `rawHeaders` list), how many `[` of a header value's array are still open, and the position the next element takes in its list.
  let carry: ShapedLiteralsCarry = {
    afterHeaderName: false,
    headerArrayDepth: 0,
    listIndex: undefined,
  }
  // Set after an overflow: the rest of the oversized token (until whitespace outside a sequence), line (until its break) or private-key block is dropped; `held` stays empty meanwhile.
  let dropping: 'token' | 'line' | 'block' | undefined
  let tokenDrop: TokenDropSequence = {
    phase: 'none',
    awaitingBearerToken: false,
    tail: '',
  }
  /** Bounded suffix kept while `dropping === 'line'` solely to promote a private-key header split across chunks to block drop; never emitted. */
  let lineDropTail = ''
  const block: DroppedBlock = { droppedChars: 0, tail: '', atLineStart: false }

  /**
   * Masks the Cookie, Authorization and header-list shapes of released lines, then the credential patterns of {@link redactSecretText}.
   * @param text - Text safe to release.
   * @returns The text with every such credential masked.
   * @example shapeAndRedact('sid=abc; theme=dark\n') // => '[masked]\n'
   */
  const shapeAndRedact = (text: string): string => {
    const shaped = maskSecretShapesInOutput(
      text,
      carry.afterHeaderName,
      REDACTION_MASK,
      carry.headerArrayDepth,
      carry.listIndex,
      namesSecret,
    )
    carry = {
      afterHeaderName: shaped.afterHeaderName,
      headerArrayDepth: shaped.headerArrayDepth,
      listIndex: shaped.listIndex,
    }
    return redactSecretText(shaped.text)
  }

  /**
   * Says whether an unfinished line outgrew the hold while it still looks like a credential: it names a Cookie or Authorization header, starts with a cookie pair or an Authorization scheme and its credential, or sits where the value of a secret header name is expected.
   * Why: such a line cannot be released in pieces, since a value cut by a release escapes both halves; any other long line (a JSON document with quotes) is released with a short carry.
   * @param line - The text after the last line break.
   * @param atLineStart - What the shape rules carried where the line starts.
   * @returns `true` when the line must fail closed.
   * @example looksLikeCredential('Cookie: sid=abc', { afterHeaderName: false, headerArrayDepth: 0, listIndex: undefined }) // => true
   */
  const looksLikeCredential = (
    line: string,
    atLineStart: ShapedLiteralsCarry,
  ): boolean =>
    CREDENTIAL_LABEL_WORD.test(line) ||
    startsWithCredential(line.trimStart()) ||
    atLineStart.afterHeaderName ||
    maskShapedLiterals(
      line,
      atLineStart.afterHeaderName,
      REDACTION_MASK,
      atLineStart.headerArrayDepth,
      atLineStart.listIndex,
      namesSecret,
    ).afterHeaderName

  /**
   * Masks the held text that outgrew the hold and starts dropping the rest of it: to the next whitespace for a token, to the line break for a credential line, to the END marker (or past the drop limit) for a private-key block.
   * Called by {@link releaseOverflow} when the held text holds a secret start or its line still looks like a credential.
   * @param released - The text before the held part, safe to release.
   * @param isCredentialLine - Whether the held part's line still looks like a Cookie or Authorization line.
   * @returns The released text redacted, then {@link REDACTION_MASK}, then whatever follows a private-key block the held part already ends.
   * @example failClosed('ok ', false) // => 'ok [masked]' (with `held` a long token)
   */
  const failClosed = (released: string, isCredentialLine: boolean): string => {
    const overflow = held
    held = ''
    const masked = shapeAndRedact(released) + REDACTION_MASK
    // The dropped text may have held elements of a list, so the position of the next one is no longer known; reset after the release, whose own scan sets the position again.
    carry = { ...carry, listIndex: undefined }
    // Only a private-key header (or one not yet closed) opens a block; a credential line is dropped to its break, any other run is a token dropped while tracking escape-sequence and multi-word opener state.
    if (!opensPrivateKeyBlock(overflow)) {
      if (isCredentialLine) {
        dropping = 'line'
        lineDropTail = overflow.slice(
          -OUTPUT_REDACTION_BEGIN_HEADER_LIMIT_CHARS,
        )
        tokenDrop = { phase: 'none', awaitingBearerToken: false, tail: '' }
        return masked
      }
      const initialDrop = tokenDropSequenceFrom(overflow)
      dropping = initialDrop.mode
      lineDropTail =
        dropping === 'line'
          ? overflow.slice(-OUTPUT_REDACTION_BEGIN_HEADER_LIMIT_CHARS)
          : ''
      tokenDrop = initialDrop.state
      return masked
    }
    dropping = 'block'
    block.droppedChars = 0
    block.tail = ''
    block.atLineStart = false
    // The overflowing text is the block's first dropped chunk; a later line it already holds resumes the output.
    const rest = dropBlockChunk(block, overflow)
    if (rest === undefined) return masked
    dropping = undefined
    return masked + release(rest)
  }

  /**
   * Releases held text that outgrew the hold: with a short carry when it holds no secret start and its line does not look like a credential, else failing closed ({@link failClosed}).
   * Called by {@link release}.
   * @param text - Held text plus new text, outside any drop.
   * @param released - The part of `text` before the held part.
   * @returns The redacted text safe to release now.
   * @example releaseOverflow(text, '') // => all but the last 16 characters of a long plain run
   */
  const releaseOverflow = (text: string, released: string): string => {
    // A line that may be a Cookie or Authorization line cannot be judged in pieces: a value cut by a release escapes both halves.
    const isCredentialLine = looksLikeCredential(
      text.slice(lastLineStart(text)),
      maskShapedLiterals(
        released,
        carry.afterHeaderName,
        REDACTION_MASK,
        carry.headerArrayDepth,
        carry.listIndex,
        namesSecret,
      ),
    )
    if (isCredentialLine || SECRET_START.test(held))
      return failClosed(released, isCredentialLine)
    // No secret start in the run: release it, keeping a short carry outside any escape sequence or surrogate pair so a secret start cut by the release is still seen whole.
    const run = held
    const carryCut = cutOutsideSequence(
      run,
      Math.max(0, run.length - OUTPUT_REDACTION_CARRY_CHARS),
    )
    held = carryCut.held
    return shapeAndRedact(released + carryCut.released)
  }

  /**
   * Releases what can be released of `text`, holding the last word and any other possible secret ({@link holdStart}) cut outside any escape sequence ({@link cutOutsideSequence}), and failing closed past the hold limit.
   * @param text - Held text plus new text, outside any drop.
   * @returns The redacted text safe to release now.
   * @example release('ok ghp_abc') // => 'ok ' (the token is held)
   */
  function release(text: string): string {
    const split = cutOutsideSequence(text, holdStart(text, namesSecret))
    held = split.held
    if (held.length > OUTPUT_REDACTION_HOLD_LIMIT_CHARS)
      return releaseOverflow(text, split.released)
    return shapeAndRedact(split.released)
  }

  /**
   * Advances `dropping === 'line'` across `text`: promotes a private-key header (also split across chunks) on the dropped line to block drop, otherwise releases from the first `\r` or `\n` on.
   * Called by `write` and `advanceTokenDrop`.
   * @param text - Incoming text during line drop.
   * @returns Redacted output starting at the line break or past the promoted private-key block, or `''` while dropping continues.
   * @example advanceLineDrop('secret\nnext\n') // => '\nnext\n'
   */
  const advanceLineDrop = (text: string): string => {
    // The line's break is released with the text after it; `\r` and `\n` end any escape sequence without rewinding into dropped bytes.
    const lineEnd = text.search(/[\r\n]/)
    const droppedSegment = lineEnd === -1 ? text : text.slice(0, lineEnd)
    const combined = lineDropTail + droppedSegment
    const beginMatch = PRIVATE_KEY_BEGIN.exec(combined)
    if (beginMatch) {
      lineDropTail = ''
      const afterHeader =
        combined.slice(beginMatch.index + beginMatch[0].length) +
        (lineEnd === -1 ? '' : text.slice(lineEnd))
      return startBlockDrop(afterHeader)
    }
    if (lineEnd === -1) {
      lineDropTail = combined.slice(-OUTPUT_REDACTION_BEGIN_HEADER_LIMIT_CHARS)
      return ''
    }
    lineDropTail = ''
    dropping = undefined
    return release(text.slice(lineEnd))
  }

  /**
   * Starts private-key block drop from `chunk` after an opener (`-----BEGIN`) was detected inside a dropped token.
   * Called by `advanceTokenDrop`.
   * @param chunk - Remaining slice of the chunk starting at the space after `-----BEGIN`.
   * @returns Redacted text following the private-key block if it already ended in `chunk`, else `''`.
   * @example startBlockDrop(' PRIVATE KEY-----\nQUJD\n-----END PRIVATE KEY-----\nok\n') // => '\nok\n'
   */
  const startBlockDrop = (chunk: string): string => {
    dropping = 'block'
    block.droppedChars = 0
    block.tail = ''
    block.atLineStart = false
    const rest = dropBlockChunk(block, chunk)
    if (rest === undefined) return ''
    dropping = undefined
    return release(rest)
  }

  /**
   * Advances `dropping === 'token'` across `text`, handling normal resumption and upgrades to line/block drop when a dropped prefix ended in a multi-word credential opener.
   * Called by `write`.
   * @param text - Incoming chunk during token drop.
   * @returns Redacted resumed output, or `''` while dropping continues.
   * @example advanceTokenDrop(' qBearer secret ok\n') // => ' ok\n'
   */
  const advanceTokenDrop = (text: string): string => {
    const outcome = dropTokenChunk(tokenDrop, text)
    if (outcome.kind === 'stay') return ''
    tokenDrop = { phase: 'none', awaitingBearerToken: false, tail: '' }
    if (outcome.kind === 'upgrade-line') {
      dropping = 'line'
      lineDropTail = outcome.lineSeed
      return advanceLineDrop(outcome.rest)
    }
    dropping = undefined
    return release(outcome.rest)
  }

  const write = (text: string): string => {
    // Finish dropping what a previous overflow began.
    if (dropping === 'block') {
      const rest = dropBlockChunk(block, text)
      if (rest === undefined) return ''
      dropping = undefined
      return release(rest)
    }
    if (dropping === 'token') return advanceTokenDrop(text)
    if (dropping === 'line') return advanceLineDrop(text)
    return release(held + text)
  }

  const end = (): string => {
    const rest = dropping === undefined ? held : ''
    held = ''
    dropping = undefined
    lineDropTail = ''
    tokenDrop = { phase: 'none', awaitingBearerToken: false, tail: '' }
    const shaped = maskSecretShapesInOutput(
      rest,
      carry.afterHeaderName,
      REDACTION_MASK,
      carry.headerArrayDepth,
      carry.listIndex,
      namesSecret,
    )
    return maskHeldStart(shaped.text)
  }

  return { write, waiting: () => held, end }
}
