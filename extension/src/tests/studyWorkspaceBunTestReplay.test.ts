import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import { ReplayDebugAdapter } from '../replayDebugAdapter'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { workspaceHarness } from './studyWorkspaceHarness'
import { saveBunTestHistory } from './utils/bunTestHistoryFixture'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import { shownApplicationView } from './utils/shownTestOutput'

before(async () => {
  await realProcessStart(process.pid)
})

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** What the reader handed the historical debugger last. */
type Presentation = Harness['historicalDebugPresentations'][number]

/** The thread the replay debugger names the Bun test run's one stop with. */
const STOP_THREAD = 'Recorded test stop 1 · src/redirect.ts:2'

/**
 * Saves a Bun test run's replay as the window that ran it does: through its own store over the reader's learning folder, so the reader has never seen it and reads it from storage, as after a window reload.
 * @param harness - The workspace harness.
 * @returns The replay's study id.
 * @example const studyId = await saveBunTestReplayInAnotherWindow(harness)
 */
async function saveBunTestReplayInAnotherWindow(
  harness: Harness,
): Promise<string> {
  const readerStore = harness.service.nodeHistoryStore!
  const header = await saveBunTestHistory(
    new NodeTestHistoryStore(
      readerStore.learningDirectory,
      readerStore.workspaceKey,
    ),
  )
  return header.studyId
}

/**
 * Opens a saved replay in the reader with Open replay and waits until the reader shows the Bun test run's stop in the historical debugger.
 * @param harness - The workspace harness.
 * @param studyId - The replay's study id.
 * @returns What the reader presented to the historical debugger at the stop.
 * @example const presentation = await openReplayAtItsStop(harness, studyId)
 */
async function openReplayAtItsStop(
  harness: Harness,
  studyId: string,
): Promise<Presentation> {
  await harness.reader.action('retry')
  await harness.reader.openLearningReplay(studyId)
  await waitUntil(
    () =>
      harness.historicalDebugPresentations.at(-1)?.label === STOP_THREAD &&
      !harness.postedMessages().at(-1)?.loading,
    'the reopened Bun test replay shows its stop',
    READER_RESULT_BOUND_MS,
  )
  return harness.historicalDebugPresentations.at(-1)!
}

/**
 * Reads the values native Variables lists in the "Recorded inspections" scope of the presented stop, through the replay debug adapter the historical debugger runs (its `present` selects the stop with these four arguments).
 * @param presentation - What the reader presented at the stop.
 * @returns The scope's variables.
 * @example recordedInspectionsOf(presentation) // => [{ name: 'url', value: "'/hello'", type: 'string', variablesReference: 0 }, …]
 */
function recordedInspectionsOf(
  presentation: Presentation,
): DebugProtocol.Variable[] | undefined {
  const messages: (DebugProtocol.Response | DebugProtocol.Event)[] = []
  const adapter = new ReplayDebugAdapter((message) => messages.push(message))
  let sequence = 0
  const request = (
    command: string,
    arguments_?: unknown,
  ): DebugProtocol.Response => {
    const requestSequence = ++sequence
    adapter.handleMessage({
      seq: requestSequence,
      type: 'request',
      command,
      arguments: arguments_,
    })
    const response = messages.find(
      (message) =>
        'request_seq' in message && message.request_seq === requestSequence,
    )
    assert.ok(response && 'request_seq' in response)
    return response
  }
  adapter.select(
    presentation.snapshot,
    presentation.label,
    presentation.sourceDocument,
    presentation.inspections,
  )
  request('configurationDone')
  const frame = request('stackTrace', { threadId: 1 }).body.stackFrames[0]
  const scope = request('scopes', { frameId: frame.id }).body.scopes.find(
    (candidate: DebugProtocol.Scope) =>
      candidate.name === 'Recorded inspections',
  )
  return scope
    ? request('variables', { variablesReference: scope.variablesReference })
        .body.variables
    : undefined
}

// protects=AC4: the two values a Bun test run declared and recorded at its stop are read again, unchanged, at that same stop when its saved replay is opened from storage, although a Bun stop saves no scope value; fails_when=the reopened replay shows another stop, loses or changes either value, or the history of a run that declares bun-test cannot be written or read back; no_claim=a live Bun run (the run path's real-Bun tests) and real Run and Debug rendering (Task 5's native check); the harness's historical debugger is a fake, whose presentation feeds the real replay debug adapter here
test('a saved Bun test replay reopened from storage shows the two values its stop recorded in native Variables', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const studyId = await saveBunTestReplayInAnotherWindow(harness)

    // Act
    const presentation = await openReplayAtItsStop(harness, studyId)
    const values = recordedInspectionsOf(presentation)

    // Assert
    assert.equal(presentation.label, STOP_THREAD)
    assert.deepEqual(values, [
      {
        name: 'url',
        value: "'/hello'",
        type: 'string',
        variablesReference: 0,
      },
      {
        name: 'status',
        value: '303',
        type: 'number',
        variablesReference: 0,
      },
    ])
  } finally {
    await harness.close()
  }
})

// protects=the Application pane of a Bun test replay the reader opens from storage names Bun test before the test's file and title path, in its header line and its accessible name; fails_when=the opened replay's Application pane shows the test without its runner; no_claim=the pixels of the header (Reader DOM, native) and the Learning summary's heading, which keeps the test path alone
test('a saved Bun test replay opened in the reader names Bun test beside its test in the Application pane', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const studyId = await saveBunTestReplayInAnotherWindow(harness)

    // Act
    await openReplayAtItsStop(harness, studyId)
    const view = shownApplicationView(harness)

    // Assert
    assert.equal(
      view?.test,
      'Bun test · test/core/redirect.test.ts › Redirect › handles redirect with explicit status',
    )
    assert.equal(
      view?.name,
      'Recorded test output · Bun test · test/core/redirect.test.ts › Redirect › handles redirect with explicit status · 0.20 s',
    )
  } finally {
    await harness.close()
  }
})
