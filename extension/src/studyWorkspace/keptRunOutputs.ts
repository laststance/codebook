/**
 * Holds the output terminals of runs that are over, also of one whose terminal still waits for its place, until something takes their column.
 *
 * Why: the chat ends a run with `codebook_stop` before the learner has read its answer; the terminal closed with the run, and the output was gone when it was to be compared with the answer.
 * {@link StudyWorkspace} fills it at a run's end and empties it when the next run or a replay takes the left column, and when the reader is disposed. A learner's own close of a tab needs no entry here: the terminal's owner hears of it, and closing it again does nothing.
 *
 * @example
 * const outputs = new KeptRunOutputs()
 * outputs.keep(async () => terminalIsGone()) // => true: the run leaves its terminal
 * await outputs.closeAll() // the next run is about to open its own
 */
export class KeptRunOutputs {
  private readonly closers = new Set<() => Promise<boolean>>()
  private hasEnded = false

  /**
   * Takes over a terminal at the end of its run.
   * @param close - Closes the terminal and gives its column back; answers whether the terminal is gone.
   * @returns `false` once {@link end} ran: the run closes its terminal itself.
   */
  keep(close: () => Promise<boolean>): boolean {
    if (this.hasEnded) return false
    this.closers.add(close)
    return true
  }

  /** Whether the output of a run that is over stands in the window, or waits for its place there. @example outputs.isEmpty // => false between a script's end and the next run */
  get isEmpty(): boolean {
    return !this.closers.size
  }

  /** Closes every kept terminal; resolves once their columns are given back, whether or not one of them failed. A terminal the editor did not give up is kept, and asked again the next time. */
  async closeAll(): Promise<void> {
    const closers = [...this.closers]
    this.closers.clear()
    await Promise.all(
      closers.map(async (close) => {
        if (!(await close().catch(() => false))) this.closers.add(close)
      }),
    )
  }

  /** Closes every kept terminal and takes no more: the window's reader is going away. */
  end(): Promise<void> {
    this.hasEnded = true
    return this.closeAll()
  }
}
