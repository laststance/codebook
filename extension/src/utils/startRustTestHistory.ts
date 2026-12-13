import type { NodeHistoryRepository } from '../nodeHistoryRepository'
import {
  RustTestHistoryRecorder,
  type RustTestHistoryBegun,
} from '../rustTestHistoryRecorder'

import {
  buildRustTestHistoryHeader,
  type RustTestHistoryHeaderInput,
} from './buildRustTestHistoryHeader'
import { readRepositoryRevision } from './readRepositoryRevision'
import type { CauseRoots } from './sanitizeCause'

/** What {@link startRustTestHistory} needs of the run and the service; the option names beside `run` are {@link startNodeScriptHistory}'s, so one helper of the service fills both. */
export type StartRustTestHistoryInput = {
  /** The workspace's history repository; `undefined` when learning storage is unavailable in this editor. */
  repository: NodeHistoryRepository | undefined
  /** The workspace folder whose repository revision the header pins. */
  workspace: string
  /** The run's identity and prepared declaration; the workspace key, the revision and the root hider are filled in here. */
  run: Omit<
    RustTestHistoryHeaderInput,
    'workspaceKey' | 'repositoryRevision' | 'hideRoots'
  >
  /** Hides the private roots of a recorded text; built from the same frozen snapshot as `roots`. */
  hideRoots: (text: string) => string
  /** The private roots behind `hideRoots`, frozen for the run, so a text cut inside a root is hidden by the same set. */
  roots?: CauseRoots
  /** Words a failure for the learner; names a full store with its own message. */
  describeCause: (error: unknown) => string
  /** The start's bound; the default 2 s unless a test names its own. */
  startBoundMs?: number
  /** Told once with the first fault of the run's sink; the history is already marked failed. */
  onFault?: (error: unknown) => void
  /** Told once when the history stopped taking entries while the run lives. */
  onAppendFailed?: () => void
}

/**
 * Starts the history of a rust-test run before Cargo plans and builds, within its bound, and never lets a failure refuse the run: storage unavailable, a full store or a refused start come back as the cause the run resource and Save show.
 * Called by the service right before it creates the Rust run; the run feeds `recorder.sink` ({@link RustTestHistorySink}).
 * @param input - The run, its prepared declaration and how to word a failure.
 * @returns The recorder to hand the run's sink to, or `{ unavailable }` with the cause.
 * @example
 * const begun = await startRustTestHistory(input)
 * if ('recorder' in begun) begun.recorder.sink.output(10, 'stdout', 'running 1 test\n')
 */
export async function startRustTestHistory(
  input: StartRustTestHistoryInput,
): Promise<RustTestHistoryBegun> {
  const { repository } = input
  if (!repository)
    return { unavailable: 'learning storage is unavailable in this editor.' }
  return RustTestHistoryRecorder.begin({
    start: async () =>
      repository.rustTestHistories.start(
        buildRustTestHistoryHeader({
          ...input.run,
          workspaceKey: repository.rustTestHistories.workspaceKey,
          repositoryRevision: await readRepositoryRevision(input.workspace),
          hideRoots: input.hideRoots,
        }),
      ),
    describeCause: input.describeCause,
    sink: {
      sanitize: input.hideRoots,
      roots: input.roots,
      onFault: input.onFault,
      onAppendFailed: input.onAppendFailed,
    },
    summarize: (studyId) => repository.rustTestHistories.summarize(studyId),
    startBoundMs: input.startBoundMs,
  })
}
