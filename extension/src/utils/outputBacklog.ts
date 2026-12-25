/** What the terminal shows in place of output that was dropped. */
const DROPPED_OUTPUT_LINE = '[Codebook: earlier output is left out here.]\n'

/**
 * Keeps the last part of a run's output while no terminal shows it; owned by {@link ProcessOutputTerminalSlot}, which writes it to the terminal that comes later.
 * @example
 * const backlog = new OutputBacklog(200_000)
 * backlog.push('ready\n')
 * backlog.take() // => 'ready\n'
 */
export class OutputBacklog {
  private text = ''
  private hasDropped = false

  /** @param maxChars - The most characters to keep. */
  constructor(private readonly maxChars: number) {}

  /** Adds output, and drops the oldest beyond the limit. @example backlog.push('Listening on 4100\n') */
  push(text: string): void {
    this.text += text
    if (this.text.length <= this.maxChars) return
    this.text = this.text.slice(-this.maxChars)
    this.hasDropped = true
  }

  /** Whether nothing is kept. @example backlog.isEmpty // => false after push('ready\n') */
  get isEmpty(): boolean {
    return this.text === ''
  }

  /** Gives the kept output and forgets it. @returns The text, after a line that says so when some was dropped; empty when there is none. @example backlog.take() // => 'ready\n' */
  take(): string {
    const kept = this.hasDropped ? DROPPED_OUTPUT_LINE + this.text : this.text
    this.text = ''
    this.hasDropped = false
    return kept
  }
}
