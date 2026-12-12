import type { RustTestState, RustTestView } from '../rustTestRuntimeTypes'

/** Input read from `StudyService`'s `rust-test` record to project its MCP run resource. */
export type RustTestProjectionInput = {
  instanceId: string
  runId: string
  view: RustTestView | undefined
  itemId: string | undefined
  controllable: boolean
  stopped: boolean
  ending: boolean
  sanitize: (text: string) => string
}

/** Resolves the public `rust-test` state word from the run's view and service teardown flags. */
function rustTestStateWord(
  view: RustTestView | undefined,
  stopped: boolean,
  ending: boolean,
): RustTestState {
  if (stopped) {
    if (view?.state === 'ended') return 'ended'
    if (view?.state === 'failed') return 'failed'
    return 'stopped'
  }
  if (ending) return view?.state === 'failed' ? 'failed' : 'stopped'
  return view?.state ?? 'preparing'
}

/**
 * Projects a live `rust-test` run into the MCP run resource fields (`state`, `nextActions`, `participants.rust`, and `rustTest` block) without leaking private paths or offering `continueArguments` on learner pauses.
 *
 * Why it exists: keeps `StudyService.state` concise and lets the `rust-test` resource shape be unit-tested in isolation.
 * Called by `StudyService.state` for `rust-test` runs.
 *
 * @param input - Service state and current `RustTestView`.
 * @returns Projected state, nextActions, rust participant, and `rustTest` resource block.
 *
 * @example
 * ```ts
 * projectRustTestState(input).state // => 'paused'
 * ```
 */
export function projectRustTestState(input: RustTestProjectionInput) {
  const { view } = input
  const state = rustTestStateWord(view, input.stopped, input.ending)
  const pause = view?.pause
  const isResumable =
    input.controllable &&
    state === 'paused' &&
    pause?.kind === 'declared-stop' &&
    pause.continueArguments !== undefined
  const continueArguments = isResumable
    ? {
        instanceId: input.instanceId,
        runId: input.runId,
        ...pause.continueArguments!,
      }
    : undefined
  return {
    state,
    nextActions: [
      isResumable ? 'continue-rust' : undefined,
      !input.stopped ? 'stop' : undefined,
    ].filter((action): action is string => action !== undefined),
    participant: {
      snapshotUri: undefined,
      sourceUri: undefined,
      itemId: input.itemId,
      actionId: undefined,
      phase:
        state === 'paused' || state === 'learner-paused'
          ? ('paused' as const)
          : ('running' as const),
      resumable: isResumable,
      continueArguments,
    },
    rustTest: view && {
      state,
      ...(view.packageName ? { packageName: view.packageName } : {}),
      ...(view.target ? { target: view.target } : {}),
      testFile: view.testFile,
      testName: view.testName,
      prettyPrintersLoaded: view.prettyPrintersLoaded,
      captures: view.captures,
      ...(pause
        ? {
            pause: {
              ...pause,
              reason: input.sanitize(pause.reason),
              ...(continueArguments ? { continueArguments } : {}),
            },
          }
        : {}),
      ...(continueArguments ? { continueArguments } : {}),
      ...(view.verdict ? { verdict: view.verdict } : {}),
      outputTail: view.outputTail.map((line) => input.sanitize(line)),
      outputTruncated: view.outputTruncated,
      ...(view.cleanupConfirmed !== undefined
        ? { cleanupConfirmed: view.cleanupConfirmed }
        : {}),
    },
  }
}
