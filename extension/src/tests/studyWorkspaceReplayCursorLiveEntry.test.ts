import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { readerSeams, recordedReaderHarness } from './studyWorkspaceHarness'
import {
  advanceClock,
  advanceClockUntilSettled,
  enableFakeClock,
  resetFakeClock,
} from './utils/fakeClock'
import { reachHeldPoint } from './utils/reachHeldPoint'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

type Harness = Awaited<ReturnType<typeof recordedReaderHarness>>

/**
 * Keeps, for a test's `finally`, each step the test holds together with the operation it holds it in: a step that failed between a hold and its release would otherwise leave the held read, refresh or admission answer waiting for ever while the harness closes.
 * @returns `keep`, called once the held operation started, with the hold's release callback and the operation; `settle`, called in `finally` before the harness closes, which lets every held step answer and waits for each operation's end.
 * @example
 * const held = heldSteps()
 * try { …; held.keep(read.release, opening); … } finally { await held.settle(); await harness.close() }
 */
function heldSteps() {
  const kept: { release: () => void; operation: Promise<unknown> }[] = []
  return {
    keep(release: () => void, operation: Promise<unknown>): void {
      kept.push({ release, operation })
    },
    async settle(): Promise<void> {
      for (const { release, operation } of kept) {
        release()
        let hasEnded = false
        const markEnded = (): void => {
          hasEnded = true
        }
        void operation.then(markEnded, markEnded)
        // The operation's outcome is the test's own to read; here only its end counts. An operation that never ends is not reported from a `finally`: it would replace the failure that brought the test here.
        await waitUntil(
          () => hasEnded,
          'the held operation to end',
          READER_RESULT_BOUND_MS,
        ).catch(() => undefined)
      }
    },
  }
}

/**
 * Turns the promise of the reader's Open replay (`openRecording`) into the operation a held step of its load is waited against ({@link reachHeldPoint}).
 * Why: that promise resolves once the playback controller accepted the open, while the load goes on in the controller, so its resolution says nothing about the held step; only a refusal means the load never reaches it.
 * @param open - The Open replay's own promise.
 * @returns A promise that rejects with the open's refusal and never settles for an accepted open, so the wait for the held step ends by the step, the refusal or its budget.
 * @example await reachHeldPoint(read.entered, 'the held index read', refusalOf(open))
 */
function refusalOf(open: Promise<void>): Promise<never> {
  return open.then(() => new Promise<never>(() => undefined))
}

/**
 * Starts a saved replay's window beside Cursor's Agent chat part, as the native takes of Cursor 3.33.23 had it (Cycle 0162, N6): Cursor 3.30.14's model of the editor (an emptied first group closes when a group is added above it; a show goes into the main editor's last active group while the chat has the keyboard), the reader closed, its timer stopped (each refresh is the test's own step), and the chat part standing with its tab.
 * @returns The harness and the chat part's handle; nothing is opened yet.
 * @example const { harness, chat } = await cursorBesideAgentChat()
 */
async function cursorBesideAgentChat() {
  const harness = await recordedReaderHarness(true, true)
  // Each refresh is the test's own step: the reader's timer would refresh in the middle of an entry's layout measurement.
  readerSeams(harness).stopOwnTimer()
  harness.useHostAppName('Cursor')
  harness.closeEmptiedGroupAtInsertion()
  harness.redirectShowsBesideChatToLastActiveGroup()
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  const chat = harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  return { harness, chat }
}

/**
 * Lists what each editor group holds, in column order, so a test compares the whole layout.
 * @param harness - The harness whose groups are listed.
 * @returns One entry per group: its column and its tab labels.
 * @example editorGroupTabs(harness) // => [{ column: 1, tabs: ['codebook · Application 1f2e3d4c'] }, …]
 */
function editorGroupTabs(harness: Harness) {
  return harness.groups.map((group) => ({
    column: group.viewColumn,
    tabs: group.tabs.map((tab) => tab.label),
  }))
}

/**
 * Says whether a tab label is the Application pane's, live or recorded.
 * @param label - A tab's label.
 * @returns `true` for `codebook · Application …` and `codebook · Recorded application`.
 * @example isApplicationTab('codebook · Recorded application') // => true
 */
function isApplicationTab(label: string): boolean {
  return (
    label.startsWith('codebook · Application') ||
    label === 'codebook · Recorded application'
  )
}

/**
 * Notes, at every tab, group and visible-editors event from now on, each state in which the Application pane's group holds another tab, and each state that shows the recorded Application, so a test asserts over the whole entry and not only its end.
 * @param harness - The harness whose editor is watched.
 * @returns The noted states, as `column: tab | tab` lines; the lists grow while the test runs.
 * @example const seen = watchApplicationGroup(harness); … assert.deepEqual(seen.covered, [])
 */
function watchApplicationGroup(harness: Harness) {
  const covered: string[] = []
  const recordedShown: string[] = []
  const note = (): void => {
    for (const group of harness.groups) {
      const labels = group.tabs.map((tab) => tab.label)
      const text = `${group.viewColumn}: ${labels.join(' | ')}`
      // The Application pane's group holding anything else is the cover the learner sees.
      if (labels.some(isApplicationTab) && labels.length > 1)
        if (covered.at(-1) !== text) covered.push(text)
      if (labels.includes('codebook · Recorded application'))
        if (recordedShown.at(-1) !== text) recordedShown.push(text)
    }
  }
  harness.editor.window.tabGroups.onDidChangeTabs(note)
  harness.editor.window.tabGroups.onDidChangeTabGroups(note)
  // Under the fake's default settings a show that opens a tab in a group or brings one to its front tells the visible text editors only, no tab or group listener: a cover that comes and goes between two tab events is seen here alone.
  harness.editor.window.onDidChangeVisibleTextEditors(note)
  return { covered, recordedShown }
}

/**
 * Runs an agent's live run the way the native takes had it: the run starts while the reader is closed (the service admits it then), an agent's entry opens the closed reader while the run prepares, the run's lease takes the Application pane, and the reader's refresh enters Live.
 * @param harness - The harness, with the reader closed.
 * @returns The run's Application tab label (`codebook · Application` and the run's first eight characters) and the message the agent's entry was refused with, `undefined` when it was not.
 * @example const { applicationTab, entryRefusal } = await runAgentsLiveRunWhileReaderClosed(harness)
 */
async function runAgentsLiveRunWhileReaderClosed(harness: Harness) {
  const receipt = harness.service.start({
    instanceId: harness.service.instanceId,
    profile: 'repository-browser',
    configuration: harness.configuration,
    key: 'live',
  })
  const record = harness.service.record(receipt)
  await record.preparation
  const runtimeId = record.runtime?.id
  assert.ok(runtimeId, 'The service refused the run.')
  // An agent's entry into the closed reader while the run still prepares (codebook_presentation's select of the closed Study); its refusal is part of what the test compares.
  const entryRefusal = await harness.reader
    .open(undefined, 'study', false, true)
    .then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : 'refused'),
    )
  await harness.controller.settle()
  await harness.reader.presentation.createViewport(
    runtimeId,
    () => {},
    () => {},
    'normal',
  )
  await readerSeams(harness).refresh()
  await harness.controller.settle()
  return {
    applicationTab: `codebook · Application ${runtimeId.slice(0, 8)}`,
    entryRefusal,
  }
}

for (const chat of [
  { state: 'open', name: 'the Agent chat open' },
  // The native take closed the chat only at the stop; here it is closed before the run starts.
  { state: 'closed', name: 'the Agent chat closed before the run starts' },
] as const) {
  const chatState = chat.state
  // Value: protects=Cycle 0162 N6 (native takes of Cursor 3.33.23): a live run an agent starts beside Cursor's Agent chat part while the closed reader still holds the replay it showed last never shows that replay over the run's Application: the reader opens on the run, the Application stands alone in its group and the source beside it; fails_when=the entry into the closed reader presents the remembered replay again, so its recorded source opens in the Application's group (Cursor's redirect beside the Agent part) and the pane turns into the Recorded application while the run prepares; no_claim=Cursor's own redirect rule for every column (redirectShowsBesideChatToLastActiveGroup models the observed cases); the agent's MCP calls (the reader's open stands for codebook_presentation's select); the run's own stop files and debugger reveals (the fake run reveals none); the closed-chat variant closes the chat before the run, while the committed chat-closed take closed it at the stop
  test(`in Cursor, a live run an agent starts while the closed reader still holds a replay never shows that replay over the run’s Application, ${chat.name}`, async () => {
    // Arrange: the learner watched a saved replay beside the Agent chat part, then closed the Study; the replay stays the closed reader's.
    const { harness, chat: chatPart } = await cursorBesideAgentChat()
    try {
      chatPart.focusTab()
      await harness.reader.openRecording(harness.studyId)
      await harness.controller.settle()
      await harness.reader.close()
      await harness.controller.settle()
      if (chatState === 'closed') chatPart.closeChatTab()
      else chatPart.focusTab()
      const seen = watchApplicationGroup(harness)

      // Act
      const { applicationTab, entryRefusal } =
        await runAgentsLiveRunWhileReaderClosed(harness)

      // Assert
      assert.deepEqual(
        {
          entryRefusal,
          covered: seen.covered,
          recordedShown: seen.recordedShown,
          applicationGroup: editorGroupTabs(harness).find((group) =>
            group.tabs.some(isApplicationTab),
          ),
          sourceBeside: editorGroupTabs(harness).find((group) =>
            group.tabs.includes('Captured-theme.ts'),
          )?.column,
        },
        {
          entryRefusal: undefined,
          covered: [],
          recordedShown: [],
          applicationGroup: { column: 1, tabs: [applicationTab] },
          sourceBeside: 2,
        },
      )
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=the learner's own replay beside a live run (the native click route of Cycle 0162's take: Saved studies choice, then Recording, while the run is paused): a replay the learner opened after the run started is still the reader's when the closed Study opens again; fails_when=the N6 fix lets every entry into a closed reader drop the replay while a run is current, also one the learner chose beside that run; no_claim=Cursor's redirect beside the Agent part (no run Application is leased here); the playback position
test('in Cursor, a replay the learner opened beside the current run is shown again when the closed Study opens again', async () => {
  // Arrange: a live run is current (not stopped), the learner opens a saved replay beside it, then closes the Study.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    chat.focusTab()
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    await harness.service.record(receipt).preparation
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    await harness.controller.settle()

    // Act: the learner opens the Study again.
    await harness.reader.open()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        recordingStudy: harness.controller.state().studyId,
        applicationGroup: editorGroupTabs(harness).find((group) =>
          group.tabs.some(isApplicationTab),
        ),
      },
      {
        recordingStudy: harness.studyId,
        applicationGroup: {
          column: 1,
          tabs: ['codebook · Recorded application'],
        },
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's Open replay while the Study is closed, when an agent's run is admitted during the replay's loading (the window between the load's start and its open of the reader, Cycle 0162 review round): the replay the learner asked for is the reader's when its load ends; fails_when=the closed reader's open, made by the load itself, finds a run newer than the one noted at the load's start and leaves the recording it is loading, so the load is cancelled and the reader opens without the replay; no_claim=the real recording store's timing (a held index read stands in for a slow disk); the agent's MCP start (the service's start is called directly); the run's Application viewport lease, which is not acquired in this test: a lease that comes while the replay still loads in the closed Study is the next test's, where the live run wins (Cycle 0162 ship review pass 3, decision D5)
test('in Cursor, a replay the learner opens while the Study is closed stays the reader’s when an agent’s run is admitted while it loads', async () => {
  // Arrange: the Study is closed; the recording's index read of the learner's Open replay waits until the test lets it answer.
  const { harness, chat } = await cursorBesideAgentChat()
  const held = heldSteps()
  try {
    chat.focusTab()
    const recordings = harness.reader['recordings']!
    const read = recordings.read.bind(recordings)
    let readEntered = (): void => {}
    let releaseRead = (): void => {}
    const entered = new Promise<void>((resolve) => {
      readEntered = resolve
    })
    const released = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    recordings.read = async (studyId) => {
      // Only the read made once the load made the recording the reader's waits.
      if (harness.reader['recordingActive']) {
        readEntered()
        await released
      }
      return read(studyId)
    }
    const open = harness.reader.openRecording(harness.studyId)
    const opening = open.then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : 'refused'),
    )
    held.keep(() => releaseRead(), opening)
    await reachHeldPoint(
      entered,
      'the held index read of the learner’s Open replay',
      refusalOf(open),
    )
    // An agent's run is admitted while the replay still loads.
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    await harness.service.record(receipt).preparation

    // Act: the index read answers and the load goes on.
    releaseRead()
    const openRefusal = await opening
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        openRefusal,
        recordingStudy: harness.controller.state().studyId,
        applicationGroup: editorGroupTabs(harness).find((group) =>
          group.tabs.some(isApplicationTab),
        ),
      },
      {
        openRefusal: undefined,
        recordingStudy: harness.studyId,
        applicationGroup: {
          column: 1,
          tabs: ['codebook · Recorded application'],
        },
      },
    )
  } finally {
    await held.settle()
    await harness.close()
  }
})

// Value: protects=the learner's Open replay while the Study is closed, when an agent's run takes its Application pane while the replay still loads (Cycle 0162 ship review pass 3, decision D5): the live run keeps the pane alone and the Study tells the learner the replay gave way and can be opened again; fails_when=the lease leaves the loading replay its playback, so a recorded document and the live run share one pane, or the load ends without a word; no_claim=the real recording store's timing (a held index read stands in for a slow disk); the agent's MCP start (the service's start and the presentation's viewport factory are called directly)
test('in Cursor, a replay the learner opens while the Study is closed gives way to an agent’s run that takes its Application pane while the replay loads, and the Study says so', async () => {
  // Arrange: the Study is closed; the recording's index read of the learner's Open replay waits until the test lets it answer.
  const { harness, chat } = await cursorBesideAgentChat()
  const held = heldSteps()
  try {
    chat.focusTab()
    const read = holdRecordingRead(harness)
    const open = harness.reader.openRecording(harness.studyId)
    const opening = open.then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : 'refused'),
    )
    held.keep(read.release, opening)
    await reachHeldPoint(
      read.entered,
      'the held index read of the learner’s Open replay',
      refusalOf(open),
    )
    const seen = watchApplicationGroup(harness)

    // Act: an agent's run takes its Application pane while the replay still loads; then the read answers.
    const applicationTab = await leaseAgentsRun(harness)
    read.release()
    const openRefusal = await opening
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        openRefusal,
        recordingActive: harness.reader['recordingActive'],
        recordedShown: seen.recordedShown,
        covered: seen.covered,
        applicationGroup: editorGroupTabs(harness).find((group) =>
          group.tabs.some(isApplicationTab),
        ),
        noticeShown: harness.reader
          .inspect()
          .view!.errors.includes(
            'A live run took the Application pane while this replay was loading, so the pane shows the run. Open the replay again to watch it beside the run.',
          ),
      },
      {
        openRefusal: undefined,
        recordingActive: false,
        recordedShown: [],
        covered: [],
        applicationGroup: { column: 1, tabs: [applicationTab] },
        noticeShown: true,
      },
    )
  } finally {
    await held.settle()
    await harness.close()
  }
})

// Value: protects=the live run's Application pane when the learner's Open replay, which an agent's run lease displaced while the Study was closed, then fails to read its recording (Cycle 0162 ship review pass 3, Codex: a failed recording read takes down the live pane): the run's document stays in its pane; fails_when=the displaced load goes on, fails, and the failure writes the replay's reason page over the live run's document; no_claim=the real store failure (a rejected held read stands in); what the run's renderer then paints (the document is compared, not its paint)
test('in Cursor, a replay open that an agent’s run displaced while the Study was closed never writes its failure over the run’s Application', async () => {
  // Arrange: the learner's Open replay waits in its index read, which fails once the test lets it answer; an agent's run takes the Application pane meanwhile.
  const { harness, chat } = await cursorBesideAgentChat()
  const held = heldSteps()
  try {
    chat.focusTab()
    const recordings = harness.reader['recordings']!
    const read = recordings.read.bind(recordings)
    let readEntered = (): void => {}
    let releaseRead = (): void => {}
    const entered = new Promise<void>((resolve) => {
      readEntered = resolve
    })
    const released = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    recordings.read = async (studyId) => {
      // Only the read made once the load made the recording the reader's waits, then fails.
      if (harness.reader['recordingActive']) {
        readEntered()
        await released
        throw new Error('The recording store could not be read.')
      }
      return read(studyId)
    }
    const open = harness.reader.openRecording(harness.studyId)
    const opening = open.then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : 'refused'),
    )
    held.keep(() => releaseRead(), opening)
    await reachHeldPoint(
      entered,
      'the held index read of the learner’s Open replay',
      refusalOf(open),
    )
    const applicationTab = await leaseAgentsRun(harness)
    const liveDocument = harness.reader['app']!.webview.html

    // Act: the held read fails.
    releaseRead()
    await opening
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        applicationGroup: editorGroupTabs(harness).find((group) =>
          group.tabs.some(isApplicationTab),
        ),
        liveDocumentKept: harness.reader['app']!.webview.html === liveDocument,
      },
      {
        applicationGroup: { column: 1, tabs: [applicationTab] },
        liveDocumentKept: true,
      },
    )
  } finally {
    await held.settle()
    await harness.close()
  }
})

// Value: protects=the learning library's Open replay (codebook.openLearningReplay) while the Study is closed, when an agent's run takes its Application pane while the replay loads (Cycle 0162 ship review pass 3, decision D5): the command tells the learner the replay gave way to the run instead of returning without a word; fails_when=the command finds another study, or none, in the playback and returns silently; no_claim=the real notification (the harness's error notification list stands in); the agent's MCP start (called directly)
test('in Cursor, the learning library’s Open replay tells the learner when an agent’s run took the Application pane while the replay loaded', async () => {
  // Arrange: the Study is closed; the command's index read waits until the test lets it answer.
  const { harness, chat } = await cursorBesideAgentChat()
  const held = heldSteps()
  try {
    chat.focusTab()
    const read = holdRecordingRead(harness)
    const opening = harness.reader.openLearningReplay(harness.studyId)
    held.keep(read.release, opening)
    await reachHeldPoint(
      read.entered,
      'the held index read of the learning library’s Open replay',
      opening,
    )

    // Act: an agent's run takes its Application pane while the replay still loads; then the read answers.
    await leaseAgentsRun(harness)
    read.release()
    await opening
    await harness.controller.settle()

    // Assert
    assert.deepEqual(harness.errorMessages, [
      'Codebook could not open the learning replay: A live run took the Application pane while this replay was loading, so the pane shows the run. Open the replay again to watch it beside the run.',
    ])
  } finally {
    await held.settle()
    await harness.close()
  }
})

// Value: protects=the learner's Open replay while the Study is closed, when an agent's run is admitted after the load noted the current run, while the load's own entry into the closed Study still waits (Cycle 0162 ship review, Codex P1-2, decision D3): the explicit open wins and the Study opens on the replay; fails_when=the entry's second yield, right before its composition, finds a run newer than the one the load noted and leaves the recording the load is opening, so the load ends without the replay; no_claim=the real length of the entry's waits (a held progress refresh stands in); the agent's MCP start (the service's start is called directly); the run's Application lease (not acquired here)
test('in Cursor, a replay the learner opens while the Study is closed is still opened when an agent’s run is admitted while the load opens the Study', async () => {
  // Arrange: the Study is closed; the progress refresh of the entry that the learner's Open replay makes into the closed Study waits until the test lets it answer.
  const { harness, chat } = await cursorBesideAgentChat()
  const held = heldSteps()
  try {
    chat.focusTab()
    const refreshProgress = harness.reader['refreshProgress'].bind(
      harness.reader,
    )
    let refreshEntered = (): void => {}
    let releaseRefresh = (): void => {}
    const entered = new Promise<void>((resolve) => {
      refreshEntered = resolve
    })
    const released = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    let holdsNextRefresh = true
    harness.reader['refreshProgress'] = async (): Promise<void> => {
      // Only the refresh of the load's own entry waits, once: the recording is the reader's by then and the explicit load is still running.
      if (
        holdsNextRefresh &&
        harness.reader['recordingActive'] &&
        harness.reader['explicitRecordingLoads'] > 0
      ) {
        holdsNextRefresh = false
        refreshEntered()
        await released
      }
      return refreshProgress()
    }
    const open = harness.reader.openRecording(harness.studyId)
    const opening = open.then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : 'refused'),
    )
    held.keep(() => releaseRefresh(), opening)
    await reachHeldPoint(
      entered,
      'the held progress refresh of the entry the Open replay makes',
      refusalOf(open),
    )
    // An agent's run is admitted while the load's entry waits.
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    await harness.service.record(receipt).preparation

    // Act: the entry goes on.
    releaseRefresh()
    const openRefusal = await opening
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        openRefusal,
        recordingStudy: harness.controller.state().studyId,
        readiness: harness.controller.state().readiness,
      },
      {
        openRefusal: undefined,
        recordingStudy: harness.studyId,
        readiness: 'ready',
      },
    )
  } finally {
    await held.settle()
    await harness.close()
  }
})

// Value: protects=a held replay beside a run that leases no Application pane (a Node script run an agent starts while the Study is closed): the replay stays the reader's when the closed Study opens again, as before Cycle 0162 (only a run whose lease leaves the recording yields it); fails_when=every newer unstopped run, whatever its profile, makes the entry into the closed reader leave the replay; no_claim=the service's own Node script start (a copy of a started repository-browser record with the node-script profile and no runtime stands for it); the script run's own panes; an agent's entry while the chat keeps the keyboard (the todo order of studyWorkspaceReplayCursorPlacement.test.ts, which this fix does not change)
test('in Cursor, a Node script run an agent starts while the closed Study holds a replay leaves that replay the Study’s', async () => {
  // Arrange: the learner watched a saved replay and closed the Study; then a Node script run is the window's current run.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    chat.focusTab()
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    await harness.controller.settle()
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    const started = harness.service.record(receipt)
    await started.preparation
    const scriptRunId = randomUUID()
    // A stand-in, as nodeStopResourceMasks.test.ts builds one: only the profile, the identity and the absent runtime are read by the entry; the cast drops the repository-browser configuration's type, which the node-script profile does not share.
    const scriptRun = {
      ...started,
      id: `${harness.service.instanceId}_${scriptRunId}`,
      profile: 'node-script',
      // No runtime of its own: a run of the window that leases no Application pane.
      runtime: undefined,
    } as unknown as typeof started
    harness.service.records.set(scriptRunId, scriptRun)

    // Act: the learner opens the Study again.
    await harness.reader.open()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        recordingStudy: harness.controller.state().studyId,
        applicationGroup: editorGroupTabs(harness).find((group) =>
          group.tabs.some(isApplicationTab),
        ),
      },
      {
        recordingStudy: harness.studyId,
        applicationGroup: {
          column: 1,
          tabs: ['codebook · Recorded application'],
        },
      },
    )
  } finally {
    await harness.close()
  }
})

// Generated by the /gstack-ship coverage audit (Cycle 0162, pass 1).
// Value: protects=a replay the closed Study holds, kept when an agent's live run started and stopped meanwhile;
// fails_when=the entry into the closed reader leaves the replay for a run that already stopped;
// why_new=only unstopped runs were exercised, so the stopped-run condition went unchecked; seam=none;
// no_claim=the run's own stop files and Application pane (the service's stop stands in); Cursor's redirect rule
test('in Cursor, a live run an agent started and stopped while the closed Study holds a replay leaves that replay the Study’s', async () => {
  // Arrange: the learner watched a saved replay and closed the Study; then an agent's live run starts and stops.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    chat.focusTab()
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    await harness.controller.settle()
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    await harness.service.record(receipt).preparation
    await harness.service.stop(receipt)

    // Act: the learner opens the Study again.
    await harness.reader.open()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        recordingStudy: harness.controller.state().studyId,
        applicationGroup: editorGroupTabs(harness).find((group) =>
          group.tabs.some(isApplicationTab),
        ),
      },
      {
        recordingStudy: harness.studyId,
        applicationGroup: {
          column: 1,
          tabs: ['codebook · Recorded application'],
        },
      },
    )
  } finally {
    await harness.close()
  }
})

// Generated by the /gstack-ship coverage audit (Cycle 0162, pass 1).
// Value: protects=a Chrome extension run, which leases an Application pane, leaving the replay the closed Study held;
// fails_when=only the repository browser profile yields the replay, so the replay opens over the extension run's pane;
// why_new=only repository-browser (yields) and node-script (stays) were exercised; seam=none;
// no_claim=the extension run's lease and Application pane (a stand-in record with no runtime stands for it)
test('in Cursor, a Chrome extension run an agent starts while the closed Study holds a replay opens the Study on the run, not on the replay', async () => {
  // Arrange: the learner watched a saved replay and closed the Study; then a Chrome extension run is the window's current run.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    chat.focusTab()
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    await harness.controller.settle()
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    const started = harness.service.record(receipt)
    await started.preparation
    const extensionRunId = randomUUID()
    // A stand-in, as the Node script test above builds one: only the profile and the identity are read by the entry; the cast drops the repository-browser configuration's type, which the chrome-extension profile does not share.
    const extensionRun = {
      ...started,
      id: `${harness.service.instanceId}_${extensionRunId}`,
      profile: 'chrome-extension',
      runtime: undefined,
    } as unknown as typeof started
    harness.service.records.set(extensionRunId, extensionRun)

    // Act: the learner opens the Study again.
    await harness.reader.open()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        recordingStudy: harness.controller.state().studyId,
        recordedApplicationTabs: editorGroupTabs(harness).filter((group) =>
          group.tabs.includes('codebook · Recorded application'),
        ).length,
      },
      { recordingStudy: undefined, recordedApplicationTabs: 0 },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=Cycle 0162 ship review (Codex P1-1): a live run admitted while an agent's entry into the closed Study is still on its way (after the entry's start, before its composition) never shows the replay the closed Study held over the run's Application; fails_when=only the entry's start asks whether a newer run is current, so the run admitted during the entry's waits finds the reader opened when its lease comes and the remembered replay is presented; no_claim=the agent's MCP calls (the reader's open stands for codebook_presentation's select); the real length of the entry's waits (a held progress refresh stands in); the run's stop files (the fake run reveals none)
test('in Cursor, a live run admitted while an agent’s entry into the closed Study is still on its way never shows the Study’s replay over the run’s Application', async () => {
  // Arrange: the learner watched a saved replay beside the Agent chat part, then closed the Study; the entry's progress refresh waits until the test lets it answer.
  const { harness, chat } = await cursorBesideAgentChat()
  const held = heldSteps()
  try {
    chat.focusTab()
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    await harness.controller.settle()
    chat.focusTab()
    const seen = watchApplicationGroup(harness)
    const refreshProgress = harness.reader['refreshProgress'].bind(
      harness.reader,
    )
    let refreshEntered = (): void => {}
    let releaseRefresh = (): void => {}
    const entered = new Promise<void>((resolve) => {
      refreshEntered = resolve
    })
    const released = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    let holdsNextRefresh = true
    harness.reader['refreshProgress'] = async (): Promise<void> => {
      // Only the entry's own refresh waits, once.
      if (holdsNextRefresh) {
        holdsNextRefresh = false
        refreshEntered()
        await released
      }
      return refreshProgress()
    }
    // An agent's entry into the closed reader starts while no run is current yet.
    const entering = harness.reader.open(undefined, 'study', false, true)
    const entry = entering.then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : 'refused'),
    )
    held.keep(() => releaseRefresh(), entry)
    await reachHeldPoint(
      entered,
      'the held progress refresh of the agent’s entry',
      entering,
    )
    // An agent's run is admitted while the entry waits.
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    const record = harness.service.record(receipt)
    await record.preparation
    const runtimeId = record.runtime?.id
    assert.ok(runtimeId, 'The service refused the run.')

    // Act: the entry goes on; then the run's lease takes the Application pane and the reader's refresh follows the run.
    releaseRefresh()
    const entryRefusal = await entry
    await harness.controller.settle()
    await harness.reader.presentation.createViewport(
      runtimeId,
      () => {},
      () => {},
      'normal',
    )
    await readerSeams(harness).refresh()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        entryRefusal,
        covered: seen.covered,
        recordedShown: seen.recordedShown,
        recordingStudy: harness.controller.state().studyId,
      },
      {
        entryRefusal: undefined,
        covered: [],
        recordedShown: [],
        recordingStudy: undefined,
      },
    )
  } finally {
    await held.settle()
    await harness.close()
  }
})

// Value: protects=Cycle 0162 ship review (Codex P2-4): a held replay when the learner opens the closed Study again while the newer live run is being stopped (its stop began, its release has not ended): the replay stays the reader's; fails_when=the yield reads only the stopped flag, so a run that can no longer acquire the Application pane still makes the closed Study drop the replay; no_claim=the service's own stop (a copy of a started record marked as stopping stands for the interval between the stop's start and its end); the run's panes
test('in Cursor, a live run that is being stopped while the closed Study holds a replay leaves that replay the Study’s', async () => {
  // Arrange: the learner watched a saved replay and closed the Study; then the window's current run is one whose stop has begun.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    chat.focusTab()
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    await harness.controller.settle()
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    const started = harness.service.record(receipt)
    await started.preparation
    const stoppingRunId = randomUUID()
    // A stand-in, as the Node script test above builds one: the entry reads only the identity, the profile and the two stop flags.
    const stoppingRun = {
      ...started,
      id: `${harness.service.instanceId}_${stoppingRunId}`,
      stopping: true,
      stopped: false,
    }
    harness.service.records.set(stoppingRunId, stoppingRun)

    // Act: the learner opens the Study again.
    await harness.reader.open()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        recordingStudy: harness.controller.state().studyId,
        applicationGroup: editorGroupTabs(harness).find((group) =>
          group.tabs.some(isApplicationTab),
        ),
      },
      {
        recordingStudy: harness.studyId,
        applicationGroup: {
          column: 1,
          tabs: ['codebook · Recorded application'],
        },
      },
    )
  } finally {
    await harness.close()
  }
})

/**
 * Holds the recording-store read that a learner's Open replay makes once the load made the recording the reader's, until the test lets it answer.
 * @param harness - The harness whose recording store is held.
 * @returns `entered`, which settles when the held read began, and `release`, which lets it answer.
 * @example const read = holdRecordingRead(harness); … await reachHeldPoint(read.entered, 'the held index read', refusalOf(open)); … read.release()
 */
function holdRecordingRead(harness: Harness) {
  const recordings = harness.reader['recordings']!
  const read = recordings.read.bind(recordings)
  let readEntered = (): void => {}
  let releaseRead = (): void => {}
  const entered = new Promise<void>((resolve) => {
    readEntered = resolve
  })
  const released = new Promise<void>((resolve) => {
    releaseRead = resolve
  })
  recordings.read = async (studyId) => {
    // Only the read made once the load made the recording the reader's waits.
    if (harness.reader['recordingActive']) {
      readEntered()
      await released
    }
    return read(studyId)
  }
  return { entered, release: (): void => releaseRead() }
}

/**
 * Starts an agent's repository-browser run and has its viewport lease take the Application pane, as {@link runAgentsLiveRunWhileReaderClosed} does without an entry of its own.
 * @param harness - The harness whose service starts the run.
 * @returns The run's Application tab label.
 * @example const applicationTab = await leaseAgentsRun(harness)
 */
async function leaseAgentsRun(harness: Harness): Promise<string> {
  const receipt = harness.service.start({
    instanceId: harness.service.instanceId,
    profile: 'repository-browser',
    configuration: harness.configuration,
    key: 'live',
  })
  const record = harness.service.record(receipt)
  await record.preparation
  const runtimeId = record.runtime?.id
  assert.ok(runtimeId, 'The service refused the run.')
  await harness.reader.presentation.createViewport(
    runtimeId,
    () => {},
    () => {},
    'normal',
  )
  return `codebook · Application ${runtimeId.slice(0, 8)}`
}

// Value: protects=an agent's run that takes its Application pane after the learner cancelled an Open replay by closing the Study while the replay still loaded (Cycle 0162 ship review pass 2, Codex: cancelled load keeps ownership): the cancelled replay never comes back over the run's Application; fails_when=the explicit open still counts until its cancelled read settles, so the run's lease keeps the closed reader's recording and reveals it again in the run's pane; no_claim=the real length of the store read (a held read stands in); the agent's MCP start (the service's start is called directly)
test('in Cursor, a replay open the learner cancels by closing the Study while it loads never comes back over the Application of an agent’s run that takes its pane afterwards', async () => {
  // Arrange: the Study is closed; the learner's Open replay waits in its held store read, and the learner closes the Study meanwhile.
  const { harness, chat } = await cursorBesideAgentChat()
  const held = heldSteps()
  try {
    chat.focusTab()
    const read = holdRecordingRead(harness)
    const open = harness.reader.openRecording(harness.studyId)
    const opening = open.then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : 'refused'),
    )
    held.keep(read.release, opening)
    await reachHeldPoint(
      read.entered,
      'the held store read of the learner’s Open replay',
      refusalOf(open),
    )
    await harness.reader.close()
    const seen = watchApplicationGroup(harness)

    // Act: an agent's run takes its Application pane while the cancelled read still waits; then the read answers.
    const applicationTab = await leaseAgentsRun(harness)
    await harness.controller.settle()
    read.release()
    await opening
    await harness.controller.settle()

    // Assert: the recorded Application never showed, and the run's pane stands alone.
    assert.deepEqual(
      {
        recordedShown: seen.recordedShown,
        covered: seen.covered,
        applicationGroup: editorGroupTabs(harness).find((group) =>
          group.tabs.some(isApplicationTab),
        ),
      },
      {
        recordedShown: [],
        covered: [],
        applicationGroup: { column: 1, tabs: [applicationTab] },
      },
    )
  } finally {
    await held.settle()
    await harness.close()
  }
})

// Value: protects=the learner's Open replay while the Study is closed, when an agent's run takes its Application pane while the load's own entry into the closed Study still waits (Cycle 0162 ship review pass 3, decision D5): the live run keeps its pane alone, the recording is read once and no replacement load runs, and the Study says the replay gave way; fails_when=the lease leaves the explicit open its playback (two writers of one pane), or hides and reveals it into a replacement load (a second read of the recording); no_claim=the real length of the entry's waits (a held progress refresh stands in); the agent's MCP start (the service's start is called directly)
test('in Cursor, a replay the learner opens while the Study is closed gives way to an agent’s run that takes its Application pane while the load opens the Study', async () => {
  // Arrange: the Study is closed; the progress refresh of the entry that the learner's Open replay makes waits until the test lets it answer.
  const { harness, chat } = await cursorBesideAgentChat()
  const held = heldSteps()
  try {
    chat.focusTab()
    // Every store read of the recording is counted: one explicit open reads it once.
    const recordings = harness.reader['recordings']!
    const read = recordings.read.bind(recordings)
    let recordingReads = 0
    recordings.read = async (studyId) => {
      recordingReads += 1
      return read(studyId)
    }
    const refreshProgress = harness.reader['refreshProgress'].bind(
      harness.reader,
    )
    let refreshEntered = (): void => {}
    let releaseRefresh = (): void => {}
    const entered = new Promise<void>((resolve) => {
      refreshEntered = resolve
    })
    const released = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    let holdsNextRefresh = true
    harness.reader['refreshProgress'] = async (): Promise<void> => {
      // Only the refresh of the load's own entry waits, once.
      if (
        holdsNextRefresh &&
        harness.reader['recordingActive'] &&
        harness.reader['explicitRecordingLoads'] > 0
      ) {
        holdsNextRefresh = false
        refreshEntered()
        await released
      }
      return refreshProgress()
    }
    const open = harness.reader.openRecording(harness.studyId)
    const opening = open.then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : 'refused'),
    )
    held.keep(() => releaseRefresh(), opening)
    await reachHeldPoint(
      entered,
      'the held progress refresh of the entry the Open replay makes',
      refusalOf(open),
    )
    // An agent's run takes its Application pane while the load's entry waits.
    const applicationTab = await leaseAgentsRun(harness)

    // Act: the entry goes on.
    releaseRefresh()
    const openRefusal = await opening
    await harness.controller.settle()

    // Assert: the explicit open read the recording once and gave way; no replacement load ran beside the run.
    assert.deepEqual(
      {
        openRefusal,
        recordingReads,
        recordingActive: harness.reader['recordingActive'],
        applicationGroup: editorGroupTabs(harness).find((group) =>
          group.tabs.some(isApplicationTab),
        ),
        noticeShown: harness.reader
          .inspect()
          .view!.errors.includes(
            'A live run took the Application pane while this replay was loading, so the pane shows the run. Open the replay again to watch it beside the run.',
          ),
      },
      {
        openRefusal: undefined,
        recordingReads: 1,
        recordingActive: false,
        applicationGroup: { column: 1, tabs: [applicationTab] },
        noticeShown: true,
      },
    )
  } finally {
    await held.settle()
    await harness.close()
  }
})

// Value: protects=an entry into the closed Study while another window has the desktop focus, when an agent's run takes its Application pane during the entry's wait for the work window (Cycle 0162 ship review pass 2, Codex: focus wait after the replay left): the run's lease left the held replay, so the entry needs no recording focus any more and is not refused for the replay; fails_when=the wait keeps asking only for the window focus and ends after ten seconds with "choose Open replay again" for a replay that is gone; no_claim=what the entry shows next while the window still has no focus (the lease's own preparation may refuse then, and the entry may meet another focus refusal); the real desktop focus (the harness's window state stands in); the agent's MCP start (the service's start is called directly)
test('in Cursor, an entry into the closed Study that waits for the work window opens once an agent’s run lease left the replay the Study held', async () => {
  // Arrange: the learner watched a saved replay and closed the Study; another window has the desktop focus.
  const { harness, chat } = await cursorBesideAgentChat()
  try {
    chat.focusTab()
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    await harness.controller.settle()
    harness.changeWindowFocus(false)
    const entry = harness.reader.open(undefined, 'study', false, true).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : 'refused'),
    )
    await waitUntil(
      () => harness.unfocusedWindowReads() > 0,
      'the entry waiting for the work window',
      5_000,
    )

    // Act: an agent's run asks for its Application pane while the entry waits; the lease leaves the held replay first, and its preparation may refuse while another window has the desktop focus.
    await leaseAgentsRun(harness).catch(() => undefined)
    const entryRefusal = await entry
    await harness.controller.settle()

    // Assert: the replay is no longer the reader's, and the entry was not refused for it.
    assert.deepEqual(
      {
        refusedForReplay: entryRefusal?.includes('Open replay again') ?? false,
        recordingActive: harness.reader['recordingActive'],
      },
      { refusedForReplay: false, recordingActive: false },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the replay the closed Study holds while an agent's live run still waits for the study library's admission, and after the full library refuses that run (Cycle 0162 ship review pass 3, Codex: a refused run can displace the learner's selected replay): the replay stays the Study's, because a run the library has not admitted takes no Application pane; fails_when=the entry into the closed Study yields the replay to a run whose admission has not answered, so a run the library then refuses has left the learner without the replay; no_claim=the real library read (a held admission read stands in for a slow library); the agent's MCP start (the service's start is called directly)
test('in Cursor, a live run the full study library refuses leaves the closed Study’s replay the Study’s, also when the Study opens while the library is still asked', async () => {
  // Arrange: the learner watched a saved replay and closed the Study; the library is full at that study, and its admission answer for an agent's new run waits until the test lets it.
  const { harness, chat } = await cursorBesideAgentChat()
  const held = heldSteps()
  try {
    chat.focusTab()
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    await harness.controller.settle()
    harness.setSavedStudyCapacity(1)
    const recordings = harness.service.recordings!
    const admitsStudy = recordings.admitsStudy.bind(recordings)
    let releaseAdmission = (): void => {}
    const admissionHeld = new Promise<void>((resolve) => {
      releaseAdmission = resolve
    })
    recordings.admitsStudy = async (studyId) => {
      await admissionHeld
      return admitsStudy(studyId)
    }
    const receipt = harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'live',
    })
    const record = harness.service.record(receipt)
    held.keep(() => releaseAdmission(), record.preparation)

    // Act: the learner opens the Study while the library is still asked; then the library refuses the run.
    await harness.reader.open()
    await harness.controller.settle()
    const exclusionWhileOpened = record.historyExcluded
    releaseAdmission()
    await record.preparation
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        exclusionWhileOpened,
        refusedForFullLibrary:
          record.error?.message.startsWith('Study library is full.') ?? false,
        recordingActive: harness.reader['recordingActive'],
        recordingStudy: harness.controller.state().studyId,
      },
      {
        exclusionWhileOpened: 'awaiting-admission',
        refusedForFullLibrary: true,
        recordingActive: true,
        recordingStudy: harness.studyId,
      },
    )
  } finally {
    await held.settle()
    await harness.close()
  }
})

// Value: protects=a replay the learner chose after an agent's live run started, when the closed Study opens again while that run still runs and no load of the replay is under way (Cycle 0162 ship review pass 3, Codex: the run comparison had no test of its own): the replay stays the Study's, because it became the Study's after that run started; fails_when=the entry into the closed Study yields every replay to an unstopped run that leases an Application pane, whenever the replay became the Study's; no_claim=the real desktop focus (changeWindowFocus stands in; the first Open replay is refused for it, which leaves the Study closed with the run still running); the real ten seconds (a faked clock passes them); the agent's MCP start (the service's start is called directly)
test(
  'in Cursor, a replay the learner chose after an agent’s run started stays the Study’s when the closed Study opens again while that run still runs',
  { timeout: 60_000 },
  async (context) => {
    // Arrange: an agent's run is current while the Study is closed; the learner's Open replay is then refused because another window kept the desktop focus, so the Study stays closed with that replay chosen.
    const { harness, chat } = await cursorBesideAgentChat()
    try {
      chat.focusTab()
      const receipt = harness.service.start({
        instanceId: harness.service.instanceId,
        profile: 'repository-browser',
        configuration: harness.configuration,
        key: 'live',
      })
      const record = harness.service.record(receipt)
      await record.preparation
      harness.changeWindowFocus(false)
      await harness.reader.openRecording(harness.studyId)
      enableFakeClock(context)
      await advanceClockUntilSettled(
        context,
        harness.controller.settle(),
        40_000,
      )
      resetFakeClock(context)
      harness.changeWindowFocus(true)
      const preconditions = {
        readerOpened: harness.reader.inspect().opened,
        runStopped: Boolean(record.stopped || record.stopping),
        explicitLoads: harness.reader['explicitRecordingLoads'],
        replayChosenAfterRun: harness.reader['recordingRunId'] === record.id,
        recordingActive: harness.reader['recordingActive'],
      }

      // Act
      await harness.reader.open()
      await harness.controller.settle()

      // Assert
      assert.deepEqual(
        {
          preconditions,
          recordingActive: harness.reader['recordingActive'],
          recordingStudy: harness.controller.state().studyId,
        },
        {
          preconditions: {
            readerOpened: false,
            runStopped: false,
            explicitLoads: 0,
            replayChosenAfterRun: true,
            recordingActive: true,
          },
          recordingActive: true,
          recordingStudy: harness.studyId,
        },
      )
    } finally {
      resetFakeClock(context)
      harness.changeWindowFocus(true)
      await harness.close()
    }
  },
)

// Value: protects=a test replay's entry while another window keeps the desktop focus, after an agent's run lease once left the replay the closed Study held (Cycle 0162 ship review pass 3, Codex: a past live lease skips later focus waits): the entry still waits its ten seconds for the work window and is then refused with the window to click; fails_when=the mark of that earlier lease outlives the entry it served, so the later entry's wait passes at once and the entry ends before the bound; no_claim=the real ten seconds (a faked clock passes them); the desktop focus itself (changeWindowFocus stands in for the editor's window state); the agent's MCP start (the service's start and the presentation's viewport factory are called directly)
test(
  'a test replay opened while another window keeps the desktop focus still waits ten seconds for the work window after an agent’s run lease left the Study’s earlier replay',
  { timeout: 60_000 },
  async (context) => {
    // Arrange: the learner watched a saved replay and closed the Study; an agent's run then took its Application pane, which left that replay; a saved test replay exists, and another window keeps the desktop focus.
    const harness = await recordedReaderHarness()
    try {
      await harness.reader.openRecording(harness.studyId)
      await harness.controller.settle()
      await harness.reader.close()
      await harness.controller.settle()
      await leaseAgentsRun(harness)
      const recordingLeftByLease = !harness.reader['recordingActive']
      const history = await saveTwoStopNodeHistory(
        harness.service.nodeHistoryStore!,
      )
      // The reader lists the saved test replay at its next refresh, as its timer would.
      await readerSeams(harness).refresh()
      harness.changeWindowFocus(false)
      enableFakeClock(context)

      // Act: the status item's Open replay of the test replay runs; the clock passes to just short of the ten-second bound, then past it.
      let hasEntryEnded = false
      const opening = harness.reader
        .openLearningReplay(history.studyId)
        .then(
          () => 'completed',
          (error: unknown) => String(error),
        )
        .finally(() => {
          hasEntryEnded = true
        })
      await advanceClock(context, 9_950)
      const endedBeforeBound = hasEntryEnded
      await advanceClockUntilSettled(context, opening, 40_000)
      resetFakeClock(context)

      // Assert
      assert.deepEqual(
        {
          recordingLeftByLease,
          endedBeforeBound,
          notices: harness.errorMessages,
        },
        {
          recordingLeftByLease: true,
          endedBeforeBound: false,
          notices: [
            'Codebook could not open the test replay "src/theme.test.ts": Focus the Codebook work window before reading the learning summary: another window kept the desktop focus for 10 s. Click in this editor window, then choose Open replay again. The saved history is unchanged; open it again from the Learning Library.',
          ],
        },
      )
    } finally {
      resetFakeClock(context)
      harness.changeWindowFocus(true)
      await harness.close()
    }
  },
)
