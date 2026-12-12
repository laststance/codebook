import {
  REDACTION_MASK,
  RUST_OUTPUT_TAIL_LINE_CHARS,
  RUST_OUTPUT_TAIL_LINES,
  RUST_OUTPUT_TAIL_RAW_LINE_CHARS,
} from '../constants'

import { formatRustTextForChat } from './formatRustTextForChat'
import { redactSecretText } from './redactSecretText'

/** The last lines a Rust test wrote, as the run resource shows them. */
export type RustOutputTail = {
  /** Takes one chunk of the test's output, as the channel's streaming redactor released it. */
  push(text: string, channel: 'stdout' | 'stderr'): void
  /** Ends the unfinished last line of each channel, once no more output can come (the test exited, the run failed or was stopped). */
  flush(): void
  /** The kept lines, oldest first. */
  lines(): string[]
}

/**
 * A terminal's escape sequence: an operating system command with its text and terminator (`ESC ] … BEL`, a hyperlink's target), a control sequence (`ESC [ … m`, a color, in its 7-bit or 8-bit form), or any other escape (`ESC ( B`).
 * Written as `\u{…}` escapes with the `u` flag, as in {@link formatRustTextForChat}, so this source holds no invisible character.
 */
const TERMINAL_SEQUENCE =
  /\u{1b}\][^\u{7}\u{1b}]*(?:\u{7}|\u{1b}\\)|(?:\u{1b}\[|\u{9b})[\u{30}-\u{3f}]*[\u{20}-\u{2f}]*[\u{40}-\u{7e}]|\u{1b}[\u{20}-\u{2f}]*[\u{30}-\u{7e}]/gu

/** What the tail shows for a line longer than {@link RUST_OUTPUT_TAIL_RAW_LINE_CHARS}: its length class, none of its text. */
const OVERSIZED_LINE_MARKER = `[line not shown: longer than ${RUST_OUTPUT_TAIL_RAW_LINE_CHARS.toLocaleString('en-US')} characters]`

/**
 * Gives one whole output line as the chat reads it, before its private folders are hidden: masked as written, then read twice without the terminal's escape sequences, once as the joined line and once stretch by stretch between two sequences; a line longer than {@link RUST_OUTPUT_TAIL_RAW_LINE_CHARS} reads {@link OVERSIZED_LINE_MARKER}.
 * Why as written first: a sequence whose last character is a token's first (`ESC[g` + `hp_…`) would take that character with it. Why two readings after that: the joined line shows a secret a color change splits (`password=` + a color + the value, a token that changes color halfway); a stretch read on its own shows a token that only a color change separates from the word before it (`key` + `ESC[32m` + `ghp_…`), which the joined line reads as one word.
 * The result never shows more than the joined reading does: where the readings agree, or no stretch shows a secret by itself, the line is the joined reading; where only a stretch shows one, the line ends at that stretch's first mask, since the secret's end is unknown once the sequences are gone; where both show secrets and differ, the whole line reads {@link REDACTION_MASK}.
 * Called by {@link createRustOutputTail} for each line it keeps.
 * @param line - A whole line as the channel's redactor released it.
 * @returns The line's text for the tail, its folders not yet hidden.
 * @example
 * lineForChat('token \u001b[32mghp_' + 'x'.repeat(24) + '\u001b[0m') // => 'token [masked]'
 */
function lineForChat(line: string): string {
  if (line.length > RUST_OUTPUT_TAIL_RAW_LINE_CHARS)
    return OVERSIZED_LINE_MARKER
  const stretches = redactSecretText(line).split(TERMINAL_SEQUENCE)
  const joined = stretches.join('')
  const maskedJoined = redactSecretText(joined)
  const maskedApart = stretches
    .map((stretch) => redactSecretText(stretch))
    .join('')
  // No stretch shows a secret on its own, or both readings agree: the joined line's reading is the whole one.
  if (maskedApart === joined || maskedApart === maskedJoined)
    return maskedJoined
  // The two readings mask different text: neither is known to hold every secret whole, so the line shows nothing.
  if (maskedJoined !== joined) return REDACTION_MASK
  // Only a stretch shows the secret (a color change alone separates it from the word before it): its end is unknown once the sequences are gone, so the line ends at its mask.
  const firstMask = maskedApart.indexOf(REDACTION_MASK)
  return firstMask === -1
    ? REDACTION_MASK
    : maskedApart.slice(0, firstMask) + REDACTION_MASK
}

/**
 * Keeps a rolling tail of everything a Rust test wrote, so the chat reads the end of the run (the panic, libtest's summary) however much the test printed before it.
 * Each channel is framed into lines on its own (an unfinished line waits for its end, whole, so a line split across output events reads as one); a stderr line is marked `[stderr] `. Each whole line loses the terminal's escape sequences and is masked once more ({@link lineForChat}); then its private folders are hidden on its whole text, then it is cut to its first {@link RUST_OUTPUT_TAIL_LINE_CHARS} characters and its backslashes and control characters are written as Rust escapes them ({@link formatRustTextForChat}), so no cut can split a folder, a secret or an escape. A line that outgrows {@link RUST_OUTPUT_TAIL_RAW_LINE_CHARS}, whole or while it waits, reads as one marker line, and the rest of it is dropped up to its line break, so memory stays bounded and no part of such a line shows. Nothing else of a line changes, so the chat quotes it as the test wrote it.
 * Called by {@link OwnedRustTestRun} for each chunk a channel's redactor released; the libtest verdict reads its own bounded copy of stdout, never this tail.
 * @param hideRoots - Hides the window's private folders in a kept line ({@link createRootHider}); without it a line keeps them.
 * @returns A fresh tail; one per run.
 * @example
 * const tail = createRustOutputTail(createRootHider({ storage: [], home: '/Users/ada' }))
 * tail.push('running 1 test\r\ntest a ... \u001b[32mok\u001b[0m\r\n', 'stdout')
 * tail.push('thread panicked at /Users/ada/x.rs\n', 'stderr')
 * tail.lines() // => ['running 1 test', 'test a ... ok', '[stderr] thread panicked at ~/x.rs']
 */
export function createRustOutputTail(
  hideRoots: (text: string) => string = (text) => text,
): RustOutputTail {
  const kept: string[] = []
  const unfinished = { stdout: '', stderr: '' }
  // Set once a channel's unfinished line outgrew the raw bound: the rest of that line is dropped up to its line break.
  const isDroppingLine = { stdout: false, stderr: false }
  const keep = (line: string, channel: 'stdout' | 'stderr'): void => {
    // An empty stderr line carries nothing worth a marked line of its own.
    if (channel === 'stderr' && !line) return
    const shown = lineForChat(line)
    const marked = channel === 'stderr' ? `[stderr] ${shown}` : shown
    kept.push(
      formatRustTextForChat(marked, hideRoots, RUST_OUTPUT_TAIL_LINE_CHARS),
    )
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
      // An unfinished line is never cut while it waits: past the raw bound it reads as its marker line at once.
      if (unfinished[channel].length > RUST_OUTPUT_TAIL_RAW_LINE_CHARS) {
        keep(unfinished[channel], channel)
        unfinished[channel] = ''
        isDroppingLine[channel] = true
      }
    },
    flush(): void {
      for (const channel of ['stdout', 'stderr'] as const) {
        if (unfinished[channel]) keep(unfinished[channel], channel)
        unfinished[channel] = ''
        isDroppingLine[channel] = false
      }
    },
    lines: () => [...kept],
  }
}
