import assert from 'node:assert/strict'
import { realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'

import type { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type { NodeTestSourceStop } from '../ownedNodeTestRun'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { CodebookDiagnostic } from '../utils/formatCodebookDiagnostic'

import {
  saveOneStopNodeHistory,
  workspaceHarness,
} from './studyWorkspaceHarness'
import { nodeTestHistoryHeader } from './utils/nodeTestHistoryFixture'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

const THEME_TEXT = 'const nextTheme = "dark";\n'
const THEME_NEXT_TEXT = 'export const applied = applyTheme(nextTheme);\n'
const PLACEHOLDER =
  '// Recorded source · Not recorded at this moment\n// The test journal holds no source state for this moment.\n'

/** The last view the reader posted to its panes. */
function lastView(harness: Harness) {
  return harness.postedMessages().slice(-1)[0]
}

/**
 * Lists the URIs of every editor tab that shows a test replay's recorded-source slot, in every group.
 * @param harness - The workspace harness.
 * @returns The slot tabs' URIs.
 * @example slotTabs(harness) // => ['codebook-source://…/node-history-slot/<studyId>/Captured-theme.ts']
 */
function slotTabs(harness: Harness): string[] {
  return harness.groups.flatMap((group) =>
    group.tabs.flatMap((tab) => {
      const input = tab.input as { uri?: { toString(): string } } | undefined
      const uri = input?.uri?.toString()
      return uri?.includes('/node-history-slot/') ? [uri] : []
    }),
  )
}

/**
 * Reads the end-of-line labels the reader last drew on a recorded-source slot; an empty list once it cleared them.
 * @param harness - The workspace harness.
 * @returns The label texts of the slot's last source identity decoration.
 * @example slotLabels(harness) // => ['  Recorded: src/theme.ts:1 · 0.20 s']
 */
function slotLabels(harness: Harness): string[] {
  const decoration = harness
    .sourceIdentityDecorations()
    .filter((call) => call.uri.includes('/node-history-slot/'))
    .at(-1)
  return (decoration?.ranges ?? []).map(
    (range) =>
      (range as { renderOptions?: { after?: { contentText?: string } } })
        .renderOptions?.after?.contentText ?? '',
  )
}

/**
 * Counts the times the reader drew or cleared the end-of-line label of a recorded-source slot.
 * @param harness - The workspace harness.
 * @returns The number of source identity decoration calls on a slot document.
 * @example slotLabelDraws(harness) // => 3
 */
function slotLabelDraws(harness: Harness): number {
  return harness
    .sourceIdentityDecorations()
    .filter((call) => call.uri.includes('/node-history-slot/')).length
}

/**
 * Names the slot document the editor shows now as the editor's URI.
 * @param harness - The workspace harness.
 * @returns The slot tab's URI.
 * @example slotUri(harness).path // => '/node-history-slot/<studyId>/Captured-theme.ts'
 */
function slotUri(harness: Harness) {
  const parsed = new URL(slotTabs(harness)[0]!)
  return new harness.editor.Uri(
    parsed.protocol.slice(0, -1),
    parsed.host,
    parsed.pathname,
  )
}

/**
 * Brings a learner's file in front of the group that shows the slot, with the keyboard in another group, so the slot tab stays open but hidden, as when another action of the reader or the learner shows another tab there.
 * @param harness - The workspace harness.
 * @returns The group's view column, for {@link showSlotAgain}.
 * @example const column = await coverSlot(harness)
 */
async function coverSlot(harness: Harness): Promise<number> {
  const column = harness.groups.find((group) =>
    group.tabs.some((tab) =>
      (tab.input as { uri?: { toString(): string } } | undefined)?.uri
        ?.toString()
        .includes('/node-history-slot/'),
    ),
  )!.viewColumn
  // The keyboard stays in another group, so what the cover shows in the slot's group is not the active editor.
  harness.activateEditorGroup(
    harness.groups.find((group) => group.viewColumn !== column)!.viewColumn,
  )
  const cover = join(harness.directory, 'cover.txt')
  await writeFile(cover, 'a learner file\n')
  await harness.editor.window.showTextDocument(harness.editor.Uri.file(cover), {
    viewColumn: column,
    preserveFocus: true,
    preview: false,
  })
  return column
}

/**
 * Brings the slot tab back in front of its group, with or without the keyboard.
 * @param harness - The workspace harness.
 * @param column - The slot group's view column.
 * @param preserveFocus - `false` gives the slot the keyboard as a click on its tab does.
 * @example await showSlotAgain(harness, column, false)
 */
async function showSlotAgain(
  harness: Harness,
  column: number,
  preserveFocus: boolean,
): Promise<void> {
  await harness.editor.window.showTextDocument(slotUri(harness), {
    viewColumn: column,
    preserveFocus,
    preview: false,
  })
}

/**
 * Saves a sealed test replay whose two stops stop in two files: output 1, stop 2 in `src/theme.ts`, output 3, stop 4 in `src/theme-next.ts`, result 5.
 * @param store - The workspace's history store.
 * @param nextPath - The repository path of the second stop's file.
 * @param nextText - The second stop's sealed source.
 * @returns The history's header.
 * @example const history = await saveTwoFileNodeHistory(harness.service.nodeHistoryStore!, 'lib/theme.ts')
 */
async function saveTwoFileNodeHistory(
  store: NodeTestHistoryStore,
  nextPath = 'src/theme-next.ts',
  nextText = THEME_NEXT_TEXT,
) {
  const oneStop = nodeTestHistoryHeader(store.workspaceKey)
  const nextSource = {
    path: nextPath,
    hash: sha256(nextText),
    line: 1,
    column: 8,
  }
  const configuration = {
    ...oneStop.configuration,
    additionalStops: [
      {
        ...nextSource,
        anchorIndex: 0,
        inspections: oneStop.configuration.inspections,
      },
    ],
  }
  const history = {
    ...oneStop,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
  }
  const writer = await store.start(history)
  const stopIn = (
    index: number,
    elapsedMs: number,
    source: { path: string; hash: string; line: number; column: number },
    text: string,
  ): NodeTestSourceStop => ({
    index,
    runId: 'test-run',
    sessionId: 'test-session',
    threadId: 1,
    elapsedMs,
    worker: { pid: 1, processGroup: 1, workspace: '/private/test' },
    source,
    frame: { id: index + 1, name: 'applyTheme', line: 1, column: 1 },
    variables: [{ name: 'nextTheme', value: 'dark', variablesReference: 0 }],
    facts: [
      { path: 'nextTheme', mode: 'value', display: 'dark', type: 'string' },
    ],
    debuggerSnapshot: {
      version: 1,
      frames: [
        {
          name: 'applyTheme',
          line: 1,
          column: 1,
          source: { name: source.path, text, hash: sha256(text), line: 1 },
          scopes: [{ name: 'Local', variables: [0] }],
        },
      ],
      variables: [
        { name: 'nextTheme', value: 'dark', type: 'string', children: [] },
      ],
      limitations: [],
    },
  })
  await writer.appendOutput({
    sequence: 1,
    elapsedMs: 100,
    channel: 'stdout',
    text: 'RUN src/theme.test.ts\n',
  })
  await writer.appendStop(
    stopIn(0, 200, history.configuration.source, THEME_TEXT),
  )
  await writer.appendOutput({
    sequence: 2,
    elapsedMs: 250,
    channel: 'stdout',
    text: 'between stops\n',
  })
  await writer.appendStop(stopIn(1, 300, nextSource, nextText))
  await writer.appendResult(
    { exitCode: 0, signal: null, output: 'Tests 1 passed' },
    400,
  )
  await writer.finish('complete')
  return history
}

/**
 * Opens a saved test replay through Open replay and waits until it shows the given moment.
 * @param harness - The workspace harness.
 * @param studyId - The replay's study id.
 * @param sequence - The moment the open lands on.
 * @example await openReplayAt(harness, history.studyId, 2)
 */
async function openReplayAt(
  harness: Harness,
  studyId: string,
  sequence: number,
): Promise<void> {
  await harness.reader.action('retry')
  await harness.reader.openLearningReplay(studyId)
  await waitUntil(
    () =>
      lastView(harness)?.nodeHistoryPosition?.sequence === sequence &&
      !lastView(harness)?.loading,
    `the test replay shows sequence ${sequence}`,
    READER_RESULT_BOUND_MS,
  )
}

/**
 * Selects one moment of the open test replay as the Study pane's event list does, and waits until the reader shows it.
 * @param harness - The workspace harness.
 * @param studyId - The replay's study id.
 * @param sequence - The moment to select.
 * @example await selectMoment(harness, history.studyId, 3)
 */
async function selectMoment(
  harness: Harness,
  studyId: string,
  sequence: number,
): Promise<void> {
  harness.receiveContext({
    type: 'node-history-event',
    revision: lastView(harness)!.revision,
    studyId,
    sequence,
  })
  await waitUntil(
    () =>
      lastView(harness)?.nodeHistoryPosition?.sequence === sequence &&
      !lastView(harness)?.nodeHistoryPosition?.pending,
    `sequence ${sequence} is selected`,
    READER_RESULT_BOUND_MS,
  )
}

// Value: protects=a verified stop of a test replay shows in one Codebook-owned recorded-source slot named after the stop's file, holding the stop's sealed source with its recorded label, and the replay debugger's frames open that slot on the thread `Recorded test stop <n> · <path>:<line>`; fails_when=the stop opens a document per stop, the slot holds other bytes or no label, or the debugger's frames name another document or the old "Recorded Node test stop" thread; why_new=PR-B2's recorded-source slot (Design 4, DS5, DS14, AC6); seam=none; no_claim=how the native editor draws the label or reveals the line (the source-slot spike and N49)
test('a test replay’s verified stop shows its sealed source in one recorded-source slot that the debugger’s frames open', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )

    // Act
    await openReplayAt(harness, history.studyId, 2)

    // Assert
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.match(
      tabs[0]!,
      new RegExp(
        `/node-history-slot/${history.studyId}/25a6634263c1/Captured-theme\\.ts$`,
      ),
    )
    assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
    const presentation = harness.historicalDebugPresentations.at(-1)!
    assert.equal(presentation.label, 'Recorded test stop 1 · src/theme.ts:1')
    assert.equal(presentation.sourceDocument?.uri, tabs[0])
    assert.equal(presentation.sourceDocument?.hash, sha256(THEME_TEXT))
  } finally {
    await harness.close()
  }
})

// Value: protects=moving from a stop to an output and on to the result keeps the one slot tab and shows the 4A placeholder there with no stopped line or label, while the debugger reads "Not recorded at this moment"; fails_when=an output or the result keeps the earlier stop's source, line or label in the slot, opens a second tab, or leaves the stop on the debugger; why_new=4A for the recorded source (Design 4, AC6; PRODUCT_GOAL partial history); seam=none; no_claim=the Study pane's 4A line, which PR-B1's section tests cover
test('an output and the result after a stop show the 4A placeholder in the same slot and no stop in the debugger', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slot = slotTabs(harness)[0]!

    // Act
    await selectMoment(harness, history.studyId, 3)

    // Assert
    assert.deepEqual(slotTabs(harness), [slot])
    assert.equal(await harness.readCapturedSource(slot), PLACEHOLDER)
    assert.deepEqual(slotLabels(harness), [])
    assert.equal(
      harness.historicalDebugInvalidationLabels().at(-1),
      'Not recorded at this moment',
    )
    assert.equal(
      lastView(harness)?.nodeHistoryPosition?.debuggerAvailable,
      undefined,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a stop in another file renames the slot after that file and closes the tab Codebook opened before, so moving across files and back leaves one slot tab, and each stop shows its own file's sealed bytes and label; fails_when=a tab per stop or per file stays open, the renamed slot serves the earlier file's bytes, or the label names the earlier stop; why_new=DS5's rename rule (Design 4, AC6); seam=none; no_claim=a tab the learner pinned or edited, which the rename never closes
test('a stop in another file renames the slot and closes the earlier slot tab', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)

    // Act
    await selectMoment(harness, history.studyId, 4)
    const afterRename = slotTabs(harness)
    const labelsAfterRename = slotLabels(harness)
    // The renamed slot serves its stop's sealed source while that stop is shown, and only then.
    const bytesAtRename = await harness.readCapturedSource(afterRename[0]!)
    await selectMoment(harness, history.studyId, 2)

    // Assert
    assert.equal(afterRename.length, 1)
    assert.match(afterRename[0]!, /\/Captured-theme-next\.ts$/)
    assert.equal(bytesAtRename, THEME_NEXT_TEXT)
    assert.deepEqual(labelsAfterRename, [
      '  Recorded: src/theme-next.ts:1 · 0.30 s',
    ])
    const back = slotTabs(harness)
    assert.equal(back.length, 1)
    assert.match(back[0]!, /\/Captured-theme\.ts$/)
    assert.equal(await harness.readCapturedSource(back[0]!), THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=a test replay that opens on its result (its saved position) shows the 4A placeholder in a slot named after its first verified stop's file and starts the debugger on the "Not recorded at this moment" thread; fails_when=the open shows no slot, names it after the test file although a stop verifies, or starts no debugger; why_new=Design 4's opening on an output or the result; seam=none; no_claim=a replay none of whose stops verifies, named after its test file (nodeSourceSlotName's unit test)
test('a test replay that opens on its result shows the placeholder slot named after its first verified stop’s file', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 3)

    // Act
    await openReplayAt(harness, history.studyId, 3)

    // Assert
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.match(tabs[0]!, /\/Captured-theme\.ts$/)
    assert.equal(await harness.readCapturedSource(tabs[0]!), PLACEHOLDER)
    assert.deepEqual(
      harness.historicalDebugPresentations.map(({ snapshot, label }) => ({
        snapshot,
        label,
      })),
      [{ snapshot: undefined, label: 'Not recorded at this moment' }],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the selection order (EN8): while the next stop's debugger presentation still loads, the slot already holds that stop's bytes with no stopped line or label and the Study position stays on the earlier moment; once the debugger shows the stop, the slot's label and the Study position commit together; fails_when=the slot keeps the earlier stop's label beside the next stop's debugger, or the Study position moves before the debugger shows the stop; why_new=Design 4's order (old moment left first, slot text confirmed before the debugger, commit after it; AC6); seam=the workspace harness's held historical debug presentation (a slow debugger); no_claim=the native frames of the transition, which N49 part 7 reviews; why_changed=F388: the pending position line ends with the loading words
test('while the next stop’s debugger still loads, the slot shows no earlier stop’s label and the Study position waits', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const held = harness.holdHistoricalDebugPresentation(true)

    // Act
    harness.receiveContext({
      type: 'node-history-event',
      revision: lastView(harness)!.revision,
      studyId: history.studyId,
      sequence: 4,
    })
    await held.started
    const slotDuringLoad = slotTabs(harness)
    const labelsDuringLoad = slotLabels(harness)
    const positionDuringLoad = lastView(harness)?.nodeHistoryPosition?.sequence
    held.release()
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the second stop commits',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(slotDuringLoad.length, 1)
    assert.equal(
      await harness.readCapturedSource(slotDuringLoad[0]!),
      THEME_NEXT_TEXT,
    )
    assert.deepEqual(labelsDuringLoad, [])
    // The list's selected row is the requested moment's while it loads (D29).
    assert.equal(positionDuringLoad, 4)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme-next.ts:1 · 0.30 s',
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=every surface leaves the earlier moment in one step (D29, F203): while the next stop's debugger presentation is held, the debugger has been emptied once, the slot holds the new stop's bytes with no line or label, the Study position names the stop being selected with no explanation, and the Application header has no time; the commit then shows all of them together; fails_when=the Study position, its explanation or the Application header keep the earlier moment beside the new stop's slot, or the debugger keeps the earlier frames; why_new=N49 part 7's 0.1 to 0.6 s of mixed moments; seam=the workspace harness's held historical debug presentation; no_claim=the native frames of the transition, which the driving agent's N49 recheck reads
test('while the next stop’s debugger presentation is held, the Study position and the Application header have left the earlier moment', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const shownBefore = lastView(harness)?.nodeHistorySection
    const invalidationsBefore =
      harness.historicalDebugInvalidationLabels().length
    const held = harness.holdHistoricalDebugPresentation(true)

    // Act
    harness.receiveContext({
      type: 'node-history-event',
      revision: lastView(harness)!.revision,
      studyId: history.studyId,
      sequence: 4,
    })
    await held.started
    const duringSection = lastView(harness)?.nodeHistorySection
    const duringRow = { ...lastView(harness)?.nodeHistoryPosition }
    const duringApplication = harness.applicationOutputs().at(-1)?.view
    const invalidationsDuring =
      harness.historicalDebugInvalidationLabels().length - invalidationsBefore
    const tabsDuring = slotTabs(harness)
    const labelsDuring = slotLabels(harness)
    held.release()
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the second stop commits',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(shownBefore?.position, 'Stop 1 of 2 · 0.20 s')
    assert.equal(duringSection?.position, 'Stop 2 of 2 · 0.30 s · loading…')
    assert.equal(duringSection?.explanation, undefined)
    assert.equal(duringSection?.selectedStepId, undefined)
    assert.equal(duringApplication?.time, 'Recorded test output')
    assert.equal(duringApplication?.region, undefined)
    assert.deepEqual(duringRow, { sequence: 4, eventIndex: 3, pending: true })
    assert.equal(invalidationsDuring, 1)
    assert.equal(tabsDuring.length, 1)
    assert.deepEqual(labelsDuring, [])
    assert.equal(
      lastView(harness)?.nodeHistorySection?.position,
      'Stop 2 of 2 · 0.30 s',
    )
    assert.equal(
      harness.applicationOutputs().at(-1)?.view.time,
      'Recorded test output · 0.30 s',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the debugger is presented only once the slot's document shows the stop's bytes, so its frame never points at a line of earlier text; fails_when=the debugger presentation starts while the slot's document still shows the placeholder; why_new=Design 4's order, step 2 before step 3 (slotReady, AC6); seam=the workspace harness's held delivery of a provider result to the open slot document (a delay between the slot's bytes and the frames); no_claim=how long the native editor takes to apply a provider result
test('the debugger is presented at a stop only after the slot’s document shows that stop’s bytes', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 1)
    await openReplayAt(harness, history.studyId, 1)
    const presentationsBefore = harness.historicalDebugPresentations.length
    const heldUpdate = harness.holdNextSourceUpdate()

    // Act
    harness.receiveContext({
      type: 'node-history-event',
      revision: lastView(harness)!.revision,
      studyId: history.studyId,
      sequence: 2,
    })
    await heldUpdate.started
    const presentationsWhileHeld = harness.historicalDebugPresentations.length
    heldUpdate.release()
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 2 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the stop commits',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(presentationsWhileHeld, presentationsBefore)
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.label,
      'Recorded test stop 1 · src/theme.ts:1',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the reader position is written after the commit: a slow position write never holds the shown moment back; fails_when=the Study position waits for the write; why_new=Design 4's order (the position persisted after the commit, never awaited before it; AC6); seam=the history store's position write, held by the test; no_claim=the write's outcome, which the position tests cover
test('a slow reader position write does not hold the selected moment back', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  let releaseWrite = (): void => {}
  // The held writes, awaited before the harness removes its folders, so no late write lands in a folder being removed.
  const heldWrites: Promise<unknown>[] = []
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await openReplayAt(harness, history.studyId, 2)
    const writeHeld = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    const save = store.saveReaderPosition.bind(store)
    context.mock.method(
      store,
      'saveReaderPosition',
      (...args: Parameters<NodeTestHistoryStore['saveReaderPosition']>) => {
        const write = writeHeld.then(() => save(...args))
        heldWrites.push(write)
        return write
      },
    )

    // Act
    harness.receiveContext({
      type: 'node-history-event',
      revision: lastView(harness)!.revision,
      studyId: history.studyId,
      sequence: 3,
    })
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 3 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the result commits while its position write is held',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.match(
      lastView(harness)?.nodeHistorySection?.position ?? '',
      /^Result /,
    )
  } finally {
    releaseWrite()
    await Promise.allSettled(heldWrites)
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=a reader position queued in the instant between the write loop's last check and the end of its run is still written, so the learner's last moment is the position that reopens; fails_when=the loop has ended but its run is not yet cleared, the late call sees a running writer and returns, and nothing writes the latest position; why_new=F366 (the run was cleared one microtask after the loop saw an empty queue); seam=the history store's position write, answered by a thenable whose continuation queues the next position right behind the loop's own; no_claim=the write's outcome or the disk
test('a reader position queued as the position write loop ends is still written', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  const writtenSequences: number[] = []
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await openReplayAt(harness, history.studyId, 2)
    const selected = harness.reader['selectedNodeHistory']!
    // Wait for the open's own position write to end, so only the two writes of this test remain.
    await waitUntil(
      () => harness.reader['nodeHistoryPositionWrites'].size === 0,
      'the open’s position write ends',
      READER_RESULT_BOUND_MS,
    )
    context.mock.method(
      store,
      'saveReaderPosition',
      (...args: Parameters<NodeTestHistoryStore['saveReaderPosition']>) => {
        writtenSequences.push(args[1])
        const isFirstWrite = writtenSequences.length === 1
        // The loop awaits this thenable: its continuation is queued by `onFulfilled`, and the next position is queued right behind it, before the run's end is announced.
        return {
          then(onFulfilled: () => void): void {
            onFulfilled()
            if (isFirstWrite)
              queueMicrotask(() =>
                harness.reader['queueNodeHistoryPositionWrite'](selected, 3),
              )
          },
        } as unknown as Promise<void>
      },
    )

    // Act
    harness.reader['queueNodeHistoryPositionWrite'](selected, 2)
    await waitUntil(
      () => writtenSequences.length >= 2,
      'the position queued at the loop’s end is written',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.deepEqual(writtenSequences, [2, 3])
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=closing the reader waits for a reader position that was queued as the write loop ended and written by the loop the end restarted, so no save runs after the close resolved; fails_when=the close waits only for the writes running when it began, returns while the restarted loop still saves, and the save then lands in storage that is being removed; why_new=Cycle 0050 F395 (the drain snapshotted the running writes once, and the F366 restart is not in the snapshot); seam=the history store's position write, answered by a held thenable whose continuation queues the next position behind the loop's own, and a second write that ends after 300 ms; no_claim=the bound NODE_HISTORY_POSITION_DRAIN_MS on a write that never returns
test('closing the reader waits for the position write that the write loop restarted at its end', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  const order: string[] = []
  let releaseFirstWrite = (): void => {}
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await openReplayAt(harness, history.studyId, 2)
    const selected = harness.reader['selectedNodeHistory']!
    // Wait for the open's own position write to end, so only the two writes of this test remain.
    await waitUntil(
      () => harness.reader['nodeHistoryPositionWrites'].size === 0,
      'the open’s position write ends',
      READER_RESULT_BOUND_MS,
    )
    const firstWriteHeld = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve
    })
    context.mock.method(
      store,
      'saveReaderPosition',
      (...args: Parameters<NodeTestHistoryStore['saveReaderPosition']>) => {
        if (args[1] === 2)
          // The loop awaits this thenable: once released, the next position is queued right behind the loop's own continuation, before the run's end is announced.
          return {
            then(onFulfilled: () => void): void {
              void firstWriteHeld.then(() => {
                onFulfilled()
                queueMicrotask(() =>
                  harness.reader['queueNodeHistoryPositionWrite'](selected, 3),
                )
              })
            },
          } as unknown as Promise<void>
        return new Promise<void>((resolve) => {
          setTimeout(() => {
            order.push('second position saved')
            resolve()
          }, 300)
        })
      },
    )
    harness.reader['queueNodeHistoryPositionWrite'](selected, 2)

    // Act
    const closing = harness.reader.close().then(() => {
      order.push('reader closed')
    })
    releaseFirstWrite()
    await closing

    // Assert
    assert.deepEqual(order, ['second position saved', 'reader closed'])
  } finally {
    releaseFirstWrite()
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=the failure of a moment's presentation reaching the learner as itself when the return to the committed moment fails too, so the Study names why the moment did not open and not a secondary slot error; fails_when=the return's error replaces the presentation's error; why_new=F368 (the return was awaited inside the catch, so its throw hid the original); seam=the workspace harness's held historical debug presentation, rejected, and the return to the committed moment made to throw; no_claim=what the return would have shown
test('a failed presentation is reported as itself when the return to the committed moment fails too', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    context.mock.method(
      harness.reader as unknown as {
        returnToCommittedNodeMoment: () => Promise<void>
      },
      'returnToCommittedNodeMoment',
      () => Promise.reject(new Error('The return failed.')),
    )
    const held = harness.holdHistoricalDebugPresentation(true)
    const selecting = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )
    // The rejection is awaited below, after the held presentation fails.
    const outcome = assert.rejects(selecting, {
      // The move's failure carries the open path's recovery clause and names the presentation's own cause (Cycle 0051, DS-G); the return failed, so it claims no shown moment (Cycle 0052 pt2, local CodeRabbit round 5).
      message:
        'The recorded moment could not be shown: The presentation failed. Select this stop again to retry.',
    })
    await held.started

    // Act
    held.reject(new Error('The presentation failed.'))

    // Assert
    await outcome
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=two quick selections show only the last one: the first selection, overtaken while its debugger presentation loads, commits nothing, and the slot, its label and the Study position all show the last moment; fails_when=the overtaken stop's label, slot bytes or Study position appear after the later selection; why_new=Design 4's generations (rapid seeks, AC6); seam=the workspace harness's held historical debug presentation; no_claim=Play's own pacing (the timeline and pacing tests)
test('a stop selection overtaken by an output selection leaves only the output on every surface', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const held = harness.holdHistoricalDebugPresentation(true)
    const overtaken = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )
    await held.started

    // Act
    harness.receiveContext({
      type: 'node-history-event',
      revision: lastView(harness)!.revision,
      studyId: history.studyId,
      sequence: 3,
    })
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 3 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the output commits',
      READER_RESULT_BOUND_MS,
    )
    held.reject(new Error('Historical debugger presentation was superseded.'))
    // The overtaken selection has ended, whatever it left behind.
    await overtaken

    // Assert
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 3)
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.equal(await harness.readCapturedSource(tabs[0]!), PLACEHOLDER)
    assert.deepEqual(slotLabels(harness), [])
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a recorded-source slot that cannot open is told in the Study pane with the stop's number and the cause, written once to Output › Codebook, and leaves the moment selected with no stop on the debugger; Retry opens the slot again and retires the row; fails_when=the failure is silent, names no stop, writes no entry, keeps the earlier moment, or Retry leaves the row or renders a saved study's source instead; why_new=S2-1 for the slot (Design 4, the String catalog's open failure, AC17); seam=the workspace harness's injected failure of a non-file document open; no_claim=a slot that opens but whose bytes do not show within the bound (the same row, by NODE_HISTORY_TRANSITION_BOUND_MS)
test('a recorded-source slot that cannot open is told with its stop and cause, and Retry opens it again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 1)
    await openReplayAt(harness, history.studyId, 1)
    harness.failCurrentSourceOpen()

    // Act
    await selectMoment(harness, history.studyId, 2)
    const failedView = lastView(harness)!
    harness.restoreCurrentSourceOpen()
    await harness.reader.action('retry')

    // Assert
    assert.equal(failedView.nodeHistoryPosition?.sequence, 2)
    assert.equal(failedView.nodeHistoryPosition?.debuggerAvailable, false)
    assert.ok(
      failedView.errors.includes(
        'Codebook could not open the recorded source of stop 1: Injected current source open failure. Details: Output › Codebook.',
      ),
    )
    assert.deepEqual(
      logged.map(({ surface, studyId, profile, cause }) => ({
        surface,
        studyId,
        profile,
        cause,
      })),
      [
        {
          surface: 'open:recorded-source',
          studyId: history.studyId,
          profile: 'node-test',
          cause: 'Injected current source open failure',
        },
      ],
    )
    assert.equal(lastView(harness)?.errors.length, 0)
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 2)
    assert.equal(
      await harness.readCapturedSource(slotTabs(harness)[0]!),
      THEME_TEXT,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=Retry or Inspect on the moment already shown whose slot fails to open leaves the moment with no stop in the debugger and the slot's document at its loading text, so late bytes of the failed show cannot appear undecorated beside the failure row; fails_when=the failed branch leaves the debugger on the shown stop (no invalidation) or the slot document keeps the stop's bytes; why_new=F170 (the failed branch skipped the leave step because the moment did not change); seam=the workspace harness's injected failure of a non-file document open and its invalidation labels; no_claim=the wording of the failure row
test('a reselect of the shown stop whose slot fails to open empties the debugger and resets the slot to its loading text', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 2)
    await openReplayAt(harness, history.studyId, 2)
    // The learner closes the slot's tab by hand, so a reselect of the shown stop opens the slot again.
    const slotAddress = slotTabs(harness)[0]!
    const slotTab = harness.groups
      .flatMap((group) => group.tabs)
      .find((tab) =>
        (
          tab.input as { uri?: { path?: string } } | undefined
        )?.uri?.path?.includes('/node-history-slot/'),
      )!
    harness.closeTabByHand(slotTab)
    const invalidationsBefore =
      harness.historicalDebugInvalidationLabels().length
    harness.failCurrentSourceOpen()

    // Act
    await harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      2,
    )

    // Assert
    assert.equal(
      harness.historicalDebugInvalidationLabels().length - invalidationsBefore,
      1,
    )
    assert.equal(
      lastView(harness)?.nodeHistoryPosition?.debuggerAvailable,
      false,
    )
    assert.equal(
      await harness.readCapturedSource(slotAddress),
      '// Loading recorded source…\n',
    )
    assert.equal(harness.reader['nodeSourceSlot']?.stop, undefined)
  } finally {
    harness.restoreCurrentSourceOpen()
    await harness.close()
  }
})

// Value: protects=Retry answers each failure row with its own remedy while a test replay is shown (D43, F167): the layout, Application and reader rows get the render of the selection and no new selection of the moment, so Play is not paused and no debugger is restarted for them; fails_when=Retry selects the shown moment again for a row that is not the replay's own, so the render of the selection is lost; why_new=F167 (Retry re-selected the moment for every error kind); seam=the reader's error rows set by hand and a spy on the render of the selection; no_claim=what each render repairs
for (const row of ['layout', 'application', 'reader'] as const) {
  test(`Retry with a ${row} row while a test replay is shown renders the selection and does not select its moment again`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      const history = await saveOneStopNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      await openReplayAt(harness, history.studyId, 2)
      harness.reader['errors'].set(row, 'Injected failure')
      const render = harness.reader['renderSelection'].bind(harness.reader)
      let renders = 0
      harness.reader['renderSelection'] = (...args): Promise<void> => {
        renders++
        return render(...args)
      }
      const requestsBefore = harness.reader['selectedNodeHistoryRequest']

      // Act
      await harness.reader.action('retry')

      // Assert
      assert.equal(harness.reader['selectedNodeHistoryRequest'], requestsBefore)
      assert.ok(renders >= 1, 'the selection is rendered')
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=Retry after a failed recorded-source slot reopens the slot and leaves a replay debugger the learner stopped stopped: no new presentation reaches the debugger, the slot shows the stop again with its line and label, and the failure row is gone; fails_when=Retry restarts the stopped debugger (a new presentation) or pauses Play for a row that is not about them; why_new=F167 (Retry re-selected with publish: true, which restarts a debugger the learner stopped); seam=the harness's injected failure of a non-file document open and its ended historical debugger session; no_claim=the wording of the failure row
test('Retry of a failed recorded-source slot reopens it and does not restart a debugger the learner stopped', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 1)
    await openReplayAt(harness, history.studyId, 1)
    harness.failCurrentSourceOpen()
    await selectMoment(harness, history.studyId, 2)
    harness.endHistoricalDebugSession()
    harness.restoreCurrentSourceOpen()
    const presentationsBefore = harness.historicalDebugPresentations.length

    // Act
    await harness.reader.action('retry')

    // Assert
    assert.equal(
      harness.historicalDebugPresentations.length,
      presentationsBefore,
    )
    assert.equal(lastView(harness)?.errors.length, 0)
    assert.equal(
      await harness.readCapturedSource(slotTabs(harness)[0]!),
      THEME_TEXT,
    )
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
    assert.equal(
      lastView(harness)?.nodeHistoryPosition?.debuggerAvailable,
      false,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a failure that comes out of Retry's selection of the shown moment is told on the replay-debugger row and does not fail the Retry; fails_when=the Retry rejects with the failure and the Study pane tells nothing; why_new=F167 (a debugger failure could throw out of the Retry handler); seam=the selection of a moment, made to throw once; no_claim=which failures can reach it
test('a failure from the selection Retry makes is told on the debugger row and does not fail Retry', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    harness.reader['errors'].set('history-source', 'Injected slot failure')
    harness.reader['requestNodeHistoryEvent'] = (): Promise<void> =>
      Promise.reject(new Error('Injected debugger failure'))

    // Act
    await harness.reader.action('retry')

    // Assert
    assert.deepEqual(
      [...(lastView(harness)?.errors ?? [])],
      ['Injected slot failure', 'Error: Injected debugger failure'],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the selection of the committed moment after an overtaken selection took the surfaces off it leaves it again (F191): a stop selection withdrawn after its debugger presentation shows no earlier stop beside the Study position while the reselect of the committed stop presents; fails_when=the same-moment test compares with the last committed moment, so the reselect keeps the withdrawn stop's frames on the debugger until its own presentation ends; why_new=F191 (the same-moment test read the committed moment, not what the surfaces show); seam=the workspace harness's held historical debug presentations and the withdrawn caller's isCurrent; no_claim=the debugger's own redraw
test('a reselect of the committed stop after a withdrawn selection presented another stop empties the debugger first', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const selected = harness.reader['selectedNodeHistory']!
    let wanted = true
    const withdrawnHold = harness.holdHistoricalDebugPresentation(true)
    const withdrawn = harness.reader['requestNodeHistoryEvent'](selected, 4, {
      publish: false,
      alignPlayback: false,
      isCurrent: () => wanted,
    })
    await withdrawnHold.started
    wanted = false
    withdrawnHold.release()
    await waitUntil(
      () =>
        harness.historicalDebugPresentations.at(-1)?.label ===
        'Recorded test stop 2 · src/theme-next.ts:1',
      'the withdrawn selection presented the second stop',
      READER_RESULT_BOUND_MS,
    )
    const invalidationsBefore =
      harness.historicalDebugInvalidationLabels().length
    const reselectHold = harness.holdHistoricalDebugPresentation(true)

    // Act
    const reselect = harness.reader['requestNodeHistoryEvent'](selected, 2)
    await reselectHold.started
    const invalidationsWhileHeld =
      harness.historicalDebugInvalidationLabels().length - invalidationsBefore
    reselectHold.release()
    await Promise.all([withdrawn, reselect])

    // Assert
    assert.equal(invalidationsWhileHeld, 1)
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.label,
      'Recorded test stop 1 · src/theme.ts:1',
    )
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=the slot that shows its moment retires the failure row of the earlier try without a Study message of its own: the row leaves with the commit, so no message shows the moment half committed; fails_when=the show publishes when it clears the row, so the Study pane loses the failure beside a moment still waiting for its debugger; why_new=F191 (showNodeSourceSlot published before the commit); seam=the workspace harness's injected failure of a non-file document open and its held historical debug presentation; no_claim=the wording of the failure row
test('the failure row of a slot stays in the Study message until the retried moment commits', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 1)
    await openReplayAt(harness, history.studyId, 1)
    harness.failCurrentSourceOpen()
    await selectMoment(harness, history.studyId, 2)
    harness.restoreCurrentSourceOpen()
    const held = harness.holdHistoricalDebugPresentation(true)

    // Act
    const retry = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      2,
    )
    await held.started
    const errorsWhileHeld = [...(lastView(harness)?.errors ?? [])]
    held.release()
    await retry

    // Assert
    assert.equal(errorsWhileHeld.length, 1)
    assert.match(
      errorsWhileHeld[0]!,
      /could not open the recorded source of stop 1/,
    )
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

/**
 * Counts what the reader asks of the editor for the recorded-source slot while a test runs: the provider events it fires for the slot, and the documents it opens and shows.
 * @param harness - The workspace harness.
 * @returns The counters, read after the moves.
 * @example const asked = countSlotRequests(harness); await selectMoment(harness, id, 3); asked.providerEvents // => 1
 */
function countSlotRequests(harness: Harness) {
  const counts = { providerEvents: 0, opens: 0, shows: 0 }
  harness.reader['sourceChanges'].event((uri) => {
    if (uri.path.includes('/node-history-slot/')) counts.providerEvents++
  })
  const open = harness.editor.workspace.openTextDocument.bind(
    harness.editor.workspace,
  )
  harness.editor.workspace.openTextDocument = ((...args: unknown[]) => {
    if (String(args[0]).includes('/node-history-slot/')) counts.opens++
    return (open as (...rest: unknown[]) => unknown)(...args)
  }) as typeof harness.editor.workspace.openTextDocument
  const show = harness.editor.window.showTextDocument.bind(
    harness.editor.window,
  )
  harness.editor.window.showTextDocument = ((...args: unknown[]) => {
    // The editor takes a document or its address; the address of a document is its `uri`.
    const shown = args[0] as { uri?: unknown } | undefined
    if (String(shown?.uri ?? shown).includes('/node-history-slot/'))
      counts.shows++
    return (show as (...rest: unknown[]) => unknown)(...args)
  }) as typeof harness.editor.window.showTextDocument
  return counts
}

// Value: protects=Play over outputs and the result leaves an unchanged recorded-source slot as it is (F174): the placeholder is already in an open tab, so a move from one output to the result asks the editor for no provider event, no open and no show; fails_when=every move runs the slot's whole cycle although its bytes did not change; why_new=F174 (every Play event ran provider event, open and show); seam=counters on the reader's provider event and on the editor's open and show; no_claim=the cost of one cycle
test('a move between two moments that record no stop leaves the recorded-source slot untouched', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    await selectMoment(harness, history.studyId, 3)
    const asked = countSlotRequests(harness)

    // Act
    await selectMoment(harness, history.studyId, 5)

    // Assert
    assert.deepEqual(asked, { providerEvents: 0, opens: 0, shows: 0 })
    assert.equal(
      await harness.readCapturedSource(slotTabs(harness)[0]!),
      PLACEHOLDER,
    )
    assert.equal(slotTabs(harness).length, 1)
  } finally {
    await harness.close()
  }
})

// Value: protects=a move from a stop to an output asks the editor for the slot's text once, not once for the loading text and once for the new text (F174); fails_when=the leave step fires a provider event of its own; why_new=F174 (a stop-to-output move fired the provider twice); seam=counters on the reader's provider event and on the editor's open and show; no_claim=the cost of one event
test('a move from a stop to an output asks the editor for the slot’s text once', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const asked = countSlotRequests(harness)

    // Act
    await selectMoment(harness, history.studyId, 3)

    // Assert
    assert.deepEqual(asked, { providerEvents: 1, opens: 1, shows: 1 })
    assert.equal(
      await harness.readCapturedSource(slotTabs(harness)[0]!),
      PLACEHOLDER,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a stop reselected while the slot's show of an output is still in flight shows that stop's bytes, label, debugger frames and sequence once the output's show ends, instead of reusing the slot that already serves the output's placeholder; fails_when=the slot's held bytes outlive the change that made the document serve the placeholder, so the reselect returns early with no provider event or text wait and the stop's debugger and line commit beside the placeholder text; why_new=F551 (Codex adversarial, Step 11 third round); seam=the workspace harness's held document show of the slot, with the reselect made while it is held; no_claim=how the native editor orders two shows of one document
test('a stop reselected while the slot still shows an output’s placeholder shows the stop’s source, label and debugger', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slot = slotTabs(harness)[0]!
    const outputShow = harness.holdNextTextDocumentShow({ uri: slot })
    harness.receiveContext({
      type: 'node-history-event',
      revision: lastView(harness)!.revision,
      studyId: history.studyId,
      sequence: 3,
    })
    await outputShow.started
    const asked = countSlotRequests(harness)

    // Act: the stop is selected again while the output's show is held, then the output's show ends.
    harness.receiveContext({
      type: 'node-history-event',
      revision: lastView(harness)!.revision,
      studyId: history.studyId,
      sequence: 2,
    })
    outputShow.release()
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 2 &&
        !lastView(harness)?.nodeHistoryPosition?.pending &&
        harness.historicalDebugPresentations.at(-1)?.label ===
          'Recorded test stop 1 · src/theme.ts:1',
      'the stop is selected again and its debugger shows',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(asked.providerEvents, 1)
    assert.equal(
      await harness.readCapturedSource(slotTabs(harness)[0]!),
      THEME_TEXT,
    )
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.sourceDocument?.uri,
      slotTabs(harness)[0],
    )
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 2)
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=the slider's marks of a test replay are mapped from its journal once per opened history (F162, F190): every Study message and every move carries the very same timeline object, so no publish maps the whole journal again or verifies every stop's sealed source again; fails_when=a Study message maps the journal onto the timeline again; why_new=F162 and F190 (projectNodeTestSection mapped the whole history at every message); seam=the reader's message, read by hand, with object identity as the count of projections; no_claim=the marks' values, which the projection's own tests pin
test('the slider’s marks are mapped once per opened test replay, not at every Study message', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const atOpen = harness.reader['message']().nodeHistorySection?.timeline

    // Act
    const again = harness.reader['message']().nodeHistorySection?.timeline
    await selectMoment(harness, history.studyId, 4)
    const afterMove = harness.reader['message']().nodeHistorySection?.timeline

    // Assert
    assert.deepEqual(atOpen?.recordedPoints, [200, 300])
    assert.equal(again, atOpen)
    assert.equal(afterMove, atOpen)
  } finally {
    await harness.close()
  }
})

// Value: protects=a slot whose document never shows the selected stop's bytes before the slot deadline is told as an open failure with Retry, and the debugger shows no stop of the earlier moment, also when the bytes land late; fails_when=the selection waits forever, presents the debugger at stale text, commits silently without the history-source row, or presents the stop once the late bytes land; why_new=the deadline path of EN8 step 2 (the open-failure test covers only a failing open); seam=the workspace harness's held delivery of a provider result to the open slot document and its hand-driven slot clock; no_claim=the real editor's delivery latency
test('a slot that does not show a stop’s bytes before the deadline is told as an open failure and presents no stop', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let heldUpdate: ReturnType<Harness['holdNextSourceUpdate']> | undefined
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 1)
    await openReplayAt(harness, history.studyId, 1)
    const presentationsBefore = harness.historicalDebugPresentations.length
    const deliveriesBefore = harness.sourceDocumentChanges().length
    const showsBefore = harness.textDocumentShows().length
    harness.useManualSlotClock()
    heldUpdate = harness.holdNextSourceUpdate()

    // Act
    startMomentSelection(harness, history.studyId, 2)
    await heldUpdate.started
    // The deadline passes while the slot waits for its bytes, not before the editor showed the document.
    await waitUntil(
      () => harness.textDocumentShows().length > showsBefore,
      'the editor shows the slot document',
      2_000,
    )
    await new Promise((resolve) => setImmediate(resolve))
    harness.elapseSlotClock(5_000)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 2 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the selection reports that the slot did not show its bytes',
      2_000,
    )
    const errorsAtDeadline = [...(lastView(harness)?.errors ?? [])]
    heldUpdate.release()
    await waitUntil(
      () => harness.sourceDocumentChanges().length > deliveriesBefore,
      'the late bytes land in the slot document',
      2_000,
    )

    // Assert
    assert.deepEqual(errorsAtDeadline, [
      'Codebook could not open the recorded source of stop 1: Timed out waiting for the recorded source of this moment. Details: Output › Codebook.',
    ])
    assert.equal(
      lastView(harness)?.nodeHistoryPosition?.debuggerAvailable,
      false,
    )
    assert.equal(
      harness.historicalDebugPresentations.length,
      presentationsBefore,
    )
  } finally {
    heldUpdate?.release()
    await harness.close()
  }
})

// Value: protects=leaving a test replay for Live closes the recorded-source slot Codebook opened; fails_when=the slot's tab stays after its replay is retired; why_new=Design 4 (`retireNodeHistorySelection` closes the slot); seam=none; no_claim=a slot tab the learner pinned, which stays
test('returning to Live closes the test replay’s recorded-source slot', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const openedSlots = slotTabs(harness)

    // Act
    await harness.reader['retireNodeHistorySelection']()

    // Assert
    assert.equal(openedSlots.length, 1)
    assert.deepEqual(slotTabs(harness), [])
  } finally {
    await harness.close()
  }
})

// Value: protects=a rename the learner overtakes before the renamed slot's document opens still leaves one slot tab, the newer moment's, with that moment's placeholder; fails_when=the earlier file's slot tab stays open beside the newer slot because the overtaken rename never reached its close; why_new=PR-B2 /ship Step 9 state-machines review (critical: an orphan slot tab, cell verified-stop × overtaken during a rename); seam=the workspace harness's held native open of the renamed slot's document; no_claim=a slot tab the learner pinned or edited, which stays
test('a rename overtaken before its slot opens leaves one slot tab, the newer moment’s', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const renamedSlot = slotTabs(harness)[0]!.replace(
      /Captured-theme\.ts$/,
      'Captured-theme-next.ts',
    )
    const heldOpen = harness.holdNextSource({ uri: renamedSlot })
    const overtaken = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )
    await heldOpen.started

    // Act
    await selectMoment(harness, history.studyId, 3)
    heldOpen.release()
    // The overtaken selection has ended, whatever it left behind.
    await overtaken

    // Assert
    assert.deepEqual(slotTabs(harness), [renamedSlot])
    assert.equal(await harness.readCapturedSource(renamedSlot), PLACEHOLDER)
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 3)
  } finally {
    await harness.close()
  }
})

// Value: protects=a rename whose slot cannot open leaves the earlier file's slot tab only until the next moment shows its slot, which closes it, so a failed rename never keeps a second slot tab; fails_when=the earlier slot tab stays beside the renamed slot after the next moment, because the failed rename never closed it and the next moment kept the slot's name; why_new=PR-B2 /ship Step 9 state-machines review (critical: an orphan slot tab, cell failed open × rename); seam=the workspace harness's injected failure of a non-file document open; no_claim=the failure row itself (the open-failure test)
test('a rename whose slot cannot open leaves no earlier slot tab once the next moment shows', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const earlierSlot = slotTabs(harness)[0]!
    harness.failCurrentSourceOpen()
    await selectMoment(harness, history.studyId, 4)
    harness.restoreCurrentSourceOpen()

    // Act
    await selectMoment(harness, history.studyId, 3)

    // Assert
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.notEqual(tabs[0], earlierSlot)
    assert.match(tabs[0]!, /\/Captured-theme-next\.ts$/)
    assert.equal(await harness.readCapturedSource(tabs[0]!), PLACEHOLDER)
  } finally {
    await harness.close()
  }
})

// Value: protects=Retry at a verified stop that shows its slot fine keeps everything as it is (F166 cell verified stop x Retry): one slot tab with the stop's bytes, line and label, the debugger on that stop and no error; fails_when=Retry closes or empties the slot, loses the label, or moves the debugger off the stop; why_new=F166 (verified stop x Retry had no test); seam=none; no_claim=a Retry that has a failure to answer (the open-failure test)
test('Retry at a verified stop keeps its slot tab, label and debugger frames', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)

    // Act
    await harness.reader.action('retry')

    // Assert
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.label,
      'Recorded test stop 1 · src/theme.ts:1',
    )
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=Retry at a moment that shows the placeholder keeps the one slot tab with the placeholder and no label, and the debugger on no stop (F166 cell placeholder x Retry); fails_when=Retry opens a second tab, loses the placeholder or puts a stop on the debugger; why_new=F166 (placeholder x Retry had no test); seam=none; no_claim=a Retry that has a failure to answer
test('Retry at an output keeps the placeholder slot and no stop in the debugger', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    await selectMoment(harness, history.studyId, 3)
    const presentationsBefore = harness.historicalDebugPresentations.length

    // Act
    await harness.reader.action('retry')

    // Assert
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.equal(await harness.readCapturedSource(tabs[0]!), PLACEHOLDER)
    assert.deepEqual(slotLabels(harness), [])
    assert.equal(
      harness.historicalDebugPresentations.length,
      presentationsBefore,
    )
    assert.equal(
      harness.historicalDebugInvalidationLabels().at(-1),
      'Not recorded at this moment',
    )
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a stop in another file after an output renames the slot that showed the placeholder: the tab of the earlier file closes and the renamed slot holds the new stop (F166 cell placeholder x rename); fails_when=the placeholder's slot keeps its tab beside the renamed one, or the renamed slot keeps the placeholder; why_new=F166 (placeholder x rename had no test; the rename test starts at a stop); seam=none; no_claim=the group the tab opens in
test('a stop in another file after an output renames the placeholder slot and closes its tab', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    await selectMoment(harness, history.studyId, 3)
    const placeholderSlot = slotTabs(harness)[0]!

    // Act
    await selectMoment(harness, history.studyId, 4)

    // Assert
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.notEqual(tabs[0], placeholderSlot)
    assert.match(tabs[0]!, /\/Captured-theme-next\.ts$/)
    assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_NEXT_TEXT)
  } finally {
    await harness.close()
  }
})

// Value: protects=a rename that starts at the placeholder and is overtaken before its slot opens, by the result, leaves one slot tab with the placeholder and no label (F166 cell placeholder x overtaken during a rename); fails_when=the overtaken rename leaves its tab beside the placeholder's, or its stop's bytes or label reach the result; why_new=F166 (placeholder x overtaken during a rename had no test); seam=the workspace harness's held native open of the renamed slot's document; no_claim=the debugger, which the overtaken-selection test covers
test('a rename from the placeholder that the result overtakes leaves one slot tab with the placeholder', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    await selectMoment(harness, history.studyId, 3)
    const renamedSlot = slotTabs(harness)[0]!.replace(
      /Captured-theme\.ts$/,
      'Captured-theme-next.ts',
    )
    const heldOpen = harness.holdNextSource({ uri: renamedSlot })
    const overtaken = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )
    await heldOpen.started

    // Act
    await selectMoment(harness, history.studyId, 5)
    heldOpen.release()
    await overtaken

    // Assert
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.equal(await harness.readCapturedSource(tabs[0]!), PLACEHOLDER)
    assert.deepEqual(slotLabels(harness), [])
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 5)
  } finally {
    await harness.close()
  }
})

// Value: protects=a rename whose slot fails to open after a newer selection overtook it tells nothing and leaves the newer moment's slot alone (F166 cell failed open x overtaken during a rename); fails_when=the overtaken selection's failure shows as a row beside a moment that opened fine; why_new=F166 (failed open x overtaken during a rename had no test); seam=the workspace harness's held and rejected native open of the renamed slot's document; no_claim=the wording of the failure row
test('a rename whose slot fails to open after the output overtook it tells no failure', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const renamedSlot = slotTabs(harness)[0]!.replace(
      /Captured-theme\.ts$/,
      'Captured-theme-next.ts',
    )
    const heldOpen = harness.holdNextSource({ uri: renamedSlot })
    const overtaken = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )
    await heldOpen.started

    // Act
    await selectMoment(harness, history.studyId, 3)
    heldOpen.reject(new Error('Injected held slot open failure'))
    await overtaken.catch(() => undefined)

    // Assert
    assert.equal(lastView(harness)?.errors.length, 0)
    assert.equal(slotTabs(harness).length, 1)
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 3)
  } finally {
    await harness.close()
  }
})

/**
 * Makes one stop of the replays the workspace's store reads unverified: its captured text no longer hashes to its sealed hash, as after an edit of the captured file.
 * @param context - The test's context, which restores the store's read.
 * @param harness - The workspace harness.
 * @param sequence - The stop to unverify.
 * @example unverifyStop(context, harness, 4)
 */
function unverifyStop(
  context: TestContext,
  harness: Harness,
  sequence: number,
): void {
  const store = harness.service.nodeHistoryStore!
  const read = store.read.bind(store)
  context.mock.method(store, 'read', async (studyId: string) => {
    const index = await read(studyId)
    return {
      ...index,
      entries: index.entries.map((entry) =>
        entry.type === 'stop' && entry.sequence === sequence
          ? {
              ...entry,
              debuggerSnapshot: {
                ...entry.debuggerSnapshot,
                frames: entry.debuggerSnapshot.frames.map((frame) => ({
                  ...frame,
                  source: frame.source && {
                    ...frame.source,
                    text: 'const nextTheme = "light";\n',
                  },
                })),
              },
            }
          : entry,
      ),
    }
  })
}

// Value: protects=moving from a stop whose source does not verify to a verified stop shows that stop's sealed source with its line and label in the slot (F179 cell unverified stop x select another moment); fails_when=the slot keeps the placeholder of the unverified stop, or the label is not drawn; why_new=F179 (unverified stop x select another moment had no slot test); seam=the store's read, whose second stop's captured text was edited; no_claim=the Study pane's unverified line, which the cells tests cover
test('moving from a stop whose source does not verify to a verified stop shows its source and label in the slot', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    unverifyStop(context, harness, 4)
    await openReplayAt(harness, history.studyId, 2)
    await selectMoment(harness, history.studyId, 4)
    const placeholderSlot = slotTabs(harness)[0]!
    const placeholderAtUnverified =
      await harness.readCapturedSource(placeholderSlot)

    // Act
    await selectMoment(harness, history.studyId, 2)

    // Assert
    assert.equal(placeholderAtUnverified, PLACEHOLDER)
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=selecting the stop whose source does not verify again leaves its placeholder slot untouched: no provider event, open or show, no stopped line or label, no new invalidation of the debugger and no error (F179 cell unverified stop x reselect); fails_when=the reselect runs the slot's cycle again, draws a label for the unverified stop or leaves the debugger on another stop; why_new=F179 (unverified stop x reselect had no test); seam=the store's read, whose second stop's captured text was edited, and counters on the editor's requests; no_claim=the Study pane's unverified line
test('selecting a stop whose source does not verify again leaves its placeholder slot and the debugger as they are', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    unverifyStop(context, harness, 4)
    await openReplayAt(harness, history.studyId, 2)
    await selectMoment(harness, history.studyId, 4)
    const asked = countSlotRequests(harness)
    const invalidationsBefore =
      harness.historicalDebugInvalidationLabels().length

    // Act
    await harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )

    // Assert
    assert.deepEqual(asked, { providerEvents: 0, opens: 0, shows: 0 })
    assert.equal(
      harness.historicalDebugInvalidationLabels().length,
      invalidationsBefore,
    )
    assert.equal(
      await harness.readCapturedSource(slotTabs(harness)[0]!),
      PLACEHOLDER,
    )
    assert.deepEqual(slotLabels(harness), [])
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=returning to Live at a stop whose source does not verify closes the slot tab that shows its placeholder (F179 cell unverified stop x retire); fails_when=the retire leaves the placeholder's tab open with no replay behind it; why_new=F179 (unverified stop x retire had no test); seam=the store's read, whose second stop's captured text was edited; no_claim=a tab the learner pinned or edited
test('returning to Live at a stop whose source does not verify closes the slot tab', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    unverifyStop(context, harness, 4)
    await openReplayAt(harness, history.studyId, 2)
    await selectMoment(harness, history.studyId, 4)
    const openedSlots = slotTabs(harness)

    // Act
    await harness.reader['retireNodeHistorySelection']()

    // Assert
    assert.equal(openedSlots.length, 1)
    assert.deepEqual(slotTabs(harness), [])
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=selecting the output or the result again leaves the placeholder slot as it is: no provider event, open or show, and the debugger stays on no stop (F179 cells output x reselect and result x reselect); fails_when=a reselect of a moment that records no stop runs the slot's cycle again or puts a stop on the debugger; why_new=F179 (output x reselect and result x reselect had no test); seam=counters on the editor's requests; no_claim=the Study pane's rows
for (const moment of [
  { name: 'output', sequence: 3 },
  { name: 'result', sequence: 5 },
]) {
  test(`selecting the ${moment.name} again leaves the placeholder slot and the debugger as they are`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      const history = await saveTwoFileNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      await openReplayAt(harness, history.studyId, 2)
      await selectMoment(harness, history.studyId, moment.sequence)
      const asked = countSlotRequests(harness)
      const presentationsBefore = harness.historicalDebugPresentations.length
      const invalidationsBefore =
        harness.historicalDebugInvalidationLabels().length

      // Act
      await harness.reader['requestNodeHistoryEvent'](
        harness.reader['selectedNodeHistory']!,
        moment.sequence,
      )

      // Assert
      assert.deepEqual(asked, { providerEvents: 0, opens: 0, shows: 0 })
      assert.equal(
        harness.historicalDebugPresentations.length,
        presentationsBefore,
      )
      assert.equal(
        harness.historicalDebugInvalidationLabels().length,
        invalidationsBefore,
      )
      assert.equal(
        await harness.readCapturedSource(slotTabs(harness)[0]!),
        PLACEHOLDER,
      )
      assert.equal(lastView(harness)?.errors.length, 0)
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=returning to Live while a renamed slot's document still opens closes every slot tab of the retired replay, the earlier file's included; fails_when=the retire closes only the renamed slot, which had no tab yet, and the earlier file's slot tab stays open with no replay behind it; why_new=PR-B2 /ship Step 9 state-machines review (critical: an orphan slot tab, retire during a pending rename); seam=the workspace harness's held native open of the renamed slot's document; no_claim=a slot tab the learner pinned or edited, which stays
test('returning to Live while a renamed slot still opens closes every slot tab of the replay', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const renamedSlot = slotTabs(harness)[0]!.replace(
      /Captured-theme\.ts$/,
      'Captured-theme-next.ts',
    )
    const heldOpen = harness.holdNextSource({ uri: renamedSlot })
    const overtaken = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )
    await heldOpen.started

    // Act
    await harness.reader['retireNodeHistorySelection']()
    heldOpen.release()
    // The overtaken selection has ended, whatever it left behind.
    await overtaken

    // Assert
    assert.deepEqual(slotTabs(harness), [])
  } finally {
    await harness.close()
  }
})

/**
 * Reads what an editor tab shows: a text document's URI, a webview's view type, or its label.
 * @param tab - A tab of the fake editor.
 * @returns The URI, the view type or the label.
 * @example tabIdentity(tab) // => 'codebook-source://…/node-history-slot/<studyId>/Captured-theme.ts'
 */
function tabIdentity(tab: Harness['groups'][number]['tabs'][number]): string {
  const input = tab.input as
    { uri?: { toString(): string }; viewType?: string } | undefined
  return input?.uri?.toString() ?? input?.viewType ?? tab.label
}

// Value: protects=a slot renamed for a stop in another file opens in the group that held the earlier slot before Codebook closes the earlier tab, so a source group the slot alone filled stays and no other pane's group receives the slot; fails_when=the earlier tab closes first, the editor (with `workbench.editor.closeEmptyGroups` on) removes the emptied group, and the renamed slot opens in another group; why_new=PR-B2's own OCR review (the rename's order); seam=the workspace harness's native layout with its closeEmptyGroups model (useNativeLayout, closeDisposedPanelTabsLater) and the test taking the article's source tab out of the slot's group, so the slot fills it alone; no_claim=a group the learner locked or pinned
test('a slot renamed for another file stays in its own group when it alone filled that group', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    harness.useNativeLayout({ orientation: 0, groups: [{ size: 980 }] })
    harness.closeDisposedPanelTabsLater()
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slotGroup = harness.groups.find((group) =>
      group.tabs.some((tab) =>
        tabIdentity(tab).includes('/node-history-slot/'),
      ),
    )!
    // The slot alone fills its group: the article's source tab that the Study's open also showed there is taken out.
    const slotTab = slotGroup.tabs.find((tab) =>
      tabIdentity(tab).includes('/node-history-slot/'),
    )!
    slotGroup.tabs.splice(0, slotGroup.tabs.length, slotTab)
    slotGroup.activeTab = slotTab
    const groupsBefore = harness.groups.map((group) =>
      group.tabs.map(tabIdentity),
    )

    // Act
    await selectMoment(harness, history.studyId, 4)

    // Assert
    const groupsAfter = harness.groups.map((group) =>
      group.tabs.map(tabIdentity),
    )
    assert.equal(groupsAfter.length, groupsBefore.length)
    const slotGroupIndex = groupsBefore.findIndex((tabs) =>
      tabs.some((tab) => tab.includes('/node-history-slot/')),
    )
    assert.equal(groupsAfter[slotGroupIndex]!.length, 1)
    assert.match(groupsAfter[slotGroupIndex]![0]!, /\/Captured-theme-next\.ts$/)
  } finally {
    await harness.close()
  }
})

// Value: protects=a slot tab of another replay (one an editor restart restored or an earlier replay left) is closed when the open replay shows its slot, so only the open replay's slot tab stays; fails_when=the close skips slot tabs of other study ids and the stale tab stays beside the slot; why_new=the unit test of isNodeSourceSlotPath covers the path only, no workspace test plants a foreign slot tab; seam=none (the fake editor's showTextDocument as the learner's restored tab); no_claim=a slot tab the learner pinned or edited, which stays
test('a slot tab of another replay is closed once the open replay shows its slot', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const openSlot = slotTabs(harness)[0]!
    const foreignSlot = openSlot.replace(
      `/${history.studyId}/25a6634263c1/Captured-theme.ts`,
      '/other-replay-study/25a6634263c1/Captured-old.ts',
    )
    const parsed = new URL(foreignSlot)
    await harness.editor.window.showTextDocument(
      new harness.editor.Uri(
        parsed.protocol.slice(0, -1),
        parsed.host,
        parsed.pathname,
      ),
      { viewColumn: 1, preserveFocus: true, preview: false },
    )
    assert.equal(slotTabs(harness).length, 2)

    // Act
    await selectMoment(harness, history.studyId, 3)

    // Assert
    assert.deepEqual(slotTabs(harness), [openSlot])
  } finally {
    await harness.close()
  }
})

// Value: protects=returning to Live after a slot that could not open leaves no slot tab and no recorded-source failure row in the Study pane; fails_when=the retire keeps the failed open's history-source row, which names a replay the learner left and offers a Retry that has nothing to retry; why_new=the open-failure test ends inside the replay, no test retires after a failure; seam=the workspace harness's injected failure of a non-file document open; no_claim=the Retry wording
test('returning to Live after a recorded-source slot failed to open leaves no failure row behind', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 1)
    await openReplayAt(harness, history.studyId, 1)
    harness.failCurrentSourceOpen()
    await selectMoment(harness, history.studyId, 2)
    harness.restoreCurrentSourceOpen()
    assert.equal(lastView(harness)?.errors.length, 1)

    // Act
    await harness.reader.action('return-current')

    // Assert
    // The Learning summary takes no Study message once the replay is left (Cycle 0052 task 2), so the bottom panel, which every publish reaches, shows the reader's state.
    assert.deepEqual(slotTabs(harness), [])
    assert.equal(harness.playbackPanelMessages.at(-1)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=returning to Live from a moment that shows the placeholder (an output) closes the placeholder's slot tab; fails_when=the retire closes the slot tab only when it held a verified stop; why_new=the retire test starts from a verified stop; seam=none; no_claim=a slot tab the learner pinned or edited, which stays
test('returning to Live closes the recorded-source slot a placeholder moment showed', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 1)
    await openReplayAt(harness, history.studyId, 1)
    const openedSlots = slotTabs(harness)

    // Act
    await harness.reader['retireNodeHistorySelection']()

    // Assert
    assert.equal(openedSlots.length, 1)
    assert.deepEqual(slotTabs(harness), [])
  } finally {
    await harness.close()
  }
})

// Value: protects=returning to the shown moment that recorded no stop while a newer selection of a stop is still presenting that stop leaves the native debugger on no stop, so the stop's stack and values never stand beside a moment that recorded none (4A); fails_when=the return skips the leave because its moment is the committed one, and the debugger keeps the overtaken stop's frames; why_new=/ship Step 11 (Codex adversarial P1, Claude adversarial, Codex structured P2: the stale stack after a quick reversal); seam=the workspace harness's held historical debug presentation; no_claim=the native debugger's own drawing
test('returning to the shown output while a stop still presents leaves the debugger on no stop', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 1)
    await openReplayAt(harness, history.studyId, 1)
    const held = harness.holdHistoricalDebugPresentation(true)
    harness.receiveContext({
      type: 'node-history-event',
      revision: lastView(harness)!.revision,
      studyId: history.studyId,
      sequence: 2,
    })
    await held.started
    const invalidationsWhileStopPresents =
      harness.historicalDebugInvalidations()

    // Act
    await harness.reader['selectNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      1,
    )
    held.reject(new Error('Historical debugger presentation was superseded.'))
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 1 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the output stays selected',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(
      harness.historicalDebugInvalidations(),
      invalidationsWhileStopPresents + 1,
    )
    assert.equal(
      harness.historicalDebugInvalidationLabels().at(-1),
      'Not recorded at this moment',
    )
    assert.equal(
      await harness.readCapturedSource(slotTabs(harness)[0]!),
      PLACEHOLDER,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a Play step or seek whose caller withdrew it after its recorded-source slot showed the next stop, with no newer selection to follow, leaves no surface on that stop: the slot shows the committed stop's sealed source again with its stopped line and label, and the replay debugger shows the committed stop, beside the Study position that stayed there; fails_when=the withdrawn selection returns after the slot and the debugger moved, so the slot holds another stop's source (and the debugger its frames) while the Study pane names the committed stop; why_new=F351 (hosted CodeRabbit on #120, Major), F543 (no error row asserted); seam=the workspace harness's held document open of the next stop's slot, with the caller's isCurrent turned false while the open is held; no_claim=the controller paths that withdraw a step (a seek selects its own moment at once, a close or a browser recording retires the replay)
test('a Play step withdrawn after its slot showed the next stop shows the committed stop again in the slot and the debugger', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const selected = harness.reader['selectedNodeHistory']!
    let wanted = true
    const held = harness.holdNextSource()
    const step = harness.reader['requestNodeHistoryEvent'](selected, 4, {
      publish: false,
      alignPlayback: false,
      isCurrent: () => wanted,
    })
    await held.started

    // Act: the caller withdraws the step while the next stop's slot opens; the open then completes.
    wanted = false
    held.release()
    await step
    await waitUntil(
      () =>
        harness.historicalDebugPresentations.at(-1)?.label ===
        'Recorded test stop 1 · src/theme.ts:1',
      'the debugger shows the committed stop again',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(harness.reader['selectedNodeHistorySequence'], 2)
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.match(tabs[0]!, /\/Captured-theme\.ts$/)
    assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.sourceDocument?.uri,
      tabs[0],
    )
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a selection that is refused before it changes anything (an event the replay lacks, a seek at a debugger the learner stopped) supersedes no earlier selection: the Play step it found leaving the committed stop, withdrawn meanwhile, still shows the committed stop again in the slot with its line and label; fails_when=the refused selection takes the request token, so the withdrawn step's return is dropped and the slot keeps its loading text or the withdrawn stop's bytes with no stopped line or label beside the committed stop's Study position; why_new=F165 (D34: the request is taken after the refusal checks); seam=the workspace harness's held document open of the next stop's slot, with the caller's isCurrent turned false while the open is held, and the ended historical debugger session; no_claim=the debugger's own restart
for (const refusal of [
  {
    name: 'an event the replay lacks',
    refuse: (harness: Harness): Promise<void> =>
      harness.reader['requestNodeHistoryEvent'](
        harness.reader['selectedNodeHistory']!,
        99,
        { publish: false, alignPlayback: false },
      ),
    prepare: (_harness: Harness) => undefined,
  },
  {
    name: 'a seek at a debugger the learner stopped',
    refuse: (harness: Harness): Promise<void> =>
      harness.reader['requestNodeHistoryEvent'](
        harness.reader['selectedNodeHistory']!,
        2,
        { publish: false, alignPlayback: false },
      ),
    prepare: (harness: Harness): void => harness.endHistoricalDebugSession(),
  },
]) {
  test(`${refusal.name} refused while a withdrawn Play step is leaving the committed stop leaves that stop in the slot with its line and label`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      const history = await saveTwoFileNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      await openReplayAt(harness, history.studyId, 2)
      const selected = harness.reader['selectedNodeHistory']!
      let wanted = true
      const held = harness.holdNextSource()
      const step = harness.reader['requestNodeHistoryEvent'](selected, 4, {
        publish: false,
        alignPlayback: false,
        isCurrent: () => wanted,
      })
      await held.started
      refusal.prepare(harness)
      wanted = false

      // Act: the refused selection arrives while the step's slot opens; the open then completes.
      const refused = await refusal.refuse(harness).then(
        () => 'accepted',
        () => 'refused',
      )
      held.release()
      await step
      await waitUntil(
        () => slotLabels(harness).length === 1,
        'the committed stop’s label is drawn again',
        READER_RESULT_BOUND_MS,
      )

      // Assert
      assert.equal(refused, 'refused')
      assert.deepEqual(lastView(harness)?.nodeHistoryPosition?.sequence, 2)
      assert.equal(lastView(harness)?.nodeHistoryPosition?.pending, undefined)
      assert.equal(harness.reader['selectedNodeHistorySequence'], 2)
      const tabs = slotTabs(harness)
      assert.equal(tabs.length, 1)
      assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_TEXT)
      assert.deepEqual(slotLabels(harness), [
        '  Recorded: src/theme.ts:1 · 0.20 s',
      ])
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=a Play step or seek that the learner withdrew (Pause or dispose, with no newer selection) while its recorded-source slot was still failing to open commits nothing: not its moment, not its page, not its reader position; fails_when=the failed-slot branch skips the caller's withdrawal check and the moment (sequence 2) becomes the selected one after the learner paused; why_new=F282: only the debugger branch checked isCurrent; seam=the workspace harness's held and rejected non-file document open, with the caller's isCurrent turned false while the open is held; no_claim=the wording of the slot's failure row
test('a Play step withdrawn while its slot fails to open commits no moment', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 1)
    await openReplayAt(harness, history.studyId, 1)
    const selected = harness.reader['selectedNodeHistory']!
    let wanted = true
    const held = harness.holdNextSource()
    const step = harness.reader['requestNodeHistoryEvent'](selected, 2, {
      publish: false,
      alignPlayback: false,
      isCurrent: () => wanted,
    })
    await held.started

    // Act: the learner pauses while the slot's open is held, then the open fails.
    wanted = false
    held.reject(new Error('Injected held slot open failure'))
    await step

    // Assert
    assert.equal(harness.reader['selectedNodeHistorySequence'], 1)
    assert.equal(harness.reader['selectedNodeHistoryPage'], 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a recorded-source slot that a stop selection drew and another tab then hid gets its stopped line and label again when it comes back in front of its group without the keyboard (another action of the reader showed it); fails_when=the redraw waits for the slot to become the active editor, so the slot comes back with no label; why_new=F161 (the redraw ran only on the active editor); seam=the workspace harness's fake onDidChangeVisibleTextEditors, told when a group shows another tab; no_claim=how the native editor drops decorations of a hidden tab
test('a slot shown again without the keyboard gets its stopped line and label again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const column = await coverSlot(harness)
    const drawsBefore = slotLabelDraws(harness)

    // Act
    await showSlotAgain(harness, column, true)

    // Assert
    assert.equal(slotLabelDraws(harness), drawsBefore + 1)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=the Study pane's Focus source while a test replay is selected: the recorded-source slot's tab comes to the front of its group beneath another tab and takes the keyboard, with the stop's line and label as the slot shows them; fails_when=Focus source runs the article render, which a selected test replay skips (F156), so the slot stays behind the learner's tab and nothing happens, with no error; why_new=Cycle 0050 F383 (N50: Focus source did nothing with a test replay selected); seam=the workspace harness, coverSlot (a learner's file in front of the slot's group), the reader's source action and the harness's active text editor; no_claim=the native tab strip
test('Focus source brings the recorded-source slot to the front of its group and gives it the keyboard', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const column = await coverSlot(harness)
    const slotGroup = harness.groups.find(
      (group) => group.viewColumn === column,
    )!
    assert.equal(
      (
        slotGroup.activeTab?.input as { uri?: { path?: string } }
      ).uri?.path?.includes('/node-history-slot/'),
      false,
    )

    // Act
    await harness.reader.action('source')

    // Assert
    assert.equal(
      (
        slotGroup.activeTab?.input as { uri?: { path?: string } }
      ).uri?.path?.includes('/node-history-slot/'),
      true,
    )
    assert.equal(
      harness.editor.window.activeTextEditor?.document.uri.path.includes(
        '/node-history-slot/',
      ),
      true,
    )
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=Focus source pressed while a stop selection is leaving its stop not fronting the left stop's bytes beside the native views, but waiting for the leave settle and then bringing the slot the selection shows, with the keyboard; fails_when=Focus source shows the earlier slot tab at once (a tab with the left stop's bytes and no label) or ignores the slot the selection renamed; why_new=Cycle 0050 F392 (focusNodeSourceSlot read the slot, opened and showed it without the leave settle F385); seam=the workspace harness's hand-driven slot clock, the Study pane's source action and the editor's text document shows; no_claim=the native tab strip
test('Focus source pressed while a stop selection is leaving its stop waits for the leave and fronts the slot of the next stop', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const invalidationsBefore =
      harness.historicalDebugInvalidationLabels().length
    const showsBefore = harness.textDocumentShows().length
    harness.useManualSlotClock()
    startMomentSelection(harness, history.studyId, 4)
    await waitUntil(
      () =>
        harness.historicalDebugInvalidationLabels().length >
        invalidationsBefore,
      'the debugger leaves the first stop',
      READER_RESULT_BOUND_MS,
    )

    // Act
    // The leave settle's timer is set by the selection before Focus source is pressed; the clock moves only once it stands.
    await waitUntil(
      () => harness.pendingSlotTimers() > 0,
      'the leave settle waits for the native views',
      READER_RESULT_BOUND_MS,
    )
    const focusing = harness.reader.action('source')
    for (let turn = 0; turn < 10; turn++)
      await new Promise((resolve) => setImmediate(resolve))
    harness.elapseSlotClock(299)
    for (let turn = 0; turn < 10; turn++)
      await new Promise((resolve) => setImmediate(resolve))
    const showsBeforeSettle = harness.textDocumentShows().length
    harness.elapseSlotClock(1)
    await focusing
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the second stop commits',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(showsBeforeSettle, showsBefore)
    assert.equal(
      harness.editor.window.activeTextEditor?.document.uri.path.endsWith(
        'Captured-theme-next.ts',
      ),
      true,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=Focus source pressed while the close of the slot's own address is still pending (an earlier selection's close of the tab a newer selection shows again) not showing that tab, which the pending close would then close under the learner; fails_when=Focus source shows the tab whose close is in flight, so the keyboard lands on a tab that disappears; why_new=Cycle 0050 F392 (focusNodeSourceSlot did not await nodeSourceSlotCloses, F196); seam=the workspace harness's held tab close, the Study pane's source action and the editor's text document shows; no_claim=the native tab strip
test('Focus source pressed while the close of the slot’s own tab is in flight shows the tab only after that close', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let heldClose: ReturnType<Harness['holdNextTabCloseEffect']> | undefined
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.service.nodeHistoryStore!.saveReaderPosition(
      history.studyId,
      3,
    )
    await openReplayAt(harness, history.studyId, 3)
    const firstFileSlot = slotTabs(harness)[0]!
    heldClose = harness.holdNextTabCloseEffect()
    startMomentSelection(harness, history.studyId, 4)
    await heldClose.started
    startMomentSelection(harness, history.studyId, 2)
    // The newer selection runs as far as it can while the older close is pending: it names the first file's slot again.
    for (let turn = 0; turn < 10; turn++)
      await new Promise((resolve) => setImmediate(resolve))
    const showsBefore = harness.textDocumentShows().length

    // Act
    const focusing = harness.reader.action('source')
    for (let turn = 0; turn < 10; turn++)
      await new Promise((resolve) => setImmediate(resolve))
    const showsWhileClosing = harness.textDocumentShows().length
    heldClose.release()
    await focusing
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 2 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the newer selection commits',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(showsWhileClosing, showsBefore)
    assert.deepEqual(slotTabs(harness), [firstFileSlot])
    assert.equal(
      harness.editor.window.activeTextEditor?.document.uri.toString(),
      firstFileSlot,
    )
  } finally {
    heldClose?.release()
    await harness.close()
  }
})

// Value: protects=Focus source pressed while the reader closes (its document still opening, or its tab still being shown) leaving no recorded-source tab behind and giving no keyboard to a slot that no longer exists; fails_when=the command shows the retired slot's tab after the close, or leaves the tab it showed after the retirement; why_new=Cycle 0050 F392 (focusNodeSourceSlot checked neither the slot nor the retirements after its awaits); seam=the workspace harness's held document open and held text document show, the Study pane's source action and the reader's close; no_claim=the native tab strip
for (const stage of [
  'the slot’s document is still opening',
  'the editor is still showing the slot’s tab',
] as const)
  test(`Focus source pressed while ${stage} when the reader closes leaves no recorded-source tab`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    let release = (): void => {}
    try {
      const history = await saveOneStopNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      await openReplayAt(harness, history.studyId, 2)
      const slot = slotTabs(harness)[0]!
      const held =
        stage === 'the slot’s document is still opening'
          ? harness.holdNextSource({ uri: slot })
          : harness.holdNextTextDocumentShow({ uri: slot })
      release = held.release
      const focusing = harness.reader.action('source')
      await held.started
      await harness.reader.close()
      assert.deepEqual(slotTabs(harness), [])

      // Act
      release()
      await focusing
      for (let turn = 0; turn < 10; turn++)
        await new Promise((resolve) => setImmediate(resolve))

      // Assert
      assert.deepEqual(slotTabs(harness), [])
    } finally {
      release()
      await harness.close()
    }
  })

// Value: protects=the stopped line is revealed once, at a selection's commit: returning to the slot tab redraws its line and label but does not scroll the learner back to the stop; fails_when=every redraw reveals the stopped line again, so the learner's scroll in the slot is lost whenever the tab comes back; why_new=F161 (decorateNodeSourceSlot revealed on every redraw); seam=the workspace harness's reveal log of the slot's editor and its fake onDidChangeVisibleTextEditors; no_claim=the native scroll position itself
test('returning to the slot tab redraws the stop but does not scroll back to its line', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const revealsAtCommit = harness.slotReveals().length
    const column = await coverSlot(harness)
    const drawsBefore = slotLabelDraws(harness)

    // Act
    await showSlotAgain(harness, column, false)

    // Assert
    assert.ok(revealsAtCommit >= 1)
    assert.deepEqual(harness.slotReveals().at(-1)?.line, 0)
    assert.equal(slotLabelDraws(harness), drawsBefore + 1)
    assert.equal(harness.slotReveals().length, revealsAtCommit)
  } finally {
    await harness.close()
  }
})

// Value: protects=a slot URI that no open replay holds (a tab the editor restored after a restart, or one of a replay already left) is served the three-line placeholder, never an error or another moment's bytes; fails_when=the provider throws for a slot it does not hold or serves the open slot's text; why_new=F180 (no test read a foreign slot URI); seam=the workspace harness's captured-source reader; no_claim=closing that restored tab (the sweep tests)
test('a slot address that no replay holds reads as the placeholder', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const foreign = slotTabs(harness)[0]!.replace(
      `/${history.studyId}/`,
      '/restored-study/',
    )

    // Act
    const served = await harness.readCapturedSource(foreign)

    // Assert
    assert.equal(served, PLACEHOLDER)
  } finally {
    await harness.close()
  }
})

// Value: protects=selecting the moment the slot already shows (a step action, Inspect, a reselect) keeps the slot's text, tab, stopped line and label, and clears nothing between; fails_when=the reselect leaves the moment first, so the label is cleared and drawn again; why_new=F180 (no test pinned the reselect of the shown moment); seam=none; no_claim=the debugger's own thread (the debugger tests)
test('selecting the moment already shown keeps the slot’s line and label in place', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const tabsBefore = slotTabs(harness)
    const invalidationsBefore = harness.historicalDebugInvalidations()
    const draws = harness
      .sourceIdentityDecorations()
      .filter((call) => call.uri.includes('/node-history-slot/')).length

    // Act
    await harness.reader['selectNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      2,
    )

    // Assert
    const drawnSince = harness
      .sourceIdentityDecorations()
      .filter((call) => call.uri.includes('/node-history-slot/'))
      .slice(draws)
    assert.deepEqual(
      drawnSince.map((call) => call.ranges.length),
      [1],
    )
    assert.deepEqual(slotTabs(harness), tabsBefore)
    assert.equal(harness.historicalDebugInvalidations(), invalidationsBefore)
    assert.equal(await harness.readCapturedSource(tabsBefore[0]!), THEME_TEXT)
  } finally {
    await harness.close()
  }
})

/**
 * Names the slot URI a stop in `src/theme-next.ts` gives the replay's slot, from the slot a stop in `src/theme.ts` shows now.
 * @param harness - The workspace harness.
 * @returns The renamed slot's URI as text.
 * @example nextFileSlot(harness) // => '…/node-history-slot/<studyId>/Captured-theme-next.ts'
 */
function nextFileSlot(harness: Harness): string {
  return slotTabs(harness)[0]!.replace(
    /Captured-theme\.ts$/,
    'Captured-theme-next.ts',
  )
}

/**
 * Asks the open test replay to select a moment, as the Study pane's event list does, without waiting for it.
 * @param harness - The workspace harness.
 * @param studyId - The replay's study id.
 * @param sequence - The moment to select.
 * @example startMomentSelection(harness, history.studyId, 4)
 */
function startMomentSelection(
  harness: Harness,
  studyId: string,
  sequence: number,
): void {
  harness.receiveContext({
    type: 'node-history-event',
    revision: lastView(harness)!.revision,
    studyId,
    sequence,
  })
}

/**
 * Lets the 300 ms wait that follows a selection's leave of a stop pass on the hand-driven slot clock, once the selection has started it.
 * @param harness - The workspace harness, on its manual slot clock.
 * @example await elapseLeaveSettle(harness)
 */
async function elapseLeaveSettle(harness: Harness): Promise<void> {
  await waitUntil(
    () => harness.pendingSlotTimers() > 0,
    'the selection waits for the native views to redraw the stop it left',
    READER_RESULT_BOUND_MS,
  )
  harness.elapseSlotClock(300)
}

// Value: protects=a slot whose editor show stalls fails at the one slot deadline of 5,000 ms: the moment reports its history-source row with the stop and the timeout, commits with no debugger stop, and the selection is released; fails_when=a stalled open, show or close holds the selection, Play's pending step and every later seek forever; why_new=F198 (only the slot's text wait was bounded); seam=the workspace harness's held text document show and its hand-driven slot clock; no_claim=how long the real editor takes to show a document
test('a slot whose show stalls reports its row at the slot deadline and releases the selection', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let stalled: ReturnType<Harness['holdNextTextDocumentShow']> | undefined
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    harness.useManualSlotClock()
    stalled = harness.holdNextTextDocumentShow({ uri: nextFileSlot(harness) })

    // Act
    startMomentSelection(harness, history.studyId, 4)
    // The selection first waits 300 ms for the native views to redraw the stop it left (F385, F387).
    await elapseLeaveSettle(harness)
    await stalled.started
    harness.elapseSlotClock(5_000)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the moment commits at the slot deadline',
      2_000,
    )

    // Assert
    assert.deepEqual(
      [...(lastView(harness)?.errors ?? [])],
      [
        'Codebook could not open the recorded source of stop 2: Timed out waiting for the recorded source of this moment. Details: Output › Codebook.',
      ],
    )
    assert.equal(
      lastView(harness)?.nodeHistoryPosition?.debuggerAvailable,
      false,
    )
  } finally {
    stalled?.release()
    await harness.close()
  }
})

// Value: protects=the 1,000 ms transition bound no longer fails a slow slot: the selection waits on until the 5,000 ms slot deadline; fails_when=the slot reports its failure at 1,000 ms while the editor is only slow on a loaded host; why_new=F185 (the 1,000 ms bound can be short on a loaded host); seam=the workspace harness's held text document show and its hand-driven slot clock; no_claim=the loading line of the Application header (the transition tests)
test('a slow slot is not failed at the 1,000 ms bound, only at the slot deadline', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let stalled: ReturnType<Harness['holdNextTextDocumentShow']> | undefined
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    harness.useManualSlotClock()
    stalled = harness.holdNextTextDocumentShow({ uri: nextFileSlot(harness) })
    startMomentSelection(harness, history.studyId, 4)
    // The selection first waits 300 ms for the native views to redraw the stop it left (F385, F387).
    await elapseLeaveSettle(harness)
    await stalled.started

    // Act
    harness.elapseSlotClock(1_000)
    await new Promise((resolve) => setImmediate(resolve))
    const viewAtBound = lastView(harness)
    harness.elapseSlotClock(4_000)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the moment commits at the slot deadline',
      2_000,
    )

    // Assert
    // The list's row is the requested moment's, loading, until the deadline commits it.
    assert.equal(viewAtBound?.nodeHistoryPosition?.sequence, 4)
    assert.equal(viewAtBound?.nodeHistoryPosition?.pending, true)
    assert.deepEqual([...(viewAtBound?.errors ?? [])], [])
    assert.equal(lastView(harness)?.errors.length, 1)
  } finally {
    stalled?.release()
    await harness.close()
  }
})

// Value: protects=a slot show that completes after its deadline and is no longer current is closed, not shown: its tab leaves and no stop is presented; fails_when=a late open leaves a slot tab with bytes no moment owns; why_new=F198 (late completions were not cleaned up); seam=the workspace harness's held text document show and its hand-driven slot clock; no_claim=a learner who pinned the tab (the pinned-tab test)
test('a slot show that completes after the deadline is closed, not shown', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let stalled: ReturnType<Harness['holdNextTextDocumentShow']> | undefined
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const earlierSlot = slotTabs(harness)[0]!
    harness.useManualSlotClock()
    stalled = harness.holdNextTextDocumentShow({ uri: nextFileSlot(harness) })
    startMomentSelection(harness, history.studyId, 4)
    // The selection first waits 300 ms for the native views to redraw the stop it left (F385, F387).
    await elapseLeaveSettle(harness)
    await stalled.started
    harness.elapseSlotClock(5_000)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the moment commits at the slot deadline',
      2_000,
    )
    const presentationsAtDeadline = harness.historicalDebugPresentations.length

    // Act
    stalled.release()
    await waitUntil(
      () =>
        harness
          .tabCloseRequests()
          .flat()
          .some((tab) =>
            JSON.stringify(tab.input).includes('Captured-theme-next.ts'),
          ),
      'the late tab is closed',
      2_000,
    )

    // Assert
    assert.deepEqual(slotTabs(harness), [earlierSlot])
    assert.equal(
      harness.historicalDebugPresentations.length,
      presentationsAtDeadline,
    )
  } finally {
    stalled?.release()
    await harness.close()
  }
})

// Value: protects=a slot show still in the editor when the reader closes or the replay is retired (Return to Live) leaves no recorded-source tab when it completes, so a closed reader or a retired replay keeps no tab of bytes no moment owns; fails_when=a show that completes after the retire or the close is neither current nor overtaken by a newer show, so its tab stays open; why_new=F364 (F184's case: the late-show cleanup knew only the deadline and a newer show, not the retirement); seam=the workspace harness's held text document show (no slot clock elapsed: the show is still inside its deadline); no_claim=a slot tab the learner pinned
for (const ending of ['the reader closes', 'the replay is retired'] as const)
  test(`a slot show that completes after ${ending} leaves no recorded-source tab`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    let stalled: ReturnType<Harness['holdNextTextDocumentShow']> | undefined
    try {
      const history = await saveTwoFileNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      await openReplayAt(harness, history.studyId, 2)
      stalled = harness.holdNextTextDocumentShow({ uri: nextFileSlot(harness) })
      startMomentSelection(harness, history.studyId, 4)
      await stalled.started
      if (ending === 'the reader closes') await harness.reader.close()
      else await harness.reader.action('return-current')
      assert.deepEqual(slotTabs(harness), [])

      // Act
      stalled.release()
      await waitUntil(
        () =>
          harness
            .tabCloseRequests()
            .flat()
            .some((tab) =>
              JSON.stringify(tab.input).includes('Captured-theme-next.ts'),
            ),
        'the late tab is closed',
        2_000,
      )

      // Assert
      assert.deepEqual(slotTabs(harness), [])
    } finally {
      stalled?.release()
      await harness.close()
    }
  })

// Value: protects=Play pauses at the first slot that cannot be shown and does not retry the same failure at every later event; fails_when=Play goes on after a failed slot, so each later event adds a row and an Output entry; why_new=F185 (a failing slot failed again at every later event); seam=the workspace harness's held text document show and its hand-driven slot clock; no_claim=Play's pacing
test('Play pauses at the first slot that cannot open', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let stalled: ReturnType<Harness['holdNextTextDocumentShow']> | undefined
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    harness.useManualSlotClock()
    stalled = harness.holdNextTextDocumentShow({ uri: nextFileSlot(harness) })

    // Act
    harness.receiveContext({
      type: 'node-history-playback',
      revision: lastView(harness)!.revision,
      studyId: history.studyId,
      action: 'play',
    })
    // The step first waits 300 ms for the native views to redraw the stop it left (F385, F387).
    await elapseLeaveSettle(harness)
    await stalled.started
    harness.elapseSlotClock(5_000)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending &&
        !lastView(harness)?.nodeHistoryPlayback?.loading,
      'the moment commits at the slot deadline',
      2_000,
    )

    // Assert
    assert.equal(lastView(harness)?.nodeHistoryPlayback?.mode, 'paused')
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 4)
  } finally {
    stalled?.release()
    await harness.close()
  }
})

// Value: protects=a refused close of the earlier file's slot tab does not fail the slot that shows its bytes: the moment commits with its stop, Play goes on, and the Study tells the close failure in its own row with one Output entry; the next selection retries the close; fails_when=the refused close marks the shown slot as failed and presents no stop; why_new=F185 (a refused close was told as a failure to open); seam=the workspace harness's refusal to close a tab; no_claim=the wording of the editor's refusal
test('a refused close of the earlier slot tab commits the moment and is told as a close failure', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const acceptClose = harness.refuseCloseOfTabsShowing('Captured-theme.ts')

    // Act
    await selectMoment(harness, history.studyId, 4)
    const viewAfterRefusal = lastView(harness)!
    const tabsAfterRefusal = slotTabs(harness)
    acceptClose()
    await selectMoment(harness, history.studyId, 5)
    await selectMoment(harness, history.studyId, 4)

    // Assert
    assert.equal(viewAfterRefusal.nodeHistoryPosition?.debuggerAvailable, true)
    assert.deepEqual(
      [...viewAfterRefusal.errors],
      [
        'Codebook could not close an earlier recorded-source tab: The editor kept an earlier recorded source tab.',
      ],
    )
    assert.equal(tabsAfterRefusal.length, 2)
    assert.deepEqual(
      logged.map(({ surface, cause }) => ({ surface, cause })),
      [
        {
          surface: 'close:recorded-source',
          cause: 'The editor kept an earlier recorded source tab.',
        },
      ],
    )
    assert.equal(slotTabs(harness).length, 1)
    assert.deepEqual([...(lastView(harness)?.errors ?? [])], [])
  } finally {
    await harness.close()
  }
})

// Value: protects=a refused close of the earlier slot tab that a withdrawn selection (Return to Live before it commits) never told is not told at the next replay's first commit, which would blame a tab of the retired study; fails_when=the pending close failure survives the retirement of the slot, so the next replay's first moment warns about an earlier tab of another study; why_new=F365 (the pending failure was consumed only by a commit); seam=the workspace harness's refusal to close a tab and its held historical debug presentation (the selection is withdrawn after its slot shows and before it commits); no_claim=the wording of the close warning
test('a close failure of a withdrawn selection is not told at the next replay’s first moment', async () => {
  // Arrange
  const harness = await workspaceHarness()
  const logged: CodebookDiagnostic[] = []
  harness.reader.diagnostics = {
    log: (entry) => logged.push(entry),
    show: () => undefined,
  }
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const acceptClose = harness.refuseCloseOfTabsShowing('Captured-theme.ts')
    const held = harness.holdHistoricalDebugPresentation(true)
    const withdrawn = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )
    await held.started
    acceptClose()

    // Act
    await harness.reader.action('return-current')
    held.reject(new Error('Historical debugger presentation was superseded.'))
    await withdrawn
    await openReplayAt(harness, history.studyId, 2)

    // Assert
    assert.deepEqual(
      logged.map(({ surface }) => surface),
      [],
    )
    assert.deepEqual([...(lastView(harness)?.errors ?? [])], [])
  } finally {
    await harness.close()
  }
})

// Value: protects=a close of the earlier slot tab that passes the slot deadline commits the moment normally with the close warning; fails_when=a stalled close holds the selection or fails the slot that shows its bytes; why_new=F198 (the tab close was unbounded); seam=the workspace harness's held tab close and its hand-driven slot clock; no_claim=the editor's own close of the tab once it answers
test('a stalled close of the earlier slot tab commits the moment at the slot deadline with the close warning', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let stalledClose: ReturnType<Harness['holdNextTabCloseEffect']> | undefined
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    harness.useManualSlotClock()
    stalledClose = harness.holdNextTabCloseEffect()

    // Act
    startMomentSelection(harness, history.studyId, 4)
    // The selection first waits 300 ms for the native views to redraw the stop it left (F385, F387).
    await elapseLeaveSettle(harness)
    await stalledClose.started
    harness.elapseSlotClock(5_000)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the moment commits at the slot deadline',
      2_000,
    )

    // Assert
    assert.equal(
      lastView(harness)?.nodeHistoryPosition?.debuggerAvailable,
      true,
    )
    assert.deepEqual(
      [...(lastView(harness)?.errors ?? [])],
      [
        'Codebook could not close an earlier recorded-source tab: Timed out waiting for the earlier recorded-source tab to close.',
      ],
    )
  } finally {
    stalledClose?.release()
    await harness.close()
  }
})

// Value: protects=a close of the earlier slot tab that an older selection issued does not close the slot tab a newer selection reselected: the show waits for the in-flight close of its own address, then shows it again; fails_when=the newer selection finds the closing tab, shows it and the older close then closes the current slot, leaving no slot tab; why_new=F196 (tabGroups.close was not serialized with the next show); seam=the workspace harness's held tab close effect; no_claim=a stalled close, which the slot deadline bounds (the deadline tests)
test('a close the older selection issued does not close the slot tab the newer selection shows again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let heldClose: ReturnType<Harness['holdNextTabCloseEffect']> | undefined
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.service.nodeHistoryStore!.saveReaderPosition(
      history.studyId,
      3,
    )
    await openReplayAt(harness, history.studyId, 3)
    const firstFileSlot = slotTabs(harness)[0]!
    heldClose = harness.holdNextTabCloseEffect()
    startMomentSelection(harness, history.studyId, 4)
    await heldClose.started

    // Act
    startMomentSelection(harness, history.studyId, 2)
    // The newer selection runs as far as it can while the older close is pending.
    for (let turn = 0; turn < 10; turn++)
      await new Promise((resolve) => setImmediate(resolve))
    heldClose.release()
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 2 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the newer selection commits',
      2_000,
    )

    // Assert
    assert.deepEqual(slotTabs(harness), [firstFileSlot])
    assert.equal(harness.documentTextOf(firstFileSlot), THEME_TEXT)
  } finally {
    heldClose?.release()
    await harness.close()
  }
})

// Value: protects=a selection overtaken inside the editor's show of its slot issues no close of its own: the newer selection chooses its column and sweeps; fails_when=the overtaken selection sweeps the slot tabs first and can close the only tab of its group before the newer selection chooses a column; why_new=F189 (the sweep ran for an overtaken selection); seam=the workspace harness's held text document show and held document open; no_claim=the final tab set, which the rename tests pin
test('a selection overtaken inside the editor’s show closes no tab before the newer selection takes over', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let heldShow: ReturnType<Harness['holdNextTextDocumentShow']> | undefined
  let heldOpen: ReturnType<Harness['holdNextSource']> | undefined
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.service.nodeHistoryStore!.saveReaderPosition(
      history.studyId,
      3,
    )
    await openReplayAt(harness, history.studyId, 3)
    const firstFileSlot = slotTabs(harness)[0]!
    const renamedSlot = nextFileSlot(harness)
    heldShow = harness.holdNextTextDocumentShow({ uri: renamedSlot })
    startMomentSelection(harness, history.studyId, 4)
    await heldShow.started
    heldOpen = harness.holdNextSource({ uri: firstFileSlot })
    startMomentSelection(harness, history.studyId, 2)
    await heldOpen.started
    const closeRequestsBefore = harness.tabCloseRequests().length

    // Act
    heldShow.release()
    await waitUntil(
      () =>
        harness
          .textDocumentShows()
          .some((shown) => shown.name === 'Captured-theme-next.ts'),
      'the overtaken show puts its tab in front',
      2_000,
    )
    for (let turn = 0; turn < 10; turn++)
      await new Promise((resolve) => setImmediate(resolve))
    const closeRequestsBeforeTakeover = harness.tabCloseRequests().length
    heldOpen.release()
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 2 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the newer selection commits',
      2_000,
    )

    // Assert
    assert.equal(closeRequestsBeforeTakeover, closeRequestsBefore)
    assert.deepEqual(slotTabs(harness), [firstFileSlot])
  } finally {
    heldShow?.release()
    heldOpen?.release()
    await harness.close()
  }
})

// Value: protects=a slot address that cannot be built (a missing library) is told as the recorded-source row of the stop, like any failure to open the slot, and the moment still commits; fails_when=the TypeError escapes after the earlier moment was left, and the Study position and the row stay silent; why_new=F199 (nodeSourceSlotUri read the library before the slot's try); seam=none; no_claim=how the library goes missing
test('a slot address that cannot be built is told as a failure to open the recorded source', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let originalAddress: Harness['reader']['nodeSourceSlotUri'] | undefined
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    // The instance's own method hides the class's, as a missing library does for the real one.
    originalAddress = harness.reader['nodeSourceSlotUri']
    harness.reader['nodeSourceSlotUri'] = () => {
      throw new TypeError('Cannot read properties of undefined')
    }

    // Act
    await harness.reader['selectNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )

    // Assert
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 4)
    assert.match(
      lastView(harness)?.errors[0] ?? '',
      /^Codebook could not open the recorded source of stop 2: /,
    )
  } finally {
    if (originalAddress) harness.reader['nodeSourceSlotUri'] = originalAddress
    await harness.close()
  }
})

// Value: protects=a debugger presentation that throws leaves every surface on the moment the Study position still names: the slot shows that moment's bytes and label again, the failure is told, and the position does not move; fails_when=the slot and the debugger stay on the moment whose presentation failed while the Study position names the earlier one; why_new=F199 (a presentation that threw moved the slot and the debugger but not the position); seam=the workspace harness's held historical debug presentation; no_claim=the wording of the debugger's failure
test('a debugger presentation that throws puts the slot back on the moment the position names', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const firstFileSlot = slotTabs(harness)[0]!
    const held = harness.holdHistoricalDebugPresentation(true)

    // Act
    startMomentSelection(harness, history.studyId, 4)
    await held.started
    held.reject(new Error('Injected presentation failure'))
    await waitUntil(
      () => (lastView(harness)?.errors.length ?? 0) > 0,
      'the failed presentation is told',
      2_000,
    )
    await waitUntil(
      () => slotLabels(harness).includes('  Recorded: src/theme.ts:1 · 0.20 s'),
      'the slot returns to the committed stop',
      2_000,
    )

    // Assert
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 2)
    assert.ok(lastView(harness)?.errors[0]?.includes('Injected presentation'))
    assert.deepEqual(slotTabs(harness), [firstFileSlot])
    assert.equal(await harness.readCapturedSource(firstFileSlot), THEME_TEXT)
  } finally {
    await harness.close()
  }
})

// Value: protects=a slot tab of an earlier session that no replay holds any more is closed when the Study returns to Live, although no slot object exists; fails_when=the retire closes slot tabs only when a replay's slot object exists; why_new=F192 (the close was guarded by the slot object); seam=none; no_claim=a tab the learner pinned or edited
test('returning to Live closes a restored slot tab although no replay holds a slot', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    await harness.reader.action('retry')
    const restored = new harness.editor.Uri(
      'codebook-source',
      sha256(await realpath(harness.directory)),
      '/node-history-slot/restored-study/25a6634263c1/Captured-old.ts',
    )
    await harness.editor.window.showTextDocument(restored, {
      viewColumn: 1,
      preserveFocus: true,
      preview: false,
    })
    assert.equal(slotTabs(harness).length, 1)

    // Act
    await harness.reader['retireNodeHistorySelection']()

    // Assert
    assert.deepEqual(slotTabs(harness), [])
  } finally {
    await harness.close()
  }
})

// Value: protects=the Study pane drops the recorded-source failure row of a retired replay in the same step as the retire; fails_when=the retire deletes the row and publishes nothing, so the pane keeps showing a Retry for a replay that is gone; why_new=F192 (the retire deleted the row without publishing on every path); seam=the workspace harness's injected failure of a non-file document open; no_claim=the Return to Live path, which publishes later by itself
test('retiring a replay publishes the removal of its slot failure row', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 1)
    await openReplayAt(harness, history.studyId, 1)
    harness.failCurrentSourceOpen()
    await selectMoment(harness, history.studyId, 2)
    harness.restoreCurrentSourceOpen()
    assert.equal(lastView(harness)?.errors.length, 1)

    // Act
    await harness.reader['retireNodeHistorySelection']()

    // Assert
    // The Learning summary takes no Study message once the replay is left (Cycle 0052 task 2), so the bottom panel, which every publish reaches, shows the reader's state.
    assert.equal(harness.playbackPanelMessages.at(-1)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a slot tab the learner pinned keeps no stop of the retired replay: its label, stopped line and bytes are cleared and the document reads the placeholder; fails_when=the retire skips the pinned tab and leaves the last stop's bytes and label on it with no replay behind; why_new=F168 (the retire neither cleared the decorations nor fired the provider); seam=the workspace harness's open document model (documentTextOf); no_claim=closing the pinned tab, which the learner owns
test('a pinned slot tab of a retired replay shows the placeholder and no stop label', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const pinned = slotTabs(harness)[0]!
    for (const group of harness.groups)
      for (const tab of group.tabs)
        if (tabIdentity(tab) === pinned) tab.isPinned = true

    // Act
    await harness.reader['retireNodeHistorySelection']()
    await waitUntil(
      () => harness.documentTextOf(pinned) === PLACEHOLDER,
      'the pinned slot document reads the placeholder',
      2_000,
    )

    // Assert
    assert.deepEqual(slotTabs(harness), [pinned])
    assert.equal(harness.documentTextOf(pinned), PLACEHOLDER)
    assert.deepEqual(slotLabels(harness), [])
  } finally {
    await harness.close()
  }
})

// Value: protects=the retire closes only the recorded-source slot's tabs: a preview of the old per-stop address is not Codebook's to close any more; fails_when=the retire still sweeps /node-history/<studyId>/ previews that nothing opens since the slot replaced them; why_new=F183 (the block described a behavior that no longer exists); seam=the workspace harness's restored captured-source tab with its own path; no_claim=how an earlier version's tab is closed at a cold entry
test('returning to Live leaves a preview at the old per-stop address alone', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const oldPreview = harness.restoreLeftoverCapturedSource({
      path: `/node-history/${history.studyId}/2/${sha256(THEME_TEXT)}`,
    })
    oldPreview.isPreview = true

    // Act
    await harness.reader['retireNodeHistorySelection']()

    // Assert
    assert.equal(
      harness
        .tabCloseRequests()
        .flat()
        .some((tab) => tab === oldPreview),
      false,
    )
    assert.deepEqual(slotTabs(harness), [])
  } finally {
    await harness.close()
  }
})

// Value: protects=closing the Study workspace ends the test replay's recorded-source slot: the document reads the placeholder and carries no stop label, not the last stop's bytes; fails_when=a closed reader keeps the slot object with the last stop, so a restored or pinned slot tab shows it; why_new=F184 (the slot was not retired when the reader closed); seam=none; no_claim=reopening the replay, which the open tests cover
test('closing the Study workspace ends the recorded-source slot', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slot = slotTabs(harness)[0]!

    // Act
    await harness.reader.close()

    // Assert
    assert.deepEqual(slotTabs(harness), [])
    assert.equal(await harness.readCapturedSource(slot), PLACEHOLDER)
  } finally {
    await harness.close()
  }
})

// Value: protects=a slot tab of another replay that an editor restart restored before the replay opens is closed when the open replay shows its first slot; fails_when=the sweep runs only at later moments, so the restored tab shows the placeholder beside the open replay's slot; why_new=F169 (the sweep of a restored tab was tested only after the replay had opened); seam=none; no_claim=a restored tab the learner pinned
test('a slot tab restored before the replay opens is closed at the replay’s first slot', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    const restored = new harness.editor.Uri(
      'codebook-source',
      sha256(await realpath(harness.directory)),
      '/node-history-slot/restored-study/25a6634263c1/Captured-old.ts',
    )
    await harness.editor.window.showTextDocument(restored, {
      viewColumn: 1,
      preserveFocus: true,
      preview: false,
    })

    // Act
    await openReplayAt(harness, history.studyId, 2)

    // Assert
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.match(tabs[0]!, /\/Captured-theme\.ts$/)
  } finally {
    await harness.close()
  }
})

// Value: protects=the slot's hover is Markdown that a recorded path cannot turn into a link or formatting: its text is escaped; fails_when=the hover is a plain string, which VS Code renders as Markdown, so a recorded path with [text](url) draws a link; why_new=F176 (the hover message was a string); seam=the workspace harness's MarkdownString with VS Code's escaping; no_claim=what the native hover draws
test('the slot’s hover escapes Markdown in a recorded path', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
      'src/[docs](example.com)/theme-next.ts',
    )
    await openReplayAt(harness, history.studyId, 2)

    // Act
    await selectMoment(harness, history.studyId, 4)

    // Assert
    const hover = harness
      .sourceIdentityDecorations()
      .filter((call) => call.uri.includes('/node-history-slot/'))
      .at(-1)?.ranges[0] as { hoverMessage?: { value?: string } } | undefined
    assert.equal(
      hover?.hoverMessage?.value,
      `Recorded:&nbsp;src/\\[docs\\]\\(example.com\\)/theme\\-next.ts:1&nbsp;·&nbsp;0.30&nbsp;s&nbsp;·&nbsp;captured&nbsp;SHA\\-256&nbsp;${sha256(THEME_NEXT_TEXT)}`,
    )
  } finally {
    await harness.close()
  }
})

// protects=the learner who reads the name of the recorded file on the selected step's link: it reads as the event list names it; fails_when=the link gets the path as it was recorded, so a direction control in a file's name reorders its words (found by review); no_claim=how the page draws the link.
test('the link of the selected step names a recorded file without the direction controls in its name', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
      'src/theme-\u202Etxt.ts',
    )
    await openReplayAt(harness, history.studyId, 2)

    // Act
    await selectMoment(harness, history.studyId, 4)

    // Assert
    const view = lastView(harness)
    assert.equal(view?.nodeHistoryPosition?.sourceAvailable, true)
    assert.equal(view?.nodeHistoryPosition?.sourcePath, 'src/theme-txt.ts')
  } finally {
    await harness.close()
  }
})

// Value: protects=two files with the same base name in different folders get different slot tabs, so a stop in the other file renames the tab; fails_when=both files share the address Captured-<basename>, so the tab keeps the first file's name while it shows the second file's bytes; why_new=F200 (the slot name was only the base name); seam=none; no_claim=how the editor titles two tabs of the same name
test('a stop in another folder’s file of the same name renames the slot', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
      'lib/theme.ts',
    )
    await openReplayAt(harness, history.studyId, 2)
    const first = slotTabs(harness)

    // Act
    await selectMoment(harness, history.studyId, 4)

    // Assert
    assert.equal(first.length, 1)
    assert.match(first[0]!, /\/25a6634263c1\/Captured-theme\.ts$/)
    const second = slotTabs(harness)
    assert.equal(second.length, 1)
    assert.match(second[0]!, /\/76b5a3573912\/Captured-theme\.ts$/)
  } finally {
    await harness.close()
  }
})

// Value: protects=the label stands at the end of a CRLF source's line without counting the carriage return; fails_when=the label column is one too far for every line of a CRLF source; why_new=F201 (the line length counted the \r); seam=none; no_claim=how the editor lays out the label
test('the label of a CRLF source stands at the end of its line, not after the carriage return', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
      'src/theme-next.ts',
      'const applied = 1;\r\nconst next = 2;\r\n',
    )
    await openReplayAt(harness, history.studyId, 2)

    // Act
    await selectMoment(harness, history.studyId, 4)

    // Assert
    const label = harness
      .sourceIdentityDecorations()
      .filter((call) => call.uri.includes('/node-history-slot/'))
      .at(-1)?.ranges[0] as
      { range?: { start: { line: number; character: number } } } | undefined
    assert.deepEqual(
      { line: label?.range?.start.line, column: label?.range?.start.character },
      { line: 0, column: 18 },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=whenever the slot shows the placeholder (an output, the result, an unverified stop) it is revealed from its first line, so an earlier stop's scroll never leaves the three-line placeholder out of view; fails_when=a moment without a stop reveals nothing and the editor keeps the stop's scroll position over the short text; why_new=F204 (the placeholder was out of view after a stop scrolled the slot); seam=the workspace harness's reveal log of the slot's editor; no_claim=the native scroll and sticky scroll (the native recheck)
test('the placeholder is revealed from its first line when an output follows a stop', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const revealsAtStop = harness.slotReveals().length

    // Act
    await selectMoment(harness, history.studyId, 3)

    // Assert: the placeholder is revealed from its first line (before its bytes arrive, and again at the commit), and no reveal scrolls it anywhere else.
    const revealed = harness
      .slotReveals()
      .slice(revealsAtStop)
      .map((reveal) => reveal.line)
    assert.deepEqual(
      {
        last: revealed.at(-1),
        elsewhere: revealed.filter((line) => line !== 0),
      },
      { last: 0, elsewhere: [] },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the recorded-source slot draws no CodeLens, at a stop or while a move to the next stop is pending: the editor redraws a provider's lens only after its own refresh delay (at least 250 ms in VS Code, about 300 ms in Cursor), so any lens would still name the stop a move left beside the next moment; the stop's whole label is the end-of-line label, which leaves with the highlight in the same host turn; fails_when=a CodeLens provider answers a lens for the slot (N51-V1: 2 to 3 frames in VS Code and about 9 in Cursor of `Recorded: app/desk/actions.ts:35 · 20.56 s` beside the pending target, Cycle 0052 task 1); why_new=the earlier test pinned the lens F207 added; seam=the workspace harness's CodeLens registry, which asks every provider registered for the slot's scheme; no_claim=the native frames, which N52 (b) checks
test('the recorded-source slot draws no CodeLens at a stop or while a move to the next stop is pending', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slot = slotTabs(harness)[0]!
    const atStop = {
      lenses: harness.codeLensTitles(slot),
      labels: slotLabels(harness),
    }
    const invalidationsBefore =
      harness.historicalDebugInvalidationLabels().length
    harness.useManualSlotClock()

    // Act: Next stop starts; the slot still holds the first stop's bytes.
    startMomentSelection(harness, history.studyId, 4)
    await waitUntil(
      () =>
        harness.historicalDebugInvalidationLabels().length >
        invalidationsBefore,
      'the debugger leaves the first stop',
      READER_RESULT_BOUND_MS,
    )
    const pending = {
      lenses: harness.codeLensTitles(slot),
      labels: slotLabels(harness),
    }
    harness.elapseSlotClock(300)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the second stop commits',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.deepEqual(
      { atStop, pending },
      {
        atStop: {
          lenses: [],
          labels: ['  Recorded: src/theme.ts:1 · 0.20 s'],
        },
        pending: { lenses: [], labels: [] },
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the fake editor's CodeLens registry, which the slot's no-lens test reads: a registration's second dispose removes nothing more, and a provider for another scheme gives the slot no lens; fails_when=a repeated dispose of another extension's registration splices another provider out, or the fake asks a provider about documents its selector does not name; why_new=F373 (the fake asked every provider about every document and spliced index -1 on a second dispose); seam=the workspace harness's CodeLens registry; no_claim=the real editor's selector scoring
test('a second dispose of another extension’s CodeLens registration removes no other provider', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const providersWithReader = harness.codeLensProviderCount()
    const other = harness.registerOtherCodeLensProvider()

    // Act
    other.dispose()
    other.dispose()

    // Assert
    assert.equal(harness.codeLensProviderCount(), providersWithReader)
    assert.deepEqual(harness.codeLensTitles(slotTabs(harness)[0]!), [])
  } finally {
    await harness.close()
  }
})

// Value: protects=after Next stop leaves a stop, the slot keeps the earlier stop's bytes for the native views' repaint delay (300 ms) and shows the next stop's bytes only then, so the Call Stack that still lists the earlier stop's frames never sits beside the next file's bytes (F385); fails_when=the slot shows the next stop's bytes in the same turn as the debugger's leave; why_new=F385 (native frames 73 and 74 paired stop 1's frames with stop 2's bytes); seam=the workspace harness's hand-driven slot clock and its counts of the slot's shows and of the debugger's invalidations; no_claim=the native Call Stack's own repaint time (the driving agent's frame recheck)
test('the slot keeps the earlier stop’s bytes until the native views have redrawn the stop that was left', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slotBefore = slotTabs(harness)[0]!
    const invalidationsBefore =
      harness.historicalDebugInvalidationLabels().length
    const showsBefore = harness.textDocumentShows().length
    harness.useManualSlotClock()

    // Act
    startMomentSelection(harness, history.studyId, 4)
    await waitUntil(
      () =>
        harness.historicalDebugInvalidationLabels().length >
        invalidationsBefore,
      'the debugger leaves the first stop',
      READER_RESULT_BOUND_MS,
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    harness.elapseSlotClock(299)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const showsBeforeSettle = harness.textDocumentShows().length
    const textBeforeSettle = harness.documentTextOf(slotBefore)
    harness.elapseSlotClock(1)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 4 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the second stop commits',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(showsBeforeSettle, showsBefore)
    assert.equal(textBeforeSettle, THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme-next.ts:1 · 0.30 s',
    ])
  } finally {
    await harness.close()
  }
})

// Value: protects=moving from a stop to an output keeps the stop's bytes in the slot for the native views' repaint delay (300 ms) and shows the placeholder only then, so the Call Stack that still draws the stop never stands beside the placeholder (F387), and no CodeLens names the stop meanwhile; fails_when=the placeholder replaces the stop's bytes in the same turn as the debugger's leave, or a lens answers for the slot; why_new=F387 (native frames 76 to 82 showed the stop's lens above line 1 of the placeholder for 230 ms); the lens is gone since Cycle 0052 task 1; seam=the workspace harness's CodeLens registry, the document model and the hand-driven slot clock; no_claim=when the native views repaint (the driving agent's frame recheck)
test('the placeholder replaces the stop’s bytes only after the native views’ repaint delay, with no CodeLens for the slot', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slot = slotTabs(harness)[0]!
    const invalidationsBefore =
      harness.historicalDebugInvalidationLabels().length
    harness.useManualSlotClock()

    // Act
    startMomentSelection(harness, history.studyId, 3)
    await waitUntil(
      () =>
        harness.historicalDebugInvalidationLabels().length >
        invalidationsBefore,
      'the debugger leaves the stop',
      READER_RESULT_BOUND_MS,
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    const lensDuringLeave = harness.codeLensTitles(slot)
    const textDuringLeave = harness.documentTextOf(slot)
    harness.elapseSlotClock(300)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 3 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the output commits',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.deepEqual(lensDuringLeave, [])
    assert.equal(textDuringLeave, THEME_TEXT)
    assert.notEqual(harness.documentTextOf(slot), THEME_TEXT)
  } finally {
    await harness.close()
  }
})

// Value: protects=while a stop's selection is pending, the Study pane's playback state names the requested moment (its sequence and recorded time) instead of the moment being left, and a failed presentation gives the committed moment back (F386); fails_when=the time readout and the slider keep the left moment's time beside the requested position, or keep the requested time after the selection failed; why_new=F386 (native frames 73 to 86 read Recorded test time 20.71 s beside Stop 2 of 2 · 150.22 s); seam=the workspace harness's held historical debug presentation and the Study message's nodeHistoryPlayback; no_claim=how the slider and its readout are drawn (the Reader DOM case)
test('the playback time follows the pending stop and returns to the committed moment when the presentation fails', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const playbackBefore = { ...lastView(harness)?.nodeHistoryPlayback }
    const held = harness.holdHistoricalDebugPresentation(true)
    const selecting = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )
    const outcome = assert.rejects(selecting, {
      // The move's failure carries the open path's recovery clause and names the presentation's own cause (Cycle 0051, DS-G).
      message:
        'The recorded moment could not be shown: The presentation failed. The last moment is still shown. Select this stop again to retry.',
    })
    await held.started

    // Act
    const playbackPending = { ...lastView(harness)?.nodeHistoryPlayback }
    held.reject(new Error('The presentation failed.'))
    await outcome
    await waitUntil(
      () => !lastView(harness)?.nodeHistoryPosition?.pending,
      'the committed moment is back',
      READER_RESULT_BOUND_MS,
    )
    const playbackAfter = { ...lastView(harness)?.nodeHistoryPlayback }

    // Assert
    assert.equal(playbackBefore.positionMs, 200)
    assert.equal(playbackPending.sequence, 4)
    assert.equal(playbackPending.positionMs, 300)
    assert.equal(playbackAfter.sequence, 2)
    assert.equal(playbackAfter.positionMs, 200)
  } finally {
    await harness.close()
  }
})

// Value: protects=while a stop's selection is pending, the Study position line and the transport's time readout name the requested moment and say it is loading, and a failed presentation gives the committed moment's plain words back (F388); fails_when=a Study message pairs the requested moment's position with no loading cue while the native Call Stack and CodeLens still show the left stop, or the loading words stay after the selection failed; why_new=F388 (native frames at 30 fps paired Output · 120.64 s with Recorded: app/desk/utils.test.ts:147 · 20.62 s for about 230 ms); seam=the workspace harness's held historical debug presentation, the Study message's nodeHistorySection.position and nodeHistoryPlayback.pending; no_claim=how the Reader draws the words (the Reader DOM case) or the native views' repaint timing
test('the position line and the playback readout say the requested moment is loading until it commits, and drop the words when the presentation fails', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const positionBefore = lastView(harness)?.nodeHistorySection?.position
    const pendingBefore = lastView(harness)?.nodeHistoryPlayback?.pending
    const held = harness.holdHistoricalDebugPresentation(true)
    const selecting = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )
    const outcome = assert.rejects(selecting, {
      // The move's failure carries the open path's recovery clause and names the presentation's own cause (Cycle 0051, DS-G).
      message:
        'The recorded moment could not be shown: The presentation failed. The last moment is still shown. Select this stop again to retry.',
    })
    await held.started

    // Act
    const positionPending = lastView(harness)?.nodeHistorySection?.position
    const playbackPending = lastView(harness)?.nodeHistoryPlayback?.pending
    held.reject(new Error('The presentation failed.'))
    await outcome
    await waitUntil(
      () => !lastView(harness)?.nodeHistoryPosition?.pending,
      'the committed moment is back',
      READER_RESULT_BOUND_MS,
    )
    const positionAfter = lastView(harness)?.nodeHistorySection?.position
    const pendingAfter = lastView(harness)?.nodeHistoryPlayback?.pending

    // Assert
    assert.equal(positionBefore?.endsWith('loading…'), false)
    assert.equal(pendingBefore, undefined)
    assert.equal(positionPending?.endsWith(' · 0.30 s · loading…'), true)
    assert.equal(playbackPending, true)
    assert.equal(positionAfter, positionBefore)
    assert.equal(pendingAfter, undefined)
  } finally {
    await harness.close()
  }
})

// Value: protects=the Study layout reading as confirmed only while the selected test replay's recorded-source slot is shown at the source position; fails_when=a closed slot tab still reads layoutConfirmed true because a selected test replay counts as a ready source; why_new=F402 (OCR M1: F390 made a selected replay a ready source whatever the slot showed)
test('a selected test replay whose recorded-source slot tab was closed does not read the layout as confirmed', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const shownWithSlot = harness.reader.presentationState().layoutConfirmed
    const slotTab = harness.groups
      .flatMap((group) => group.tabs)
      .find((tab) =>
        (
          tab.input as { uri?: { path?: string } } | undefined
        )?.uri?.path?.includes('/node-history-slot/'),
      )!

    // Act
    harness.closeTabByHand(slotTab)

    // Assert
    assert.equal(shownWithSlot, true)
    assert.equal(harness.reader.presentationState().layoutConfirmed, false)
  } finally {
    await harness.close()
  }
})

// Value: protects=Enlarge then Restore with a test replay selected ending confirmed; fails_when=the Restore still requires the article's captured source, which a test replay never shows, and ends unconfirmed; why_new=F402 (OCR M1 and CodeRabbit: confirmEnlargedLayout kept its own source rule)
test('Restore after Enlarge with a test replay selected confirms the layout again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    await harness.reader.action('enlarge-app')

    // Act
    await harness.reader.action('arrange')

    // Assert
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=Restore Study workspace layout with a test replay selected: the recorded-source slot comes back in front at the source position and the Study pane shows no error; fails_when=Restore falls through to the article's placement and ends with "No selected immutable source is available."; why_new=F413 (N50 VS Code 1.142.0: the pane named Restore as the recovery and Restore refused); seam=the workspace harness with a test replay opened through Open replay
test('Restore Study workspace layout with a test replay selected shows its slot again and no error', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slotTab = harness.groups
      .flatMap((group) => group.tabs)
      .find((tab) =>
        (
          tab.input as { uri?: { path?: string } } | undefined
        )?.uri?.path?.includes('/node-history-slot/'),
      )!
    harness.closeTabByHand(slotTab)

    // Act
    await harness.reader.action('arrange')

    // Assert
    assert.equal(slotTabs(harness).length, 1)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(JSON.stringify(lastView(harness)?.errors), '[]')
  } finally {
    await harness.close()
  }
})

// Value: protects=the Study pane's destination line after the learner's own file stands in front of a test replay's slot and Focus source brings the slot back; fails_when=the line "The application or source pane is no longer in its Study destination" stays because the article's source column is compared for a test replay, or no line names the slot while it is covered; why_new=F412 (N50: the line stayed after Focus source with the slot back in front); seam=the workspace harness with a test replay opened through Open replay
test('the Study pane names the covered recorded source while the learner’s file is in front of the slot and reads confirmed after Focus source', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slotUri = slotTabs(harness)[0]!
    const slotColumn = harness.groups.find((group) =>
      group.tabs.some(
        (tab) =>
          (
            tab.input as { uri?: { toString(): string } } | undefined
          )?.uri?.toString() === slotUri,
      ),
    )!.viewColumn
    harness.focusMutableDraft('utils.ts', slotColumn)
    const whileCovered = harness.reader.presentationState().reason

    // Act
    await harness.reader.action('source')

    // Assert
    assert.equal(
      whileCovered,
      'The recorded source of the test replay is not shown in its pane. Use Focus source to show it again.',
    )
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(harness.reader.presentationState().reason, undefined)
  } finally {
    await harness.close()
  }
})

// Value: protects=Restore Study workspace layout with a test replay selected in Cursor, after the learner's file covered the slot and Focus source brought it back, while the article's captured-source tab stands in the same group: the slot stays in front, the article's tab is never fronted, and the layout reads confirmed; fails_when=Restore runs the article's source placement and fronts the article's captured source over the slot (Cursor 3.26.16: Captured-overview.mts over Captured-data.ts); why_new=F413 second native result (candidate 3773701); seam=the workspace harness named Cursor with a test replay opened through Open replay and the article's captured source shown in the slot's group
test('Restore Study workspace layout with a confirmed test replay layout leaves the slot in front of the article’s captured source in Cursor', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useHostAppName('Cursor')
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slotUri = slotTabs(harness)[0]!
    const slotColumn = harness.groups.find((group) =>
      group.tabs.some(
        (tab) =>
          (
            tab.input as { uri?: { toString(): string } } | undefined
          )?.uri?.toString() === slotUri,
      ),
    )!.viewColumn
    const slot = harness.reader['nodeSourceSlot']!.uri
    const articleUri = (
      slot.constructor as unknown as { from(value: object): typeof slot }
    ).from({
      scheme: slot.scheme,
      authority: slot.authority,
      path: '/article/Captured-overview.mts',
    })
    harness.reader['documents'].set(
      articleUri.toString(),
      '// Configured source is unavailable.',
    )
    // The article's captured source was shown earlier in the slot's group; the learner's file then covered the slot and Focus source brought it back.
    const articleDocument =
      await harness.editor.workspace.openTextDocument(articleUri)
    await harness.editor.window.showTextDocument(articleDocument, {
      viewColumn: slotColumn,
      preview: false,
    })
    await harness.reader.action('source')
    const frontBefore = frontOfGroup(harness, slotColumn)

    // Act
    await harness.reader.action('arrange')

    // Assert
    assert.equal(frontBefore, slotUri)
    assert.equal(frontOfGroup(harness, slotColumn), slotUri)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
    assert.equal(JSON.stringify(lastView(harness)?.errors), '[]')
  } finally {
    await harness.close()
  }
})

// Value: protects=a Restore with a test replay selected that is still showing the slot when the reader closes ending with the close's error and raising no revision; fails_when=the Restore goes on after its Focus source show, raises the revision, publishes and answers `open` for a reader that is closed; why_new=F415 (OCR M2: restoreTestReplayArrangement checked no operation and no lifetime after its await); seam=the workspace harness's held text document show, the Study pane's Arrange control and the reader's close; no_claim=the native tab strip
test('a Restore with a test replay selected whose slot show is held when the reader closes fails and raises no revision', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let release = (): void => {}
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slotTab = harness.groups
      .flatMap((group) => group.tabs)
      .find((tab) =>
        (
          tab.input as { uri?: { path?: string } } | undefined
        )?.uri?.path?.includes('/node-history-slot/'),
      )!
    harness.closeTabByHand(slotTab)
    const held = harness.holdNextTextDocumentShow({
      uri: (slotTab.input as { uri: { toString(): string } }).uri.toString(),
    })
    release = held.release
    const revisionBefore =
      harness.reader.presentationState().presentationControlRevision
    const restoring = harness.reader.action('arrange')
    const outcome = assert.rejects(restoring, {
      message:
        'The study workspace was closed; repeat the action explicitly if needed.',
    })
    await held.started

    // Act
    // The close waits for the Restore it ends, so the editor's show is released after it began.
    const closing = harness.reader.close()
    release()
    await closing
    await outcome

    // Assert
    assert.equal(
      harness.reader.presentationState().presentationControlRevision,
      revisionBefore,
    )
    assert.deepEqual(slotTabs(harness), [])
  } finally {
    release()
    await harness.close()
  }
})

// Value: protects=a second Restore pressed while the first one still waits for the slot's show being refused, so two Restores never raise the revision and publish in one turn; fails_when=the second Restore is admitted beside the first and both answer `open`; why_new=F415 (OCR M2: the path registered no presentation operation); seam=the workspace harness's held text document show and the Study pane's Arrange control; no_claim=which of two real clicks the editor delivers first
test('a second Restore with a test replay selected is refused while the first waits for the slot', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let release = (): void => {}
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slotTab = harness.groups
      .flatMap((group) => group.tabs)
      .find((tab) =>
        (
          tab.input as { uri?: { path?: string } } | undefined
        )?.uri?.path?.includes('/node-history-slot/'),
      )!
    harness.closeTabByHand(slotTab)
    const held = harness.holdNextTextDocumentShow({
      uri: (slotTab.input as { uri: { toString(): string } }).uri.toString(),
    })
    release = held.release
    const first = harness.reader.action('arrange')
    await held.started

    // Act
    const second = harness.reader.action('arrange')

    // Assert
    await assert.rejects(second, {
      message:
        'A presentation change or reader close is pending. Read its state before another control.',
    })
    release()
    await first
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    release()
    await harness.close()
  }
})

// Value: protects=the Study pane reading the recorded source as opening, not as missing, while a test replay is only opening and has no slot yet; fails_when=the pane says "The recorded source of the test replay is not shown in its pane. Use Focus source to show it again." while the open is under way, replacing the opening line; why_new=F416 (OCR M3: an opening replay has no slot, so layoutSourceReady was false and the missing-slot line won); seam=the workspace harness's held text document show during Open replay and the posted Study message; no_claim=the wording the real pane draws for the line
test('the Study pane says the recorded source is opening, not missing, while a test replay is opening', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let release = (): void => {}
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.reader.action('retry')
    const held = harness.holdNextTextDocumentShow()
    release = held.release
    const opening = harness.reader.openLearningReplay(history.studyId)
    await held.started

    // Act
    const whileOpening = harness.reader.presentationState().reason
    const shownByPane = lastView(harness)?.presentation?.reason
    release()
    await opening

    // Assert
    assert.equal(
      whileOpening,
      'The recorded source is opening in its native pane.',
    )
    assert.equal(shownByPane, 'The recorded source is opening.')
  } finally {
    release()
    await harness.close()
  }
})

// Value: protects=Restore with a test replay selected giving the grid the sizes of the last arrangement back after the learner resized it, and reading confirmed only then; fails_when=Restore confirms from the receipt without comparing the grid, so the learner's sizes stay and layoutConfirmed is true; why_new=F417 (CodeRabbit major: the receipt was confirmed without the grid's dimensions); seam=the workspace harness's native layout (getEditorLayout and setEditorLayout as the learner's resize and the Restore use them); no_claim=the native pixel sizes a real editor keeps
test('Restore with a test replay selected gives the grid back the sizes the learner resized', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const arranged = await harness.editor.commands.executeCommand(
      'vscode.getEditorLayout',
    )
    // The learner resizes the summary composition's two groups, the Application above the recorded source (Cycle 0051, DS-A).
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 1,
      groups: [{ size: 0.8 }, { size: 0.2 }],
    })
    const resized = await harness.editor.commands.executeCommand(
      'vscode.getEditorLayout',
    )

    // Act
    await harness.reader.action('arrange')
    const restored = await harness.editor.commands.executeCommand(
      'vscode.getEditorLayout',
    )

    // Assert
    assert.notDeepEqual(resized, arranged)
    assert.deepEqual(restored, arranged)
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=a Restore with a test replay selected leaving the keyboard where it was (the learner's file, or the chat) while the slot comes back in front; fails_when=Restore shows the slot with the keyboard (preserveFocus false) and moves the keyboard to the source; why_new=F418 (CodeRabbit minor: Restore always called Focus source's show); seam=the workspace harness's covered slot, the keyboard in another group and the Study pane's Arrange control; no_claim=a native chat input's own focus
test('Restore with a test replay selected fronts the slot and leaves the keyboard in the other group', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slotColumn = await coverSlot(harness)
    const keyboardColumn =
      harness.editor.window.tabGroups.activeTabGroup.viewColumn

    const before = harness.reader.presentationState()

    // Act
    // An agent's Restore: the Study pane's Arrange control gives that pane the keyboard first, which this test is not about.
    await harness.reader.changePresentation(
      {
        presentationId: before.presentationId,
        expectedRevision: before.presentationControlRevision,
        mode: 'study-workspace',
        action: 'restore',
      },
      'agent',
    )

    // Assert
    assert.notEqual(keyboardColumn, slotColumn)
    assert.equal(
      frontOfGroup(harness, slotColumn)?.includes('/node-history-slot/'),
      true,
    )
    assert.equal(
      harness.editor.window.tabGroups.activeTabGroup.viewColumn,
      keyboardColumn,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a test replay opened with a saved Living book preference reading its layout as confirmed: the summary composition gives it the Study workspace mode, as it gives a browser replay, and the slot stands at that mode's source column; fails_when=the retired mode's source column is looked for, so the layout never confirms; why_new=F424 (OCR L5), changed in Cycle 0051 (DS-A, moves with D8, F123): a test replay enters the summary composition, whose mode is the Study workspace; seam=the workspace harness with a saved Living book preference and a test replay opened through Open replay; no_claim=a native Living book arrangement, which is retired and selectable by no command
test('a test replay opened with a saved Living book preference stands in the Study workspace mode and reads its layout as confirmed', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  try {
    await harness.workspaceState.update('codebook.presentation.v1', {
      version: 1,
      mode: 'living-book',
    })
    harness.reader['readPresentationPreference']()
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )

    // Act
    await openReplayAt(harness, history.studyId, 2)

    // Assert
    assert.equal(harness.reader.presentationState().mode, 'study-workspace')
    assert.equal(harness.reader.presentationState().layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=a test replay's Restore that fails while it gives the grid its sizes back reading the layout as unconfirmed with the failure as the reason; fails_when=the failed Restore keeps the earlier confirmation and sets no reason, so the Study pane still reads a confirmed layout over a grid the Restore moved or failed to move; why_new=F433 (OCR L6: the Restore's failure path reset nothing), F444 (the first version named no expected error and accepted any string as the reason); seam=the workspace harness's resized native layout and its next refused setEditorLayout command; no_claim=the wording of the editor's own error
test('a test replay Restore whose layout command fails reads the layout as unconfirmed with the failure as its reason', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    // The learner resizes the summary composition's two groups, the Application above the recorded source (Cycle 0051, DS-A).
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 1,
      groups: [{ size: 0.8 }, { size: 0.2 }],
    })
    const confirmedBefore = harness.reader.presentationState().layoutConfirmed
    harness.failNextCommand('vscode.setEditorLayout')

    // Act
    const before = harness.reader.presentationState()
    await assert.rejects(
      harness.reader.changePresentation({
        presentationId: before.presentationId,
        expectedRevision: before.presentationControlRevision,
        mode: 'study-workspace',
        action: 'restore',
      }),
      /Native layout command failed/,
    )

    // Assert
    assert.equal(confirmedBefore, true)
    assert.equal(harness.reader.presentationState().layoutConfirmed, false)
    assert.equal(
      harness.reader.presentationState().reason,
      'Native layout command failed',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a test replay's Restore that ends with a pane outside its Study destination reading the layout as unconfirmed with that specific sentence as the reason; fails_when=the Restore's own refusal passes through its failure handler, which replaces the specific sentence with the thrown error's text ("Error: The application or source pane ..."), so the Study pane shows an error-class prefix before the instruction; why_new=F443 (OCR L: the catch ran for the Restore's own PRESENTATION_UNAVAILABLE throw); seam=the workspace harness's movePanel (the Application pane moved out of its destination) and the Study pane's Restore control; no_claim=where a real editor leaves a moved pane
test('a test replay Restore that finds a pane outside its Study destination keeps that sentence as the reason without an error prefix', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    harness.movePanel('codebook.scopedBrowser', 3)
    const before = harness.reader.presentationState()

    // Act
    await assert.rejects(
      harness.reader.changePresentation({
        presentationId: before.presentationId,
        expectedRevision: before.presentationControlRevision,
        mode: 'study-workspace',
        action: 'restore',
      }),
      /The application or source pane is no longer in its Study destination/,
    )

    // Assert
    assert.equal(harness.reader.presentationState().layoutConfirmed, false)
    assert.equal(
      harness.reader.presentationState().reason,
      'The application or source pane is no longer in its Study destination. Focus the existing Study or Application pane, then restore its layout. Opening Repository Wiki does not repair Study.',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a test replay's Restore whose grid step ends with the editor not keeping the Study layout telling that sentence as the reason, without the error class in front of it; fails_when=the failure text is String(error) ("Error: The editor did not keep ..."); why_new=F443 (the failure wording of the Restore's other steps, next to the Restore's own refusal); seam=the workspace harness's constrainStudyGrid(2) (the summary composition's two groups settle at the editor's own sizes) after the learner's resize; no_claim=the editor's own wording of a layout it does not keep
test('a test replay Restore whose layout the editor does not keep tells that failure as the reason without an error prefix', async () => {
  // Arrange
  const harness = await workspaceHarness()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    // The learner resizes the summary composition's two groups, the Application above the recorded source (Cycle 0051, DS-A).
    await harness.editor.commands.executeCommand('vscode.setEditorLayout', {
      orientation: 1,
      groups: [{ size: 0.8 }, { size: 0.2 }],
    })
    harness.constrainStudyGrid(2)
    const before = harness.reader.presentationState()

    // Act
    await assert.rejects(
      harness.reader.changePresentation({
        presentationId: before.presentationId,
        expectedRevision: before.presentationControlRevision,
        mode: 'study-workspace',
        action: 'restore',
      }),
      /The editor did not keep the Study layout Codebook applied/,
    )

    // Assert
    assert.equal(harness.reader.presentationState().layoutConfirmed, false)
    assert.equal(
      harness.reader.presentationState().reason,
      'The editor did not keep the Study layout Codebook applied. Run "Codebook: Arrange Study Workspace" to apply it again.',
    )
  } finally {
    await harness.close()
  }
})

/**
 * Reads the address of the tab in front of a group.
 * @param harness - The workspace harness.
 * @param column - The group's view column.
 * @returns The front tab's document address, `undefined` for a tab with no document.
 * @example frontOfGroup(harness, 2) // => 'codebook-source://…/node-history-slot/…/Captured-data.ts'
 */
function frontOfGroup(harness: Harness, column: number): string | undefined {
  const input = harness.groups.find((group) => group.viewColumn === column)
    ?.activeTab?.input as { uri?: { toString(): string } } | undefined
  return input?.uri?.toString()
}

// Value: protects=a selection of a stop whose source does not verify, overtaken while its placeholder slot opens, commits nothing: the slot, its label, the debugger and the Study position all show the newer verified stop alone (F539 cell unverified stop x overtaken by a newer selection); fails_when=the overtaken unverified stop's placeholder, its empty debugger or its Study position outlive the newer selection; why_new=F539 (overtaking was tested for a verified stop and an output only), F543 (the overtaken step's outcome asserted, not swallowed); seam=the store's read, whose second stop's captured text was edited, and the workspace harness's held document open of the placeholder slot; no_claim=Play's own pacing
test('an unverified stop selection overtaken by a newer stop selection leaves only the newer stop on every surface', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    unverifyStop(context, harness, 4)
    await openReplayAt(harness, history.studyId, 2)
    const held = harness.holdNextSource()
    const overtaken = harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      4,
    )
    await held.started

    // Act
    await selectMoment(harness, history.studyId, 2)
    held.release()
    const overtakenOutcome = await overtaken.then(
      () => 'resolved',
      (error: unknown) => error,
    )
    await waitUntil(
      () =>
        harness.historicalDebugPresentations.at(-1)?.label ===
        'Recorded test stop 1 · src/theme.ts:1',
      'the debugger shows the newer stop',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 2)
    assert.equal(harness.reader['selectedNodeHistorySequence'], 2)
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.match(tabs[0]!, /\/Captured-theme\.ts$/)
    assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
    assert.equal(overtakenOutcome, 'resolved')
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=a Play step to a stop whose source does not verify, withdrawn by its caller after its placeholder slot showed, with no newer selection, leaves no surface on that stop: the slot shows the committed stop's sealed source again with its stopped line and label, and the replay debugger shows the committed stop (F351 cell unverified stop x withdrawn by its caller); fails_when=the withdrawn selection returns nothing, so the slot keeps the placeholder and the debugger stays empty while the Study position names the committed stop; why_new=F540 (the withdrawn Play step tests used verified stops), F543 (no error row asserted); seam=the store's read, whose second stop's captured text was edited, and the workspace harness's held document open of the placeholder slot, with the caller's isCurrent turned false while the open is held; no_claim=the controller paths that withdraw a step
test('a Play step to a stop whose source does not verify, withdrawn after its slot showed, shows the committed stop again in the slot and the debugger', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    unverifyStop(context, harness, 4)
    await openReplayAt(harness, history.studyId, 2)
    const selected = harness.reader['selectedNodeHistory']!
    let wanted = true
    const held = harness.holdNextSource()
    const step = harness.reader['requestNodeHistoryEvent'](selected, 4, {
      publish: false,
      alignPlayback: false,
      isCurrent: () => wanted,
    })
    await held.started
    // The debugger already showed the committed stop at the open, so the return is told by a newer presentation.
    const presentationsBefore = harness.historicalDebugPresentations.length

    // Act: the caller withdraws the step while the placeholder slot opens; the open then completes.
    wanted = false
    held.release()
    await step
    await waitUntil(
      () =>
        harness.historicalDebugPresentations.length > presentationsBefore &&
        harness.historicalDebugPresentations.at(-1)?.label ===
          'Recorded test stop 1 · src/theme.ts:1',
      'the debugger shows the committed stop again',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(harness.reader['selectedNodeHistorySequence'], 2)
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.match(tabs[0]!, /\/Captured-theme\.ts$/)
    assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.sourceDocument?.uri,
      tabs[0],
    )
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    context.mock.restoreAll()
    await harness.close()
  }
})

// Value: protects=a Play step to an output, withdrawn by its caller after its placeholder slot showed, with no newer selection, leaves no surface on the output: the slot shows the committed stop's sealed source again with its stopped line and label, and the replay debugger shows the committed stop (F351 cell output x withdrawn by its caller); fails_when=the withdrawn selection returns nothing, so the slot keeps the output's placeholder and the debugger stays empty while the Study position names the committed stop; why_new=F541 (the withdrawn Play step tests used stops), F543 (no error row asserted); seam=the workspace harness's held document open of the output's slot, with the caller's isCurrent turned false while the open is held; no_claim=the controller paths that withdraw a step
test('a Play step to an output, withdrawn after its slot showed, shows the committed stop again in the slot and the debugger', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const selected = harness.reader['selectedNodeHistory']!
    let wanted = true
    const held = harness.holdNextSource()
    const step = harness.reader['requestNodeHistoryEvent'](selected, 3, {
      publish: false,
      alignPlayback: false,
      isCurrent: () => wanted,
    })
    await held.started
    // The debugger already showed the committed stop at the open, so the return is told by a newer presentation.
    const presentationsBefore = harness.historicalDebugPresentations.length

    // Act: the caller withdraws the step while the output's slot opens; the open then completes.
    wanted = false
    held.release()
    await step
    await waitUntil(
      () =>
        harness.historicalDebugPresentations.length > presentationsBefore &&
        harness.historicalDebugPresentations.at(-1)?.label ===
          'Recorded test stop 1 · src/theme.ts:1',
      'the debugger shows the committed stop again',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(harness.reader['selectedNodeHistorySequence'], 2)
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.match(tabs[0]!, /\/Captured-theme\.ts$/)
    assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.sourceDocument?.uri,
      tabs[0],
    )
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a Play step to a stop, withdrawn by its caller after its slot showed the stop's source, with no newer selection, while an output is the committed moment, leaves no surface on the stop: the slot shows the output's placeholder again, the replay debugger shows no stop, the Study position stays on the output, and no error row appears (F351 cell committed output x withdrawn by its caller); fails_when=the return keeps the withdrawn stop or the last stop for a committed output, so the slot holds a stop's sealed source with a stopped line and label and the debugger a stop's frames beside the Study position that names the output; why_new=F546 (pass-3 state-machines cell: every withdrawn-step restore test began from a committed stop, so the stop passed as undefined to the slot and the debugger had no test); seam=the workspace harness's held document open of the next stop's slot, with the caller's isCurrent turned false while the open is held; no_claim=the controller paths that withdraw a step
test('a Play step to a stop, withdrawn after its slot showed, shows the committed output’s placeholder in the slot and no stop in the debugger', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    await selectMoment(harness, history.studyId, 3)
    const selected = harness.reader['selectedNodeHistory']!
    const presentationsBefore = harness.historicalDebugPresentations.length
    const invalidationsBefore = harness.historicalDebugInvalidations()
    let wanted = true
    const held = harness.holdNextSource()
    const step = harness.reader['requestNodeHistoryEvent'](selected, 4, {
      publish: false,
      alignPlayback: false,
      isCurrent: () => wanted,
    })
    await held.started

    // Act: the caller withdraws the step while the next stop's slot opens; the open then completes.
    wanted = false
    held.release()
    await step
    await waitUntil(
      () => harness.reader['nodeSurfacesSequence'] === 3,
      'the surfaces are back on the output',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(harness.reader['selectedNodeHistorySequence'], 3)
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 3)
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.equal(await harness.readCapturedSource(tabs[0]!), PLACEHOLDER)
    assert.deepEqual(slotLabels(harness), [])
    assert.equal(
      harness.historicalDebugInvalidationLabels().at(-1),
      'Not recorded at this moment',
    )
    // The withdrawn stop was presented once before the withdrawal was seen; the return presents no stop, it empties the debugger again (the leave step's invalidation and the return's).
    assert.equal(
      harness.historicalDebugPresentations.length,
      presentationsBefore + 1,
    )
    assert.equal(
      harness.historicalDebugInvalidations(),
      invalidationsBefore + 2,
    )
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a Play step, withdrawn by its caller after its slot showed the next stop, while the learner stopped the replay debugger before the return, returns the slot to the committed stop's sealed source with its stopped line and label, and does not start the debugger again (a debugger the learner stopped is restarted only by the learner's own selection); fails_when=the return presents the committed stop in a stopped debugger, which replaces the owner and starts a new session the learner just ended; why_new=F547 (pass-3 state-machines cell: withdrawn step x learner-stopped debugger had no test); seam=the workspace harness's held document open of the next stop's slot, with the caller's isCurrent turned false while the open is held, and the ended historical debugger session, which the learner ends in the turn between the step's end and the return's timer; no_claim=the controller paths that withdraw a step
test('a Play step withdrawn after its slot showed shows the committed stop in the slot but does not restart a debugger the learner stopped', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const selected = harness.reader['selectedNodeHistory']!
    let wanted = true
    const held = harness.holdNextSource()
    const step = harness.reader['requestNodeHistoryEvent'](selected, 4, {
      publish: false,
      alignPlayback: false,
      isCurrent: () => wanted,
    })
    await held.started
    wanted = false
    held.release()
    await step

    // Act: the learner stops the replay debugger before the return runs (it waits one turn of the event loop).
    const presentationsBefore = harness.historicalDebugPresentations.length
    harness.endHistoricalDebugSession()
    await waitUntil(
      () => harness.reader['nodeSurfacesSequence'] === 2,
      'the surfaces are back on the committed stop',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(harness.reader['selectedNodeHistorySequence'], 2)
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 2)
    const tabs = slotTabs(harness)
    assert.equal(tabs.length, 1)
    assert.match(tabs[0]!, /\/Captured-theme\.ts$/)
    assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
    assert.equal(
      harness.historicalDebugPresentations.length,
      presentationsBefore,
    )
    assert.equal(
      harness.historicalDebuggers.every(
        (debuggerView) => !debuggerView.available,
      ),
      true,
    )
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a Retry of a failed recorded-source slot that a newer seek overtakes while Retry's tab is still being shown leaves the seek's moment alone on every surface: the seek owns the slot (its sealed source, line and label), the replay debugger and the Study position, and the tab Retry's late show opens is closed, so no second slot tab stays; fails_when=the overtaken Retry's late show is never cleaned up, so a slot tab of the file Retry was showing stays beside the seek's slot, or Retry's commit replaces the seek's moment; why_new=F549 (pass-3 state-machines cell: Retry of a failed slot was tested at its commit and at a failed presentation, not overtaken while its slot show is in flight); seam=the workspace harness's injected failure of a non-file document open, its held text document show of Retry's slot (the editor puts the tab in front only on release) and the playback controller's seek; no_claim=a Retry whose show is overtaken before the editor opens the document, which opens no tab to clean
test('a Retry of a failed slot that a newer seek overtakes while its tab is shown leaves the seek’s moment alone with one slot tab', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    harness.failCurrentSourceOpen()
    await selectMoment(harness, history.studyId, 4)
    harness.restoreCurrentSourceOpen()
    const retrySlot = slotTabs(harness)[0]!.replace(
      /Captured-theme\.ts$/,
      'Captured-theme-next.ts',
    )
    const held = harness.holdNextTextDocumentShow({ uri: retrySlot })
    const retry = harness.reader.action('retry')
    await held.started

    // Act: a seek onto the first stop arrives while Retry's slot is shown; Retry's show then ends.
    await harness.reader['nodeHistoryPlaybackController']!.seek(200)
    held.release()
    const retryOutcome = await retry.then(
      () => 'resolved',
      () => 'rejected',
    )
    await waitUntil(
      () => slotTabs(harness).length === 1,
      'the tab of the overtaken Retry is closed',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(retryOutcome, 'resolved')
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 2)
    assert.equal(harness.reader['selectedNodeHistorySequence'], 2)
    assert.equal(harness.reader['requestedNodeHistorySequence'], undefined)
    const tabs = slotTabs(harness)
    assert.match(tabs[0]!, /\/Captured-theme\.ts$/)
    assert.equal(await harness.readCapturedSource(tabs[0]!), THEME_TEXT)
    assert.deepEqual(slotLabels(harness), [
      '  Recorded: src/theme.ts:1 · 0.20 s',
    ])
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.label,
      'Recorded test stop 1 · src/theme.ts:1',
    )
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.sourceDocument?.uri,
      tabs[0],
    )
    assert.equal(lastView(harness)?.errors.length, 0)
  } finally {
    await harness.close()
  }
})

// Value: protects=a move from a stop to an output scrolls the slot to its first line before the placeholder's bytes reach the editor, so the editor never draws the stop's source's sticky-scroll header over the placeholder while it recomputes it; fails_when=the slot keeps the stop's scroll until the commit's reveal, which N52 saw in Cursor as 11 frames of `27 export async function authenticate(` over the placeholder (Cycle 0052 task 1); why_new=the commit's reveal was the only one; seam=the hand-driven slot clock and the harness's held delivery of the next provider result, with the slot's reveals; no_claim=how each host draws its sticky-scroll header (N52 (b))
test('a move from a stop to an output scrolls the slot to its first line before the placeholder’s bytes arrive', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let release = (): void => {}
  try {
    const history = await saveTwoFileNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    const slot = slotTabs(harness)[0]!
    const revealsAtStop = harness.slotReveals().length
    const invalidationsBefore =
      harness.historicalDebugInvalidationLabels().length
    harness.useManualSlotClock()
    const held = harness.holdNextSourceUpdate()
    release = held.release

    // Act: the move leaves the stop, and the settle ends; the placeholder's bytes are on their way.
    startMomentSelection(harness, history.studyId, 3)
    await waitUntil(
      () =>
        harness.historicalDebugInvalidationLabels().length >
        invalidationsBefore,
      'the debugger leaves the stop',
      READER_RESULT_BOUND_MS,
    )
    harness.elapseSlotClock(300)
    await held.started
    const whileBytesTravel = {
      text: harness.documentTextOf(slot),
      reveals: harness
        .slotReveals()
        .slice(revealsAtStop)
        .map((reveal) => reveal.line),
    }
    held.release()
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistoryPosition?.sequence === 3 &&
        !lastView(harness)?.nodeHistoryPosition?.pending,
      'the output commits',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.deepEqual(whileBytesTravel, { text: THEME_TEXT, reveals: [0] })
  } finally {
    release()
    await harness.close()
  }
})

// Value: protects=a move between two moments without a verified stop (an output, then the result) keeps the placeholder in the slot through the whole move: no stop label is drawn, the slot's bytes stay the placeholder, and no reveal scrolls it off its first line; fails_when=the leave step draws a label, puts other bytes in the slot, or reveals another line while the slot holds the placeholder; why_new=the state cell slot-placeholder × leave-to-other-moment was untested (Cycle 0052 pt2 /ship review, state-machines specialist); seam=the workspace harness's slot document text, its source identity decorations and its slot reveal log; no_claim=the native paint (N52 (b))
test('a move from an output to the result keeps the placeholder in the slot, with no stop label and no reveal off its first line', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const history = await saveOneStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await openReplayAt(harness, history.studyId, 2)
    await selectMoment(harness, history.studyId, 1)
    const slot = slotTabs(harness)[0]!
    const revealsBefore = harness.slotReveals().length
    const decorationsBefore = harness.sourceIdentityDecorations().length

    // Act
    await selectMoment(harness, history.studyId, 3)

    // Assert
    assert.deepEqual(
      {
        text: harness.documentTextOf(slot),
        labels: harness
          .sourceIdentityDecorations()
          .slice(decorationsBefore)
          .filter((call) => call.uri.includes('/node-history-slot/'))
          .flatMap((call) => call.ranges),
        offFirstLine: harness
          .slotReveals()
          .slice(revealsBefore)
          .filter((reveal) => reveal.line !== 0),
      },
      { text: PLACEHOLDER, labels: [], offFirstLine: [] },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=after the slot failed to show its stop and reads its loading text, a move to another moment (an output) replaces the loading text with the placeholder, shown from its first line, and draws no stop label on the way; fails_when=the loading text stays after the move, a stop label is drawn, or a reveal scrolls the placeholder off its first line; why_new=the state cells slot-loading × leave-to-other-moment and slot-loading × commit-output were untested (Cycle 0052 pt2 /ship review, state-machines specialist); seam=the harness's injected failure of a non-file document open (F170's route to the loading text), its slot document text, source identity decorations and slot reveal log; no_claim=the native paint
test('a move to an output after the slot failed to show its stop replaces the loading text with the placeholder from its first line, with no stop label', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveOneStopNodeHistory(store)
    await store.saveReaderPosition(history.studyId, 2)
    await openReplayAt(harness, history.studyId, 2)
    // The learner closes the slot's tab by hand and the reselect's open fails, so the slot reads its loading text (F170).
    const slotAddress = slotTabs(harness)[0]!
    const slotTab = harness.groups
      .flatMap((group) => group.tabs)
      .find((tab) =>
        (
          tab.input as { uri?: { path?: string } } | undefined
        )?.uri?.path?.includes('/node-history-slot/'),
      )!
    harness.closeTabByHand(slotTab)
    harness.failCurrentSourceOpen()
    await harness.reader['requestNodeHistoryEvent'](
      harness.reader['selectedNodeHistory']!,
      2,
    )
    harness.restoreCurrentSourceOpen()
    const loadingText = await harness.readCapturedSource(slotAddress)
    const revealsBefore = harness.slotReveals().length
    const decorationsBefore = harness.sourceIdentityDecorations().length

    // Act
    await selectMoment(harness, history.studyId, 1)

    // Assert
    const revealed = harness
      .slotReveals()
      .slice(revealsBefore)
      .map((reveal) => reveal.line)
    assert.deepEqual(
      {
        before: loadingText,
        after: harness.documentTextOf(slotTabs(harness)[0]!),
        labels: harness
          .sourceIdentityDecorations()
          .slice(decorationsBefore)
          .filter((call) => call.uri.includes('/node-history-slot/'))
          .flatMap((call) => call.ranges),
        lastReveal: revealed.at(-1),
        offFirstLine: revealed.filter((line) => line !== 0),
      },
      {
        before: '// Loading recorded source…\n',
        after: PLACEHOLDER,
        labels: [],
        lastReveal: 0,
        offFirstLine: [],
      },
    )
  } finally {
    harness.restoreCurrentSourceOpen()
    await harness.close()
  }
})
