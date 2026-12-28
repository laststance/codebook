import {
  LARAVEL_OUTPUT_LINE_MAX_CHARS,
  LARAVEL_OUTPUT_TAIL_LINES,
  LARAVEL_OUTPUT_TAIL_MAX_CHARS,
} from './constants'
import type { OutputChannel } from './domainTypes'
import type { PhpRunMask } from './phpTestRuntimeTypes'
import { createOutputRedactor } from './utils/createOutputRedactor'
import { isSecretPhpName } from './utils/isSecretPhpName'
import {
  applicationLinesOf,
  saysServerStarted,
} from './utils/laravelServerLines'

/** A stream of the server. */
export type LaravelOutputChannel = OutputChannel

/** What stands for a line that is too long to be judged: a part of it could hold a part of a secret. */
const TOO_LONG = `[a line of more than ${LARAVEL_OUTPUT_LINE_MAX_CHARS} characters was left out]\n`
/** How much of the output's end is searched for the server's word that it listens. */
const START_SEARCH_CHARS = 1_024

/** One stream: what redacts it, and the line that has not ended yet. */
class OutputLines {
  private readonly redactor = createOutputRedactor(isSecretPhpName)
  private pending = ''
  /** Whether the rest of a line that was left out still comes. */
  private isSkipping = false

  /** Takes a piece and gives the lines that are whole by now. */
  write(text: string): string {
    return this.take(this.redactor.write(text))
  }

  /** Gives what is left at the end of the stream. */
  end(): string {
    const rest = this.take(`${this.redactor.end()}\n`)
    return rest === '\n' ? '' : rest
  }

  private take(text: string): string {
    this.pending += text
    const end = this.pending.lastIndexOf('\n') + 1
    let whole = this.pending.slice(0, end)
    this.pending = this.pending.slice(end)
    if (this.isSkipping && end > 0) {
      whole = whole.slice(whole.indexOf('\n') + 1)
      this.isSkipping = false
    }
    if (this.pending.length <= LARAVEL_OUTPUT_LINE_MAX_CHARS) return whole
    this.pending = ''
    if (this.isSkipping) return whole
    this.isSkipping = true
    return whole + TOO_LONG
  }
}

/**
 * What PHP's web server and the application behind it wrote: whole lines, hidden, without the server's reports about each connection.
 *
 * Why it exists: both servers of a page, with and without a debugger, hand on the same lines, quote the same last ones in a failure and learn from the same word that PHP listens. A secret is judged in a whole line, so no piece of one leaves before the rest came.
 * Made by {@link LaravelServerBase}.
 *
 * @example
 * const output = new LaravelServerOutput(mask, (text) => journal(text))
 * output.write('stderr', '[…] PHP 8.5.13 Development Server (http://127.0.0.1:52011) started\n')
 * output.hasServerStarted // => true
 */
export class LaravelServerOutput {
  private readonly channels = {
    stdout: new OutputLines(),
    stderr: new OutputLines(),
  }
  /** The last lines, as they were handed on. */
  private lastLines: string[] = []
  private recent = ''
  private hasStarted = false

  /**
   * @param mask - Hides the run's secrets; it can learn new ones while the server runs.
   * @param handOn - Gets every line of the application, hidden.
   */
  constructor(
    private readonly mask: PhpRunMask,
    private readonly handOn: (text: string) => void,
  ) {}

  /** Whether PHP said that it listens. */
  get hasServerStarted(): boolean {
    return this.hasStarted
  }

  /** Takes a piece of a stream as it came. */
  write(channel: LaravelOutputChannel, text: string): void {
    if (!this.hasStarted) {
      this.recent = (this.recent + text).slice(-START_SEARCH_CHARS)
      this.hasStarted = saysServerStarted(this.recent)
    }
    this.keep(this.channels[channel].write(text))
  }

  /** Hands on what the streams still hold, once PHP ended. */
  end(): void {
    for (const lines of Object.values(this.channels)) this.keep(lines.end())
  }

  /** The last lines, hidden by what the mask knows now. */
  tail(): string {
    return this.mask
      .hide(this.lastLines.join(''))
      .trimEnd()
      .slice(-LARAVEL_OUTPUT_TAIL_MAX_CHARS)
  }

  private keep(whole: string): void {
    const own = applicationLinesOf(whole)
    if (!own) return
    const hidden = this.mask.hide(own)
    this.lastLines = [
      ...this.lastLines,
      ...(hidden.match(/[^\n]*\n|[^\n]+$/g) ?? []),
    ].slice(-LARAVEL_OUTPUT_TAIL_LINES)
    this.handOn(hidden)
  }
}
