import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import type { NodeHistoryRepository } from '../../nodeHistoryRepository'

import { COUNT_SCRIPT_HASH, recordCountRun } from './bashScriptHarness'
import { scriptMaterialCiting } from './nodeScriptHistoryFixture'

/** Runs the script once, saves its history with the chat's explanation of both stops and the end, and removes the script. Called by the window tests of a Bash replay and of every kind of replay. @example await saveBashScriptReplay(repositoryOf(harness), harness.directory) */
export async function saveBashScriptReplay(
  repository: NodeHistoryRepository,
  workspace: string,
) {
  const studyId = await recordCountRun(repository, workspace)
  // not cleanup: the replay has to stand without the script it was recorded from.
  await rm(join(workspace, 'scripts'), { recursive: true })
  const { entries } = await repository.bashScriptHistories.read(studyId)
  const stops = entries.filter((entry) => entry.type === 'stop')
  const output = entries.find((entry) => entry.type === 'output')!
  const end = entries.find((entry) => entry.type === 'end')!
  await repository.bashScriptHistories.saveLearningMaterial(
    studyId,
    0,
    scriptMaterialCiting([
      ...stops.map(({ sequence }) => ({
        type: 'stop' as const,
        sequence,
        sourceHash: COUNT_SCRIPT_HASH,
      })),
      { type: 'end', sequence: end.sequence },
    ]),
  )
  return { studyId, stops, output, end }
}
