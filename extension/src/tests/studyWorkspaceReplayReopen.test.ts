import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'

import { RecordingStore } from '../recordingStore'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { CodebookDiagnostic } from '../utils/formatCodebookDiagnostic'

import {
  articleRecordingLayoutHarness,
  recordedReaderHarness,
  readerSeams,
} from './studyWorkspaceHarness'
import {
  advanceClock,
  advanceClockUntil,
  advanceClockUntilSettled,
  enableFakeClock,
  resetFakeClock,
} from './utils/fakeClock'

// Value: protects=a newer recording open while the reader's first entry, already abandoned, is still inside a native layout call; fails_when=the newer open meets the abandoned entry's reservation and reports busy; why_new=Cycle 0034 O2 (a load that leaves on abort lets its successor reach the cold entry); seam=none
test('a recording opened again after its first reader entry was abandoned waits for that entry instead of reporting busy', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  let releaseEntry = (): void => {}
  try {
    await harness.reader.close()
    const entry = harness.holdNextCommand('vscode.getEditorLayout')
    releaseEntry = entry.release
    await harness.reader.openRecording(harness.studyId)
    await entry.started

    // Act: the learner pauses the stuck open and opens the recording again.
    harness.controller.command({
      action: 'pause',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
    })
    await harness.reader.openRecording(harness.studyId)
    await new Promise<void>((resolve) => setTimeout(resolve, 300))
    const whileEntryHeld = harness.controller.state()
    entry.release()
    await harness.controller.settle()

    // Assert
    const state = harness.controller.state()
    assert.equal(whileEntryHeld.reason, undefined)
    assert.equal(whileEntryHeld.readiness, 'loading')
    assert.equal(state.readiness, 'ready')
    assert.equal(state.reason, undefined)
  } finally {
    releaseEntry()
    await harness.close()
  }
})

// Value: protects=a newer presentation that adopted the recorded-application viewport while its abandoned creator was still queued behind a native placement hold; fails_when=the creator closes the viewport once its queued reveal notices the cancellation; why_new=Cycle 0034 O3 (a load that leaves on abort lets its successor adopt the viewport); seam=WorkspaceViewport models the queued reveal and the paint rejected by a close
test('a recording opened again while its first recorded-application reveal is still queued keeps that viewport and paints the next frame', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true)
  let releaseReveal = (): void => {},
    releasePaint = (): void => {}
  try {
    await harness.reader.close()
    const reveal = harness.holdNextRecordingReveal()
    releaseReveal = reveal.release
    await harness.reader.openRecording(harness.studyId)
    await reveal.started
    harness.controller.command({
      action: 'pause',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
    })
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const paint = harness.holdNextImage()
    releasePaint = paint.release
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await paint.started

    // Act: the abandoned first open's reveal leaves its queue while the newer frame is painting.
    reveal.release()
    await new Promise<void>((resolve) => setTimeout(resolve, 100))
    paint.release()
    await harness.controller.settle()

    // Assert
    const state = harness.controller.state()
    assert.equal(state.reason, undefined)
    assert.equal(state.readiness, 'ready')
    assert.equal(state.presentedMs, 100)
  } finally {
    releaseReveal()
    releasePaint()
    await harness.close()
  }
})

// Value: protects=a successor of an abandoned first entry that never returns still getting an answer; fails_when=the successor waits for the abandoned entry without a bound, or stops waiting at once; why_new=Cycle 0034 O2 adds that wait (plan review P4); seam=none
test(
  'a recording opened again after an abandoned first reader entry that never returns reports busy after the presentation bound',
  { timeout: 30_000 },
  async (context) => {
    // Arrange
    const harness = await recordedReaderHarness(true, true)
    let releaseEntry = (): void => {}
    try {
      await harness.reader.close()
      const entry = harness.holdNextCommand('vscode.getEditorLayout')
      releaseEntry = entry.release
      await harness.reader.openRecording(harness.studyId)
      await entry.started
      harness.controller.command({
        action: 'pause',
        studyId: harness.studyId,
        expectedRevision: harness.controller.state().revision,
      })

      // Act: the 5 s presentation bound passes on a faked clock.
      enableFakeClock(context)
      await harness.reader.openRecording(harness.studyId)
      await advanceClock(context, 4_750)
      const readinessBeforeBound = harness.controller.state().readiness
      const gaveUpAfterMs = await advanceClockUntil(
        context,
        () => harness.controller.state().readiness === 'failed',
        2_000,
      )
      resetFakeClock(context)

      // Assert
      assert.equal(readinessBeforeBound, 'loading')
      assert.notEqual(gaveUpAfterMs, undefined)
      assert.match(
        harness.controller.state().reason ?? '',
        /Study workspace is opening/,
      )
    } finally {
      resetFakeClock(context)
      releaseEntry()
      await harness.close()
    }
  },
)

// Value: protects=a repeated Recording press on a healthy replay keeping its moment and control revision; fails_when=a replay whose historical debugger was never created counts as not presentable and reloads; why_new=Cycle 0034 O4/O5 tests cover only the reload, and the controller test stubs presentable; seam=none
test('pressing Recording again on a displayed replay without recorded debugger state keeps its moment without reloading it', async () => {
  // Arrange: the recording has no recorded debugger state, so no historical debugger was ever started for it.
  const harness = await recordedReaderHarness(true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    const displayed = harness.controller.state()
    const publishedBefore = harness.postedMessages().length

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert
    const state = harness.controller.state()
    assert.equal(harness.historicalDebuggers.length, 0)
    assert.equal(displayed.revision, 2)
    assert.equal(state.revision, 2)
    assert.equal(state.presentationRevision, displayed.presentationRevision)
    assert.equal(state.presentedMs, 100)
    assert.equal(state.readiness, 'ready')
    assert.deepEqual(
      harness
        .postedMessages()
        .slice(publishedBefore)
        .map((message) => message.recording?.readiness)
        .filter((readiness) => readiness !== 'ready'),
      [],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=an explicit reopen still presenting, with the failure shown, when stopping the ended historical debugger fails; fails_when=the shared retirement rejects, so the open fails or the rejection is unhandled; why_new=Cycle 0034 O1 moved disposal into a shared retirement whose error path had no test; seam=none
test('pressing Recording after the historical session ended still presents the saved moment when the editor fails to release the old debugger', async () => {
  // Arrange: the editor will end the old owner's registration and then fail its disposal.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    const endedDebugger = harness.historicalDebuggers[0]!,
      dispose = endedDebugger.dispose.bind(endedDebugger)
    endedDebugger.dispose = async (): Promise<void> => {
      await dispose()
      throw new Error('The editor failed to release the historical debugger')
    }
    harness.endHistoricalDebugSession()

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert
    const view = harness.postedMessages().slice(-1)[0]!
    assert.equal(view.recording?.readiness, 'ready')
    assert.equal(view.recording?.presentedMs, 100)
    assert.equal(harness.controller.state().reason, undefined)
    assert.equal(harness.historicalDebuggers.length, 2)
    assert.equal(harness.historicalDebuggers[1]!.available, true)
    assert.equal(
      view.errors
        .filter((error) => error.includes('historical debugger'))
        .join(' | '),
      'Error: The editor failed to release the historical debugger',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=recovering a stopped replay while a live run's viewport still holds the shared Application panel; fails_when=the reload lets the live viewport's loading page replace the recording renderer that is then reused, so no frame is acknowledged; why_new=Cycle 0035 H1 (the harness acknowledged paints whatever document the panel held); seam=WorkspaceViewport models the renderer document
test('pressing Recording after the historical session ended presents the saved moment again while a live run is still attached', async () => {
  // Arrange: a live run leases the Application panel before the recording is displayed.
  const harness = await recordedReaderHarness(true, true)
  const liveFailures: string[] = []
  try {
    await harness.reader.presentation.createViewport(
      'attached-live',
      () => {},
      (reason) => liveFailures.push(reason),
      'normal',
    )
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    harness.endHistoricalDebugSession()

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert
    const state = harness.controller.state()
    assert.equal(state.reason, undefined)
    assert.equal(state.readiness, 'ready')
    assert.equal(state.presentedMs, 100)
    assert.equal(
      harness.displayedImage(),
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRFEAAAAASUVORK5CYII=',
    )
    assert.equal(harness.historicalDebuggers.length, 2)
    assert.deepEqual(liveFailures, [])
  } finally {
    await harness.close()
  }
})

// Value: protects=the workspace harness refusing recorded paints, gaps and handshakes once another writer replaced the recording renderer in the shared Application panel; fails_when=the harness acknowledges a recording viewport whatever document its panel holds, so a reload that reuses a replaced renderer passes unnoticed; why_new=Cycle 0035 AC3 (the model's rejection was shown only by the private red run on the base source); seam=WorkspaceViewport models the renderer document
test('the workspace harness answers a recording viewport only while its own renderer is the document in the shared Application panel', async () => {
  // Arrange: a live viewport and the recording viewport share one Application panel, and the recording renderer was written last.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.presentation.createViewport(
      'attached-live',
      () => {},
      () => {},
      'normal',
    )
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const live = harness.viewportInstances.find(
        (candidate) => candidate.mode !== 'recording',
      ),
      recording = harness.viewportInstances.find(
        (candidate) => candidate.mode === 'recording',
      )
    assert.ok(live)
    assert.ok(recording)
    assert.equal(recording.panel, live.panel)
    await recording.present('renderer-in-place')
    const acknowledgedInPlace = harness.displayedImage()

    // Act: the live lease writes its history page into the shared panel.
    live.showHistory('<p>Loading recording</p>')

    // Assert
    assert.equal(acknowledgedInPlace, 'renderer-in-place')
    await assert.rejects(recording.present('renderer-replaced'), {
      message: 'Viewport frame acknowledgement timed out',
    })
    await assert.rejects(recording.presentMissing(), {
      message: 'Timed out waiting for recorded gap presentation',
    })
    await assert.rejects(recording.reveal(), {
      message: 'Timed out waiting for owned viewport ready',
    })
    assert.equal(harness.displayedImage(), 'renderer-in-place')
  } finally {
    await harness.close()
  }
})

// Value: protects=the workspace harness live viewport matching the real BrowserViewport.showLive; fails_when=the harness rewrites an attached live renderer's panel or leaves history without a renderer handshake, so the renderer-document model passes where the product fails; why_new=Cycle 0035 R07f; seam=WorkspaceViewport models the renderer document
test('the workspace harness live viewport leaves an attached renderer panel alone and re-handshakes only when it leaves history, like the real viewport', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.presentation.createViewport(
      'attached-live',
      () => {},
      () => {},
      'normal',
    )
    const live = harness.viewportInstances.find(
      (candidate) => candidate.mode !== 'recording',
    )
    assert.ok(live)
    const liveReveals = (): number =>
      harness.viewportEvents.filter((event) => event === 'reveal:live').length
    live.panel.webview.html = '<p>Another writer</p>'
    const revealsBefore = liveReveals()

    // Act
    await live.showLive()
    const htmlAfterAttachedShowLive = live.panel.webview.html
    const revealsAfterAttachedShowLive = liveReveals()
    live.showHistory('<p>Loading recording</p>')
    await live.showLive()

    // Assert
    assert.equal(htmlAfterAttachedShowLive, '<p>Another writer</p>')
    assert.equal(revealsAfterAttachedShowLive, revealsBefore)
    assert.equal(liveReveals(), revealsBefore + 1)
  } finally {
    await harness.close()
  }
})

// Value: protects=the first open of a recording while a live run holds the Application panel; fails_when=the recording renderer is not the last document written into the shared panel; why_new=Cycle 0035 H1 changes who writes that panel during a load, and no test asserted this open's outcome; seam=WorkspaceViewport models the renderer document
test('opening a recording while a live run is attached presents its saved frame', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  const liveFailures: string[] = []
  try {
    await harness.reader.presentation.createViewport(
      'attached-live',
      () => {},
      (reason) => liveFailures.push(reason),
      'normal',
    )

    // Act: the open itself presents the stop, and a seek to it keeps it.
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const opened = harness.controller.state()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: opened.revision,
      positionMs: 100,
    })
    await harness.controller.settle()

    // Assert
    const state = harness.controller.state()
    assert.equal(opened.reason, undefined)
    assert.equal(opened.readiness, 'ready')
    assert.equal(opened.presentedMs, 100)
    assert.equal(state.reason, undefined)
    assert.equal(state.readiness, 'ready')
    assert.equal(state.presentedMs, 100)
    assert.equal(
      harness.displayedImage(),
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRFEAAAAASUVORK5CYII=',
    )
    assert.equal(
      harness.viewportInstances.filter(
        (viewport) => viewport.mode === 'recording',
      ).length,
      1,
    )
    assert.deepEqual(liveFailures, [])
  } finally {
    await harness.close()
  }
})

// Value: protects=reopening, through Recording, a study whose stop the debugger bound at another column than declared; fails_when=the reader's own validation or presentation still requires the declared column, so the recording fails to open or shows the declared position; why_new=Cycle 0036 C07e (the moved-column rule was tested through the study decoder only); seam=recordedReaderHarness commits the stop at column 7
test('a study whose stop the debugger bound at column 7 of its declared line opens through Recording and presents that stop at the bound column', async () => {
  // Arrange: the stop was declared at 1:1 and committed, with its native top frame, at 1:7.
  const harness = await recordedReaderHarness(true, true, 7)
  try {
    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()

    // Assert
    const state = harness.controller.state(),
      observation = harness.controller.bundle()?.projection.observation
    assert.equal(state.reason, undefined)
    assert.equal(state.readiness, 'ready')
    assert.equal(state.presentedMs, 100)
    assert.equal(observation?.source.line, 1)
    assert.equal(observation?.source.column, 7)
    assert.equal(observation?.debugger?.frames[0]?.column, 7)
  } finally {
    await harness.close()
  }
})

// Value: protects=the recorded frame staying on screen while Recording reloads the same recording; fails_when=the reload clears the frame before the reloaded moment is ready, so the Recorded application pane is blank for about a second; why_new=Cycle 0037 N6e; seam=holdHistoricalDebugPresentation keeps the reload from finishing
test('pressing Recording again on the same recording keeps its displayed frame until the reloaded moment is presented', async () => {
  // Arrange: the captured frame is displayed and the historical session ended, so Recording reloads.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    const displayedBeforeReload = harness.displayedImage()
    harness.endHistoricalDebugSession()
    const reload = harness.holdHistoricalDebugPresentation()

    // Act
    await harness.reader.openRecording(harness.studyId)
    await reload.started
    const displayedDuringReload = harness.displayedImage()
    reload.release()
    await harness.controller.settle()

    // Assert
    assert.equal(
      displayedBeforeReload,
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRFEAAAAASUVORK5CYII=',
    )
    assert.equal(
      displayedDuringReload,
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRFEAAAAASUVORK5CYII=',
    )
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal(harness.controller.state().presentedMs, 100)
  } finally {
    await harness.close()
  }
})

// Value: protects=the 2.0 s recovery of Recording pressed again with a live run attached; fails_when=every load drops the recording renderer and waits for a new renderer handshake; why_new=Cycle 0035 R02 (P1 "Latency"); seam=none
test('pressing Recording again while a live run is attached presents the saved frame through the same recording renderer', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  const liveFailures: string[] = []
  try {
    await harness.reader.presentation.createViewport(
      'attached-live',
      () => {},
      (reason) => liveFailures.push(reason),
      'normal',
    )
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.endHistoricalDebugSession()

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert
    const state = harness.controller.state()
    assert.equal(state.reason, undefined)
    assert.equal(state.readiness, 'ready')
    assert.equal(harness.historicalDebuggers.length, 2)
    assert.equal(
      harness.viewportInstances.filter(
        (viewport) => viewport.mode === 'recording',
      ).length,
      1,
    )
    assert.deepEqual(liveFailures, [])
  } finally {
    await harness.close()
  }
})

// Value: protects=pressing Recording after the editor closed the Application panel a live run had leased; fails_when=the closed live lease is treated as attached, its history page write throws and the load fails; why_new=Cycle 0035 R11; seam=WorkspaceViewport refuses showHistory after its panel closed, like the real viewport
test('pressing Recording after the editor closed the Application panel of an attached live run presents the saved frame', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  const liveFailures: string[] = []
  try {
    await harness.reader.presentation.createViewport(
      'attached-live',
      () => {},
      (reason) => liveFailures.push(reason),
      'normal',
    )
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    harness.reader['app']!.dispose()
    harness.endHistoricalDebugSession()

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert
    const state = harness.controller.state()
    assert.equal(state.reason, undefined)
    assert.equal(state.readiness, 'ready')
    assert.equal(state.presentedMs, 100)
    assert.equal(
      harness.displayedImage(),
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRFEAAAAASUVORK5CYII=',
    )
    assert.deepEqual(liveFailures, ['Owned viewport closed before cleanup'])
  } finally {
    await harness.close()
  }
})

// Value: protects=the held pause of a live run while the learner reads a replay; fails_when=presenting replay moments does not renew the pause hold of the run that is paused now, so that pause is released after five minutes of reading; why_new=Cycle 0035 O3, rewritten in Cycle 0045 (finding X7-E3.2: the count was taken on the stopped run of the recording itself, whose real renewal does nothing, so the test did not show that a paused run is held); seam=renewPauseHold spy on the paused run's runtime
test('reading a recording while a live run is paused renews that run’s pause hold for each presented moment', async () => {
  // Arrange: a saved recording of a stopped run, and a second run that is paused at its stop.
  const harness = await recordedReaderHarness(true, true)
  let renewals = 0
  try {
    harness.service.environment.build.sourceHash = sha256('paused-live-build')
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: 'paused',
    })
    const pausedRun = [...harness.service.records.values()].at(-1)!
    await pausedRun.preparation
    harness.clock(1_100)
    await harness.reader.action('click')
    pausedRun.runtime!.renewPauseHold = (): void => {
      renewals++
    }
    const pausedRunBeforeReading = {
      isAnotherRunThanTheRecording: pausedRun !== harness.record,
      stopped: pausedRun.stopped,
      status: pausedRun.runtime!.view().status,
    }

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const renewalsAfterOpen = renewals
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()

    // Assert
    assert.deepEqual(pausedRunBeforeReading, {
      isAnotherRunThanTheRecording: true,
      stopped: false,
      status: 'paused-browser',
    })
    assert.equal(renewalsAfterOpen, 1)
    assert.equal(renewals, 2)
    assert.equal(pausedRun.stopped, false)
  } finally {
    await harness.close()
  }
})

// Value: protects=the moment the learner confirmed last when Recording is pressed before its position save has landed; fails_when=the reload reads the older stored position and presents and saves it; why_new=Cycle 0035 H2 (the workspace reload tests let every save land first); seam=holdPositionSaves holds the store's saves
test('pressing Recording after the historical session ended keeps the moment whose position save is still held by storage', async () => {
  // Arrange: storage holds the opening position; the save of the confirmed 100 ms waits behind the storage lock.
  const harness = await recordedReaderHarness(true, true)
  let releaseSave = (): void => {}
  try {
    await harness.openBeforeStop()
    const storedBeforeSeek = (await harness.store.readPreference())?.positionMs
    releaseSave = harness.holdPositionSaves().release
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    // Bounded: an unbounded settle also waits for the held position save, which lands only after release.
    await harness.controller.settle(new AbortController().signal, 2_000)
    harness.endHistoricalDebugSession()

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle(new AbortController().signal, 2_000)
    const presentedWhileSaveHeld = harness.controller.state().presentedMs
    const storedWhileSaveHeld = (await harness.store.readPreference())
      ?.positionMs
    releaseSave()
    await harness.controller.saved()

    // Assert
    assert.equal(storedBeforeSeek, 0)
    assert.equal(storedWhileSaveHeld, 0)
    assert.equal(presentedWhileSaveHeld, 100)
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal((await harness.store.readPreference())?.positionMs, 100)
  } finally {
    releaseSave()
    await harness.close()
  }
})

// Value: protects=tests that hold one reader's position saves measuring only that reader; fails_when=the hold patches every recording store of the process, so another harness's saves wait as well, or a second hold replaces the first and its release leaves saves held; why_new=Cycle 0045 D-L9 (the hold patched the store's prototype and its restore was not re-entrant); seam=holdPositionSaves holds the saves of the store the reader owns
test('holding position saves in one workspace harness does not hold the saves of another, and a second hold while one is active is refused', async () => {
  // Arrange: two readers, each showing its own recording before its stop.
  const holding = await recordedReaderHarness(true, true),
    other = await recordedReaderHarness(true, true)
  let releaseSaves = (): void => {}
  try {
    for (const harness of [holding, other]) {
      await harness.openBeforeStop()
    }

    // Act: the first harness holds its saves and is asked to hold them again; then both readers confirm the moment at 100 ms.
    releaseSaves = holding.holdPositionSaves().release
    let secondHoldRefusal = ''
    try {
      holding.holdPositionSaves().release()
    } catch (error) {
      secondHoldRefusal = String(error)
    }
    for (const harness of [holding, other]) {
      harness.controller.command({
        action: 'seek',
        studyId: harness.studyId,
        expectedRevision: harness.controller.state().revision,
        positionMs: 100,
      })
      // Bounded: an unbounded settle also waits for a held position save.
      await harness.controller.settle(new AbortController().signal, 2_000)
    }
    // Bounded: a hold that reached the other reader's store would keep its save from ever landing.
    const otherSaveLanded = await Promise.race([
      other.controller.saved().then(() => true),
      new Promise<boolean>((resolve) => {
        setTimeout(resolve, 2_000, false).unref()
      }),
    ])
    const storedByHoldingWhileHeld = (await holding.store.readPreference())
        ?.positionMs,
      storedByOther = (await other.store.readPreference())?.positionMs
    releaseSaves()
    await holding.controller.saved()

    // Assert
    assert.equal(
      secondHoldRefusal,
      'Error: Position saves of this workspace harness are already held. Release that hold before holding them again.',
    )
    assert.equal(otherSaveLanded, true)
    assert.equal(storedByOther, 100)
    assert.equal(storedByHoldingWhileHeld, 0)
    assert.equal((await holding.store.readPreference())?.positionMs, 100)
  } finally {
    releaseSaves()
    await holding.close()
    await other.close()
  }
})

// Value: protects=a closed reader staying closed when an agent sends playback controls; fails_when=a seek or play after Close presents through the hidden controller and recreates the Application panel without the reader; why_new=Cycle 0035 H4 (Cycle 0034 O4 covers open only); seam=none
test('an agent seeking or playing a recording after the reader closed is refused and nothing opens', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    await harness.reader.close()
    const debuggersAtClose = harness.historicalDebuggers.length
    const control = (
      input:
        | { action: 'seek'; positionMs: number }
        | { action: 'play' }
        | { action: 'pause' },
    ): string => {
      try {
        return harness.service.playback({
          instanceId: harness.service.instanceId,
          studyId: harness.studyId,
          expectedRevision: harness.controller.state().revision,
          ...input,
        }).mode
      } catch (error) {
        return `${(error as { code?: string }).code}: ${(error as Error).message}`
      }
    }

    // Act
    const seek = control({ action: 'seek', positionMs: 0 })
    const play = control({ action: 'play' })
    const pause = control({ action: 'pause' })
    await harness.controller.settle()

    // Assert
    assert.equal(
      seek,
      'PLAYBACK_UNAVAILABLE: Error: The replay reader is closed; open the recording before another control.',
    )
    assert.equal(
      play,
      'PLAYBACK_UNAVAILABLE: Error: The replay reader is closed; open the recording before another control.',
    )
    assert.equal(pause, 'paused')
    assert.equal(harness.reader.inspect().opened, false)
    assert.equal(harness.reader['app'], undefined)
    assert.equal(harness.historicalDebuggers.length, debuggersAtClose)
    assert.equal(harness.controller.state().presentedMs, 100)
  } finally {
    await harness.close()
  }
})

// Value: protects=an agent learning from the playback resource that the reader closed and that only open recovers; fails_when=the resource keeps saying ready with no reader-open field and the refusal's hint sends the agent back to read that resource; why_new=Cycle 0035 R04; seam=none
test('after the reader closed the playback state says the reader is closed and a refused seek tells the agent to send open', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const readerOpenBeforeClose = harness.controller.state().readerOpen
    await harness.reader.close()

    // Act
    const readerOpenAfterClose = harness.controller.state().readerOpen
    let refusalCause = ''
    try {
      harness.service.playback({
        instanceId: harness.service.instanceId,
        studyId: harness.studyId,
        expectedRevision: harness.controller.state().revision,
        action: 'seek',
        positionMs: 0,
      })
    } catch (error) {
      refusalCause = (error as { causeDetail: string }).causeDetail
    }

    // Assert
    assert.equal(readerOpenBeforeClose, true)
    assert.equal(readerOpenAfterClose, false)
    assert.equal(
      refusalCause,
      `The replay reader is closed (readerOpen is false). Send codebook_playback with action open and studyId ${harness.studyId} to reopen it before another control. No application input was sent.`,
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a closed reader staying closed when the learner seeks or plays from the Learning replay panel, and the panel saying why; fails_when=the closed-reader refusal covers only the agent's playback route, so the panel's control presents and recreates the Application panel alone; why_new=Cycle 0035 H4's test sends controls through the service only, and the panel calls the controller directly; seam=none
test('a learner seeking or playing from the Learning replay panel after the reader closed is refused, told why, and nothing opens', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    await harness.reader.close()
    const debuggersAtClose = harness.historicalDebuggers.length,
      revisionAtClose = harness.controller.state().revision,
      errorsAtClose = harness.playbackPanelMessages.at(-1)!.errors

    // Act: the panel outlives the reader, so its controls still reach the workspace.
    harness.receivePlaybackPanel({
      type: 'playback',
      action: 'seek',
      positionMs: 0,
      revision: harness.playbackPanelMessages.at(-1)!.revision,
      expectedRevision: harness.controller.state().revision,
    })
    await waitUntil(
      () =>
        harness.playbackPanelMessages
          .at(-1)!
          .errors.some((error) => error.includes('replay reader is closed')),
      'the refused seek reaching the Learning replay panel',
      1_000,
    )
    await harness.controller.settle()
    const afterSeek = harness.controller.state()
    harness.receivePlaybackPanel({
      type: 'playback',
      action: 'play',
      revision: harness.playbackPanelMessages.at(-1)!.revision,
      expectedRevision: harness.controller.state().revision,
    })
    await new Promise((resolve) => setImmediate(resolve))
    await harness.controller.settle()

    // Assert
    const afterPlay = harness.controller.state()
    assert.equal(
      harness.playbackPanelMessages
        .at(-1)!
        .errors.filter((error) => !errorsAtClose.includes(error))
        .join('\n'),
      'Error: The replay reader is closed; open the recording before another control.',
    )
    assert.equal(afterSeek.presentedMs, 100)
    assert.equal(afterSeek.revision, revisionAtClose)
    assert.equal(afterPlay.mode, 'paused')
    assert.equal(afterPlay.presentedMs, 100)
    assert.equal(afterPlay.revision, revisionAtClose)
    assert.equal(harness.reader.inspect().opened, false)
    assert.equal(harness.reader['app'], undefined)
    assert.equal(harness.historicalDebuggers.length, debuggersAtClose)
  } finally {
    await harness.close()
  }
})

// Value: protects=the reader's close from being met by a new presentation; fails_when=a playback control is admitted while Close is still draining; why_new=Cycle 0035 R1 review (the service refuses it as a pending close, and no test sent a control during Close); seam=TestReplayDebugger models a held disposal
test('an agent seek that arrives while the reader is closing is refused', async () => {
  // Arrange: Close is waiting for the editor to stop the historical session.
  const harness = await recordedReaderHarness(true, true)
  let releaseDisposal = (): void => {}
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    const disposal = harness.holdHistoricalDebugDisposal()
    releaseDisposal = disposal.release
    const closing = harness.reader.close()
    await disposal.started

    // Act
    let seek: string
    try {
      seek = harness.service.playback({
        instanceId: harness.service.instanceId,
        studyId: harness.studyId,
        action: 'seek',
        positionMs: 0,
        expectedRevision: harness.controller.state().revision,
      }).mode
    } catch (error) {
      seek = `${(error as { code?: string }).code}: ${(error as Error).message}`
    }
    disposal.release()
    await closing

    // Assert
    assert.equal(
      seek,
      'PRESENTATION_UNAVAILABLE: A presentation change or reader close is pending. Read its state before another control.',
    )
    assert.equal(harness.reader.inspect().opened, false)
    assert.equal(harness.reader['app'], undefined)
    assert.equal(harness.controller.state().presentedMs, 100)
  } finally {
    releaseDisposal()
    await harness.close()
  }
})

// Value: protects=a repeated Recording press on a healthy replay with a live historical session; fails_when=an available historical debugger counts as not presentable, so the press reloads the recording and restarts the session; why_new=Cycle 0035 H5a (the no-reload workspace test has no recorded debugger state, and the reload tests end the session first); seam=none
test('pressing Recording again on a displayed replay whose historical session is still running keeps its moment and its session', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    const displayed = harness.controller.state(),
      presentationsBefore = harness.historicalDebugPresentations.length,
      publishedBefore = harness.postedMessages().length

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert
    const state = harness.controller.state()
    assert.equal(harness.historicalDebuggers.length, 1)
    assert.equal(harness.historicalDebuggers[0]!.available, true)
    assert.equal(displayed.revision, 2)
    assert.equal(state.revision, 2)
    assert.equal(state.presentationRevision, displayed.presentationRevision)
    assert.equal(state.presentedMs, 100)
    assert.equal(
      harness.historicalDebugPresentations.length,
      presentationsBefore,
    )
    assert.deepEqual(
      harness
        .postedMessages()
        .slice(publishedBefore)
        .map((message) => message.recording?.readiness)
        .filter((readiness) => readiness !== 'ready'),
      [],
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=recovering a recording whose recorded-application renderer never became ready; fails_when=the renderer that failed its first reveal stays in place and the next open reuses it; why_new=Cycle 0035 H5d (the failure arm that is not a cancellation had no test); seam=holdNextRecordingReveal fails the reveal as a renderer that never answers
test('a recording whose recorded-application renderer never became ready opens again through a new renderer', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    const reveal = harness.holdNextRecordingReveal()
    await harness.reader.openRecording(harness.studyId)
    await reveal.started
    reveal.fail(new Error('The recorded application renderer did not start'))
    await harness.controller.settle()
    const failed = harness.controller.state()

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert
    const state = harness.controller.state(),
      recordingRenderers = harness.viewportInstances.filter(
        (viewport) => viewport.mode === 'recording',
      )
    assert.equal(failed.readiness, 'failed')
    assert.equal(
      failed.reason,
      'Error: The recorded application renderer did not start',
    )
    assert.equal(state.readiness, 'ready')
    assert.equal(state.reason, undefined)
    assert.equal(recordingRenderers.length, 2)
    assert.equal(harness.reader['replayViewport'], recordingRenderers[1])
  } finally {
    await harness.close()
  }
})

// Value: protects=the non-abort arm of ensureReplayViewport on its own; fails_when=a renderer whose first reveal failed without a cancellation stays as the replay renderer, which the H5d test cannot see because the failed-readiness handler also drops it; why_new=Cycle 0035 R07d; seam=ensureReplayViewport called directly, without the playback controller
test('a recording renderer whose first reveal fails without a cancellation is released by the renderer setup itself', async () => {
  // Arrange: a recording is selected and no recording renderer exists yet.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.reader['dropReplayViewport']()
    const reveal = harness.holdNextRecordingReveal()

    // Act
    const setup = harness.reader['ensureReplayViewport'](
      new AbortController().signal,
    ).then(
      () => 'ready',
      (error: unknown) => String(error),
    )
    await reveal.started
    reveal.fail(new Error('The recorded application renderer did not start'))
    const outcome = await setup

    // Assert
    assert.equal(
      outcome,
      'Error: The recorded application renderer did not start',
    )
    assert.equal(harness.reader['replayViewport'], undefined)
  } finally {
    await harness.close()
  }
})

const CLOSED_READER_REFUSAL =
  'Error: The replay reader is closed; open the recording before another control.'
const STALE_VIEW_REFUSAL =
  'Error: The displayed study changed. Inspect the current view before acting.'
const PENDING_CHANGE_REFUSAL =
  'Error: A presentation change or reader close is pending. Read its state before another control.'

const panelErrors = (
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): string[] => harness.playbackPanelMessages.at(-1)!.errors

// Value: protects=the Learning replay panel no longer showing a refusal after replay works again; fails_when=a refused panel control is reported under the key only a live-run action clears, so it stays after the recording reopens; why_new=Cycle 0036 R1 (the Codex cloud review's P2 on PR #64); seam=none
test('a replay control refused on a closed reader is no longer shown in the Learning replay panel once the recording is opened again', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    harness.receivePlaybackPanel({
      type: 'playback',
      action: 'seek',
      positionMs: 0,
      revision: harness.playbackPanelMessages.at(-1)!.revision,
      expectedRevision: harness.controller.state().revision,
    })
    await waitUntil(
      () => panelErrors(harness).includes(CLOSED_READER_REFUSAL),
      'the refused seek reaching the Learning replay panel',
      1_000,
    )

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await waitUntil(
      () => harness.controller.state().readiness === 'ready',
      'the reopened recording',
      2_000,
    )

    // Assert
    assert.equal(panelErrors(harness).includes(CLOSED_READER_REFUSAL), false)
    assert.equal(harness.reader.inspect().opened, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the Learning replay panel no longer showing a refused control once an agent's control was accepted; fails_when=only the panel's own accepted control retires the refusal, so a line stays after codebook_playback moved the replay; why_new=Cycle 0036 C03c (and 0036 I "replay-control not cleared by service"); seam=none
test('a replay control refused in the Learning replay panel is no longer shown once an agent seek is accepted', async () => {
  // Arrange: the panel sends a seek with a playback revision that is no longer current.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const currentRevision = harness.controller.state().revision,
      staleRefusal = `Error: Stale playback revision; current revision is ${currentRevision}.`
    harness.receivePlaybackPanel({
      type: 'playback',
      action: 'seek',
      positionMs: 0,
      revision: harness.playbackPanelMessages.at(-1)!.revision,
      expectedRevision: currentRevision + 1,
    })
    await waitUntil(
      () => panelErrors(harness).includes(staleRefusal),
      'the refused seek reaching the Learning replay panel',
      1_000,
    )

    // Act
    harness.service.playback({
      instanceId: harness.service.instanceId,
      studyId: harness.studyId,
      action: 'seek',
      positionMs: 100,
      expectedRevision: currentRevision,
    })
    await harness.controller.settle()

    // Assert
    assert.equal(panelErrors(harness).includes(staleRefusal), false)
    assert.equal(harness.controller.state().presentedMs, 100)
  } finally {
    await harness.close()
  }
})

// Value: protects=other panel failures keeping their status line, and one line per refused replay control; fails_when=every panel failure moves to the replay key, or the refusal is reported under both keys; why_new=Cycle 0036 R6; seam=none
test('a failed panel message that is not a replay control stays reported after the recording is opened again, and a refused seek is listed once', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.receivePlaybackPanel({
      type: 'understanding',
      understood: true,
      revision: harness.playbackPanelMessages.at(-1)!.revision + 100,
    })
    await waitUntil(
      () => panelErrors(harness).includes(STALE_VIEW_REFUSAL),
      'the stale understanding message reaching the panel',
      1_000,
    )
    await harness.reader.close()
    harness.receivePlaybackPanel({
      type: 'playback',
      action: 'seek',
      positionMs: 0,
      revision: harness.playbackPanelMessages.at(-1)!.revision,
      expectedRevision: harness.controller.state().revision,
    })
    await waitUntil(
      () => panelErrors(harness).includes(CLOSED_READER_REFUSAL),
      'the refused seek reaching the panel',
      1_000,
    )
    const refusalsWhileClosed = panelErrors(harness).filter(
      (error) => error === CLOSED_READER_REFUSAL,
    ).length

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await waitUntil(
      () => harness.controller.state().readiness === 'ready',
      'the reopened recording',
      2_000,
    )

    // Assert
    assert.equal(refusalsWhileClosed, 1)
    assert.equal(panelErrors(harness).includes(CLOSED_READER_REFUSAL), false)
    assert.equal(panelErrors(harness).includes(STALE_VIEW_REFUSAL), true)
  } finally {
    await harness.close()
  }
})

// Value: protects=a replay control sent from an outdated panel view being reported once and retired by the next accepted control; fails_when=the revision check, which runs before the playback branch, reports under the key a replay never clears; why_new=Cycle 0036 R6 (outside voice O2); seam=none
test('a replay control refused for an outdated panel view is listed once and is gone after the next accepted replay control', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.openBeforeStop()
    harness.receivePlaybackPanel({
      type: 'playback',
      action: 'seek',
      positionMs: 100,
      revision: harness.playbackPanelMessages.at(-1)!.revision + 100,
      expectedRevision: harness.controller.state().revision,
    })
    await waitUntil(
      () => panelErrors(harness).includes(STALE_VIEW_REFUSAL),
      'the outdated seek reaching the panel',
      1_000,
    )
    const refusals = panelErrors(harness).filter(
      (error) => error === STALE_VIEW_REFUSAL,
    ).length
    const presentedAfterRefusal = harness.controller.state().presentedMs

    // Act
    harness.receivePlaybackPanel({
      type: 'playback',
      action: 'seek',
      positionMs: 100,
      revision: harness.playbackPanelMessages.at(-1)!.revision,
      expectedRevision: harness.controller.state().revision,
    })
    await waitUntil(
      () => harness.controller.state().presentedMs === 100,
      'the accepted seek presenting its moment',
      2_000,
    )
    await harness.controller.settle()

    // Assert
    assert.equal(refusals, 1)
    assert.equal(presentedAfterRefusal, 0)
    assert.equal(panelErrors(harness).includes(STALE_VIEW_REFUSAL), false)
  } finally {
    await harness.close()
  }
})

// Value: protects=a replay control refused during a pending reader change being reported once and retired when replay works again; fails_when=the idle check, which runs before the playback branch, reports under the key a replay never clears; why_new=Cycle 0036 R6 (outside voice O2); seam=none
test('a play sent from the Learning replay panel while the reader is closing is listed once and is gone after the recording is opened again', async () => {
  // Arrange: Close is waiting for the editor to stop the historical session.
  const harness = await recordedReaderHarness(true, true)
  let releaseDisposal = (): void => {}
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const disposal = harness.holdHistoricalDebugDisposal()
    releaseDisposal = disposal.release
    const closing = harness.reader.close()
    await disposal.started
    harness.receivePlaybackPanel({
      type: 'playback',
      action: 'play',
      revision: harness.playbackPanelMessages.at(-1)!.revision,
      expectedRevision: harness.controller.state().revision,
    })
    await waitUntil(
      () => panelErrors(harness).includes(PENDING_CHANGE_REFUSAL),
      'the refused play reaching the panel',
      1_000,
    )
    const refusals = panelErrors(harness).filter(
      (error) => error === PENDING_CHANGE_REFUSAL,
    ).length
    disposal.release()
    await closing

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await waitUntil(
      () => harness.controller.state().readiness === 'ready',
      'the reopened recording',
      2_000,
    )

    // Assert
    assert.equal(refusals, 1)
    assert.equal(panelErrors(harness).includes(PENDING_CHANGE_REFUSAL), false)
    assert.equal(harness.controller.state().mode, 'paused')
  } finally {
    releaseDisposal()
    await harness.close()
  }
})

// Value: protects=the Learning replay panel dropping a closed-reader refusal once an agent reopens the recording through playback control; fails_when=only the editor's own open command retires the refusal, so a recording reloaded through the service keeps showing it; why_new=every other replay-control test reopens through openRecording, which retires the refusal before the load starts; seam=none
test('a replay control refused on a closed reader is no longer shown in the Learning replay panel once an agent opens the recording again', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    harness.receivePlaybackPanel({
      type: 'playback',
      action: 'seek',
      positionMs: 0,
      revision: harness.playbackPanelMessages.at(-1)!.revision,
      expectedRevision: harness.controller.state().revision,
    })
    await waitUntil(
      () => panelErrors(harness).includes(CLOSED_READER_REFUSAL),
      'the refused seek reaching the Learning replay panel',
      1_000,
    )

    // Act
    harness.service.playback({
      instanceId: harness.service.instanceId,
      studyId: harness.studyId,
      action: 'open',
      expectedRevision: harness.controller.state().revision,
    })
    await harness.controller.settle()
    await waitUntil(
      () => harness.controller.state().readiness === 'ready',
      'the recording reopened by the agent',
      2_000,
    )

    // Assert
    assert.equal(panelErrors(harness).includes(CLOSED_READER_REFUSAL), false)
    assert.equal(harness.reader.inspect().opened, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=a refused replay control leaving the panel once the learner's next live-run action succeeds; fails_when=the refusal sits under a key that only a replay event retires, so it stays listed through a later live run; why_new=the replay-control tests retire the refusal through replay events only, and base retired it on any successful live action; seam=none
// Regression proof: fails at a75942d (panel replay failures moved from the `control` key to `replay-control`, which a live-run action does not retire), passes on origin/main dceea3f.
test('a replay control refused on a closed reader is no longer shown in the Learning replay panel once a later live-run action succeeds', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.close()
    harness.receivePlaybackPanel({
      type: 'playback',
      action: 'seek',
      positionMs: 0,
      revision: harness.playbackPanelMessages.at(-1)!.revision,
      expectedRevision: harness.controller.state().revision,
    })
    await waitUntil(
      () => panelErrors(harness).includes(CLOSED_READER_REFUSAL),
      'the refused seek reaching the Learning replay panel',
      1_000,
    )
    harness.service.start({
      instanceId: harness.service.instanceId,
      profile: 'repository-browser',
      configuration: harness.configuration,
      key: randomUUID(),
    })
    const nextRun = [...harness.service.records.values()].at(-1)!
    await nextRun.preparation

    // Act
    await harness.reader.action('click')

    // Assert
    assert.equal(harness.runtimes.at(-1)!.dispatches, 1)
    assert.equal(panelErrors(harness).includes(CLOSED_READER_REFUSAL), false)
  } finally {
    await harness.close()
  }
})

// Value: protects=the summary and transport of a recording of this session's own run showing no foreign error line; fails_when=the recording's study is selected before its item, so a reader update during the load pairs the study with the item shown before and reports "Selected item belongs to another configured article.", which nothing retires; why_new=native run of 2026-10-04 (the line stayed for as long as the recording was open, r-l1.json); seam=RecordingStore.read held, reader seams
test('opening the recording of this session’s own run while no study is selected shows no "another configured article" error during or after the load', async () => {
  // Arrange
  const harness = await recordedReaderHarness(true),
    seams = readerSeams(harness),
    read = RecordingStore.prototype.read
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  let releaseRead = (): void => {},
    readEntered = (): void => {}
  const readHeld = new Promise<void>((resolve) => {
      releaseRead = resolve
    }),
    readStarted = new Promise<void>((resolve) => {
      readEntered = resolve
    })
  RecordingStore.prototype.read = async function (
    this: RecordingStore,
    studyId,
  ) {
    readEntered()
    await readHeld
    return read.call(this, studyId)
  }
  try {
    seams.selectNoStudy()
    await harness.reader.openRecording(harness.studyId)
    await readStarted

    // Act: the reader updates its panes while the recording is still being read, as its timer and its panes' messages do.
    const updateFailures: string[] = []
    try {
      seams.reportPlaybackChange()
    } catch (error) {
      updateFailures.push(String(error))
    }
    await seams.refresh().catch((error: unknown) => {
      updateFailures.push(String(error))
    })
    const linesDuringLoad = seams.errorLines()
    releaseRead()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(updateFailures, [])
    assert.deepEqual(linesDuringLoad, [])
    assert.deepEqual(seams.errorLines(), [])
    assert.equal(harness.controller.state().readiness, 'ready')
  } finally {
    RecordingStore.prototype.read = read
    releaseRead()
    await harness.close()
  }
})

// Regression: Cycle0046 original85 — a native recording open leaves bottom Saved studies for Summary BODY.
// Found by /qa on 2026-10-13; report: https://github.com/laststance/codebook/blob/docs-archive-2026-10-20/docs/cycles/0046-carried-defects-of-cycle-0045.md#original85-recording-open-cause-confirmed-on-c40-2026-10-13
// Value: protects=bottom replay-control keyboard across recording entry; fails_when=native Summary reveal forces focus; why_new=DOM cases omit host focus commands; seam=existing view-focus port; no_claim=native input or pixel proof.
test('opening a recording while the bottom pane holds keyboard reveals Summary without taking that keyboard', async () => {
  // Arrange: both contributed views exist, and the general bottom pane reports its real input ownership.
  const harness = await recordedReaderHarness()
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.action('return-current')
    await harness.reader.open()
    // The replay's panel closed with the replay; the learner opened it again.
    await harness.editor.commands.executeCommand(
      'codebook.observedMoments.focus',
    )
    harness.receivePlaybackPanel({ type: 'pane-focus', focused: true })
    const commandsBefore = harness.viewFocusCommands.length

    // Act: the public recording loader enters the same existing bottom view.
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert: both native reveals preserve the input the bottom renderer already owns.
    assert.deepEqual(harness.viewFocusCommands.slice(commandsBefore), [
      { command: 'codebook.observedMoments.focus', preserveFocus: true },
      { command: 'codebook.learningSummary.focus', preserveFocus: true },
    ])
    assert.equal(harness.controller.state().readiness, 'ready')
  } finally {
    await harness.close()
  }
})

test('an explicit Summary entry still focuses Summary after a recording preserved the bottom keyboard', async () => {
  // Arrange
  const harness = await recordedReaderHarness()
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.receivePlaybackPanel({ type: 'pane-focus', focused: true })
    const commandsBefore = harness.viewFocusCommands.length

    // Act: a deliberate Summary command is a new learner choice.
    await harness.reader.showLearningSummary()

    // Assert
    assert.deepEqual(harness.viewFocusCommands.slice(commandsBefore), [
      { command: 'codebook.learningSummary.focus', preserveFocus: false },
    ])
  } finally {
    await harness.close()
  }
})

test('a hidden bottom pane never claims keyboard preservation for a later recording entry', async () => {
  // Arrange: a delayed focus report cannot make an invisible view an input owner.
  const harness = await recordedReaderHarness()
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    await harness.reader.action('return-current')
    await harness.reader.open()
    harness.hidePlaybackPanel()
    harness.receivePlaybackPanel({ type: 'pane-focus', focused: true })
    const commandsBefore = harness.viewFocusCommands.length

    // Act
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()

    // Assert: ordinary explicit entry retains its default native focus behavior.
    assert.deepEqual(harness.viewFocusCommands.slice(commandsBefore), [
      { command: 'codebook.observedMoments.focus', preserveFocus: false },
      { command: 'codebook.learningSummary.focus', preserveFocus: false },
    ])
  } finally {
    await harness.close()
  }
})

/**
 * Closes every tab of every editor group and leaves the one empty group the editor keeps, as View: Close All Editor Groups does; the recorded source tab and the Application tab go with the rest.
 * @param harness - The recorded-reader harness whose editor groups are closed.
 * @example await closeAllEditorGroups(harness)
 */
async function closeAllEditorGroups(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): Promise<void> {
  for (const tab of harness.groups.flatMap((group) => group.tabs))
    harness.closeTabByHand(tab)
  for (const group of harness.groups.slice(1))
    await harness.editor.window.tabGroups.close(group, true)
}

/**
 * Tells whether the recorded source is open as a tab and visible in a native text editor.
 * @param harness - The recorded-reader harness.
 * @returns `true` when the reader's current source URI has a tab and a visible editor.
 * @example isRecordedSourceVisible(harness) // => true after the source was placed again
 */
function isRecordedSourceVisible(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): boolean {
  const sourceUri = harness.reader.inspect().sourceUri
  return (
    harness.groups
      .flatMap((group) => group.tabs)
      .some(
        (tab) => 'uri' in tab.input && tab.input.uri.toString() === sourceUri,
      ) &&
    harness.editor.window.visibleTextEditors.some(
      (editor) => editor.document.uri.toString() === sourceUri,
    )
  )
}

// Value: protects=the learner's Learning Outline click on the study after View: Close All Editor Groups: the click places the recorded source again at the clicked item's moment (100 ms), not at the moment the learner was reading (20 ms), and the replay plays, instead of "Recorded playback unavailable" with "no longer visible" that only Developer: Reload Window cleared (Cycle 0161 D2, native VS Code 1.149.0, 2 of 2); fails_when=the click counts as a background seek, protects the closed source tab as an input that must stay visible and fails with "Recorded source has not reached the matching native reader.", places the source but leaves the controller failed so the next seek does nothing, or re-presents the moment the learner was reading (20 ms) instead of seeking to the clicked item; no_claim=VS Code's own Close All Editor Groups (closeTabByHand per tab and a closed empty group stand in for it) and the pixels of the placed source; the fake editor puts the source in the group the presentation names
test('clicking a Learning Outline item after Close All Editor Groups places the recorded source again and the replay plays', async () => {
  // Arrange: a saved replay is read at 20 ms, where no item was recorded; then the learner closes every editor group. The clicked item lies at 100 ms, so the presented moment shows where the click lands.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 20,
    })
    await harness.controller.settle()
    await closeAllEditorGroups(harness)
    assert.equal(isRecordedSourceVisible(harness), false)

    // Act: the click on the item runs codebook.selectLearningItem, which calls select.
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()
    const afterClick = {
      readiness: harness.controller.state().readiness,
      presentedMs: harness.controller.state().presentedMs,
      reason: harness.controller.state().reason,
      errors: [...harness.reader.inspect().view!.errors],
      sourceVisible: isRecordedSourceVisible(harness),
    }
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 20,
    })
    await harness.controller.settle()

    // Assert: the moment is ready with its source visible, and the next move works.
    assert.deepEqual(afterClick, {
      readiness: 'ready',
      presentedMs: 100,
      reason: undefined,
      errors: [],
      sourceVisible: true,
    })
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal(harness.controller.state().presentedMs, 20)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's Open replay from the learning library after View: Close All Editor Groups: the open places the recorded source again at the saved moment and the replay plays; fails_when=the open reloads the recording, protects the closed source tab and ends in "Recorded playback unavailable" with the notice that names Codebook: Focus Captured Source; no_claim=the notification a failed open shows and VS Code's own Close All Editor Groups (closeTabByHand per tab and a closed empty group stand in for it)
test('opening the learning replay from the library after Close All Editor Groups places the recorded source again and the replay plays', async () => {
  // Arrange: a saved replay plays at its saved moment, then the learner closes every editor group.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    await closeAllEditorGroups(harness)

    // Act: the library's Open replay runs codebook.openLearningReplay.
    await harness.reader.openLearningReplay(harness.studyId)
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        presentedMs: harness.controller.state().presentedMs,
        reason: harness.controller.state().reason,
        errors: [...harness.reader.inspect().view!.errors],
        sourceVisible: isRecordedSourceVisible(harness),
      },
      {
        readiness: 'ready',
        presentedMs: 100,
        reason: undefined,
        errors: [],
        sourceVisible: true,
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's Open Study Workspace entry (the Activity Bar welcome button, codebook.openStudyWorkspace) after View: Close All Editor Groups: the entry presents the committed moment again with its recorded source placed, and the replay plays; fails_when=the entry re-presents the committed moment as a background return, protects the closed source tab and ends in "Recorded playback unavailable"; no_claim=the Activity Bar view and VS Code's own Close All Editor Groups (closeTabByHand per tab and a closed empty group stand in for it)
test('opening the Study workspace after Close All Editor Groups places the recorded source again and the replay plays', async () => {
  // Arrange: a saved replay plays at its saved moment, then the learner closes every editor group.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    await closeAllEditorGroups(harness)

    // Act: the entry runs codebook.openStudyWorkspace.
    await harness.reader.open()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        presentedMs: harness.controller.state().presentedMs,
        reason: harness.controller.state().reason,
        errors: [...harness.reader.inspect().view!.errors],
        sourceVisible: isRecordedSourceVisible(harness),
      },
      {
        readiness: 'ready',
        presentedMs: 100,
        reason: undefined,
        errors: [],
        sourceVisible: true,
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the line between a learner's open and a background move: the source a Learning Outline click placed again is closed by the learner a second time, and the seek that follows with no learner open (an agent's codebook_playback seek) is still refused with the sentence that names Codebook: Focus Captured Source; fails_when=the learner's first open leaves a standing permission, so a later background seek recreates the source the learner closed; no_claim=the agent's own route through the service (the controller's seek stands in for codebook_playback) and VS Code's own Close All Editor Groups (closeTabByHand per tab and a closed empty group stand in for it)
test('a background seek after the learner closed the source again is still refused although a Learning Outline click placed it before', async () => {
  // Arrange: the click placed the source again, then the learner closes only that tab.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    await closeAllEditorGroups(harness)
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()
    const sourceUri = harness.reader.inspect().sourceUri
    const sourceTab = harness.groups
      .flatMap((group) => group.tabs)
      .find(
        (tab) => 'uri' in tab.input && tab.input.uri.toString() === sourceUri,
      )
    assert.ok(sourceTab)
    harness.closeTabByHand(sourceTab)
    const showsBefore = harness.textDocumentShows().length

    // Act: a seek with no learner open.
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 20,
    })
    await harness.controller.settle()

    // Assert: the refusal precedes any native reveal and keeps the playhead where it was.
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        presentedMs: harness.controller.state().presentedMs,
        errors: [...harness.reader.inspect().view!.errors],
        shows: harness.textDocumentShows().slice(showsBefore).length,
      },
      {
        readiness: 'failed',
        presentedMs: 100,
        errors: [
          'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
        ],
        shows: 0,
      },
    )
  } finally {
    await harness.close()
  }
})

/**
 * Closes only the recorded source's tab, as the learner does with the tab's close button; the Application pane and the reader stay open.
 * @param harness - The recorded-reader harness whose source tab is closed.
 * @example closeRecordedSourceTab(harness)
 */
function closeRecordedSourceTab(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): void {
  const sourceUri = harness.reader.inspect().sourceUri
  const sourceTab = harness.groups
    .flatMap((group) => group.tabs)
    .find((tab) => 'uri' in tab.input && tab.input.uri.toString() === sourceUri)
  assert.ok(sourceTab)
  harness.closeTabByHand(sourceTab)
}

/**
 * Sends an agent's codebook_playback control through the service, at the controller's current revision, as the tool's handler does.
 * @param harness - The recorded-reader harness whose service takes the control.
 * @param input - The control: a seek with its position, or play, pause or open.
 * @returns The playback state the service answered.
 * @throws The service's refusal of the control.
 * @example sendAgentControl(harness, { action: 'seek', positionMs: 20 })
 */
function sendAgentControl(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
  input:
    | { action: 'seek'; positionMs: number }
    | { action: 'open' | 'play' | 'pause' },
) {
  return harness.service.playback({
    instanceId: harness.service.instanceId,
    studyId: harness.studyId,
    expectedRevision: harness.controller.state().revision,
    ...input,
  })
}

/**
 * Reads a saved replay at a moment, as the learner does before closing the source tab: opens the recording and seeks to the position.
 * @param harness - The recorded-reader harness.
 * @param positionMs - The moment to read; 100 ms is the recorded stop.
 * @example await readReplayAt(harness, 100)
 */
async function readReplayAt(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
  positionMs: number,
): Promise<void> {
  await harness.reader.openRecording(harness.studyId)
  await harness.controller.settle()
  harness.controller.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: harness.controller.state().revision,
    positionMs,
  })
  await harness.controller.settle()
}

/**
 * Reads what a learner sees of the replay after an open: the controller's state, the reader's own error lines and whether the recorded source is shown.
 * @param harness - The recorded-reader harness.
 * @returns The playback readiness, the presented moment, the failure reason, the reader's error lines and the source's visibility.
 * @example replayAfterOpen(harness) // => { readiness: 'ready', presentedMs: 100, reason: undefined, errors: [], sourceVisible: true }
 */
function replayAfterOpen(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
) {
  return {
    readiness: harness.controller.state().readiness,
    presentedMs: harness.controller.state().presentedMs,
    reason: harness.controller.state().reason,
    errors: [...harness.reader.inspect().view!.errors],
    sourceVisible: isRecordedSourceVisible(harness),
  }
}

// Value: protects=the learner's Open replay from the library after only the recorded source's tab was closed (decision O4): the open places the source again at the moment the learner was reading (100 ms) and the replay plays, as the README says; fails_when=the open finds the replay ready, queues nothing and leaves the source closed; no_claim=VS Code's own tab close button (closeTabByHand stands in for it) and the notification a failed open shows
test('opening the learning replay from the library after only the source tab was closed places the recorded source again', async () => {
  // Arrange: a saved replay is read at 100 ms, then the learner closes only the source tab.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    closeRecordedSourceTab(harness)
    assert.equal(isRecordedSourceVisible(harness), false)

    // Act: the library's Open replay runs codebook.openLearningReplay.
    await harness.reader.openLearningReplay(harness.studyId)
    await harness.controller.settle()

    // Assert
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'ready',
      presentedMs: 100,
      reason: undefined,
      errors: [],
      sourceVisible: true,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's Learning Outline click while a second learner open that queues nothing arrives before the click's presentation has read its learner mark (the library's Open replay of the same recording, sent while the click's presentation is held at its first await): the click's own presentation still places the closed source again at the clicked item's moment (100 ms); fails_when=the second open clears the click's learner mark before it knows whether it queued a request, so the click counts as a background seek and refuses with "The recorded source input is no longer visible"; no_claim=the library's whole Open replay (its first step, openRecording, is sent, since the command's wait for the result would wait for the held presentation), the held retirement of the shown stop's native state (the harness's hold; a real one is shorter) and VS Code's own tab close button (closeTabByHand stands in for it)
test('a second learner open that queues nothing keeps the Learning Outline click placing the recorded source again', async () => {
  // Arrange: a saved replay is read at 20 ms, then the learner closes only the source tab.
  const harness = await recordedReaderHarness(true, true)
  let releasePresentation = (): void => {}
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 20,
    })
    await harness.controller.settle()
    closeRecordedSourceTab(harness)
    const presentationRevisionBefore =
      harness.controller.state().presentationRevision

    // Act: the click queues its seek and its presentation waits; Open replay then finds the recording loading and queues nothing; only then the click's presentation goes on.
    const heldPresentation = harness.holdNextHistoricalDebugRetire()
    releasePresentation = heldPresentation.release
    const click = harness.reader.select('repository/interface/theme')
    await whenStepStarted(
      heldPresentation.started,
      "the Learning Outline click's presentation to reach the retirement of the shown stop's native state",
    )
    await harness.reader.openRecording(harness.studyId)
    heldPresentation.release()
    await click
    await harness.controller.settle()

    // Assert: the click's request was the only one, and its moment shows with its source.
    assert.deepEqual(
      {
        queuedRequests:
          harness.controller.state().presentationRevision -
          presentationRevisionBefore,
        ...replayAfterOpen(harness),
      },
      {
        queuedRequests: 1,
        readiness: 'ready',
        presentedMs: 100,
        reason: undefined,
        errors: [],
        sourceVisible: true,
      },
    )
  } finally {
    // A test that failed before the click's presentation was reached or released still frees the held presentation.
    releasePresentation()
    await harness.close()
  }
})

// Value: protects=the learner's Open replay and Open Study Workspace while the recorded source is shown: neither presents the moment again, so the replay is not rerun for nothing; fails_when=a learner's open re-presents the committed moment although its source is in front, which clears the frame and repaints it for every Open; no_claim=the frame's pixels (the controller's presentation revision stands for "nothing was queued") and the native tab model (the fake editor's tabs stand in for it)
test('opening the learning replay and the Study workspace while the recorded source is shown presents nothing again', async () => {
  // Arrange: a saved replay is read at 100 ms with its source in front.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    assert.equal(isRecordedSourceVisible(harness), true)
    const presentationRevisionBefore =
      harness.controller.state().presentationRevision

    // Act: the library's Open replay, then the entry Open Study Workspace.
    await harness.reader.openLearningReplay(harness.studyId)
    await harness.reader.open()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        queuedRequests:
          harness.controller.state().presentationRevision -
          presentationRevisionBefore,
        ...replayAfterOpen(harness),
      },
      {
        queuedRequests: 0,
        readiness: 'ready',
        presentedMs: 100,
        reason: undefined,
        errors: [],
        sourceVisible: true,
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the line between a learner's open and an agent's open after a refused move: an agent's seek was refused for the source tab the learner closed, and the agent's codebook_playback open that follows loads the recording again and still refuses to place that tab, with the sentence that names Codebook: Focus Captured Source; fails_when=the reload that a failed recording's open starts lets every load show its source (replayLoadAwaitingReady turns the guard off), so the agent's open recreates the tab the learner closed and the replay is ready beside it; no_claim=the agent's MCP transport (the service's playback handler, which the tool calls, is called directly) and VS Code's own tab close button (closeTabByHand stands in for it)
test('an agent opening the recording through codebook_playback after its seek was refused for the closed source tab still refuses to place that source again', async () => {
  // Arrange: a saved replay is read at 100 ms, the learner closes only the source tab, and an agent's seek is refused and leaves the replay failed.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)
    sendAgentControl(harness, { action: 'seek', positionMs: 20 })
    await harness.controller.settle()
    assert.equal(harness.controller.state().readiness, 'failed')

    // Act: the agent sends open for the same recording; the failed recording loads again.
    sendAgentControl(harness, { action: 'open' })
    await harness.controller.settle()

    // Assert: the source stays closed and the refusal is the existing one.
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'failed',
      presentedMs: undefined,
      reason:
        'Error: Recorded source has not reached the matching native reader.',
      errors: [
        'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
      ],
      sourceVisible: false,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=the line between a learner's open and the Wiki's evidence open after a refused move: an agent's seek was refused for the source tab the learner closed, and the Wiki's open of the same recording (origin repository) loads it again and still refuses to place that tab; fails_when=the reload lets every load show its source, so the Wiki's evidence open recreates the tab the learner closed; no_claim=the Wiki's own observation lookup (only the recording's open is made, with the Wiki's origin), the agent's MCP transport and VS Code's own tab close button (closeTabByHand stands in for it)
test('the Wiki opening the recording after a seek was refused for the closed source tab still refuses to place that source again', async () => {
  // Arrange: a saved replay is read at 100 ms, the learner closes only the source tab, and an agent's seek is refused and leaves the replay failed.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)
    sendAgentControl(harness, { action: 'seek', positionMs: 20 })
    await harness.controller.settle()
    assert.equal(harness.controller.state().readiness, 'failed')

    // Act: the Wiki opens the recording as the evidence of an observation.
    await harness.reader.openRecording(harness.studyId, undefined, 'repository')
    await harness.controller.settle()

    // Assert: the source stays closed and the refusal is the existing one.
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'failed',
      presentedMs: undefined,
      reason:
        'Error: Recorded source has not reached the matching native reader.',
      errors: [
        'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
      ],
      sourceVisible: false,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's way back after an agent's open was refused for the closed source tab: the learner's own Open replay of the same recording loads it again, places the source and plays; fails_when=the refusal of the agent's load stays on for the learner's load, so the learner's Open replay is refused too and only Developer: Reload Window clears it; no_claim=the notification a failed open shows and VS Code's own tab close button (closeTabByHand stands in for it)
test("the learner's Open replay after an agent's open was refused for the closed source tab places the source again", async () => {
  // Arrange: a saved replay is read at 100 ms, the learner closes only the source tab, and the agent's seek and then its open are refused.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)
    sendAgentControl(harness, { action: 'seek', positionMs: 20 })
    await harness.controller.settle()
    sendAgentControl(harness, { action: 'open' })
    await harness.controller.settle()
    assert.equal(harness.controller.state().readiness, 'failed')

    // Act: the library's Open replay runs codebook.openLearningReplay.
    await harness.reader.openLearningReplay(harness.studyId)
    await harness.controller.settle()

    // Assert
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'ready',
      presentedMs: 100,
      reason: undefined,
      errors: [],
      sourceVisible: true,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=Open Study Workspace after a move that the closed source tab refused: the entry presents the committed moment (100 ms) again with its source placed, and the next Play advances; fails_when=the entry restores the tab but leaves the replay failed (PlaybackController.reveal ignores a failed recording), so Play is refused with "Wait for matching presentation before playing."; no_claim=the Activity Bar view and VS Code's own tab close button (closeTabByHand stands in for it); the agent's MCP transport (the service's playback handler is called directly)
test('opening the Study workspace after a seek was refused for the closed source tab places the source again and the next Play advances', async () => {
  // Arrange: a saved replay is read at 100 ms, the learner closes only the source tab, and an agent's seek is refused and leaves the replay failed.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)
    sendAgentControl(harness, { action: 'seek', positionMs: 20 })
    await harness.controller.settle()
    assert.equal(harness.controller.state().readiness, 'failed')

    // Act: the entry runs codebook.openStudyWorkspace, then Play starts.
    await harness.reader.open()
    await harness.controller.settle()
    const afterOpen = replayAfterOpen(harness)
    let playRefusal: string | undefined
    try {
      sendAgentControl(harness, { action: 'play' })
    } catch (error) {
      playRefusal = String(error)
    }
    await waitUntil(
      () =>
        (harness.controller.state().presentedMs ?? 0) > 100 ||
        harness.controller.state().readiness === 'failed',
      'Play advances past the committed moment or fails',
      2_000,
    )

    // Assert: the moment is ready with its source before Play, and Play moves the playhead on.
    assert.deepEqual(afterOpen, {
      readiness: 'ready',
      presentedMs: 100,
      reason: undefined,
      errors: [],
      sourceVisible: true,
    })
    assert.equal(playRefusal, undefined)
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal(harness.controller.state().mode, 'playing')
    // gstack-timing-ok: the playhead passes 100 ms only through the controller's own ticks, and waitUntil above polls for that outcome within a budget; no elapsed time is asserted
    assert.equal((harness.controller.state().presentedMs ?? 0) > 100, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=Play over a segment whose frame and stop stay the same after the learner closed only the source tab: the first tick is refused with the sentence that names Codebook: Focus Captured Source, Play stops and the playhead stays at the committed moment (100 ms); fails_when=a tick whose frame and stop are unchanged skips its presentation, so the source's check never runs and the playhead advances past 100 ms with the replay ready beside a closed source; no_claim=VS Code's own tab close button (closeTabByHand stands in for it) and the pace of the ticks (the controller's own interval runs on the real clock; the test waits for the first tick's outcome)
test('playing the replay after only the source tab was closed stops at the first tick with the refusal and keeps the playhead', async () => {
  // Arrange: a saved replay is read at 100 ms, the stop whose recorded pause runs on with the same frame, then the learner closes only the source tab.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)

    // Act: Play starts and the controller's first tick presents the next moment of the same stop.
    sendAgentControl(harness, { action: 'play' })
    await waitUntil(
      () =>
        harness.controller.state().readiness === 'failed' ||
        (harness.controller.state().presentedMs ?? 0) > 100,
      'the first Play tick is presented or refused',
      2_000,
    )
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      { mode: harness.controller.state().mode, ...replayAfterOpen(harness) },
      {
        mode: 'paused',
        readiness: 'failed',
        presentedMs: 100,
        reason:
          'Error: Recorded source has not reached the matching native reader.',
        errors: [
          'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
        ],
        sourceVisible: false,
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner's Open replay while an agent's seek is still loading and the source tab is closed: the seek is refused, and the open that was answered with nothing queued presents the committed moment (100 ms) again with its source placed, so the learner is told no failure; fails_when=the open queues nothing behind the loading seek, the seek fails on the closed source and "Codebook could not open the learning replay" is shown for the learner's own open; no_claim=the agent's MCP transport (the service's playback handler is called directly), the held seek (the harness holds the retirement of the shown stop's native state; a real read is slower) and VS Code's own tab close button (closeTabByHand stands in for it)
test("the learner's Open replay while an agent's seek is loading places the source again after the seek is refused and shows no failure", async () => {
  // Arrange: a saved replay is read at 100 ms, the learner closes only the source tab, and an agent's seek to 20 ms waits in its presentation.
  const harness = await recordedReaderHarness(true, true)
  let releaseSeek = (): void => {}
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)
    const heldSeek = harness.holdNextHistoricalDebugRetire()
    releaseSeek = heldSeek.release
    sendAgentControl(harness, { action: 'seek', positionMs: 20 })
    await whenStepStarted(
      heldSeek.started,
      "the agent's seek to reach the retirement of the shown stop's native state",
    )
    const learnerOpenSent = whenNextOpenCommandIsSent(harness)

    // Act: the library's Open replay finds the seek loading and queues nothing; then the seek leaves its hold and is refused.
    const opening = harness.reader.openLearningReplay(harness.studyId)
    // The opening's rejection is observed from its start, so a failure before the open command is sent fails the wait below instead of surfacing later; `await opening` rethrows it.
    opening.catch(() => undefined)
    await learnerOpenSent
    heldSeek.release()
    await opening
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      { ...replayAfterOpen(harness), notices: harness.errorMessages },
      {
        readiness: 'ready',
        presentedMs: 100,
        reason: undefined,
        errors: [],
        sourceVisible: true,
        notices: [],
      },
    )
  } finally {
    // A test that failed before the learner's open was sent still frees the held seek.
    releaseSeek()
    await harness.close()
  }
})

// Value: protects=the learner's closing of the source tab after a Learning Outline click: the tab was shown when the learner clicked, and the learner closes it while the click's source is still loading; the click's presentation is refused with the sentence that names Codebook: Focus Captured Source and does not recreate the tab; fails_when=every request of a learner counts as placing, so the recheck after the source I/O admits the return and showTextDocument recreates the tab the learner just closed; no_claim=the click's own routing (select is called, which the command codebook.selectLearningItem calls), the held source (the harness holds the native document open; a real one is slower) and VS Code's own tab close button (closeTabByHand stands in for it)
test('a source tab the learner closes while a Learning Outline click is loading its source stays closed', async () => {
  // Arrange: a saved replay is read at 20 ms with its source in front; the click's source open is held.
  const harness = await recordedReaderHarness(true, true)
  let releaseSource = (): void => {}
  try {
    await readReplayAt(harness, 20)
    const heldSource = harness.holdNextSource({
      uri: harness.reader.inspect().sourceUri!,
    })
    releaseSource = heldSource.release

    // Act: the learner clicks the item recorded at 100 ms, closes the source tab while its source loads, and the load ends.
    const click = harness.reader.select('repository/interface/theme')
    await whenStepStarted(
      heldSource.started,
      "the Learning Outline click's source to start opening",
    )
    closeRecordedSourceTab(harness)
    heldSource.release()
    await click
    await harness.controller.settle()

    // Assert: the refusal keeps the playhead at the moment the learner was reading, with the source closed.
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'failed',
      presentedMs: 20,
      reason:
        'Error: Recorded source has not reached the matching native reader.',
      errors: [
        'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
      ],
      sourceVisible: false,
    })
  } finally {
    // A test that failed before the held source was released (the closed tab was not found, for one) still frees it.
    releaseSource()
    await harness.close()
  }
})

// Value: protects=the Learning summary's own tab for the learner whose first Open replay finds a replay that an agent opened already, with the chat in front of the secondary side bar and the replay shown with its source: the learner's Open replay queues nothing to present, yet it gives the summary its tab (once per profile), brings the bottom controls and the summary to the front; fails_when=the open that finds the recording ready and its source shown ends before any summary step, so the summary stays behind the chat and the profile never moves it; no_claim=the real placement (the harness fakes vscode.moveViews, so green proves only the command and its argument) and the agent's MCP transport (the service's playback handler is called directly)
test("the learner's first Open replay of a replay an agent opened with the chat in front gives the Learning summary its own tab and brings it forward", async () => {
  // Arrange: a fresh profile; the reader is closed, the chat has the keyboard, and an agent opens the saved replay, which leaves the summary behind the chat.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.close()
    harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
    harness.leaveEmptyGroup(1)
    harness.focusMutableDraft('actions.ts', 1)
    harness.focusChatInSecondarySideBar()
    sendAgentControl(harness, { action: 'open' })
    await harness.controller.settle()
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.deepEqual(harness.moveViewsCalls(), [])
    const presentationRevisionBefore =
      harness.controller.state().presentationRevision
    const focusCommandsBefore = harness.viewFocusCommands.length

    // Act: the library's Open replay runs codebook.openLearningReplay.
    await harness.reader.openLearningReplay(harness.studyId)
    await harness.controller.settle()

    // Assert: nothing was presented again, the summary got its tab and both views were brought to the front.
    assert.deepEqual(
      {
        queuedRequests:
          harness.controller.state().presentationRevision -
          presentationRevisionBefore,
        moves: harness.moveViewsCalls(),
        focused: harness.viewFocusCommands.slice(focusCommandsBefore),
      },
      {
        queuedRequests: 0,
        moves: [
          {
            viewIds: ['codebook.learningSummary'],
            destinationId: 'workbench.view.extension.codebookLearningSide',
          },
        ],
        focused: [
          { command: 'codebook.observedMoments.focus', preserveFocus: false },
          { command: 'codebook.learningSummary.focus', preserveFocus: false },
        ],
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the line between a learner's open and the Wiki's evidence open: after View: Close All Editor Groups the Wiki's open of the same recording (origin repository) still refuses to recreate the source the learner closed, with the sentence that names Codebook: Focus Captured Source, and keeps the playhead; fails_when=the learner's placing open is extended to every open, so the Wiki's evidence open places the closed source again; no_claim=the Wiki's own observation lookup and seek (only the recording's open is made, with the Wiki's origin) and VS Code's own Close All Editor Groups (closeTabByHand per tab and a closed empty group stand in for it)
test('the Wiki opening the recording after Close All Editor Groups still refuses to place the closed source again', async () => {
  // Arrange: a saved replay is read at 100 ms, then the learner closes every editor group.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    await closeAllEditorGroups(harness)

    // Act: the Wiki opens the recording as the evidence of an observation.
    await harness.reader.openRecording(harness.studyId, undefined, 'repository')
    await harness.controller.settle()

    // Assert: the source stays closed and the refusal is the existing one.
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'failed',
      presentedMs: 100,
      reason:
        'Error: Recorded source has not reached the matching native reader.',
      errors: [
        'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
      ],
      sourceVisible: false,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=the line between a learner's open and an agent's open: after View: Close All Editor Groups an agent's entry of the Study workspace (codebook_presentation, codebook_playback open) still refuses to recreate the source the learner closed, with the sentence that names Codebook: Focus Captured Source, and keeps the playhead; fails_when=the learner's placing open is extended to every entry, so an agent's entry places the closed source again; no_claim=the agent's own route through the service (the reader's open with the agent flag stands in for it) and VS Code's own Close All Editor Groups (closeTabByHand per tab and a closed empty group stand in for it)
test('an agent entering the Study workspace after Close All Editor Groups still refuses to place the closed source again', async () => {
  // Arrange: a saved replay is read at 100 ms, then the learner closes every editor group.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    await closeAllEditorGroups(harness)

    // Act: an agent's entry opens the reader.
    await harness.reader.open(undefined, 'study', false, true)
    await harness.controller.settle()

    // Assert: the source stays closed and the refusal is the existing one.
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'failed',
      presentedMs: 100,
      reason:
        'Error: Recorded source has not reached the matching native reader.',
      errors: [
        'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
      ],
      sourceVisible: false,
    })
  } finally {
    await harness.close()
  }
})

/** How long a test waits for a step it has set up and expects within milliseconds (the controller's answer to an open command, the end of a released read); a longer wait only delays the failure of a step that never comes. */
const STEP_REACHED_TIMEOUT_MS = 5_000

/**
 * Resolves once the playback controller has accepted its next open command, however it was sent (a learner's Open replay, an agent's open or the reader's own retry); every later command goes through the same wrapper unchanged.
 * @param harness - The recorded-reader harness whose controller is watched.
 * @returns A promise that settles after the controller's answer to the next open command.
 * @throws When no open command reached the controller within {@link STEP_REACHED_TIMEOUT_MS}, for an open that ended or was refused before sending one, so the test fails there instead of waiting forever with its held load.
 * @example const learnerOpenSent = whenNextOpenCommandIsSent(harness); const opening = harness.reader.openLearningReplay(harness.studyId); opening.catch(() => undefined); await learnerOpenSent
 */
async function whenNextOpenCommandIsSent(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): Promise<void> {
  let wasOpenCommandSent = false
  const sendCommand = harness.controller.command.bind(harness.controller)
  harness.controller.command = (input) => {
    const state = sendCommand(input)
    if (input.action === 'open') wasOpenCommandSent = true
    return state
  }
  await waitUntil(
    () => wasOpenCommandSent,
    "the controller's answer to the next open command",
    STEP_REACHED_TIMEOUT_MS,
  )
}

/**
 * Waits within {@link STEP_REACHED_TIMEOUT_MS} until a step the test holds has been entered, so a step that is never reached fails the test there and names itself, instead of leaving the test waiting for ever with its other holds.
 * @param started - The `started` receipt of a harness hold (`holdNextHistoricalDebugRetire()`, `holdNextSource()` and the like), or a promise that a replaced `RecordingStore.read` settles when it is entered.
 * @param description - The step that is expected to be entered, as the timeout names it after "Timed out waiting for".
 * @returns A promise that settles once the step was entered.
 * @throws {@link WaitTimeoutError} when the step was not entered within the bound, for a click, seek or open that never reached the step the test holds.
 * @example const held = harness.holdNextSource({ uri }); const click = harness.reader.select(id); await whenStepStarted(held.started, "the click's source to start opening")
 */
async function whenStepStarted(
  started: Promise<void>,
  description: string,
): Promise<void> {
  let wasStarted = false
  void started.then(() => {
    wasStarted = true
  })
  await waitUntil(() => wasStarted, description, STEP_REACHED_TIMEOUT_MS)
}

// Value: protects=the learner's Open replay while an agent's open is reloading a recording that a refused seek left failed with the source tab closed: the reload is refused for the closed source, and the learner's open, which found it loading, loads the recording again, places the source and shows the moment the learner was reading (100 ms) with no failure told; fails_when=the learner's retry finds no committed moment to present, because the agent's open cleared it, and does nothing, so the replay stays failed with no moment and "Codebook could not open the learning replay" is shown for the learner's own open; no_claim=the agent's MCP transport (the service's playback handler is called directly), the held reload (the harness holds the retirement of the shown stop's native state; a real read is slower) and VS Code's own tab close button (closeTabByHand stands in for it)
test("the learner's Open replay while an agent's reload is loading loads the recording again for the learner after the reload is refused for the closed source tab", async () => {
  // Arrange: a saved replay is read at 100 ms, the learner closes only the source tab, an agent's seek is refused, and the agent's open reloads the recording and waits in its presentation.
  const harness = await recordedReaderHarness(true, true)
  let releaseReload = (): void => {}
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)
    sendAgentControl(harness, { action: 'seek', positionMs: 20 })
    await harness.controller.settle()
    assert.equal(harness.controller.state().readiness, 'failed')
    const heldReload = harness.holdNextHistoricalDebugRetire()
    releaseReload = heldReload.release
    sendAgentControl(harness, { action: 'open' })
    await whenStepStarted(
      heldReload.started,
      "the agent's open to reach the retirement of the shown stop's native state",
    )
    assert.equal(harness.controller.state().readiness, 'loading')
    const learnerOpenSent = whenNextOpenCommandIsSent(harness)

    // Act: the library's Open replay finds the reload loading and queues nothing; then the reload leaves its hold and is refused for the closed source.
    const opening = harness.reader.openLearningReplay(harness.studyId)
    // The opening's rejection is observed from its start, so a failure before the open command is sent fails the wait below instead of surfacing later; `await opening` rethrows it.
    opening.catch(() => undefined)
    await learnerOpenSent
    heldReload.release()
    await opening
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      { ...replayAfterOpen(harness), notices: harness.errorMessages },
      {
        readiness: 'ready',
        presentedMs: 100,
        reason: undefined,
        errors: [],
        sourceVisible: true,
        notices: [],
      },
    )
  } finally {
    // A test that failed before the learner's open was sent still frees the held reload.
    releaseReload()
    await harness.close()
  }
})

// Value: protects=the learner's closing of the source tab after a Learning Outline click that follows a failed move: the move failed for a reason other than the source (the tab stayed shown), the learner clicks an item, closes the tab while the click's source is loading, and the click's presentation is refused with the sentence that names Codebook: Focus Captured Source and does not recreate the tab; fails_when=a failed moment counts as a source the click found gone, so the click's presentation places the source again after the learner closed it; no_claim=the click's own routing (select is called, which the command codebook.selectLearningItem calls), the cause of the failed move (the held historical presentation is rejected, which stands in for a native Run and Debug failure), the held source (the harness holds the native document open; a real one is slower) and VS Code's own tab close button (closeTabByHand stands in for it)
test('a source tab the learner closes while a Learning Outline click is loading its source stays closed after an earlier move failed with the source shown', async () => {
  // Arrange: a saved replay is read at 20 ms, an agent's seek to the recorded stop fails while the source tab stays shown, and the click's source open is held.
  const harness = await recordedReaderHarness(true, true)
  let releasePresentation = (): void => {}
  let releaseSource = (): void => {}
  try {
    await readReplayAt(harness, 20)
    const heldPresentation = harness.holdHistoricalDebugPresentation(true)
    releasePresentation = heldPresentation.release
    sendAgentControl(harness, { action: 'seek', positionMs: 100 })
    await whenStepStarted(
      heldPresentation.started,
      "the agent's seek to reach the presentation of the recorded stop",
    )
    heldPresentation.reject(new Error('The recorded stop could not be shown.'))
    await harness.controller.settle()
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        presentedMs: harness.controller.state().presentedMs,
        sourceVisible: isRecordedSourceVisible(harness),
      },
      { readiness: 'failed', presentedMs: 20, sourceVisible: true },
    )
    const heldSource = harness.holdNextSource({
      uri: harness.reader.inspect().sourceUri!,
    })
    releaseSource = heldSource.release

    // Act: the learner clicks the item recorded at 100 ms, closes the source tab while its source loads, and the load ends.
    const click = harness.reader.select('repository/interface/theme')
    await whenStepStarted(
      heldSource.started,
      "the Learning Outline click's source to start opening",
    )
    closeRecordedSourceTab(harness)
    heldSource.release()
    await click
    await harness.controller.settle()

    // Assert: the refusal keeps the playhead at the moment the learner was reading, with the source closed.
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'failed',
      presentedMs: 20,
      reason:
        'Error: Recorded source has not reached the matching native reader.',
      errors: [
        'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
      ],
      sourceVisible: false,
    })
  } finally {
    // A test that failed before the held presentation was rejected or the held source was released (the closed tab was not found, for one) still frees both.
    releasePresentation()
    releaseSource()
    await harness.close()
  }
})

/**
 * Leaves the reader as the Learning summary's own-tab tests need it: closed, with the chat in front of the secondary side bar, and an agent's open of the saved replay shown with its source, which leaves the summary behind the chat.
 * @param harness - The recorded-reader harness.
 * @example await openReplayAnAgentOpenedWithChatInFront(harness)
 */
async function openReplayAnAgentOpenedWithChatInFront(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): Promise<void> {
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}] })
  harness.leaveEmptyGroup(1)
  harness.focusMutableDraft('actions.ts', 1)
  harness.focusChatInSecondarySideBar()
  sendAgentControl(harness, { action: 'open' })
  await harness.controller.settle()
  assert.equal(harness.controller.state().readiness, 'ready')
  assert.deepEqual(harness.moveViewsCalls(), [])
}

// Value: protects=the learner's first Open replay of a replay an agent opened, clicked while another window still has the desktop focus: the open waits for the Codebook work window to gain the focus, as an open that loads the recording does, and then gives the Learning summary its own tab and brings it forward; fails_when=the open returns at once because the window is unfocused, so the summary stays behind the chat and the learner's click shows nothing; no_claim=the real placement (the harness fakes vscode.moveViews, so green proves only the command and its argument), the desktop focus itself (changeWindowFocus stands in for the editor's window state) and the agent's MCP transport (the service's playback handler is called directly)
test("the learner's Open replay of a replay an agent opened waits for the work window's focus and then gives the Learning summary its own tab and brings it forward", async () => {
  // Arrange: an agent opened the saved replay with the chat in front, and another window has the desktop focus.
  const harness = await recordedReaderHarness(true, true)
  try {
    await openReplayAnAgentOpenedWithChatInFront(harness)
    const focusCommandsBefore = harness.viewFocusCommands.length
    harness.changeWindowFocus(false)
    const unfocusedReadsBefore = harness.unfocusedWindowReads()

    // Act: the library's Open replay runs codebook.openLearningReplay, and the work window gains the focus while it waits.
    const opening = harness.reader.openLearningReplay(harness.studyId)
    await waitUntil(
      () => harness.unfocusedWindowReads() > unfocusedReadsBefore,
      'the open reads the work window focus',
      2_000,
    )
    harness.changeWindowFocus(true)
    await opening
    await harness.controller.settle()

    // Assert: the summary got its tab and both views were brought to the front.
    assert.deepEqual(
      {
        moves: harness.moveViewsCalls(),
        focused: harness.viewFocusCommands.slice(focusCommandsBefore),
      },
      {
        moves: [
          {
            viewIds: ['codebook.learningSummary'],
            destinationId: 'workbench.view.extension.codebookLearningSide',
          },
        ],
        focused: [
          { command: 'codebook.observedMoments.focus', preserveFocus: false },
          { command: 'codebook.learningSummary.focus', preserveFocus: false },
        ],
      },
    )
  } finally {
    harness.changeWindowFocus(true)
    await harness.close()
  }
})

// Value: protects=the learner's first Open replay of a replay an agent opened while another window keeps the desktop focus for good: after ten seconds the open is refused with the window to click and the control to choose again, shown as a notification and written to Output › Codebook as one open:recording entry, as the README says; fails_when=the open returns at once without waiting and without any notice, so the learner's click shows nothing and the summary stays behind the chat; no_claim=the real ten seconds (a faked clock passes them), the placement of the summary (nothing is moved on a refusal) and the desktop focus itself (changeWindowFocus stands in for the editor's window state)
test(
  "the learner's Open replay of a replay an agent opened is refused after ten seconds with the window to click while another window keeps the desktop focus",
  { timeout: 30_000 },
  async (context) => {
    // Arrange: an agent opened the saved replay with the chat in front, and another window keeps the desktop focus.
    const harness = await recordedReaderHarness(true, true)
    const logged: CodebookDiagnostic[] = []
    harness.reader.diagnostics = {
      log: (entry) => logged.push(entry),
      show: () => undefined,
    }
    try {
      await openReplayAnAgentOpenedWithChatInFront(harness)
      harness.changeWindowFocus(false)
      enableFakeClock(context)

      // Act: the library's Open replay runs; the ten seconds for the work window's focus pass on the faked clock.
      const opening = harness.reader.openLearningReplay(harness.studyId).then(
        () => 'completed',
        (error: unknown) => String(error),
      )
      await advanceClockUntilSettled(context, opening, 40_000)
      resetFakeClock(context)

      // Assert: the command ends without rejecting, the editor shows the reason and the Output entry names the study; the summary stays where it was.
      assert.deepEqual(
        {
          outcome: await opening,
          notices: harness.errorMessages,
          outputEntries: logged.map((entry) => [entry.surface, entry.studyId]),
          moves: harness.moveViewsCalls(),
        },
        {
          outcome: 'completed',
          notices: [
            'Codebook could not open the learning replay: Focus the Codebook work window before reading the learning summary: another window kept the desktop focus for 10 s. Click in this editor window, then choose Open replay again.',
          ],
          outputEntries: [['open:recording', harness.studyId]],
          moves: [],
        },
      )
    } finally {
      resetFakeClock(context)
      harness.changeWindowFocus(true)
      await harness.close()
    }
  },
)

/**
 * Saves a second recording in the harness's workspace, as a second run that the learner stops, so a test can have an agent open another study.
 * @param harness - The recorded-reader harness whose service records the second run.
 * @returns The second recording's study id, which differs from the harness's own.
 * @example const otherStudyId = await recordSecondStudy(harness)
 */
async function recordSecondStudy(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
): Promise<string> {
  harness.service.start({
    instanceId: harness.service.instanceId,
    profile: 'repository-browser',
    configuration: harness.configuration,
    key: randomUUID(),
  })
  const otherRecord = [...harness.service.records.values()].at(-1)!
  await otherRecord.preparation
  assert.ok(otherRecord.recording)
  otherRecord.recording.frame({
    bytes: harness.png,
    elapsedMs: 20,
    kind: 'stream',
  })
  harness.clock(1_100)
  await harness.reader.action('click')
  harness.clock(1_200)
  await harness.reader.action('stop')
  return otherRecord.recording.header.studyId
}

// Value: protects=the learner's Open replay while a Learning Outline click that found the source tab shown is still loading, before its presentation read the source, after the learner closed that tab: the click's presentation is refused for the closed tab, and the open, which the controller answered with nothing queued, presents the committed moment (20 ms) again with its source placed and no failure told; fails_when=the open registers no retry because the loading request is the learner's own, so the click is refused, the tab is never placed again and "Codebook could not open the learning replay" is shown for the learner's open; no_claim=the click's own routing (select is called, which the command codebook.selectLearningItem calls), the held presentation (the harness holds the retirement of the shown stop's native state; a real read is slower), the moment the click aimed at (100 ms; the retry presents the committed one) and VS Code's own tab close button (closeTabByHand stands in for it)
test("the learner's Open replay while a Learning Outline click that found the source shown is loading places the source again after the learner closed its tab", async () => {
  // Arrange: a saved replay is read at 20 ms with its source in front; the click's presentation is held before it reads its source, and the learner closes the source tab while it waits.
  const harness = await recordedReaderHarness(true, true)
  let releasePresentation = (): void => {}
  try {
    await readReplayAt(harness, 20)
    const heldPresentation = harness.holdNextHistoricalDebugRetire()
    releasePresentation = heldPresentation.release
    const click = harness.reader.select('repository/interface/theme')
    await whenStepStarted(
      heldPresentation.started,
      "the Learning Outline click's presentation to reach the retirement of the shown stop's native state",
    )
    closeRecordedSourceTab(harness)
    const learnerOpenSent = whenNextOpenCommandIsSent(harness)

    // Act: the library's Open replay finds the click loading and queues nothing; then the click's presentation goes on and is refused for the closed tab.
    const opening = harness.reader.openLearningReplay(harness.studyId)
    // The opening's rejection is observed from its start, so a failure before the open command is sent fails the wait below instead of surfacing later; `await opening` rethrows it.
    opening.catch(() => undefined)
    await learnerOpenSent
    heldPresentation.release()
    await click
    await opening
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      { ...replayAfterOpen(harness), notices: harness.errorMessages },
      {
        readiness: 'ready',
        presentedMs: 20,
        reason: undefined,
        errors: [],
        sourceVisible: true,
        notices: [],
      },
    )
  } finally {
    // A test that failed before the learner's open was sent still frees the held presentation.
    releasePresentation()
    await harness.close()
  }
})

// Value: protects=the Learning summary of the study that a learner's Open replay asked for while the work window had no desktop focus: an agent opens another recording during the wait, and the learner's request ends without bringing the other study's summary to the front or moving it into its own tab; fails_when=the request checks only that a summary is shown after the focus returns, so it reveals the other study's summary with the permission the learner gave to the first one; no_claim=the real placement (the harness fakes vscode.moveViews, so green proves only that no command ran), the desktop focus itself (changeWindowFocus stands in for the editor's window state) and the agent's MCP transport (the service's playback handler is called directly)
test("the learner's Open replay waiting for the work window's focus reveals nothing when an agent opens another recording meanwhile", async () => {
  // Arrange: a second recording is saved; an agent opened the first with the chat in front, and another window has the desktop focus.
  const harness = await recordedReaderHarness(true, true)
  try {
    const otherStudyId = await recordSecondStudy(harness)
    await openReplayAnAgentOpenedWithChatInFront(harness)
    const focusCommandsBefore = harness.viewFocusCommands.length
    harness.changeWindowFocus(false)
    const unfocusedReadsBefore = harness.unfocusedWindowReads()
    const opening = harness.reader.openLearningReplay(harness.studyId)
    await waitUntil(
      () => harness.unfocusedWindowReads() > unfocusedReadsBefore,
      'the open reads the work window focus',
      2_000,
    )

    // Act: an agent opens the second recording while the open waits, and the work window gains the focus.
    harness.service.playback({
      instanceId: harness.service.instanceId,
      studyId: otherStudyId,
      expectedRevision: harness.controller.state().revision,
      action: 'open',
    })
    harness.changeWindowFocus(true)
    await opening
    await harness.controller.settle()

    // Assert: the second recording is shown, and no summary was moved or brought to the front for the first.
    assert.deepEqual(
      {
        shownStudyIsSecond: harness.controller.state().studyId === otherStudyId,
        readiness: harness.controller.state().readiness,
        moves: harness.moveViewsCalls(),
        focused: harness.viewFocusCommands.slice(focusCommandsBefore),
      },
      {
        shownStudyIsSecond: true,
        readiness: 'ready',
        moves: [],
        focused: [],
      },
    )
  } finally {
    harness.changeWindowFocus(true)
    await harness.close()
  }
})

// Value: protects=the Learning summary of the replay position that a learner's Open replay asked for while the work window had no desktop focus: an agent seeks the same recording during the wait, and the learner's request ends without bringing the summary to the front or moving it into its own tab; fails_when=the request checks only the study after the focus returns, so a control that arrived during the wait does not end it and the summary comes to the front under the agent's newer seek; no_claim=the real placement (the harness fakes vscode.moveViews, so green proves only that no command ran), the desktop focus itself (changeWindowFocus stands in for the editor's window state) and the agent's MCP transport (the service's playback handler is called directly)
test("the learner's Open replay waiting for the work window's focus reveals nothing when an agent seeks the replay meanwhile", async () => {
  // Arrange: an agent opened the saved replay with the chat in front, and another window has the desktop focus.
  const harness = await recordedReaderHarness(true, true)
  try {
    await openReplayAnAgentOpenedWithChatInFront(harness)
    const focusCommandsBefore = harness.viewFocusCommands.length
    harness.changeWindowFocus(false)
    const unfocusedReadsBefore = harness.unfocusedWindowReads()
    const opening = harness.reader.openLearningReplay(harness.studyId)
    await waitUntil(
      () => harness.unfocusedWindowReads() > unfocusedReadsBefore,
      'the open reads the work window focus',
      2_000,
    )

    // Act: an agent seeks the replay while the open waits, and the work window gains the focus.
    sendAgentControl(harness, { action: 'seek', positionMs: 20 })
    harness.changeWindowFocus(true)
    await opening
    await harness.controller.settle()

    // Assert: the seek is shown, and no summary was moved or brought to the front for the open.
    assert.deepEqual(
      {
        presentedMs: harness.controller.state().presentedMs,
        moves: harness.moveViewsCalls(),
        focused: harness.viewFocusCommands.slice(focusCommandsBefore),
      },
      { presentedMs: 20, moves: [], focused: [] },
    )
  } finally {
    harness.changeWindowFocus(true)
    await harness.close()
  }
})

// Value: protects=the Learning summary for the learner whose Open replay finds an agent's load of the same recording still reading, with the Study workspace open already: the controller takes the open as a duplicate and queues nothing, yet once the agent's load is ready the summary gets its own tab (once per profile) and comes to the front with the bottom controls; fails_when=the open returns at once because no summary composition exists while the load reads, so the agent's load leaves the summary behind the chat and the learner's click shows nothing; no_claim=the real placement (the harness fakes vscode.moveViews, so green proves only the command and its argument), the held read (a real read is slower) and the agent's MCP transport (the service's playback handler is called directly)
test("the learner's Open replay while an agent's load of the same recording is still reading brings the Learning summary forward once the load is ready", async () => {
  // Arrange: the Study workspace is open with the chat in front; an agent opens the saved replay, and its read of the recording is held.
  const harness = await recordedReaderHarness(true, true)
  const read = RecordingStore.prototype.read
  let releaseRead = (): void => {}
  let readEntered = (): void => {}
  const readHeld = new Promise<void>((resolve) => {
    releaseRead = resolve
  })
  const readStarted = new Promise<void>((resolve) => {
    readEntered = resolve
  })
  RecordingStore.prototype.read = async function (
    this: RecordingStore,
    studyId,
  ) {
    readEntered()
    await readHeld
    return read.call(this, studyId)
  }
  try {
    await harness.reader.open()
    harness.focusChatInSecondarySideBar()
    sendAgentControl(harness, { action: 'open' })
    await whenStepStarted(
      readStarted,
      "the agent's open to reach RecordingStore.read",
    )
    const focusCommandsBefore = harness.viewFocusCommands.length
    const learnerOpenSent = whenNextOpenCommandIsSent(harness)

    // Act: the library's Open replay finds the load reading and queues nothing; then the read ends and the load commits its moment.
    const opening = harness.reader.openLearningReplay(harness.studyId)
    // The opening's rejection is observed from its start, so a failure before the open command is sent fails the wait below instead of surfacing later; `await opening` rethrows it.
    opening.catch(() => undefined)
    await learnerOpenSent
    releaseRead()
    await opening
    await harness.controller.settle()

    // Assert: the replay is ready, the summary got its tab and both views were brought to the front.
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        moves: harness.moveViewsCalls(),
        focused: harness.viewFocusCommands.slice(focusCommandsBefore),
      },
      {
        readiness: 'ready',
        moves: [
          {
            viewIds: ['codebook.learningSummary'],
            destinationId: 'workbench.view.extension.codebookLearningSide',
          },
        ],
        focused: [
          { command: 'codebook.observedMoments.focus', preserveFocus: false },
          { command: 'codebook.learningSummary.focus', preserveFocus: false },
        ],
      },
    )
  } finally {
    RecordingStore.prototype.read = read
    releaseRead()
    await harness.close()
  }
})

// Value: protects=the Learning summary of a learner's Open replay that found an agent's load of the same recording reading, when that load fails and the open's own retry loads the recording again: the retry's own entry brings the summary forward once, and the first request, whose control revision the retry replaced, adds no second reveal; fails_when=the first request ignores the revision change after the wait and reveals the summary again, so the views are focused twice and the summary is moved twice; no_claim=the real placement (the harness fakes vscode.moveViews, so green proves only the commands and their arguments), the held read (a real read is slower), the read's failure (a thrown error stands in for an unreadable recording file) and the agent's MCP transport (the service's playback handler is called directly)
test("the learner's Open replay behind an agent's load that fails reads the recording again and brings the Learning summary forward once", async () => {
  // Arrange: the Study workspace is open with the chat in front; an agent opens the saved replay, and its first read is held and then fails.
  const harness = await recordedReaderHarness(true, true)
  const read = RecordingStore.prototype.read
  let releaseFirstRead = (): void => {}
  let firstReadEntered = (): void => {}
  const firstReadHeld = new Promise<void>((resolve) => {
    releaseFirstRead = resolve
  })
  const firstReadStarted = new Promise<void>((resolve) => {
    firstReadEntered = resolve
  })
  let reads = 0
  RecordingStore.prototype.read = async function (
    this: RecordingStore,
    studyId,
  ) {
    reads++
    if (reads > 1) return read.call(this, studyId)
    firstReadEntered()
    await firstReadHeld
    throw new Error('The recording could not be read.')
  }
  try {
    await harness.reader.open()
    harness.focusChatInSecondarySideBar()
    sendAgentControl(harness, { action: 'open' })
    await whenStepStarted(
      firstReadStarted,
      "the agent's open to reach its first RecordingStore.read",
    )
    const focusCommandsBefore = harness.viewFocusCommands.length
    const learnerOpenSent = whenNextOpenCommandIsSent(harness)

    // Act: the library's Open replay finds the load reading and queues nothing; then the read fails and the open's retry loads the recording again.
    const opening = harness.reader.openLearningReplay(harness.studyId)
    // The opening's rejection is observed from its start, so a failure before the open command is sent fails the wait below instead of surfacing later; `await opening` rethrows it.
    opening.catch(() => undefined)
    await learnerOpenSent
    releaseFirstRead()
    await opening
    await harness.controller.settle()

    // Assert: the second read succeeded, and the summary got its tab and both views came to the front once.
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        reads,
        notices: harness.errorMessages,
        moves: harness.moveViewsCalls(),
        focused: harness.viewFocusCommands
          .slice(focusCommandsBefore)
          .filter((focus) => !focus.preserveFocus),
      },
      {
        readiness: 'ready',
        reads: 2,
        notices: [],
        moves: [
          {
            viewIds: ['codebook.learningSummary'],
            destinationId: 'workbench.view.extension.codebookLearningSide',
          },
        ],
        focused: [
          { command: 'codebook.observedMoments.focus', preserveFocus: false },
          { command: 'codebook.learningSummary.focus', preserveFocus: false },
        ],
      },
    )
  } finally {
    RecordingStore.prototype.read = read
    releaseFirstRead()
    await harness.close()
  }
})

// Value: protects=the learner's Recording entry (the Study pane's Recording tab, which calls openRecording) behind an agent's load of the same recording that outlasts the bounded wait: the entry ends without an error and without a notice, and brings no summary forward for a replay that is not ready; fails_when=the bounded wait's timeout is not told from a cancelled entry, so the entry rejects with "Timed out waiting for the replay frame" for a load that is still running; no_claim=the real half minute (the faked clock passes it), the held read (a real read is slower), the Recording tab's own routing (openRecording is called, which the tab's message calls) and the agent's MCP transport (the service's playback handler is called directly)
test(
  "the learner's Recording entry behind an agent's load that outlasts the bounded wait ends without an error, a notice or a summary",
  { timeout: 60_000 },
  async (context) => {
    // Arrange: the Study workspace is open with the chat in front; an agent opens the saved replay, and its read of the recording never ends.
    const harness = await recordedReaderHarness(true, true)
    const read = RecordingStore.prototype.read
    let releaseRead = (): void => {}
    let readEntered = (): void => {}
    const readHeld = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    const readStarted = new Promise<void>((resolve) => {
      readEntered = resolve
    })
    RecordingStore.prototype.read = async function (
      this: RecordingStore,
      studyId,
    ) {
      readEntered()
      await readHeld
      return read.call(this, studyId)
    }
    try {
      await harness.reader.open()
      harness.focusChatInSecondarySideBar()
      sendAgentControl(harness, { action: 'open' })
      await whenStepStarted(
        readStarted,
        "the agent's open to reach RecordingStore.read",
      )
      const focusCommandsBefore = harness.viewFocusCommands.length
      enableFakeClock(context)

      // Act: the Recording entry finds the load reading; the bounded wait passes on the faked clock.
      const opening = harness.reader.openRecording(harness.studyId).then(
        () => 'completed',
        (error: unknown) => String(error),
      )
      await advanceClockUntilSettled(context, opening, 100_000)
      resetFakeClock(context)

      // Assert: the entry ended quietly while the load still reads, and nothing was moved or brought to the front.
      assert.deepEqual(
        {
          outcome: await opening,
          readiness: harness.controller.state().readiness,
          notices: harness.errorMessages,
          moves: harness.moveViewsCalls(),
          focused: harness.viewFocusCommands.slice(focusCommandsBefore),
        },
        {
          outcome: 'completed',
          readiness: 'loading',
          notices: [],
          moves: [],
          focused: [],
        },
      )
    } finally {
      resetFakeClock(context)
      RecordingStore.prototype.read = read
      releaseRead()
      await harness.close()
    }
  },
)

// Value: protects=an agent's open of a recording whose source tab the learner closed, when the Application pane is covered and uncovered before the load commits a moment: the restarted load is still the agent's, so it refuses to place the closed source with the sentence that names Codebook: Focus Captured Source; fails_when=the load that the uncover restarts has lost the agent's mark and loads as the learner's own, which places the source tab the learner closed and shows the replay ready beside it; no_claim=the Application pane's own cover and uncover (the controller's hide and reveal, which its visibility handler calls, stand in for them), the held read (a real read is slower), the agent's MCP transport (the service's playback handler is called directly) and VS Code's own tab close button (closeTabByHand stands in for it)
test("an agent's open whose load restarts after the Application pane was covered and uncovered still refuses to place the source tab the learner closed", async () => {
  // Arrange: a saved replay is read at 100 ms, the learner closes only the source tab, and an agent's seek is refused; the first read of the agent's open is held.
  const harness = await recordedReaderHarness(true, true)
  const read = RecordingStore.prototype.read
  let releaseFirstRead = (): void => {}
  let firstReadEntered = (): void => {}
  const firstReadHeld = new Promise<void>((resolve) => {
    releaseFirstRead = resolve
  })
  const firstReadStarted = new Promise<void>((resolve) => {
    firstReadEntered = resolve
  })
  let reads = 0
  let wasFirstReadFinished = false
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)
    sendAgentControl(harness, { action: 'seek', positionMs: 20 })
    await harness.controller.settle()
    assert.equal(harness.controller.state().readiness, 'failed')
    RecordingStore.prototype.read = async function (
      this: RecordingStore,
      studyId,
    ) {
      reads++
      if (reads === 1) {
        firstReadEntered()
        await firstReadHeld
        // The cancelled first read's own end is observable: settle() waits for the current load, not for this read.
        try {
          return await read.call(this, studyId)
        } finally {
          wasFirstReadFinished = true
        }
      }
      return read.call(this, studyId)
    }
    sendAgentControl(harness, { action: 'open' })
    await whenStepStarted(
      firstReadStarted,
      "the agent's open to reach its first RecordingStore.read",
    )

    // Act: the pane is covered while the load reads, then uncovered, which starts the load again; the first read ends late.
    harness.controller.hide()
    harness.controller.reveal()
    await harness.controller.settle()
    releaseFirstRead()
    await waitUntil(
      () => wasFirstReadFinished,
      'the first read of the covered load to end',
      STEP_REACHED_TIMEOUT_MS,
    )
    await harness.controller.settle()

    // Assert: the source stays closed and the refusal is the existing one.
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'failed',
      presentedMs: undefined,
      reason:
        'Error: Recorded source has not reached the matching native reader.',
      errors: [
        'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
      ],
      sourceVisible: false,
    })
  } finally {
    RecordingStore.prototype.read = read
    releaseFirstRead()
    await harness.close()
  }
})

// Value: protects=the learner's Open Study Workspace entry after only the recorded source's tab was closed (decision O4): the entry places the source again at the moment the learner was reading (100 ms) and the replay plays, as the README says; fails_when=the entry skips the reveal because the Application pane is still shown and refuses with "The recorded source input is no longer visible"; no_claim=the Activity Bar view and VS Code's own tab close button (closeTabByHand stands in for it)
test('opening the Study workspace after only the source tab was closed places the recorded source again', async () => {
  // Arrange: a saved replay is read at 100 ms, then the learner closes only the source tab.
  const harness = await recordedReaderHarness(true, true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    harness.controller.command({
      action: 'seek',
      studyId: harness.studyId,
      expectedRevision: harness.controller.state().revision,
      positionMs: 100,
    })
    await harness.controller.settle()
    closeRecordedSourceTab(harness)
    assert.equal(isRecordedSourceVisible(harness), false)

    // Act: the entry runs codebook.openStudyWorkspace.
    await harness.reader.open()
    await harness.controller.settle()

    // Assert
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'ready',
      presentedMs: 100,
      reason: undefined,
      errors: [],
      sourceVisible: true,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=the line between a learner's Reload and a later agent seek: the learner's Reload failed at its first frame (the controller kept the recording's data), the learner then closes the source tab, and the agent's seek to a readable frame (20 ms) is still refused with the sentence that names Codebook: Focus Captured Source, so the tab stays closed; fails_when=the failed Reload's permission to place the source (the load was the learner's) outlives that load, so the agent's seek recreates the tab the learner closed and the replay is ready beside it; no_claim=the agent's MCP transport (the service's playback handler, which the tool calls, is called directly), the Reload button's pane (action('reload-recording') stands in for it), VS Code's own tab close button (closeTabByHand stands in for it) and the real unreadable frame (a throwing RecordingStore.readFrame stands in for it)
test("an agent's seek after the learner's Reload failed at its first frame still refuses to place the source tab the learner closed", async () => {
  // Arrange: a saved replay is read at 100 ms, then the learner's Reload fails because the frame cannot be read; the recording's data stays in the controller.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 100)
    const recordings = harness.reader['recordings']!
    const read = recordings.read.bind(recordings),
      readFrame = recordings.readFrame.bind(recordings)
    // The recording's index reads cleanly; only the frame that the controller reads for the first moment is gone.
    let framesUnreadable = false
    recordings.read = async (studyId) => {
      const index = await read(studyId)
      framesUnreadable = true
      return index
    }
    recordings.readFrame = async (studyId, hash, expectedVersion) => {
      if (framesUnreadable) throw new Error('The recorded frame is unreadable.')
      return readFrame(studyId, hash, expectedVersion)
    }
    await harness.reader.action('reload-recording')
    await harness.controller.settle()
    // The Reload ended failed at the unreadable frame, as the controller reports it.
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        reason: harness.controller.state().reason,
      },
      {
        readiness: 'failed',
        reason: 'Error: The recorded frame is unreadable.',
      },
    )
    // The frame is readable again, and the learner closes only the source tab.
    framesUnreadable = false
    closeRecordedSourceTab(harness)
    const showsBefore = harness.textDocumentShows().length

    // Act: the agent seeks to a moment whose frame can be read.
    sendAgentControl(harness, { action: 'seek', positionMs: 20 })
    await harness.controller.settle()

    // Assert: the refusal precedes any native reveal, and the source stays closed.
    assert.deepEqual(
      {
        ...replayAfterOpen(harness),
        shows: harness.textDocumentShows().slice(showsBefore).length,
      },
      {
        readiness: 'failed',
        presentedMs: undefined,
        reason:
          'Error: Recorded source has not reached the matching native reader.',
        errors: [
          'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
        ],
        sourceVisible: false,
        shows: 0,
      },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the line between the Wiki's evidence visit and the learner's closing of the source tab while the visit loads: the visit re-enters the Study with its retained layout receipt, the learner closes the recorded source's tab while the source's document is still loading, and the visit does not recreate that tab (no new native show of the source); fails_when=a layout receipt switches the closed-tab check off for the whole render, so the visit's showTextDocument places the source tab the learner just closed; no_claim=the Wiki's own article (the harness's fixture Wiki tab stands in for it), the native layout of a real Return to Wiki (the harness's two-row layout and its Return stand in for it) and VS Code's own tab close button (closeTabByHand stands in for it)
test('a Wiki recording visit re-entering with its layout receipt does not recreate the source tab the learner closes while the source loads', async () => {
  // Arrange: a first Wiki recording visit and its Return to Wiki leave the replay and its layout receipt behind, with the Wiki holding the keyboard.
  const harness = await articleRecordingLayoutHarness(true)
  let releaseSource = (): void => {}
  try {
    await harness.openRepositoryWiki()
    await harness.reader.openRepositoryEvidence(
      harness.binding,
      true,
      undefined,
      harness.origin,
    )
    await harness.controller.settle()
    await harness.reader.action('return-wiki')
    await harness.controller.settle()
    const sourceUri = harness.reader.inspect().sourceUri
    assert.ok(sourceUri)
    const sourceDocument = harness.holdNextSource({ uri: sourceUri })
    releaseSource = sourceDocument.release
    const showsBefore = harness.textDocumentShows().length

    // Act: the learner presses View recording in the Wiki again and closes the source's tab while its document is loading.
    const visit = harness.reader
      .openRepositoryEvidence(harness.binding, true, undefined, harness.origin)
      .then(
        () => 'opened',
        (error: unknown) => String(error),
      )
    await whenStepStarted(
      sourceDocument.started,
      "the Wiki recording visit's source document to start opening",
    )
    closeRecordedSourceTab(harness)
    sourceDocument.release()
    const outcome = await visit
    await harness.controller.settle()

    // Assert: the visit fails, the reader names the existing refusal, and no native show placed the source again.
    assert.deepEqual(
      {
        outcome,
        errors: [...harness.reader.inspect().view!.errors],
        sourceVisible: isRecordedSourceVisible(harness),
        shows: harness.textDocumentShows().slice(showsBefore).length,
      },
      {
        outcome: 'Error: Exact recorded observation could not be presented.',
        errors: [
          'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
        ],
        sourceVisible: false,
        shows: 0,
      },
    )
  } finally {
    // A test that failed before the held source was released (the closed tab was not found, for one) still frees it.
    releaseSource()
    await harness.close()
  }
})

// Value: protects=Open Study Workspace after an agent's seek and then its open were both refused for the source tab the learner closed: the failed replay holds no committed moment, and the learner's entry loads the recording again as the learner's own open, places the source at the moment the learner was reading (100 ms) and the next Play advances; fails_when=the entry's retry returns at a failed recording that holds no committed moment (PlaybackController.reveal finds no presented bundle), so the replay stays failed, loads nothing and Play is refused with "Wait for matching presentation before playing."; no_claim=the Activity Bar view and VS Code's own tab close button (closeTabByHand stands in for it); the agent's MCP transport (the service's playback handler is called directly)
test("opening the Study workspace after an agent's open was refused for the closed source tab loads the recording again, places the source and the next Play advances", async () => {
  // Arrange: a saved replay is read at 100 ms, the learner closes only the source tab, and the agent's seek and then its open are refused, which leaves no committed moment.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)
    sendAgentControl(harness, { action: 'seek', positionMs: 20 })
    await harness.controller.settle()
    sendAgentControl(harness, { action: 'open' })
    await harness.controller.settle()
    assert.equal(harness.controller.state().readiness, 'failed')
    assert.equal(harness.controller.state().presentedMs, undefined)

    // Act: the entry runs codebook.openStudyWorkspace, then Play starts.
    await harness.reader.open()
    await harness.controller.settle()
    const afterOpen = replayAfterOpen(harness)
    let playRefusal: string | undefined
    try {
      sendAgentControl(harness, { action: 'play' })
    } catch (error) {
      playRefusal = String(error)
    }
    await waitUntil(
      () =>
        (harness.controller.state().presentedMs ?? 0) > 100 ||
        harness.controller.state().readiness === 'failed',
      'Play advances past the committed moment or fails',
      2_000,
    )

    // Assert: the moment is ready with its source before Play, and Play moves the playhead on.
    assert.deepEqual(afterOpen, {
      readiness: 'ready',
      presentedMs: 100,
      reason: undefined,
      errors: [],
      sourceVisible: true,
    })
    assert.equal(playRefusal, undefined)
    assert.equal(harness.controller.state().readiness, 'ready')
    assert.equal(harness.controller.state().mode, 'playing')
    // gstack-timing-ok: the playhead passes 100 ms only through the controller's own ticks, and waitUntil above polls for that outcome within a budget; no elapsed time is asserted
    assert.equal((harness.controller.state().presentedMs ?? 0) > 100, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the line between a learner's open and an agent's open of the recording that is ready on screen after the learner closed only its source tab: the agent's codebook_playback open presents the committed moment (100 ms) again through the background rules, is refused for the closed tab with the sentence that names Codebook: Focus Captured Source, and does not recreate the tab; fails_when=the same-study open answers ready without presenting anything (PlaybackController.command returns early although the source is not shown), so the agent reads a ready replay beside a hidden source and no refusal is ever raised; no_claim=the agent's MCP transport (the service's playback handler is called directly) and VS Code's own tab close button (closeTabByHand stands in for it)
test('an agent opening the ready recording through codebook_playback after only its source tab was closed is refused for the closed tab and does not place it again', async () => {
  // Arrange: a saved replay is read at 100 ms, then the learner closes only the source tab; nothing failed yet.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)
    assert.equal(harness.controller.state().readiness, 'ready')

    // Act: the agent sends open for the recording it can read as ready.
    sendAgentControl(harness, { action: 'open' })
    await harness.controller.settle()

    // Assert: the committed moment was presented again, the refusal is the existing one, and the source stays closed.
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'failed',
      presentedMs: 100,
      reason:
        'Error: Recorded source has not reached the matching native reader.',
      errors: [
        'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
      ],
      sourceVisible: false,
    })
  } finally {
    await harness.close()
  }
})

// Value: protects=the line between a learner's open and the Wiki's evidence open of the recording that is ready on screen after the learner closed only its source tab: the Wiki's open of the same recording (origin repository) presents the committed moment (100 ms) again through the background rules, is refused for the closed tab and does not recreate it; fails_when=the same-study open answers ready without presenting anything, so the Wiki reads a ready replay beside a hidden source; no_claim=the Wiki's own observation lookup (only the recording's open is made, with the Wiki's origin) and VS Code's own tab close button (closeTabByHand stands in for it)
test('the Wiki opening the ready recording after only its source tab was closed is refused for the closed tab and does not place it again', async () => {
  // Arrange: a saved replay is read at 100 ms, then the learner closes only the source tab; nothing failed yet.
  const harness = await recordedReaderHarness(true, true)
  try {
    await readReplayAt(harness, 100)
    closeRecordedSourceTab(harness)
    assert.equal(harness.controller.state().readiness, 'ready')

    // Act: the Wiki opens the recording as the evidence of an observation.
    await harness.reader.openRecording(harness.studyId, undefined, 'repository')
    await harness.controller.settle()

    // Assert
    assert.deepEqual(replayAfterOpen(harness), {
      readiness: 'failed',
      presentedMs: 100,
      reason:
        'Error: Recorded source has not reached the matching native reader.',
      errors: [
        'Error: The recorded source input is no longer visible. Run Codebook: Focus Captured Source (Focus source in the Study pane) to reopen it.',
      ],
      sourceVisible: false,
    })
  } finally {
    await harness.close()
  }
})

/**
 * Opens a saved replay beside Cursor's Agent chat part, as the learner has it before View: Close All Editor Groups: Cursor 3.30.14's model (an emptied first group closes when a group is added above it; a show goes into the main editor's last active group while the chat has the keyboard), the replay read at a moment, and the chat part standing with its tab.
 * @param positionMs - The moment to read; 100 ms is the recorded stop, 20 ms lies between recorded stops.
 * @returns The harness and the chat part's handle.
 * @example const { harness, chat } = await cursorReplayBesideAgentChat(100)
 */
async function cursorReplayBesideAgentChat(positionMs: number) {
  const harness = await recordedReaderHarness(true, true)
  harness.useHostAppName('Cursor')
  harness.closeEmptiedGroupAtInsertion()
  harness.redirectShowsBesideChatToLastActiveGroup()
  await harness.reader.close()
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  const chat = harness.addSeparateEditorPart()
  harness.leaveEmptyGroup(1)
  await readReplayAt(harness, positionMs)
  return { harness, chat }
}

/**
 * Closes every tab of the main editor and every group but the one the editor keeps, as View: Close All Editor Groups does, and leaves Cursor's Agent chat part with its tab and the keyboard in its input, where the learner's click into the Learning Outline finds it.
 * @param harness - The harness {@link cursorReplayBesideAgentChat} made.
 * @param chat - The chat part's handle.
 * @example await closeAllEditorGroupsBesideAgentChat(harness, chat)
 */
async function closeAllEditorGroupsBesideAgentChat(
  harness: Awaited<ReturnType<typeof cursorReplayBesideAgentChat>>['harness'],
  chat: Awaited<ReturnType<typeof cursorReplayBesideAgentChat>>['chat'],
): Promise<void> {
  const mainTabs = harness.groups
    .filter((group) => !group.tabs.includes(chat.tab))
    .flatMap((group) => group.tabs)
  await harness.editor.window.tabGroups.close(mainTabs, true)
  // The editor closes a main group its last tab left empty, unless the group is locked (workbench.editor.closeEmptyGroups).
  for (const group of harness.groups.filter(
    (candidate) =>
      !candidate.tabs.includes(chat.tab) &&
      !candidate.tabs.length &&
      !candidate.locked,
  ))
    await harness.editor.window.tabGroups.close(group, true)
  chat.focusTab()
}

/**
 * Lists what each editor group holds, in column order, so a test compares the whole layout.
 * @param harness - The harness whose groups are listed.
 * @returns One entry per group: its column and its tab labels.
 * @example editorGroupTabs(harness) // => [{ column: 1, tabs: ['codebook · Recorded application'] }]
 */
function editorGroupTabs(
  harness: Awaited<ReturnType<typeof recordedReaderHarness>>,
) {
  return harness.groups.map((group) => ({
    column: group.viewColumn,
    tabs: group.tabs.map((tab) => tab.label),
  }))
}

for (const moment of [
  { name: 'a recorded stop', positionMs: 100 },
  { name: 'a moment between recorded stops', positionMs: 20 },
]) {
  // Value: protects=the learner's Learning Outline click in Cursor after View: Close All Editor Groups, with the Agent chat holding the keyboard: the replay's Application pane comes back in a group of its own and the recorded source in a group below it, so the application stays in view (Cycle 0161 native, Cursor 3.32.25: "Recorded application is covered by another tab", the two tabs in ONE group); fails_when=the replay's new Application group is the main editor's only group and the last one active, so Cursor shows the source in front of the Application in that group (the harness's redirect of shows beside the chat) and the pane is covered; no_claim=VS Code's own Close All Editor Groups and Cursor's Agent part (the tabs are closed through the editor's group close, and the chat part stands with its tab); the pixels of the placed source
  test(`in Cursor, clicking a Learning Outline item at ${moment.name} after Close All Editor Groups places the recorded source below the Application, not over it`, async () => {
    // Arrange: a saved replay is read beside Cursor's Agent chat part, then the learner closes every editor group and the chat input has the keyboard.
    const { harness, chat } = await cursorReplayBesideAgentChat(
      moment.positionMs,
    )
    try {
      await closeAllEditorGroupsBesideAgentChat(harness, chat)

      // Act: the click runs codebook.selectLearningItem, which calls select; the item lies at the recorded stop (100 ms).
      await harness.reader.select('repository/interface/theme')
      await harness.controller.settle()

      // Assert: the Application is alone in its group, the source stands in a group of its own, and the replay is ready at the clicked moment.
      assert.deepEqual(editorGroupTabs(harness), [
        { column: 1, tabs: ['codebook · Recorded application'] },
        { column: 2, tabs: ['Captured-source.mts'] },
        { column: 3, tabs: ['New Agent'] },
      ])
      assert.deepEqual(
        {
          readiness: harness.controller.state().readiness,
          presentedMs: harness.controller.state().presentedMs,
          reason: harness.controller.state().reason,
          errors: [...harness.reader.inspect().view!.errors],
          sourceVisible: isRecordedSourceVisible(harness),
        },
        {
          readiness: 'ready',
          presentedMs: 100,
          reason: undefined,
          errors: [],
          sourceVisible: true,
        },
      )
    } finally {
      await harness.close()
    }
  })
}

// Value: protects=the next recorded stop after a Learning Outline click in Cursor that followed View: Close All Editor Groups: the replay moves on (the Study pane's seek, as |▶ sends it) and is not stopped with "Application ownership changed"; fails_when=the click put the source in front of the Application in the Application's own group, so the pane is covered, the replay must reveal it again for the next frame, and the reveal refuses to cover the tab that is in front (assertApplicationReveal) and stops the playback (Cycle 0161 native, Cursor 3.32.25, step 4); no_claim=the Study pane's own button (the pane's seek message is delivered to the reader) and Cursor's own report of the covered pane (notifyViewState stands in for it)
test('in Cursor, the next recorded stop after a Learning Outline click that followed Close All Editor Groups plays and is not refused for the Application pane', async () => {
  // Arrange: the click after Close All Editor Groups has placed the replay again, and Cursor has reported the Application pane's view state.
  const { harness, chat } = await cursorReplayBesideAgentChat(20)
  try {
    await closeAllEditorGroupsBesideAgentChat(harness, chat)
    await harness.reader.select('repository/interface/theme')
    await harness.controller.settle()
    harness
      .nativePanels()
      .find((panel) => panel.kind === 'codebook.scopedBrowser')
      ?.notifyViewState()
    await harness.controller.settle()

    // Act: |▶ seeks to the next recorded stop from the Study pane.
    harness.receiveContext({
      type: 'playback',
      action: 'seek',
      positionMs: 228,
      revision: harness.reader.inspect().view!.revision,
      expectedRevision: harness.controller.state().revision,
    })
    await waitUntil(
      () =>
        harness.controller.state().presentedMs === 228 ||
        harness.controller.state().readiness === 'failed',
      'the seek to the next recorded stop presented or failed',
      2_000,
    )
    await harness.controller.settle()

    // Assert
    assert.deepEqual(
      {
        readiness: harness.controller.state().readiness,
        presentedMs: harness.controller.state().presentedMs,
        reason: harness.controller.state().reason,
      },
      { readiness: 'ready', presentedMs: 228, reason: undefined },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner who watches several browser recordings and starts the editor again: each comes back where they left it; fails_when=the place of a recording is lost because another one was watched after it, or because it was opened once more in between, or a recording nobody moved takes the place of one; why_new=review of 0.2.198, Replay acceptance 4: only the recording watched last was remembered, and opening it again counted as Codebook's own opening; seam=the fake editor and runtime of recordedReaderHarness
test('each of two recordings opens after a restart where the learner left it, whichever was watched last', async (context) => {
  // Arrange: the first stops stand at 100 ms and at 1,100 ms; the learner goes to other moments.
  const harness = await recordedReaderHarness(true, true)
  context.after(() => harness.close())
  const otherStudyId = await recordSecondStudy(harness)
  const { controller } = harness
  const openedAt = async (
    reader: typeof harness.reader,
    studyId: string,
  ): Promise<number | undefined> => {
    await reader.openRecording(studyId)
    await harness.service.playbackController!.settle()
    return harness.service.playbackController!.state().presentedMs
  }
  const goTo = async (studyId: string, positionMs: number): Promise<void> => {
    controller.command({
      action: 'seek',
      studyId,
      expectedRevision: controller.state().revision,
      positionMs,
    })
    await controller.settle()
  }

  // Act: the first is moved, the other one only watched, the first opened again and left there.
  const usual = await openedAt(harness.reader, harness.studyId)
  await goTo(harness.studyId, 700)
  await openedAt(harness.reader, otherStudyId)
  const again = await openedAt(harness.reader, harness.studyId)
  await harness.reader.dispose()
  const second = harness.createReader()
  context.after(() => second.dispose())
  await second.attach(harness.service)
  const afterReopen = await openedAt(second, harness.studyId)
  // Now the other one is moved and is the last one watched.
  const otherUsual = await openedAt(second, otherStudyId)
  const moved = harness.service.playbackController!
  moved.command({
    action: 'seek',
    studyId: otherStudyId,
    expectedRevision: moved.state().revision,
    positionMs: 1_150,
  })
  await moved.settle()
  await second.dispose()
  const third = harness.createReader()
  context.after(() => third.dispose())
  await third.attach(harness.service)

  // Assert
  assert.equal(usual, 100)
  assert.equal(again, 700)
  assert.equal(afterReopen, 700)
  assert.equal(otherUsual, 1_100)
  assert.equal(await openedAt(third, harness.studyId), 700)
  assert.equal(await openedAt(third, otherStudyId), 1_150)
})
