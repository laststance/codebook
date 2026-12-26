import assert from 'node:assert/strict'

import { LearningLibrary } from '../../learningLibrary'
import type { RecordingStore } from '../../recordingStore'

import { createConfiguredStudy } from './createConfiguredStudy'

/**
 * Saves the study of one browser run beside its recording, as the editor does while the run goes on.
 * Used by the tests of the saved library and of a chat's open, for which a recording without a study is no replay.
 * @param store - The recordings of the workspace, whose folder holds the studies too.
 * @param run - The run: its instance and its id, when it was saved, and the title of its article, which names it.
 * @returns The study's id.
 * @example await saveStudyOfRun(store, { instanceId, runId }) // => '0f…_7c…'
 */
export async function saveStudyOfRun(
  store: Pick<RecordingStore, 'learningDirectory' | 'workspaceKey'>,
  {
    instanceId,
    runId,
    savedAt = '2026-12-26T01:00:00.000Z',
    nodeTitle = 'Theme',
  }: {
    instanceId: string
    runId: string
    savedAt?: string
    nodeTitle?: string
  },
): Promise<string> {
  const { learningDirectory, workspaceKey } = store,
    studyId = `${instanceId}_${runId}`,
    study = createConfiguredStudy('const nextTheme = "dark";\n')
  assert.ok(study.descriptor)
  await new LearningLibrary(learningDirectory, workspaceKey).saveStudy({
    ...study,
    descriptor: { ...study.descriptor, nodeTitle },
    workspaceKey,
    id: studyId,
    instanceId,
    runId,
    savedAt,
    terminal: false,
    finalOutcome: 'pending-teardown',
    observations: study.observations.map((observation) => ({
      ...observation,
      interpretations: [],
      snapshotUri: `codebook://${instanceId}/runs/${runId}/snapshots/${encodeURIComponent(observation.id)}`,
    })),
  })
  return studyId
}
