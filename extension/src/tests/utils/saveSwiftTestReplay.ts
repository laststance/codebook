import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import type { NodeHistoryRepository } from '../../nodeHistoryRepository'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { startSwiftTestHistory } from '../../utils/startSwiftTestHistory'

import { swiftStopCapture } from './fakeSwiftTestRuntime'
import { scriptMaterialCiting } from './nodeScriptHistoryFixture'
import { SWIFT_PRICE_SOURCE } from './swiftRepositoryFixture'
import { swiftTestDeclaration } from './swiftTestHarness'

const PRICE_HASH = sha256(SWIFT_PRICE_SOURCE)

/** Saves a sealed Swift test run with two stops and the chat's explanation of both and of the end; `atPause` saves it before the program ended, after a hit nobody can call the test's; `configuration` declares a package's test instead. Called by the window tests of a Swift replay and of every kind of replay. @example await saveSwiftTestReplay(repositoryOf(harness), harness.directory) */
export async function saveSwiftTestReplay(
  repository: NodeHistoryRepository,
  workspace: string,
  { atPause = false, configuration = swiftTestDeclaration() } = {},
) {
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const begun = await startSwiftTestHistory({
    repository,
    workspace,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 24, 2, 0, 0),
      question: 'How does a discount cut the price?',
      configuration,
      configurationHash: 'a'.repeat(64),
    },
    hideRoots: (text) => text,
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in begun)
  const { sink } = begun.recorder
  sink.target(0, { toolchain: {} })
  sink.output(10, 'stdout', 'ok P1 no discount keeps the price\n')
  const first = swiftStopCapture(0, '200')
  sink.stop(20, 1, first.capture, first.snapshot)
  const second = swiftStopCapture(1, '50')
  sink.stop(30, 2, second.capture, second.snapshot)
  if (atPause) sink.unattributedHit(1)
  else
    sink.end(40, {
      kind: 'exited',
      result: {
        testReached: true,
        testFunction: 'closure #2 in price tests',
        exitCode: 0,
        testLines: ['ok P2 a discount cuts the price'],
      },
      stopsReached: [0, 1],
      stopsNotReached: [],
    })
  await begun.recorder.seal(undefined, 10_000)
  const { entries } = await repository.swiftTestHistories.read(studyId)
  const stops = entries.filter((entry) => entry.type === 'stop')
  const output = entries.find((entry) => entry.type === 'output')!
  const end = entries.find((entry) => entry.type === 'end')!
  await repository.swiftTestHistories.saveLearningMaterial(
    studyId,
    0,
    scriptMaterialCiting([
      { type: 'stop', sequence: stops[0]!.sequence, sourceHash: PRICE_HASH },
      { type: 'stop', sequence: stops[1]!.sequence, sourceHash: PRICE_HASH },
      { type: 'end', sequence: end.sequence },
    ]),
  )
  return { studyId, stops, output, end }
}
