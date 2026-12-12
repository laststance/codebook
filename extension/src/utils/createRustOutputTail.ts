/** How many of the last output lines of a Rust test the run resource shows. */
const RUST_OUTPUT_TAIL_LINES = 80
/** How many characters of one output line the tail keeps (its start); bounds the tail's memory when a test prints a long line. */
const RUST_OUTPUT_TAIL_LINE_CHARS = 4_096

/** The last lines a Rust test wrote, as the run resource shows them. */
type RustOutputTail = {
  /** Takes one masked chunk of the test's output. */
  push(text: string, channel: 'stdout' | 'stderr'): void
  /** Ends an unfinished last stdout line, once the test exited. */
  flush(): void
  /** The kept lines, oldest first. */
  lines(): string[]
}

/**
 * Keeps a rolling tail of everything a Rust test wrote, so the chat reads the end of the run (the panic, libtest's summary) however much the test printed before it.
 * stdout is framed into lines (an unfinished line waits for its end); each stderr piece becomes one line marked `[stderr] `. A line keeps its first {@link RUST_OUTPUT_TAIL_LINE_CHARS} characters, so memory stays bounded.
 * Called by {@link OwnedRustTestRun} for each output chunk; the libtest verdict reads its own bounded copy of stdout, never this tail.
 * @returns A fresh tail; one per run.
 * @example
 * const tail = createRustOutputTail()
 * tail.push('running 1 test\r\ntest a ... ', 'stdout')
 * tail.push('thread panicked\n', 'stderr')
 * tail.lines() // => ['running 1 test', '[stderr] thread panicked']
 */
export function createRustOutputTail(): RustOutputTail {
  const kept: string[] = []
  let unfinished = ''
  const keep = (line: string): void => {
    kept.push(line.slice(0, RUST_OUTPUT_TAIL_LINE_CHARS))
    if (kept.length > RUST_OUTPUT_TAIL_LINES) kept.shift()
  }
  return {
    push(text, channel): void {
      if (channel === 'stderr') {
        for (const line of text.split(/\r?\n/))
          if (line) keep(`[stderr] ${line}`)
        return
      }
      const parts = (unfinished + text).split(/\r?\n/)
      // The unfinished line is cut like a kept one, so a line without an end cannot grow without bound.
      unfinished = (parts.pop() ?? '').slice(0, RUST_OUTPUT_TAIL_LINE_CHARS)
      for (const line of parts) keep(line)
    },
    flush(): void {
      if (unfinished) keep(unfinished)
      unfinished = ''
    },
    lines: () => [...kept],
  }
}
