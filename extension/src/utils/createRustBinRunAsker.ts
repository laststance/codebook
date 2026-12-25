import { NODE_SERVER_MODAL_RUN_ID_CHARS } from '../constants'
import type {
  RustBinRunAsker,
  RustBinRunQuestion,
} from '../rustBinRuntimeTypes'

import { askRunConfirmation } from './askRunConfirmation'
import type { ShowModalQuestion } from './askToSendStateChangingRequest'
import { RUN_SCRIPT_LABEL } from './createNodeScriptRunAsker'
import { describeCargoOptions } from './describeCargoOptions'

/**
 * Builds the native confirmation prompt shown before a `rust-bin` run compiles or executes a Cargo binary target.
 *
 * Why it exists: both `cargo build` (which can run `build.rs` scripts) and executing a compiled binary with CLI arguments can modify files, databases, or network state; the chat AI cannot answer this modal.
 * Called by `StudyEnvironment` once per editor window.
 *
 * @param show - Host modal dialog API.
 * @param notifyEnded - Shows a notice if the learner answers after the run already stopped waiting.
 * @returns {@link RustBinRunAsker} resolving `true` only when the learner clicks **Run once** while the run is still waiting.
 * @example
 * const ask = createRustBinRunAsker(show, notifyEnded)
 * await ask({ runId: 'r1', packageName: 'fallow-cli', kind: 'bin', binName: 'fallow', cargoFeatures: {}, cwd: '.', argsPreview: ', 1 argument ["list"]' }, signal)
 */
export function createRustBinRunAsker(
  show: ShowModalQuestion,
  notifyEnded: (shortRunId: string) => void,
): RustBinRunAsker {
  return (
    question: RustBinRunQuestion,
    signal: AbortSignal,
  ): Promise<boolean> => {
    const options = describeCargoOptions({
      cargoFolder: question.cargoFolder,
      ...question.cargoFeatures,
    })
    const shortRunId = question.runId.slice(0, NODE_SERVER_MODAL_RUN_ID_CHARS)
    return askRunConfirmation(
      show,
      notifyEnded,
      {
        title: `Build and run Rust ${question.kind === 'example' ? 'example' : 'binary'} ${question.binName} once?`,
        detail: `Codebook will build Cargo package ${question.packageName} (${question.kind} ${question.binName})${options && ` ${options}`} and run it once under the debugger in working folder ${question.cwd}${question.argsPreview} for run ${shortRunId}. Building runs Cargo build scripts and running the binary does whatever it does: it may change files, databases or remote services. Run it only if that is safe here. If this question stays after Codebook gave up waiting, Cancel it: an answer to it starts nothing.`,
        label: RUN_SCRIPT_LABEL,
        shortRunId,
      },
      signal,
    )
  }
}
