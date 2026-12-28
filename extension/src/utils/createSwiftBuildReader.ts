import { SWIFT_TEST_BUILD_FAILURE_LINES } from '../constants'

import { createOutputRedactor } from './createOutputRedactor'
import { cutTextToLength } from './cutTextToLength'
import { stripTerminalControls } from './stripTerminalControls'

/** An error as the compiler or SwiftPM reports it, from the start of a line. The compiler repeats it, indented, below the source it quotes. */
const ERROR_LINE = /^[^\s\d|`].*\berror:|^error:/
/** The lines with which SwiftPM closes a failed build; they name no cause, and one of them carries the compiler's whole command. */
const CLOSING_LINE =
  /^error: (?:Build failed|fatalError|.* (?:failed with a nonzero exit code|command failed with exit code \d+)\b)/
/** The most characters of one error line that a refusal quotes; the place and the sentence stand at its start. */
const ERROR_LINE_LIMIT_CHARS = 400
/** The most characters of an unfinished line that wait for its end; the rest of a longer one is no error's beginning. */
const PENDING_LIMIT_CHARS = 65_536

/** Reads both channels of one SwiftPM command. */
export type SwiftBuildReader = {
  /** Takes one whole line of the standard output. */
  readLine(line: string): void
  /** Takes the raw standard error. */
  stderr: { read(text: string): string; end(): string }
  /** The first errors, without the lines that only close a failed build when others say why. */
  errors(): string[]
  /** The last line the command wrote: where it stood when it was ended. */
  lastLine(): string | undefined
}

/**
 * Makes the reader of one SwiftPM command: each line goes on to the learner, and the errors are kept.
 *
 * Why it exists: SwiftPM writes the compiler's errors to either channel, depending on its build system, and puts the compiler's whole command after them, so the end of the output seldom names the cause.
 * Called by {@link buildSwiftPackageTest} for each command.
 *
 * @param onLine - Hears each line, without terminal sequences and with secrets masked.
 * @returns The reader.
 * @example
 * const reader = createSwiftBuildReader(() => undefined)
 * reader.readLine("/repo/Sources/Price.swift:4:9: error: cannot find 'cut' in scope")
 * reader.errors() // => ["/repo/Sources/Price.swift:4:9: error: cannot find 'cut' in scope"]
 */
export function createSwiftBuildReader(
  onLine: (line: string) => void,
): SwiftBuildReader {
  // One redactor for the whole command, because a key block runs over several lines.
  const redactor = createOutputRedactor()
  const causes = new Set<string>()
  const closing = new Set<string>()
  let last: string | undefined
  let pending = ''
  const tell = (released: string): void => {
    for (const line of released.split('\n')) {
      if (!line.trim()) continue
      last = line.trimEnd()
      onLine(last)
      if (!ERROR_LINE.test(line)) continue
      const kept = CLOSING_LINE.test(line) ? closing : causes
      if (kept.size < SWIFT_TEST_BUILD_FAILURE_LINES)
        kept.add(cutTextToLength(last, ERROR_LINE_LIMIT_CHARS))
    }
  }
  const readLine = (line: string): void =>
    tell(redactor.write(`${stripTerminalControls(line)}\n`))
  return {
    readLine,
    stderr: {
      read(text) {
        const lines = (pending + text).split(/\r?\n/)
        pending = (lines.pop() ?? '').slice(-PENDING_LIMIT_CHARS)
        for (const line of lines) readLine(line)
        return text
      },
      end() {
        if (pending) readLine(pending)
        pending = ''
        tell(redactor.end())
        return ''
      },
    },
    errors: () => [...(causes.size > 0 ? causes : closing)],
    lastLine: () => last,
  }
}
