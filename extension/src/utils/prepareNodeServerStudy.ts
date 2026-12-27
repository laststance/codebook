import { NODE_TEST_PROFILE } from '../constants'
import { StudyError } from '../errors'
import type { RepositoryBookStore } from '../repositoryBook'
import type { RepositorySourceService } from '../repositorySource'
import { sha256 } from '../runtimeSupport/utils/sha256'

import type { CitedStopRefusalProfile } from './describeCitedStopMismatch'
import { pinCitedBookNode, type CitedStopDeclaration } from './pinCitedBookNode'

/**
 * What can end a run's preparation: the run's cancellation, and the time at which its preparation expires.
 * Made by {@link StudyService} when a run starts.
 * @example { signal: controller.signal, deadlineAt: 1_766_800_000_000 }
 */
export type StudyPreparationControl = Required<
  NonNullable<Parameters<RepositorySourceService['prepare']>[1]>
>

/**
 * Pins a node-server run's declared stops to the exact retained article revision before the server can be launched (D12), so a stop whose citation or file changed is refused while nothing runs.
 * Called by {@link StudyService} as the first asynchronous step of a node-server preparation, after the workspace trust check.
 * @param configuration - The strictly parsed node-server declaration.
 * @param books - The workspace's retained articles.
 * @param control - Shared cancellation and preparation deadline.
 * @param now - The clock the deadline is compared with.
 * @param subject - How the refusals name the run; a node-script preparation ({@link prepareNodeScriptStudy}) passes `Node script`.
 * @param refusalProfile - The profile a cited-stop refusal's opening names ({@link describeCitedStopMismatch}); `node-test`, as the Node runs' refusals read, unless a Rust test preparation ({@link prepareRustTestStudy}) passes `rust-test`.
 * @returns The declaration, its SHA-256 as the manifest names it, and the article node's descriptor with the cited sources at their retained revision.
 * @throws `RUNTIME_FAILED` when the preparation expired or was cancelled; what {@link pinCitedBookNode} throws otherwise.
 * @example
 * const { descriptor } = await prepareNodeServerStudy(configuration, books, { signal, deadlineAt })
 */
const PREPARATION_SUBJECT_NOUN = {
  'Node server': 'server',
  'Node script': 'script',
  'Rust test': 'Rust test',
  'Rust binary': 'Rust binary',
  'Swift test': 'Swift test',
  'Bash script': 'Bash script',
  'PHP test': 'PHP test',
} as const

export async function prepareNodeServerStudy<
  Configuration extends CitedStopDeclaration,
>(
  configuration: Configuration,
  books: RepositoryBookStore,
  control: StudyPreparationControl,
  now = Date.now,
  subject:
    | 'Node server'
    | 'Node script'
    | 'Rust test'
    | 'Rust binary'
    | 'Swift test'
    | 'Bash script'
    | 'PHP test' = 'Node server',
  refusalProfile: CitedStopRefusalProfile = NODE_TEST_PROFILE,
) {
  const assertActive = (): void => {
    if (control.signal.aborted || now() >= control.deadlineAt)
      throw new StudyError(
        'RUNTIME_FAILED',
        `${subject} preparation expired or was cancelled before the ${PREPARATION_SUBJECT_NOUN[subject]} started.`,
      )
  }
  assertActive()
  const descriptor = await pinCitedBookNode(
    configuration,
    books,
    control,
    subject,
    assertActive,
    refusalProfile,
  )
  return {
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    descriptor,
  }
}
