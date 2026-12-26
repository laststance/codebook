import type { RustBinState, RustBinView } from '../rustBinRuntimeTypes'

import { describeRustCommonViewStatus } from './rustProjectionShared'

/** Short status bar labels for non-ended `rust-bin` states. */
const RUST_BIN_STATE_WORDS: Record<Exclude<RustBinState, 'ended'>, string> = {
  preparing: 'Rust binary starting',
  confirming: 'Waiting for confirmation',
  building: 'Building the Rust binary…',
  running: 'Rust binary running',
  paused: 'Paused by you in the debugger',
  'learner-paused': 'Paused by you in the debugger',
  stopped: 'Stopped',
  failed: 'Failed',
}

/**
 * Formats a concise status phrase for a live `rust-bin` run in the editor's bottom status area beside **Save learning replay** (2A).
 * Called by `StudyWorkspace` when rendering the Save item for a `rust-bin` run.
 *
 * @param view - Live run view fields.
 * @returns Short human-readable status text.
 * @example describeRustBinViewStatus({ state: 'ended', outcome: { exitCode: 0 }, stops: [] }) // => 'Exited with code 0'
 */
export function describeRustBinViewStatus(
  view: Pick<
    RustBinView,
    'state' | 'pause' | 'stops' | 'outcome' | 'runFailure' | 'buildState'
  >,
): string {
  return describeRustCommonViewStatus(view, RUST_BIN_STATE_WORDS, () =>
    view.outcome && view.outcome.exitCode !== null
      ? `Exited with code ${view.outcome.exitCode}`
      : 'Rust binary ended',
  )
}
