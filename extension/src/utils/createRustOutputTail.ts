import {
  RUST_OUTPUT_TAIL_LINE_CHARS,
  RUST_OUTPUT_TAIL_LINES,
} from '../constants'

import { escapeRustControlCharacters } from './escapeRustControlCharacters'

/** The last lines a Rust test wrote, as the run resource shows them. */
export type RustOutputTail = {
  /** Takes one masked chunk of the test's output. */
  push(text: string, channel: 'stdout' | 'stderr'): void
  /** Ends the unfinished last line of each channel, once no more output can come (the test exited, the run failed or was stopped). */
  flush(): void
  /** The kept lines, oldest first. */
  lines(): string[]
}

/**
 * Keeps a rolling tail of everything a Rust test wrote, so the chat reads the end of the run (the panic, libtest's summary) however much the test printed before it.
 * Each channel is framed into lines on its own (an unfinished line waits for its end, so a line split across output events reads as one); a stderr line is marked `[stderr] `. A line keeps its first {@link RUST_OUTPUT_TAIL_LINE_CHARS} characters, so memory stays bounded, then loses its private roots, and then shows each control or bidirectional formatting character as Rust escapes it ({@link escapeRustControlCharacters}: a color sequence reads `\u{1b}[31m`); nothing else of it changes, so the chat quotes the line as the test wrote it.
 * Called by {@link OwnedRustTestRun} for each masked output chunk; the libtest verdict reads its own bounded copy of stdout, never this tail.
 * @param hideRoots - Hides the window's private folders in a kept line ({@link createRootHider}); without it a line keeps them.
 * @returns A fresh tail; one per run.
 * @example
 * const tail = createRustOutputTail(createRootHider({ storage: [], home: '/Users/ada' }))
 * tail.push('running 1 test\r\ntest a ... ', 'stdout')
 * tail.push('thread panicked at /Users/ada/x.rs\n', 'stderr')
 * tail.lines() // => ['running 1 test', '[stderr] thread panicked at ~/x.rs']
 */
export function createRustOutputTail(
  hideRoots: (text: string) => string = (text) => text,
): RustOutputTail {
  const kept: string[] = []
  const unfinished = { stdout: '', stderr: '' }
  const keep = (line: string, channel: 'stdout' | 'stderr'): void => {
    // An empty stderr line carries nothing worth a marked line of its own.
    if (channel === 'stderr' && !line) return
    const marked = channel === 'stderr' ? `[stderr] ${line}` : line
    // The line is cut before its roots are hidden, so text past the cut never moves into the kept part; escaping comes last, so a root is matched as written.
    kept.push(
      escapeRustControlCharacters(
        hideRoots(marked.slice(0, RUST_OUTPUT_TAIL_LINE_CHARS)),
      ),
    )
    if (kept.length > RUST_OUTPUT_TAIL_LINES) kept.shift()
  }
  return {
    push(text, channel): void {
      const parts = (unfinished[channel] + text).split(/\r?\n/)
      // The unfinished line is cut like a kept one, so a line without an end cannot grow without bound.
      unfinished[channel] = (parts.pop() ?? '').slice(
        0,
        RUST_OUTPUT_TAIL_LINE_CHARS,
      )
      for (const line of parts) keep(line, channel)
    },
    flush(): void {
      for (const channel of ['stdout', 'stderr'] as const) {
        if (unfinished[channel]) keep(unfinished[channel], channel)
        unfinished[channel] = ''
      }
    },
    lines: () => [...kept],
  }
}
