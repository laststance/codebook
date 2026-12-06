/**
 * Starts a run whose budgeted steps report a lapse ({@link runStepsWithinBudget}) and waits for it only until it settles or its first lapse comes, whichever is first, so a storage that stops answering never holds the command that started it; called by the Devin Desktop setup and removal and by the Antigravity setup and removal.
 * The run is never cut: after a lapse it goes on, and the caller decides what its late end does.
 * @param start - Starts the run with the callback its budgeted steps call on a lapse; a later lapse of the same run changes nothing here.
 * @returns
 * - `{ value }` when the run ended first
 * - `{ lapse, run }` when a step lapsed first, with the run still going on
 * @throws What the run threw when it ended first.
 * @example
 * const answer = await runUntilLapse((onLapse) => runStepsWithinBudget([{ name: 'saved setup', run: save }], 10_000, onLapse))
 * // => { lapse: 'saved setup', run } while the save still waits at 10 s
 */
export async function runUntilLapse<Lapse, Value>(
  start: (onLapse: (lapse: Lapse) => void) => Promise<Value>,
): Promise<{ value: Value } | { lapse: Lapse; run: Promise<Value> }> {
  let announceLapse!: (lapse: Lapse) => void
  const lapsed = new Promise<Lapse>((resolve) => {
    announceLapse = resolve
  })
  const run = start((lapse) => announceLapse(lapse))
  return await Promise.race([
    run.then((value) => ({ value })),
    lapsed.then((lapse) => ({ lapse, run })),
  ])
}
