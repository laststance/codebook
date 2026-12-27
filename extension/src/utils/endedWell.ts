import type { ServerReplayModel } from './buildServerReplayModel'

/**
 * Says whether the run of a server, script, Rust, Swift, Bash or PHP replay was recorded whole and ended as it should, so the Learning summary tells its status below the steps and not before the explanation; called by {@link projectServerSection} for each Study message of such a replay.
 * A response counts whatever its status: a server that answers 503 has answered, and that answer is often the one explained.
 * @param model - The replay model.
 * @returns `false` for a capture that is not complete, a request without a response or never sent, and a run that failed, was stopped or ended with another result than a pass or its expected exit code.
 * @example endedWell(model) // => false for a script that exited with code 1
 */
export function endedWell(
  model: Pick<
    ServerReplayModel,
    'status' | 'events' | 'terminal' | 'endedBeforeAnswer' | 'earlyEnd'
  >,
): boolean {
  if (model.status !== 'complete') return false
  if (model.terminal?.type === 'end') return isPlannedEnd(model.terminal)
  return (
    model.terminal?.type === 'response' &&
    !model.endedBeforeAnswer &&
    model.earlyEnd === undefined &&
    model.events.every((event) => event.type !== 'request-failed')
  )
}

/** Says whether a run without a request exited with a pass or with the exit code it was expected to have; read by {@link endedWell}. @example isPlannedEnd(end) // => true for { kind: 'exited', exitCode: 0 } */
function isPlannedEnd(
  end: Extract<ServerReplayModel['terminal'], { type: 'end' }>,
): boolean {
  if (end.kind !== 'exited') return false
  // A Rust test's own verdict says more than the exit code of the program that ran it.
  if ('verdict' in end) return end.verdict?.outcome === 'passed'
  if ('result' in end) return isPlannedResult(end.result)
  return 'exitCode' in end && end.exitCode === 0
}

/** The result a Swift test program, a Bash script or PHPUnit recorded at its end. */
type RecordedResult = {
  exitCode: number | null
  /** The exit code a Bash script or a PHP test declares. */
  expectedExitCode?: number
  /** Whether a Swift test program came to the test. */
  testReached?: boolean
}

/** Says whether that result is the one a run is made for; read by {@link isPlannedEnd}. @example isPlannedResult({ exitCode: 2, expectedExitCode: 2 }) // => true */
function isPlannedResult(result: RecordedResult | undefined): boolean {
  return (
    result !== undefined &&
    result.exitCode === (result.expectedExitCode ?? 0) &&
    result.testReached !== false
  )
}
