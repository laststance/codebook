import type { InstanceId, LearningItemId, RunId } from '../domainTypes'
import type { RustBinState, RustBinView } from '../rustBinRuntimeTypes'

import { projectRustCommonState } from './rustProjectionShared'

/** Input read from the service's record of a `rust-bin` run for MCP resource projection. */
type RustBinProjectionInput = {
  instanceId: InstanceId
  runId: RunId
  view: RustBinView | undefined
  itemId: LearningItemId | undefined
  controllable: boolean
  stopped: boolean
  ending: boolean
  hasError: boolean
  sanitize: (text: string) => string
}

/**
 * Projects a live `rust-bin` run into the MCP run resource and `codebook_status` shape, keeping raw CLI arguments off the resource (reporting only `argCount`).
 * Called by `StudyService.state` for `rust-bin` runs.
 *
 * @param input - Service record and live run view.
 * @returns Projected `state`, `nextActions`, `participant`, and `rustBin` block.
 * @example projectRustBinState({ ...input, view }).state // => 'paused'
 */
export function projectRustBinState(input: RustBinProjectionInput) {
  const { view } = input
  const common = projectRustCommonState<RustBinState>({
    ...input,
    hasNaturalEnd: view?.outcome !== undefined,
  })
  return {
    state: common.state,
    nextActions: common.nextActions,
    participant: common.participant,
    rustBin:
      view && common.commonBlock
        ? {
            ...common.commonBlock,
            ...(view.packageName ? { packageName: view.packageName } : {}),
            ...(view.binName ? { binName: view.binName } : {}),
            ...(view.targetKind ? { targetKind: view.targetKind } : {}),
            cwd: view.cwd,
            argCount: view.argCount,
            outcome: view.outcome,
          }
        : undefined,
  }
}
