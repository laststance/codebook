import type { NodeHistoryRepository } from '../nodeHistoryRepository'
import {
  RustBinHistoryRecorder,
  type RustBinHistoryBegun,
} from '../rustBinHistoryRecorder'

import {
  buildRustBinHistoryHeader,
  type RustBinHistoryHeaderInput,
} from './buildRustBinHistoryHeader'
import { createRustBinArgSanitizer } from './maskRustBinArgValues'
import { buildRustHistoryBeginOptions } from './rustHistoryShared'
import type { CauseRoots } from './sanitizeCause'

type StartRustBinHistoryInput = {
  repository: NodeHistoryRepository | undefined
  workspace: string
  run: Omit<
    RustBinHistoryHeaderInput,
    'workspaceKey' | 'repositoryRevision' | 'hideRoots'
  >
  hideRoots: (text: string) => string
  roots?: CauseRoots
  describeCause: (error: unknown) => string
  startBoundMs?: number
  onFault?: (error: unknown) => void
  onAppendFailed?: () => void
}

/**
 * Starts the durable `rust-bins.v1/` history for a `rust-bin` run after learner confirmation within its start bound.
 * Never throws or blocks the live run: unavailable storage returns `{ unavailable }` so the run proceeds honestly.
 * Called lazily from `StudyService`'s `onConfirmed` callback right before `cargo build --bin`.
 *
 * @param input - Repository, workspace, prepared declaration, root hider, and callbacks.
 * @returns The active recorder or `{ unavailable }` cause.
 * @example const begun = await startRustBinHistory(input)
 */
export async function startRustBinHistory(
  input: StartRustBinHistoryInput,
): Promise<RustBinHistoryBegun> {
  const { repository } = input
  if (!repository)
    return { unavailable: 'learning storage is unavailable in this editor.' }
  const sanitize = createRustBinArgSanitizer(
    input.hideRoots,
    input.run.configuration.args,
    input.workspace,
  )
  return RustBinHistoryRecorder.begin(
    buildRustHistoryBeginOptions(
      repository.rustBinHistories,
      { ...input, hideRoots: sanitize, hidePathRoots: input.hideRoots },
      buildRustBinHistoryHeader,
    ),
  )
}
