import { PROJECT_BUILD_TIMEOUT_MS } from '../constants'

import type {
  BuildClock,
  BuildSpawner,
  BuildSpawnRequest,
} from './buildProcessTypes'
import { createBuildSpawner } from './createBuildSpawner'
import { createExtensionBuildError } from './createExtensionBuildError'
import { findChangedTrackedFile } from './findChangedTrackedFile'
import { hashTrackedFiles } from './hashTrackedFiles'
import { listTrackedFiles } from './listTrackedFiles'
import { overlongBuildClause } from './overlongBuildClause'
import { runBuildProcess, type BuildProcessEnd } from './runBuildProcess'
import { sleepUntilAborted } from './sleepUntilAborted'

const productionClock: BuildClock = {
  nowMs: () => Date.now(),
  delay: sleepUntilAborted,
}

/** What {@link runExtensionBuild} runs and compares. */
type ExtensionBuildRun = {
  repositoryRoot: string
  /** The folder whose tracked files must read the same after the build. */
  comparedFolder: string
  /** The processes of the build, one after another; the first that fails is the last one started. */
  processes: readonly Omit<BuildSpawnRequest, 'onOutput'>[]
  /** How a refusal names the build, such as `The WXT build`. */
  name: string
  /** What every refusal's `details` carry beside the reason. */
  details: Readonly<Record<string, unknown>>
  signal: AbortSignal
  clock?: BuildClock
  spawner?: BuildSpawner
}

/** How the build ended: by the caller's signal with the tracked files verified unchanged, or by itself. */
type ExtensionBuildEnd =
  | { kind: 'cancelled' }
  | { kind: 'ended'; end: BuildProcessEnd; durationMs: number }

/**
 * Runs the processes of a build one after another under one time budget, up to the first that fails.
 * Called by {@link runExtensionBuild}, which judges the end.
 * @param build - The processes and the cancellation.
 * @param clock - The clock of the budget.
 * @returns The end of the last process that ran; `undefined` when the signal came before the first.
 * @example await runInTurn(build, clock) // => { ending: 'exited', exit: { code: 0, signal: null }, … }
 */
async function runInTurn(
  build: ExtensionBuildRun,
  clock: BuildClock,
): Promise<BuildProcessEnd | undefined> {
  const startedAtMs = clock.nowMs()
  let end: BuildProcessEnd | undefined
  for (const request of build.processes) {
    // A stop that came before this process: what ran so far ended by itself, and nothing more starts.
    if (build.signal.aborted) break
    end = await runBuildProcess(
      request,
      build.spawner ?? createBuildSpawner,
      clock,
      build.signal,
      Math.max(0, PROJECT_BUILD_TIMEOUT_MS - (clock.nowMs() - startedAtMs)),
    )
    if (end.ending !== 'exited' || !end.treeEnded || end.exit?.code !== 0) break
  }
  return end
}

/**
 * Runs the processes that build an extension under one time budget and checks that the build changed no file Git tracks.
 * Why: a build is the project's own code, so whatever way it ends its processes must be gone and the learner must hear of a changed file before anything else; Codebook never restores files.
 * Called by {@link buildWxtExtension} and {@link buildProjectExtension}, which judge what the build wrote.
 * @param build - The processes, the folder to compare, the refusals' words, the cancellation and optional injected clock and spawner.
 * @returns
 * - `ended` with the last process's end and the whole duration
 * - `cancelled` when the signal ended the build, or came before its first process
 * @throws `StudyError` `EXTENSION_BUILD_FAILED` with reason `tracked-file-changed`, `tracked-files-unverified` or `timeout`, in that order.
 * @example
 * await runExtensionBuild({ repositoryRoot: '/repo', comparedFolder: '/repo/ext', processes: [request], name: 'The WXT build', details: {}, signal })
 * // => { kind: 'ended', end: { ending: 'exited', … }, durationMs: 8123 }
 */
export async function runExtensionBuild(
  build: ExtensionBuildRun,
): Promise<ExtensionBuildEnd> {
  const clock = build.clock ?? productionClock
  const refuse = (
    reason: string,
    sentence: string,
    details: Record<string, unknown> = {},
  ) =>
    createExtensionBuildError('EXTENSION_BUILD_FAILED', reason, sentence, {
      ...details,
      ...build.details,
    })
  const snapshot = await hashTrackedFiles(
    build.repositoryRoot,
    await listTrackedFiles(build.repositoryRoot, build.comparedFolder),
  )
  const startedAtMs = clock.nowMs()
  const end = await runInTurn(build, clock)
  // Cancelled before any process: nothing could have changed.
  if (end === undefined) return { kind: 'cancelled' }
  // The comparison runs on every ending, whatever the tree's state: a change is reported first.
  const comparison = await findChangedTrackedFile(
    build.repositoryRoot,
    snapshot,
  )
  if (comparison?.kind === 'changed')
    throw refuse(
      'tracked-file-changed',
      `${build.name} changed the tracked file ${comparison.path}; Codebook did not restore it.`,
      { path: comparison.path },
    )
  // A file that could not be read before or after the build was never compared.
  if (comparison?.kind === 'unverified')
    throw refuse(
      'tracked-files-unverified',
      `The tracked file ${comparison.path} could not be read before or after the build, so the build's effect on it could not be checked.`,
      { path: comparison.path },
    )
  if (!end.treeEnded)
    throw refuse(
      'tracked-files-unverified',
      "The build's processes could not be confirmed ended, so the tracked files could not be checked.",
    )
  if (end.ending === 'cancelled' || build.signal.aborted)
    return { kind: 'cancelled' }
  if (end.ending === 'timeout' || end.ending === 'silent')
    throw refuse(
      'timeout',
      `${build.name} ${overlongBuildClause(end.ending)}, so it and its processes were ended.\n${end.outputLines.join('\n')}`,
    )
  return { kind: 'ended', end, durationMs: clock.nowMs() - startedAtMs }
}
