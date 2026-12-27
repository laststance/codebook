import type { NodeHistoryRepository } from '../../nodeHistoryRepository'

import { PHP_CART_HASH } from './fakePhpTestRuntime'
import { scriptMaterialCiting } from './nodeScriptHistoryFixture'
import { recordPhpTestRun } from './phpTestHarness'

/** Saves the history of a PHP test run with two stops, one line of output and a failed test, and the chat's explanation of both stops and of the end. Called by the window tests of a PHP replay and of every kind of replay. @example await savePhpTestReplay(repositoryOf(harness), harness.directory) */
export async function savePhpTestReplay(
  repository: NodeHistoryRepository,
  workspace: string,
) {
  const studyId = await recordPhpTestRun(repository, workspace, {
    drive: (run) => {
      run.pauseAt(0, { dataSet: '"one tea"' })
      run.pauseAt(1, { dataSet: '"one tea"' })
      run.print('F\nFAILURES!\n')
      run.exit(1)
    },
  })
  const { entries } = await repository.phpTestHistories.read(studyId)
  const stops = entries.filter((entry) => entry.type === 'stop')
  const output = entries.find((entry) => entry.type === 'output')!
  const end = entries.find((entry) => entry.type === 'end')!
  await repository.phpTestHistories.saveLearningMaterial(
    studyId,
    0,
    scriptMaterialCiting([
      ...stops.map(({ sequence }) => ({
        type: 'stop' as const,
        sequence,
        sourceHash: PHP_CART_HASH,
      })),
      { type: 'end', sequence: end.sequence },
    ]),
  )
  return { studyId, stops, output, end }
}
