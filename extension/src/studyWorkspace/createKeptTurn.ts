import { settledWithin } from '../utils/settledWithin'

/** A turn of the layout queue that is kept for one later step of the caller it was taken for; built by {@link createKeptTurn}. */
export type KeptTurn = {
  /** Runs one step inside the kept turn. @param step - The step, handed the check that its entry is still current. @returns The step's answer, or `undefined` once the turn is over or has its step: the caller then takes a turn of its own. */
  run<Result>(
    step: (assertCurrent: () => void) => Promise<Result>,
  ): Promise<Result> | undefined
  /** Gives the turn back without a step; does nothing once it is over. */
  end(): void
  /** Keeps the turn until its step ran or it was ended, at most `limitMs` before the step begins; the queue's operation awaits it last. A step's failure goes to the caller of {@link KeptTurn.run} alone. */
  keep(assertCurrent: () => void, limitMs: number): Promise<void>
}

/**
 * Builds a turn of the layout queue that stays taken between a reservation and the step that completes it.
 *
 * Why it exists: a run reserves the place of its output terminal, opens the terminal itself, and hands the place back to be locked and labelled. An entry of the Study that got its turn in between took the terminal for a change of the learner (VS Code) or could not prove which editor holds the keyboard (Cursor, whose Agent chat is an editor part of its own).
 * Called by {@link OutputTerminalColumn.prepareOutputTerminalPlace}.
 * @returns The turn, open until its step, its end or its limit.
 * @example
 * const turn = createKeptTurn()
 * void this.withLayout(signal, async (_lifetime, assertCurrent) => { reserve(); await turn.keep(assertCurrent, 5_000) })
 * await turn.run((assertCurrent) => complete(assertCurrent))
 */
export function createKeptTurn(): KeptTurn {
  let step: ((assertCurrent: () => void) => Promise<void>) | undefined
  let isOver = false
  let settle = (): void => {}
  const settled = new Promise<void>((resolve) => {
    settle = resolve
  })
  return {
    run<Result>(
      operation: (assertCurrent: () => void) => Promise<Result>,
    ): Promise<Result> | undefined {
      if (isOver) return undefined
      isOver = true
      return new Promise<Result>((resolve, reject) => {
        step = (assertCurrent): Promise<void> =>
          operation(assertCurrent).then(resolve, reject)
        settle()
      })
    },
    end(): void {
      isOver = true
      settle()
    },
    async keep(assertCurrent, limitMs): Promise<void> {
      await settledWithin(settled, limitMs)
      // From here on a late step takes a turn of its own.
      isOver = true
      await step?.(assertCurrent)
    },
  }
}
