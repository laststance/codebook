import type { SwiftTestView } from '../swiftTestRuntimeTypes'

import { projectRustCommonState } from './rustProjectionShared'
import { swiftTestIdentityOf } from './swiftTestIdentityOf'

/** What {@link projectSwiftTestState} reads of the service's record of the run. */
type SwiftTestProjectionInput = Omit<
  Parameters<typeof projectRustCommonState>[0],
  'view' | 'hasNaturalEnd'
> & { view: SwiftTestView | undefined }

/**
 * Projects a `swift-test` run into the fields the run resource and `codebook_status` show.
 * Called by `StudyService.state`.
 * @param input - The service's record of the run.
 * @returns `state`, `nextActions`, `participant` and the `swiftTest` block, which is absent before the run exists.
 * @example projectSwiftTestState({ ...input, view }).state // => 'paused'
 */
export function projectSwiftTestState(input: SwiftTestProjectionInput) {
  const { view } = input
  const { commonBlock, ...common } = projectRustCommonState({
    ...input,
    hasNaturalEnd: Boolean(view?.result),
  })
  if (!view || !commonBlock) return { ...common, swiftTest: undefined }
  return {
    ...common,
    swiftTest: {
      ...commonBlock,
      ...swiftTestIdentityOf(view),
      /** Which function the debugger saw at `testLine`: the proof of the test that paused. Absent for a package's test, which runs alone. */
      testFunction: view.testFunction,
      /** Hits of declared stops that could be another test's: not recorded, and said so. */
      unattributedHits: view.unattributedHits,
      result: view.result,
    },
  }
}
