import {
  REDACTION_MASK,
  RUST_OUTPUT_TAIL_LINE_CHARS,
  RUST_OUTPUT_TAIL_LINES,
} from '../constants'
import type { OutputChannel } from '../domainTypes'

import { formatRustTextForChat } from './formatRustTextForChat'
import { redactSecretText } from './redactSecretText'

/** How a Rust test's output ended: the test exited by itself (its `exited` event), so each unfinished last line is whole; or the run was stopped or failed first, so each unfinished line may be the first part of a longer one. */
export type RustOutputEnding = 'test-exited' | 'run-interrupted'

/** The last lines a Rust test wrote, as the run resource shows them. */
export type RustOutputTail = {
  /** Takes one chunk of the test's output, as the channel's streaming redactor released it. */
  push(text: string, channel: OutputChannel): void
  /** Ends the unfinished last line of each channel, once no more output can come: shown when the test exited, the unfinished-line marker when the run was interrupted. */
  flush(ending: RustOutputEnding): void
  /** The kept lines, oldest first. */
  lines(): string[]
}

/**
 * A terminal's escape sequence: an operating system command with its text and terminator (`ESC ] … BEL`, a hyperlink's target), a control sequence (`ESC [ … m`, a color, in its 7-bit or 8-bit form), or any other escape (`ESC ( B`).
 * Written as `\u{…}` escapes with the `u` flag, as in {@link formatRustTextForChat}, so this source holds no invisible character.
 */
const TERMINAL_SEQUENCE =
  /\u{1b}\][^\u{7}\u{1b}]*(?:\u{7}|\u{1b}\\)|(?:\u{1b}\[|\u{9b})[\u{30}-\u{3f}]*[\u{20}-\u{2f}]*[\u{40}-\u{7e}]|\u{1b}[\u{20}-\u{2f}]*[\u{30}-\u{7e}]/gu

/** What the tail shows for a line longer than {@link RUST_OUTPUT_TAIL_LINE_CHARS}: its length class, none of its text. */
const OVERSIZED_LINE_MARKER = `[line not shown: longer than ${RUST_OUTPUT_TAIL_LINE_CHARS.toLocaleString('en-US')} characters]`

/** What the tail shows for a channel's unfinished line when the run was stopped or failed before the line ended: none of its text, since its rest never came. */
const UNFINISHED_LINE_MARKER = '[line not shown: unfinished when the run ended]'

/**
 * Counts an unfinished line's characters, leaving out a carriage return at its end: that return may be the first half of the line's `\r\n`, which the next chunk would complete.
 * Why: the same line must read the same whether its line end came in one chunk or two, so `x…x\r` + `\n` at the bound is not taken for a longer line; called by {@link createRustOutputTail} for each unfinished line.
 * @param pending - A channel's unfinished line.
 * @returns Its length without a trailing carriage return.
 * @example
 * pendingLineChars('abc\r') // => 3
 * pendingLineChars('abc') // => 3
 */
function pendingLineChars(pending: string): number {
  return pending.endsWith('\r') ? pending.length - 1 : pending.length
}

/**
 * Gives one whole output line as the chat reads it, before its private folders are hidden: a line without terminal sequences reads masked as written; a line with sequences reads without them when no reading of it shows a secret, and reads {@link REDACTION_MASK} as a whole when one does ({@link showsSecretInAnyReading}); a line longer than {@link RUST_OUTPUT_TAIL_LINE_CHARS} reads {@link OVERSIZED_LINE_MARKER}.
 * Why nothing of such a line: the tail removes the sequences, since colors carry nothing in a chat, and without them no rule can say where a secret that a sequence touched begins or ends; showing a part would be a guess.
 * Called by {@link createRustOutputTail} for each line it keeps.
 * @param line - A whole line as the channel's redactor released it.
 * @returns The line's text for the tail, its folders not yet hidden.
 * @example
 * lineForChat('test a ... \u001b[32mok\u001b[0m') // => 'test a ... ok'
 * lineForChat('token \u001b[32mghp_' + 'x'.repeat(24) + '\u001b[0m') // => '[masked]'
 */
function lineForChat(line: string): string {
  if (line.length > RUST_OUTPUT_TAIL_LINE_CHARS) return OVERSIZED_LINE_MARKER
  const written = redactSecretText(line)
  const stretches = written.split(TERMINAL_SEQUENCE)
  // A line without a sequence has one reading.
  if (stretches.length === 1) return written
  const joined = stretches.join('')
  return showsSecretInAnyReading(line, written, stretches, joined)
    ? REDACTION_MASK
    : joined
}

/**
 * Says whether a line that holds terminal sequences shows a secret under any reading of it: as written, as the joined text without its sequences, or as one of the stretches between two sequences; a mask an earlier step left in it counts too.
 * Why any reading: a sequence hides where a secret starts or ends (a color code right before a token, a token that changes color halfway, a token a color change alone separates from the word before it), and once the sequences are gone nothing says how far the secret reaches, so such a line is not shown in part.
 * Called by {@link lineForChat} for a line with at least one sequence.
 * @param line - The line as the channel's redactor released it.
 * @param written - That line masked as written.
 * @param stretches - The masked line's text between its sequences.
 * @param joined - The stretches joined, which is the masked line without its sequences.
 * @returns `true` when any reading masks something or a mask is already there.
 * @example
 * // 'key' + ESC[32m + a token: only the stretch after the color code shows the token
 * showsSecretInAnyReading(line, line, ['key', token, ''], 'key' + token) // => true
 */
function showsSecretInAnyReading(
  line: string,
  written: string,
  stretches: readonly string[],
  joined: string,
): boolean {
  return (
    written !== line ||
    joined.includes(REDACTION_MASK) ||
    redactSecretText(joined) !== joined ||
    stretches.some((stretch) => redactSecretText(stretch) !== stretch)
  )
}

/**
 * Keeps a rolling tail of everything a Rust test wrote, so the chat reads the end of the run (the panic, libtest's summary) however much the test printed before it.
 * Each channel is framed into lines on its own (an unfinished line waits for its end, whole, so a line split across output events reads as one); a stderr line is marked `[stderr] `. Each whole line loses the terminal's escape sequences and is masked once more ({@link lineForChat}); then its private folders are hidden and its backslashes and control characters are written as Rust escapes them ({@link formatRustTextForChat}). A line is never shown in part, so a mask the protocol applies later (a learner's secret) always sees each kept line whole: one longer than {@link RUST_OUTPUT_TAIL_LINE_CHARS}, whole or while it waits, reads as one marker line and the rest of it is dropped up to its line break, which also bounds memory; an unfinished line at a stop or a failure of the run reads {@link UNFINISHED_LINE_MARKER}. Nothing else of a line changes, so the chat quotes it as the test wrote it.
 * Each judged line also goes, synchronously and before the tail keeps it, to `onJudgedLine`: the same text before its chat escaping and without the stderr mark, its private folders hidden, with its channel and a line break; a run's history stores it, so one function owns the rule for the chat and for the journal.
 * Called by {@link OwnedRustTestRun} for each chunk a channel's redactor released; the libtest verdict reads its own bounded copy of stdout, never this tail.
 * @param hideRoots - Hides the window's private folders in a kept line ({@link createRootHider}); without it a line keeps them.
 * @param onJudgedLine - Told each judged line (an empty stderr line too, which the tail itself leaves out), the marker lines of a too-long line and of a line the run's end cut off included.
 * @returns A fresh tail; one per run.
 * @example
 * const tail = createRustOutputTail(createRootHider({ storage: [], home: '/Users/ada' }), (line, channel) => history.output(elapsed, channel, line))
 * tail.push('running 1 test\r\ntest a ... \u001b[32mok\u001b[0m\r\n', 'stdout') // history: 'running 1 test\n', 'test a ... ok\n'
 * tail.push('thread panicked at /Users/ada/x.rs\n', 'stderr') // history: 'thread panicked at ~/x.rs\n' on stderr
 * tail.lines() // => ['running 1 test', 'test a ... ok', '[stderr] thread panicked at ~/x.rs']
 */
export function createRustOutputTail(
  hideRoots: (text: string) => string = (text) => text,
  onJudgedLine?: (line: string, channel: OutputChannel) => void,
): RustOutputTail {
  const kept: string[] = []
  const unfinished = { stdout: '', stderr: '' }
  // Set once a channel's unfinished line outgrew the line bound: the rest of that line is dropped up to its line break.
  const isDroppingLine = { stdout: false, stderr: false }
  const keep = (line: string, channel: OutputChannel): void => {
    const shown = lineForChat(line)
    onJudgedLine?.(`${hideRoots(shown)}\n`, channel)
    // An empty stderr line carries nothing worth a marked line of its own.
    if (channel === 'stderr' && !line) return
    const marked = channel === 'stderr' ? `[stderr] ${shown}` : shown
    kept.push(formatRustTextForChat(marked, hideRoots))
    if (kept.length > RUST_OUTPUT_TAIL_LINES) kept.shift()
  }
  return {
    push(text, channel): void {
      let rest = text
      if (isDroppingLine[channel]) {
        const lineEnd = rest.indexOf('\n')
        // The dropped line has not ended yet.
        if (lineEnd === -1) return
        isDroppingLine[channel] = false
        rest = rest.slice(lineEnd + 1)
      }
      const pending = unfinished[channel] + rest
      // Only a chunk with a line break ends a line, so a long unfinished line is not scanned again for each chunk that lengthens it.
      const parts = rest.includes('\n') ? pending.split(/\r?\n/) : [pending]
      unfinished[channel] = parts.pop() ?? ''
      for (const line of parts) keep(line, channel)
      // An unfinished line is never cut while it waits: past the line bound it reads as its marker line at once.
      if (pendingLineChars(unfinished[channel]) > RUST_OUTPUT_TAIL_LINE_CHARS) {
        keep(unfinished[channel], channel)
        unfinished[channel] = ''
        isDroppingLine[channel] = true
      }
    },
    flush(ending): void {
      for (const channel of ['stdout', 'stderr'] as const) {
        const line = unfinished[channel]
        unfinished[channel] = ''
        isDroppingLine[channel] = false
        // An interrupted line's rest never came, so none of it shows.
        if (line)
          keep(
            ending === 'test-exited' ? line : UNFINISHED_LINE_MARKER,
            channel,
          )
      }
    },
    lines: () => [...kept],
  }
}
