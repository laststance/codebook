import { EXPLAIN_STOP_BEFORE_CONTINUING } from '../constants'
import type {
  InstanceId,
  LearningItemId,
  RunId,
  StopIndex,
} from '../domainTypes'
import type {
  RustTestCapture,
  RustTestHeldPause,
  RustTestPause,
  RustTestStop,
} from '../rustTestRuntimeTypes'

import { projectPauseControl } from './projectNodePause'

/** Shared fields of a Rust run view projected identically for `rust-test` and `rust-bin`. */
type RustProjectionCommonView<TState extends string> = {
  state: TState
  /** Where the Cargo build stands, while one runs. */
  buildState?: string
  /** Whether the Rust formatters were loaded; absent for a language that needs none. */
  prettyPrintersLoaded?: boolean
  stops: RustTestStop[]
  stopsReached: number[]
  pauseGeneration: number
  pause?: RustTestPause
  heldPause?: RustTestHeldPause
  captures: RustTestCapture[]
  runFailure?: unknown
  outputTail: string[]
  outputTruncated: boolean
  cleanupConfirmed?: boolean
  cleanupUnconfirmable?: string[]
}

/** Shared input to {@link projectRustCommonState}. */
type RustProjectionCommonInput<TState extends string> = {
  instanceId: InstanceId
  runId: RunId
  view: RustProjectionCommonView<TState> | undefined
  itemId: LearningItemId | undefined
  controllable: boolean
  stopped: boolean
  ending: boolean
  hasError: boolean
  hasNaturalEnd: boolean
  sanitize: (text: string) => string
}

/** Derives the terminal state word once a Rust run is stopped. */
function resolveStoppedRustStateWord(
  hasNaturalEnd: boolean,
  hasFailure: boolean,
): 'ended' | 'failed' | 'stopped' {
  if (hasNaturalEnd) return 'ended'
  return hasFailure ? 'failed' : 'stopped'
}

/**
 * Derives the external state word for a Rust run resource from service lifecycle flags and live view state.
 * Called by {@link projectRustCommonState}.
 *
 * @param input - Lifecycle flags and live view state.
 * @returns One of the run's live states or terminal/transitional service state words.
 * @example resolveRustStateWord(input) // => 'ended'
 */
function resolveRustStateWord<TState extends string>(
  input: Pick<
    RustProjectionCommonInput<TState>,
    'stopped' | 'ending' | 'hasError' | 'hasNaturalEnd' | 'view'
  >,
): TState | 'stopping' | 'ended' | 'failed' | 'stopped' | 'preparing' {
  const viewFailure = Boolean(input.view?.runFailure)
  if (input.stopped)
    return resolveStoppedRustStateWord(
      input.hasNaturalEnd,
      viewFailure || input.hasError,
    )
  if (input.ending || viewFailure) return 'stopping'
  return input.view ? input.view.state : 'preparing'
}

/**
 * Computes the shared projection envelope (`state`, `nextActions`, `participant`, and common Rust run block fields) for both `rust-test` and `rust-bin`.
 *
 * Why it exists: keeps pause control, state-word derivation, capture/unavailable formatting, and cleanup projection identical across Rust run profiles with zero duplication.
 * Called by {@link projectRustTestState} and {@link projectRustBinState}.
 *
 * @param input - Service record and common live run view fields.
 * @returns Common state word, controls, participant, and shared block fields (`undefined` before the run exists).
 * @example projectRustCommonState(input).state // => 'paused'
 */
export function projectRustCommonState<TState extends string>(
  input: RustProjectionCommonInput<TState>,
) {
  const { view } = input
  const state = resolveRustStateWord(input)
  const pause = state === 'paused' ? view?.pause : undefined
  const isResumable = input.controllable && pause !== undefined
  const { continueArguments, nextActions, participant } = projectPauseControl(
    input,
    pause,
    Boolean(pause || view?.heldPause),
    isResumable,
  )
  const pauseAndCaptures = view
    ? projectRustPauseAndCaptures(pause, view.captures, input.sanitize)
    : undefined
  return {
    state,
    nextActions,
    participant,
    commonBlock:
      view && pauseAndCaptures
        ? {
            state,
            ...(view.buildState
              ? { buildState: input.sanitize(view.buildState) }
              : {}),
            ...(view.prettyPrintersLoaded === undefined
              ? {}
              : { prettyPrintersLoaded: view.prettyPrintersLoaded }),
            stops: view.stops,
            stopsReached: view.stopsReached,
            ...rustStopsNotReached(
              view.stops,
              view.stopsReached,
              input.hasNaturalEnd,
            ),
            pauseGeneration: view.pauseGeneration,
            pause: pauseAndCaptures.pause,
            heldPause: view.heldPause && {
              reason: input.sanitize(view.heldPause.reason),
            },
            ...(continueArguments && {
              beforeContinuing: EXPLAIN_STOP_BEFORE_CONTINUING,
            }),
            continueArguments,
            captures: pauseAndCaptures.captures,
            outputTail: view.outputTail,
            outputTruncated: view.outputTruncated,
            ...projectRustCleanupFields(view, input.sanitize),
          }
        : undefined,
  }
}

/**
 * Lists the declared stops not reached once a Rust run exited naturally, in declared order.
 *
 * Why it exists: shared by `projectRustTestState` and `projectRustBinState` so both report `stopsNotReached` identically.
 * Called by {@link projectRustTestState} and {@link projectRustBinState}.
 *
 * @param stops - Declared stops in order.
 * @param stopsReached - Zero-based indices of stops hit so far.
 * @param hasNaturalEnd - Whether the run ended naturally (`verdict` for `rust-test`, `outcome` for `rust-bin`).
 * @returns `{ stopsNotReached }` after natural exit, or `{}` before.
 * @example rustStopsNotReached([{ index: 0, path: 'a.rs', line: 1 }], [], true) // => { stopsNotReached: [0] }
 */
function rustStopsNotReached(
  stops: readonly RustTestStop[],
  stopsReached: readonly number[],
  hasNaturalEnd: boolean,
): { stopsNotReached?: number[] } {
  if (!hasNaturalEnd) return {}
  const reached = new Set(stopsReached)
  return {
    stopsNotReached: stops
      .map((stop) => stop.index)
      .filter((index) => !reached.has(index)),
  }
}

/**
 * Projects cleanup confirmation and sanitized unconfirmable-process sentences for a Rust run resource.
 * Called by {@link projectRustTestState} and {@link projectRustBinState}.
 *
 * @param view - Cleanup fields from the run view.
 * @param sanitize - Private-root sanitizer.
 * @returns Optional `cleanupConfirmed` and sanitized `cleanupUnconfirmable`.
 * @example projectRustCleanupFields({ cleanupConfirmed: true }, (s) => s) // => { cleanupConfirmed: true }
 */
function projectRustCleanupFields(
  view: {
    cleanupConfirmed?: boolean
    cleanupUnconfirmable?: readonly string[]
  },
  sanitize: (text: string) => string,
): { cleanupConfirmed?: boolean; cleanupUnconfirmable?: string[] } {
  return {
    ...(view.cleanupConfirmed === undefined
      ? {}
      : { cleanupConfirmed: view.cleanupConfirmed }),
    ...(view.cleanupUnconfirmable
      ? {
          cleanupUnconfirmable: view.cleanupUnconfirmable.map((sentence) =>
            sanitize(sentence),
          ),
        }
      : {}),
  }
}

/**
 * Projects unavailable inspection fields for one Rust stop capture.
 * Called by {@link projectRustTestState} and {@link projectRustBinState}.
 *
 * @param capture - Capture's unavailable list and optional reason sentence.
 * @returns `{ unavailable, unavailableReason? }`.
 * @example projectRustUnavailableFields({ unavailableFacts: ['value:x'] }) // => { unavailable: ['value:x'] }
 */
function projectRustUnavailableFields(
  capture: Pick<RustTestCapture, 'unavailableFacts' | 'unavailableReason'>,
): { unavailable: string[]; unavailableReason?: string } {
  return {
    unavailable: capture.unavailableFacts,
    ...(capture.unavailableReason === undefined
      ? {}
      : { unavailableReason: capture.unavailableReason }),
  }
}

/** Names the data set a stop was reached in, for a test with a data provider; every other stop gets no field. Called by {@link projectRustPauseAndCaptures}. */
function projectDataSet(
  { dataSet }: Pick<RustTestCapture, 'dataSet'>,
  sanitize: (text: string) => string,
): { dataSet?: string } {
  return dataSet === undefined ? {} : { dataSet: sanitize(dataSet) }
}

/**
 * Projects the active declared pause and the full captures summary list for a Rust run resource.
 * Called by {@link projectRustTestState} and {@link projectRustBinState}.
 *
 * @param pause - Active declared pause when the run is paused, or `undefined`.
 * @param captures - Captures recorded so far in the run.
 * @param sanitize - Private-root sanitizer for frame names.
 * @returns Projected `pause` and `captures` objects.
 * @example projectRustPauseAndCaptures(undefined, [], (s) => s) // => { pause: undefined, captures: [] }
 */
function projectRustPauseAndCaptures(
  pause: RustTestPause | undefined,
  captures: readonly RustTestCapture[],
  sanitize: (text: string) => string,
) {
  const capture = pause ? captures[pause.captureIndex] : undefined
  return {
    pause:
      pause && capture
        ? {
            stopIndex: pause.stopIndex,
            sessionId: pause.sessionId,
            threadId: pause.threadId,
            generation: pause.generation,
            path: capture.source.path,
            line: capture.source.line,
            column: capture.source.column,
            sourceHash: capture.source.hash,
            function: sanitize(capture.frame.name),
            facts: capture.facts,
            ...projectRustUnavailableFields(capture),
            ...projectDataSet(capture, sanitize),
            capturedAtMs: capture.capturedAtMs,
          }
        : undefined,
    captures: captures.map((reached) => ({
      stopIndex: reached.stopIndex,
      path: reached.source.path,
      line: reached.source.line,
      function: sanitize(reached.frame.name),
      facts: reached.facts,
      ...projectRustUnavailableFields(reached),
      ...projectDataSet(reached, sanitize),
    })),
  }
}

/**
 * Formats the concise bottom-status phrase for a Rust run (`rust-test` or `rust-bin`) using profile-specific non-ended state labels and ended wording.
 * Called by {@link describeRustTestViewStatus} and {@link describeRustBinViewStatus}.
 *
 * @param view - Common status fields from the live run view.
 * @param stateWords - Map from non-ended state names to short labels.
 * @param describeEnded - Formats the `'ended'` state phrase.
 * @returns Short status bar phrase.
 * @example describeRustCommonViewStatus(view, words, () => 'Ended')
 */
export function describeRustCommonViewStatus<TState extends string>(
  view: {
    state: TState
    pause?: { stopIndex: StopIndex }
    stops: readonly unknown[]
    runFailure?: { code: string }
    buildState?: string
  },
  stateWords: Record<Exclude<TState, 'ended'>, string>,
  describeEnded: () => string,
): string {
  if (view.runFailure) return `Failed: ${view.runFailure.code}`
  if (view.state === 'paused' && view.pause)
    return `Paused at stop ${view.pause.stopIndex + 1} of ${view.stops.length}`
  if (view.state === 'ended') return describeEnded()
  // A build that takes minutes shows that it moves.
  if (view.buildState) return view.buildState
  return stateWords[view.state as Exclude<TState, 'ended'>]
}
