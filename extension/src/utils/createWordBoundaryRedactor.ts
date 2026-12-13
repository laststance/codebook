import { OUTPUT_REDACTION_HOLD_LIMIT_CHARS, REDACTION_MASK } from '../constants'

import type { createOutputRedactor } from './createOutputRedactor'

/** One channel's streaming redactor ({@link createOutputRedactor}): feed chunks to `write`, call `end` once at the stream's end. */
type OutputRedactor = ReturnType<typeof createOutputRedactor>

/** A whitespace character, the same class the redactor reads a run by. */
const WHITESPACE = /\s/

/** Each whole run without whitespace; matched once per run, so a long text is scanned once. */
const RUN_WITHOUT_WHITESPACE = /\S+/g

/**
 * Masks each whole run without whitespace that is longer than {@link OUTPUT_REDACTION_HOLD_LIMIT_CHARS}, counted as `String.length` counts, like the held run.
 * Called by {@link createWordBoundaryRedactor} on the text it hands its redactor.
 * @param text - Text that ends in whitespace, or the last word of a stream.
 * @returns The text with each such run read as {@link REDACTION_MASK}.
 * @example
 * maskOversizedRuns('ok ' + '-'.repeat(8193) + ' done') // => 'ok [masked] done'
 */
function maskOversizedRuns(text: string): string {
  return text.replace(RUN_WITHOUT_WHITESPACE, (run) =>
    run.length > OUTPUT_REDACTION_HOLD_LIMIT_CHARS ? REDACTION_MASK : run,
  )
}

/**
 * Finds where the text after a text's last whitespace character starts.
 * Read back by hand, so a long run is scanned once, from its end.
 * @param text - A chunk of output.
 * @returns The index right after its last whitespace character, or `0` when it holds none.
 * @example
 * afterLastWhitespace('test a ... ') // => 11
 * afterLastWhitespace('using g') // => 6
 * afterLastWhitespace('ghp_') // => 0
 */
function afterLastWhitespace(text: string): number {
  let index = text.length
  while (index > 0 && !WHITESPACE.test(text.charAt(index - 1))) index--
  return index
}

/**
 * Wraps one channel's output redactor so that no write it receives ends inside a word: each write hands it the text up to and including the last whitespace character seen, and the run without whitespace after it waits for more text.
 * Why: the shared redactor holds a trailing run back only when the run already shows a secret's start or two of its first characters, so a write that ends right after a token's first character (`using g` + `hp_…`) releases that character and then cannot recognize the rest; given whole words only, it sees every token whole. A run longer than {@link OUTPUT_REDACTION_HOLD_LIMIT_CHARS} reads {@link REDACTION_MASK} whether it arrived whole or in parts, so the same text shows the same however the debugger split it. A held run that long fails closed: it reads {@link REDACTION_MASK} and its remaining characters are dropped up to the next whitespace, so no part of it shows, which is less than the redactor itself releases of such a run.
 * Called by {@link OwnedRustTestRun} for each channel of a Rust test's output; a word shows in the output terminal once a whitespace character ends it, or at the stream's end.
 * @param redactor - The channel's own redactor ({@link createOutputRedactor}); this wrapper is its only writer.
 * @returns A redactor with the same `write` and `end`.
 * @example
 * const redactor = createWordBoundaryRedactor(createOutputRedactor())
 * redactor.write('using g') // => 'using '
 * redactor.write('hp_' + 'x'.repeat(36) + ' accepted\n') // => '[masked] accepted\n'
 * redactor.write('done') + redactor.end() // => 'done'
 */
export function createWordBoundaryRedactor(
  redactor: OutputRedactor,
): OutputRedactor {
  // The run without whitespace not handed on yet; the mask once the run outgrew the hold.
  let held = ''
  // Set once the held run outgrew the hold: its remaining characters are dropped up to the next whitespace.
  let isDroppingRun = false

  /** Keeps a new held run, failing closed when it outgrew the hold. */
  const hold = (run: string): void => {
    if (run.length <= OUTPUT_REDACTION_HOLD_LIMIT_CHARS) {
      held = run
      return
    }
    held = REDACTION_MASK
    isDroppingRun = true
  }

  const write = (text: string): string => {
    let rest = text
    if (isDroppingRun) {
      const runEnd = rest.search(WHITESPACE)
      // The dropped run has not ended yet.
      if (runEnd === -1) return ''
      isDroppingRun = false
      rest = rest.slice(runEnd)
    }
    const wordsEnd = afterLastWhitespace(rest)
    // No whitespace yet: the whole chunk joins the held run.
    if (wordsEnd === 0) {
      hold(held + rest)
      return ''
    }
    // A run that outgrew the hold reads the mask also when its end came with this chunk, so the same text shows the same however it was split.
    const released = redactor.write(
      maskOversizedRuns(held + rest.slice(0, wordsEnd)),
    )
    hold(rest.slice(wordsEnd))
    return released
  }

  const end = (): string => {
    const rest = held
    held = ''
    isDroppingRun = false
    return (rest ? redactor.write(rest) : '') + redactor.end()
  }

  return { write, end }
}
