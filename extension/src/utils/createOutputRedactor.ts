import {
  OUTPUT_REDACTION_BLOCK_DROP_LIMIT_CHARS,
  OUTPUT_REDACTION_CARRY_CHARS,
  OUTPUT_REDACTION_END_MARKER_TAIL_CHARS,
  OUTPUT_REDACTION_FIRST_WORD_HOLD_CHARS,
  OUTPUT_REDACTION_HOLD_LIMIT_CHARS,
  REDACTION_MASK,
} from '../constants'

import { isSecretName } from './isSecretName'
import {
  maskSecretShapesInOutput,
  startsWithCredential,
} from './maskSecretShapesInOutput'
import { redactSecretText } from './redactSecretText'
import { maskShapedLiterals, type ShapedLiteralsCarry } from './secretShapes'
import { secretStartBoundary } from './secretStartBoundary'

/** One channel's streaming redactor: feed chunks to `write`, call `end` once at the stream's end. */
type OutputRedactor = {
  /** Returns the redacted text that is safe to release now. */
  write(text: string): string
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
  `eyJ[A-Za-z0-9_-]|[Bb][Ee][Aa][Rr][Ee][Rr][ \\t]|[A-Za-z][A-Za-z0-9+.-]{0,31}:\\/\\/[^\\s/@]*(?::|$)|${secretStartBoundary('[A-Za-z0-9]')}(?:sk-|[sr]k_|gh[pousr]_|github_pat_|xox[abprs]-|npm_|AIza)|${secretStartBoundary('[A-Z0-9]')}A(?:KI|SI)A|-----BEGIN`,
)

/** A `Bearer` word at the end of the text, with or without the blank and the first characters of its token: the token may come with the next chunk. Its start reads as {@link redactSecretText} reads it. */
const TRAILING_BEARER = new RegExp(
  `${secretStartBoundary('\\w')}Bearer(?:[ \\t]+\\S*)?$`,
  'i',
)

/** A terminal escape sequence that has not reached its final character: its introducer (`ESC [` or U+009B for a control sequence, `ESC` for a two-part escape), then only parameter and intermediate characters. A blank is an intermediate, so the word rule alone can cut such a sequence. */
const UNFINISHED_SEQUENCE = /^(?:(?:\u001B\[|\u009B)[0-?]*[ -/]*|\u001B[ -/]*)$/

/** A control sequence (a color code and the like): introducer, parameters, intermediates and final character. It carries no text of its own, so it can stay next to a mask. */
const CONTROL_SEQUENCE = /(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]/g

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

/** The Authorization schemes that start a line which is a credential by itself, in lowercase. `Bearer` is left out: as the last word it waits like any word, and its token waits by {@link TRAILING_BEARER}. */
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
 * Why: such a line waits for its break, so a pair, a label or an element split over writes is judged whole; called by {@link holdStart}. A line of plain words, or one plain word, is not held: it is released at once, so output keeps its order around a debugger stop.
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
function mayBecomeShapedLine(partialLine: string): boolean {
  if (PARTIAL_LINE_MAY_BE_SHAPED.test(partialLine)) return true
  if (endsInLabelStart(partialLine)) return true
  if (!isOneShortWord(partialLine)) return false
  const word = partialLine.trimStart()
  return (
    startsAnyWord(CREDENTIAL_SCHEME_WORDS, word.toLowerCase()) ||
    isSecretName(word)
  )
}

/**
 * Finds where the text after a text's last whitespace character starts: the word a chunk boundary may have cut.
 * Why: a token, a URL with its password, or a query's secret value holds no whitespace, so judging each word whole leaves no rule a part to misread (`using g` + `hp_…`, `GET /cb?co` + `de=…`); called by {@link holdStart}. Read back by hand, so a long run is scanned once, from its end.
 * @param text - Held text plus the new chunk.
 * @returns The index right after the last whitespace character, `0` when the text holds none, `text.length` when it ends in one.
 * @example
 * afterLastWhitespace('using g') // => 6
 * afterLastWhitespace('Continue? ') // => 10
 */
function afterLastWhitespace(text: string): number {
  let index = text.length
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
function shapedLineHoldStart(text: string): number {
  const lineStart = lastLineStart(text)
  return lineStart < text.length && mayBecomeShapedLine(text.slice(lineStart))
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
 * Finds where a terminal escape sequence that a text cuts off begins: from its last introducer up to `end` the text holds only the introducer, parameters and intermediates ({@link UNFINISHED_SEQUENCE}), so the final character is still to come.
 * Why: a token right after a sequence reads as starting a word only when the sequence is seen whole ({@link secretStartBoundary}); a blank inside the sequence would otherwise end the word there, and a carry cut inside it would leave the token after a bare letter. Called by {@link holdStart} for the last word's start and by {@link carryStart} for a release's cut.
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
  const introducer = Math.max(
    text.lastIndexOf('\u001b', end - 1),
    text.lastIndexOf('\u009b', end - 1),
  )
  if (introducer === -1) return undefined
  return UNFINISHED_SEQUENCE.test(text.slice(introducer, end))
    ? introducer
    : undefined
}

/**
 * Finds where the text that may still grow into a secret begins; everything before it can be released.
 * The earliest of: the last word, always (so every token, URL and query value is judged whole, whatever its shape), from the introducer of a terminal escape sequence whose blank ends the text before it (an unfinished sequence, or a complete one such as `ESC[2 q` right before the word, so the word is judged after the whole sequence); the unfinished last line while it may become a Cookie or Authorization line; a `Bearer` word and the token after it; an open private-key block. Called by {@link createOutputRedactor} for each write.
 * @param text - Held text plus the new chunk.
 * @returns The index of the earliest possibly incomplete secret, or `text.length` when the text ends in whitespace and nothing else needs holding.
 * @example
 * holdStart('ok ghp_abc') // => 3
 * holdStart('ok plain')   // => 3
 * holdStart('ok plain ')  // => 9
 * holdStart('ok \u001b[2 q') // => 3
 */
function holdStart(text: string): number {
  const wordStart = afterLastWhitespace(text)
  return Math.min(
    unfinishedSequenceStart(text, wordStart) ?? wordStart,
    shapedLineHoldStart(text),
    TRAILING_BEARER.exec(text)?.index ?? text.length,
    keyBlockHoldStart(text),
  )
}

/**
 * Finds where a released run's carry starts: never between the two halves of a surrogate pair, and never inside a terminal escape sequence, so a token right after the sequence still reads as starting a word.
 * Called by {@link createOutputRedactor} when a run without a secret start outgrows the hold.
 * @param run - The run being released.
 * @returns {@link OUTPUT_REDACTION_CARRY_CHARS} from the end, one earlier when that would split a pair, or the start of a sequence the cut falls in (while the carry stays within {@link OUTPUT_REDACTION_HOLD_LIMIT_CHARS}).
 * @example
 * carryStart('x'.repeat(20)) // => 4
 * carryStart('x'.repeat(20) + '\u001b[38;2;255;255;255mg') // => 20
 */
function carryStart(run: string): number {
  const cut = Math.max(0, run.length - OUTPUT_REDACTION_CARRY_CHARS)
  const sequenceStart = unfinishedSequenceStart(run, cut)
  // A sequence the cut falls in is carried whole; a carry that long is bounded by the hold, so the held text cannot grow without end.
  if (
    sequenceStart !== undefined &&
    run.length - sequenceStart <= OUTPUT_REDACTION_HOLD_LIMIT_CHARS
  )
    return sequenceStart
  const before = run.charCodeAt(cut - 1)
  // A high surrogate just before the cut means the cut falls inside one character.
  return before >= 0xd800 && before <= 0xdbff ? cut - 1 : cut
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
  // A URL that a port closes holds no password once no more output can come; only the rest may still be a cut secret.
  if (completeUrl)
    return (
      redactSecretText(held.slice(0, start.index + completeUrl[0].length)) +
      maskHeldStart(fromStart.slice(completeUrl[0].length))
    )
  return (
    redactSecretText(held.slice(0, start.index)) +
    REDACTION_MASK +
    (fromStart.match(CONTROL_SEQUENCE) ?? []).join('')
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
 * Each write releases its text up to and including the last whitespace character; the word after it waits for more text ({@link holdStart}), so every token, URL and query value is judged whole, also when a chunk ends right after its first character. A word shows once a blank, a line break or the stream's end completes it. An unfinished line that may still become a Cookie or Authorization line waits for its break, a `Bearer` word for its token, an unfinished terminal escape sequence for its end (a complete one that holds a blank waits with the word right after it) and a private-key block for its END marker. What waits is bounded by {@link OUTPUT_REDACTION_HOLD_LIMIT_CHARS}; past that, held text with a secret start, or a line that still looks like a credential, fails closed (released as {@link REDACTION_MASK}, the rest of that token, line or private-key block dropped) and any other run is released with a short carry. Called by {@link captureProcessOutput}, the development server launcher, {@link maskSavedOutputEntries}, {@link createBuildOutputTail} and {@link OwnedRustTestRun} for each channel, before any truncation or event split.
 * @returns A fresh {@link OutputRedactor}; one per channel, never shared.
 * @example
 * const redactor = createOutputRedactor()
 * redactor.write('using g') // => 'using '
 * redactor.write('hp_abcdefghijklmnopqrstuvwxyz\n') // => '[masked]\n'
 * redactor.write('done') + redactor.end() // => 'done'
 */
export function createOutputRedactor(): OutputRedactor {
  let held = ''
  // What the shape rules carry between two released runs: whether the output ended right after a quoted secret header name (a printed `rawHeaders` list), how many `[` of a header value's array are still open, and the position the next element takes in its list.
  let carry: ShapedLiteralsCarry = {
    afterHeaderName: false,
    headerArrayDepth: 0,
    listIndex: undefined,
  }
  // Set after an overflow: the rest of the oversized token (until whitespace), line (until its break) or private-key block is dropped; `held` stays empty meanwhile.
  let dropping: 'token' | 'line' | 'block' | undefined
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
    // Only a private-key header (or one not yet closed) opens a block; a credential line is dropped to its break, any other run is a token dropped to the next whitespace.
    if (!opensPrivateKeyBlock(overflow)) {
      dropping = isCredentialLine ? 'line' : 'token'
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
      ),
    )
    if (isCredentialLine || SECRET_START.test(held))
      return failClosed(released, isCredentialLine)
    // No secret start in the run: release it, keeping a short carry so a start cut by the release is still seen whole.
    const run = held
    const cut = carryStart(run)
    held = run.slice(cut)
    return shapeAndRedact(released + run.slice(0, cut))
  }

  /**
   * Releases what can be released of `text`, holding the last word and any other possible secret ({@link holdStart}) and failing closed past the hold limit.
   * @param text - Held text plus new text, outside any drop.
   * @returns The redacted text safe to release now.
   * @example release('ok ghp_abc') // => 'ok ' (the token is held)
   */
  function release(text: string): string {
    const split = holdStart(text)
    const released = text.slice(0, split)
    held = text.slice(split)
    if (held.length > OUTPUT_REDACTION_HOLD_LIMIT_CHARS)
      return releaseOverflow(text, released)
    return shapeAndRedact(released)
  }

  const write = (text: string): string => {
    // Finish dropping what a previous overflow began.
    if (dropping === 'block') {
      const rest = dropBlockChunk(block, text)
      if (rest === undefined) return ''
      dropping = undefined
      return release(rest)
    }
    if (dropping === 'token') {
      const tokenRest = /^\S*/.exec(text)?.[0] ?? ''
      const after = text.slice(tokenRest.length)
      if (!after) return ''
      dropping = undefined
      return release(after)
    }
    if (dropping === 'line') {
      // The line's break is released with the text after it.
      const lineEnd = text.search(/[\r\n]/)
      if (lineEnd === -1) return ''
      dropping = undefined
      return release(text.slice(lineEnd))
    }
    return release(held + text)
  }

  const end = (): string => {
    const rest = dropping === undefined ? held : ''
    held = ''
    dropping = undefined
    const shaped = maskSecretShapesInOutput(
      rest,
      carry.afterHeaderName,
      REDACTION_MASK,
      carry.headerArrayDepth,
      carry.listIndex,
    )
    return maskHeldStart(shaped.text)
  }

  return { write, end }
}
