/** The turn of one piece of work among those that arrived beside it. */
type ArrivalTurn = {
  /** Settles once everything that arrived before is over; absent when nothing was under way. */
  readonly earlier?: Promise<unknown>
  /** Says that this work took its result, or gave it up. */
  end(): void
}

/**
 * Lets work that overlaps give its results in the order in which it arrived, however long each piece takes.
 *
 * Why it exists: a server can reach its next stop while the values of the one before are still being read, and the history, the chat and the learner read stops in the order the server reached them. Used by {@link NodeProcessRun} for the captures of its declared stops.
 * @example
 * const turn = turns.take() // in the turn the stop arrives
 * const read = await capture()
 * if (turn.earlier) await turn.earlier
 * accept(read)
 * turn.end()
 */
export class ArrivalTurns {
  private latest?: Promise<unknown>

  /** Takes the next turn; called synchronously when the work arrives. @example turns.take().earlier // => undefined for the first */
  take(): ArrivalTurn {
    const earlier = this.latest
    let end = (): void => undefined
    const ended = new Promise<void>((resolve) => {
      end = resolve
    })
    // Work given up early still stands behind what came before it, so nothing overtakes through it.
    const settled = earlier ? Promise.all([earlier, ended]) : ended
    this.latest = settled
    void settled.then(() => {
      if (this.latest === settled) this.latest = undefined
    })
    return { ...(earlier ? { earlier } : {}), end: (): void => end() }
  }
}
