import {
  RUST_BUILD_STATE_LINE_LIMIT_CHARS,
  RUST_CARGO_LINE_LIMIT_CHARS,
} from '../constants'

import { createOutputRedactor } from './createOutputRedactor'
import { stripTerminalControls } from './stripTerminalControls'

/** What a run hears of its Cargo build while Cargo works. */
export type CargoBuildListener = {
  /** One whole line as Cargo wrote it, without terminal sequences and with secrets masked, such as `   Compiling clay-util v2.2.9 (/repo/vendor/clay/crates/clay-util)`. */
  onLine(line: string): void
  /** Where the build stands, told when it changes: the count (`Compiling 143 of 390`), or one of Cargo's own lines whole, which {@link CargoBuildListener.onLine} then told as well. Its private folders are not hidden yet. */
  onState(state: string, isCount: boolean): void
  /** Cargo ended, whatever came of it. */
  onEnd(): void
}

/** Cargo's bar, whose two numbers count finished and planned compile steps: `    Building [===>    ] 143/390: clay-util, kiln-core(build)`; without the word when the learner's Cargo is set to quiet. */
const BUILD_BAR = /^\s*(?:Building\s+)?\[[=> ]*\]\s+(\d+)\/(\d+)(?=[:\s]|$)/

/** A line that says what is being done: Cargo's own (`    Updating crates.io index`, `   Compiling syn v3.0.1`) or rustup's (`info: downloading component 'rustc'`). The lines of a warning, its drawn code included, say nothing about the build. */
const STATUS_LINE = /^\s*[A-Z][a-z]+(?:ing|ed)\s|^info: /

/** The line Cargo writes before it waits, silent, for another Cargo (an editor's Rust extension checks in the same folder). */
const WAITS_FOR_LOCK = /^\s*Blocking\b/

/** Reads Cargo's stderr. */
type CargoBuildReader = {
  /** Takes a raw chunk and gives back what a log keeps of it: Cargo's lines, without the bars it draws over each other. */
  read(text: string): string
  /** Gives back the last line when Cargo ended without a line break after it. */
  end(): string
  /** Where the build stands, or stood when it ended; `undefined` before Cargo said anything. */
  state(): string | undefined
}

/**
 * Separates Cargo's lines from the bar it draws, and says from both where the build stands: the counted steps once a bar came, the last line about the work before that, and the line about a lock while Cargo waits for one.
 *
 * Why it exists: only the bar holds the total, so without it a first build of several hundred crates looks endless; and a bar kept as text would push the compiler's lines out of the tail an error quotes.
 * Called by {@link runCargoArtifactBuild} for the build of a Rust test or binary.
 *
 * @param listener - Hears each line and each change of the state.
 * @returns A reader for one build.
 * @example
 * const reader = createCargoBuildReader()
 * reader.read('   Compiling app v0.1.0\n    Building [=>   ] 1/6: app\r') // => '   Compiling app v0.1.0\n'
 * reader.state() // => 'Compiling 1 of 6'
 */
export function createCargoBuildReader(
  listener?: Pick<CargoBuildListener, 'onLine' | 'onState'>,
): CargoBuildReader {
  // One redactor for the whole stream, because a key block runs over several lines.
  const redactor = createOutputRedactor()
  let pending = ''
  let isCounted = false
  let state: string | undefined
  const tellState = (next: string, isCount: boolean): void => {
    if (next === state) return
    state = next
    listener?.onState(next, isCount)
  }
  /** Reads a bar, which Cargo colors where the learner's settings say so; answers whether the text was one. */
  const readBar = (text: string): boolean => {
    const [, done, total] = BUILD_BAR.exec(stripTerminalControls(text)) ?? []
    if (!done || !total) return false
    isCounted = true
    tellState(`Compiling ${done} of ${total}`, true)
    return true
  }
  const tellLines = (released: string): void => {
    for (const line of released.split('\n')) {
      if (!line.trim()) continue
      listener?.onLine(line.trimEnd())
      const isStatus = (isCounted ? WAITS_FOR_LOCK : STATUS_LINE).test(line)
      // Never cut here: half a private path would not be recognized as one.
      if (isStatus && line.length <= RUST_BUILD_STATE_LINE_LIMIT_CHARS)
        tellState(line.trim(), false)
    }
  }
  const readLine = (text: string): void =>
    tellLines(redactor.write(`${stripTerminalControls(text)}\n`))
  return {
    read(text) {
      const parts = (pending + text).split(/(\r?\n|\r)/)
      const rest = parts.pop() ?? ''
      // A line too long to be Cargo's keeps its end: the start of a bar or a status word is not in it anyway.
      pending = rest.slice(-RUST_CARGO_LINE_LIMIT_CHARS)
      let kept = ''
      for (let index = 0; index < parts.length; index += 2) {
        const line = parts[index] ?? ''
        if (parts[index + 1] !== '\r') {
          readLine(line)
          kept += `${line}\n`
          continue
        }
        // What ends with a carriage return alone is drawn over. At the end of a chunk it can also be a line whose line feed is still to come, unless it is a bar.
        const isLast = rest === '' && index === parts.length - 2
        if (!readBar(line) && isLast) pending = `${line}\r`
      }
      return kept
    },
    end() {
      const line = pending.replace(/\r$/, '')
      pending = ''
      if (line) readLine(line)
      tellLines(redactor.end())
      return line
    },
    state: () => state,
  }
}
