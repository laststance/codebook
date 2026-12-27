import type { InstanceId, LearningItemId, RunId } from '../domainTypes'
import type { RustTestState, RustTestView } from '../rustTestRuntimeTypes'

import { projectRustCommonState } from './rustProjectionShared'

/** What {@link projectRustTestState} reads of the service's record of the run. */
type RustTestProjectionInput = {
  instanceId: InstanceId
  runId: RunId
  view: RustTestView | undefined
  itemId: LearningItemId | undefined
  controllable: boolean
  stopped: boolean
  ending: boolean
  hasError: boolean
  sanitize: (text: string) => string
}

/**
 * Projects a `rust-test` run into the fields the run resource and `codebook_status` show.
 * Called by {@link StudyService.state} for a run of the `rust-test` profile.
 *
 * @param input - The service's record of the run.
 * @returns `state`, `nextActions`, `participant`, and `rustTest` block.
 * @example projectRustTestState({ ...input, view }).state // => 'paused'
 */
export function projectRustTestState(input: RustTestProjectionInput) {
  const { view } = input
  const common = projectRustCommonState<RustTestState>({
    ...input,
    hasNaturalEnd: Boolean(view?.verdict),
  })
  return {
    state: common.state,
    nextActions: common.nextActions,
    participant: common.participant,
    rustTest:
      view && common.commonBlock
        ? {
            ...common.commonBlock,
            ...(view.packageName ? { packageName: view.packageName } : {}),
            ...(view.target ? { target: view.target } : {}),
            testFile: view.testFile,
            testName: view.testName,
            verdict: view.verdict,
          }
        : undefined,
  }
}
