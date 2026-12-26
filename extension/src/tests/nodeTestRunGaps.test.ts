import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

import { NODE_TEST_PROFILE } from '../constants'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type { NodeTestSourceStop } from '../ownedNodeTestRun'
import type { NodeTestRuntime } from '../runtime'
import { describeHistoryReplayRow } from '../utils/describeHistoryReplayRow'
import { projectNodeTestSection } from '../utils/projectNodeTestSection'
import { testReplayHistoryOf } from '../utils/testReplayHistoryOf'

import { createHarness } from './helpers'

/** How a run that already went on without its second stop ends. */
type Ending = {
  /** What the continuation past the second stop ends with, instead of the third stop. */
  thirdStopFails?: string
  /** The third stop arrives without its required fact. */
  isFactUnread?: boolean
  /** The test's exit code; left out, `codebook_stop` ends the run at its third stop. */
  exitCode?: number
}

/**
 * Runs a test of three declared stops whose second one the debugger could not place, through the service, until its history is sealed.
 * @param ending - How the run ends.
 * @returns What the chat, the replay and the Learning Library read of it then.
 * @example (await endedRunWithoutItsSecondStop({ exitCode: 1 })).chat // => 'The run has no pause at src/theme.ts:1. …'
 */
async function endedRunWithoutItsSecondStop(ending: Ending) {
  const harness = await createHarness(),
    { service } = harness
  try {
    const store = new NodeTestHistoryStore(
      join(harness.directory, '.learning'),
      '0'.repeat(64),
    )
    service.nodeHistoryStore = store
    service.environment.build.sourceHash = 'f'.repeat(64)
    const base = harness.configuration
    const inspections: NodeTestConfiguration['inspections'] = [
      { path: 'nextTheme', mode: 'value', required: true },
    ]
    const laterStop = { ...base.source, anchorIndex: 0, inspections }
    const configuration: NodeTestConfiguration = {
      version: 1,
      adapter: 'vitest-node',
      book: base.book,
      testFile: 'src/theme.test.ts',
      testTitles: ['theme', 'selects the dark theme'],
      testHash: 'a'.repeat(64),
      source: base.source,
      inspections,
      additionalStops: [laterStop, laterStop],
    }
    const stopAt = (
      index: number,
      facts: NodeTestSourceStop['facts'],
    ): NodeTestSourceStop => ({
      index,
      runId: 'node-run',
      sessionId: 'owned-session',
      threadId: 7,
      elapsedMs: 10 + index,
      worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
      source: base.source,
      frame: { id: 10 + index, name: 'applyTheme', line: 1, column: 1 },
      variables: [],
      facts,
      debuggerSnapshot: {
        version: 1,
        frames: [],
        variables: [],
        limitations: [],
      },
    })
    const read: NodeTestSourceStop['facts'] = [
      { path: 'nextTheme', mode: 'value', display: 'dark', type: 'string' },
    ]
    const secondStop = {
      declaredIndex: 1,
      stop: 'src/theme.ts:1',
      reason: 'The debugger could not place this stop.',
    }
    const stopsNotReached: (typeof secondStop)[] = []
    const runtime: NodeTestRuntime = {
      id: 'node-run',
      stopsNotReached,
      prepare: async () => stopAt(0, read),
      hasNextStop: () => stopsNotReached.length === 0,
      advance: async () => {
        stopsNotReached.push(secondStop)
        if (ending.thirdStopFails) throw new Error(ending.thirdStopFails)
        return {
          ...stopAt(2, ending.isFactUnread ? [] : read),
          stopsNotReached: [secondStop],
        }
      },
      complete: async () => ({
        exitCode: ending.exitCode ?? 0,
        signal: null,
        output: 'Tests 1',
        elapsedMs: 40,
      }),
      stop: async () => undefined,
    }
    service.environment.createNodeTestRun = async () => runtime
    // The start's idempotency key, named by what this run is for.
    const startKey = 'run-without-second-stop'
    const receipt = service.start({
      instanceId: service.instanceId,
      profile: NODE_TEST_PROFILE,
      key: startKey,
      configuration,
    })
    const record = service.record(receipt)
    await record.preparation
    const goOn = async (): Promise<void> => {
      // A stop that misses a fact, and a test that ended early, refuse the continuation that met them.
      await service
        .continue(service.state(record).participants.server!.continueArguments!)
        .catch(() => undefined)
    }
    await goOn()
    if (ending.exitCode !== undefined) await goOn()
    const sealed = await service.stop(receipt)
    const [summary] = await store.list()
    const history = testReplayHistoryOf(await store.read(summary!.studyId))
    return {
      chat: sealed.recording.reason,
      replay: projectNodeTestSection({
        history,
        selected: history.entries.at(-1),
        selectedStopVerified: true,
        applicationClosed: false,
      }).captureReason,
      libraryRow: describeHistoryReplayRow(summary!),
      libraryHover: summary!.reason,
    }
  } finally {
    await harness.close()
  }
}

// Protects from: a learner who sees a test replay that counts "Stop 2 of 2" and is told by nothing that a third stop was asked for, because the test failed or ended early (review of 0.2.197).
for (const { end, ending, reason } of [
  {
    end: 'failed',
    ending: { exitCode: 1 },
    reason:
      'The run has no pause at src/theme.ts:1. The test did not pass: Test failed · exit code 1.',
  },
  {
    end: 'ended before its next stop',
    ending: { thirdStopFails: 'Owned Node test exited with code 0.' },
    reason:
      'The run has no pause at src/theme.ts:1. The study operation failed. Cause: Owned Node test exited with code 0.',
  },
  {
    end: 'was stopped before its result',
    ending: {},
    reason:
      'The run has no pause at src/theme.ts:1. Node test was interrupted or did not produce every declared stop and a passing result.',
  },
  {
    end: 'failed after a stop whose value could not be read',
    ending: { exitCode: 1, isFactUnread: true },
    reason:
      'The run has no pause at src/theme.ts:1, and the debugger could not read the required fact value:nextTheme at src/theme.ts:1. The test did not pass: Test failed · exit code 1.',
  },
])
  test(`a test that ${end} says in the chat, the replay and the Learning Library what its run went on without`, async () => {
    // Act
    const said = await endedRunWithoutItsSecondStop(ending)

    // Assert
    assert.equal(said.chat, reason)
    assert.equal(said.replay, `Capture partial: ${reason}`)
    assert.match(said.libraryRow, /capture partial/)
    assert.equal(said.libraryHover, reason)
  })

test('a passed test names the stop and the value its run went on without in one sentence', async () => {
  // Act
  const { chat } = await endedRunWithoutItsSecondStop({
    exitCode: 0,
    isFactUnread: true,
  })

  // Assert
  assert.equal(
    chat,
    'The test passed, but the run has no pause at src/theme.ts:1, and the debugger could not read the required fact value:nextTheme at src/theme.ts:1. The debugger could not place this stop.',
  )
})
