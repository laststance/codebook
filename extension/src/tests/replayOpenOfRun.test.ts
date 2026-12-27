import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { z } from 'zod'

import { StudyClient } from '../client'
import { readResource } from '../resources'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startServer } from '../server'
import type { StudyService } from '../service'
import { captureStudy } from '../utils/captureStudy'
import { openReplayForChat } from '../utils/openReplayForChat'

import { armedEntry } from './utils/entryRenderHarness'
import { installPlayback } from './utils/installPlayback'
import {
  hitOnLine,
  PAGES_SERVER_RETURN_LINE,
  pagesServerService,
} from './utils/pagesServerRunHarness'
import { readBundledSkillFile } from './utils/readBundledSkillFile'

const ROUTE =
  "the Learning Library (Codebook's icon in the Activity Bar) or Codebook: Open Saved Replay… (Command Palette)"

/** What the tests read of the playback state. */
const playbackSchema = z.object({
  studyId: z.string(),
  readiness: z.string(),
  revision: z.number(),
})

/** What the tests read of an ended run. */
const endedRunSchema = z.object({
  historyOutcome: z.object({ status: z.string() }),
  openReplayArguments: z.record(z.string(), z.unknown()).optional(),
})

/** What the tests read of a library page. */
const librarySchema = z.object({
  entries: z.array(z.object({ studyId: z.string() })),
})

/** The study of another recording, which the learner opens. */
const OTHER_STUDY =
  '33333333-3333-4333-8333-333333333333_44444444-4444-4444-8444-444444444444'

/**
 * Runs one recorded page run to its result behind the real MCP server, with a chat connected to it.
 * @param context - The test; its end closes the chat, the player and the server.
 * @param present - How the pane shows a moment; at once when left out.
 * @returns The service, the run's identity, the player, the chat, `beginSave`, which begins to save the run's study and recording as the editor does and gives the rest of that save, `endAndSave`, which stops the run and saves it, and `startAnother`, which starts one more run of the same page.
 * @example const { chat, receipt, endAndSave } = await recordedPageRun(context)
 */
async function recordedPageRun(
  context: TestContext,
  present?: Parameters<typeof installPlayback>[2],
) {
  const run = await pagesServerService(context, {}, { recorded: true })
  const { harness, service, state, library, recordings } = run
  const receipt = {
    instanceId: run.receipt.instanceId,
    runId: run.receipt.runId,
  }
  assert.ok(recordings)
  run.holdMaintenance()
  const player = installPlayback(service, recordings, present)
  const endpoint = await startServer(service)
  const chat = await StudyClient.connect(endpoint.descriptor)
  context.after(async () => {
    await chat.close()
    await player.dispose()
    await endpoint.close()
  })
  const record = service.record(receipt)
  harness.server!.setFrameName('getServerSideProps')
  harness.server!.setScope({ count: 3 })
  await armedEntry(harness)
  harness.server!.hit(
    hitOnLine(PAGES_SERVER_RETURN_LINE, {
      fixture: 'get-server-side-props-before-await',
    }),
  )
  await waitUntil(() => state().state === 'paused-server', 'the entry pause')
  harness.setDocumentReadyState('complete')
  await service.continue(state().participants.server!.continueArguments!)
  await record.preparation
  const beginSave = async (): Promise<() => Promise<void>> => {
    // A run that moves on during the capture is captured again, as at the editor's next look.
    const { study, revision } = await waitUntil(async () => {
      const captured = await captureStudy(service, record, library.workspaceKey)
      const reserved =
        captured && service.beginHistory(record, captured.materialSignature)
      return captured && reserved
        ? { study: captured, revision: reserved }
        : undefined
    }, 'the capture of the run')
    return async (): Promise<void> => {
      await library.saveStudy(study)
      service.reportHistory(record, study.materialSignature, revision, 'saved')
      await service.saveRecordingContext(record, study, revision)
    }
  }
  return {
    service,
    player,
    chat,
    receipt,
    state,
    beginSave,
    /** The call that opens the run's replay. */
    open: { ...receipt, action: 'open' as const },
    endAndSave: async (): Promise<void> => {
      await service.stop(receipt)
      const finishSave = await beginSave()
      await finishSave()
    },
    startAnother: () =>
      service.start({
        instanceId: receipt.instanceId,
        profile: 'repository-browser',
        key: 'another run',
        configuration: harness.definition.configuration,
      }),
  }
}

/** Counts how often the open looks at the run, which it does only while it waits for the save. @example const isWaiting = looksAtRun(service) */
function looksAtRun(service: StudyService): () => boolean {
  const state = service.state.bind(service)
  let looks = 0
  service.state = (record): ReturnType<StudyService['state']> => {
    looks++
    return state(record)
  }
  return () => looks > 0
}

// protects=a chat asked to "open the replay of this run" reads the help, the whole library and the playback state for the study id and the revision, 11 steps and 46 seconds in VS Code.
test('the ended run holds the one call that opens its replay, and the call answers once the replay stands', async (context) => {
  // Arrange
  const { chat, receipt, state, endAndSave } = await recordedPageRun(context)
  const beforeTheEnd = state().openReplayArguments
  await endAndSave()

  // Act
  const ready = state().openReplayArguments
  const opened = await chat.tool('codebook_playback', ready!, playbackSchema)

  // Assert
  assert.equal(beforeTheEnd, undefined)
  assert.deepEqual(ready, {
    instanceId: receipt.instanceId,
    runId: receipt.runId,
    action: 'open',
  })
  assert.equal(opened.studyId, `${receipt.instanceId}_${receipt.runId}`)
  assert.equal(opened.readiness, 'ready')
})

// protects=a chat that opens the replay right after codebook_stop, while the editor still writes the recording, is refused, or shows the learner the run without its end.
test('the answer of codebook_stop holds the call, and the call waits until the recording is written', async (context) => {
  // Arrange
  const { service, chat, receipt, beginSave } = await recordedPageRun(context)
  // The editor began to save the run at its pause; the end of the run is written after the stop.
  await beginSave()
  const ended = await chat.tool('codebook_stop', receipt, endedRunSchema)
  const finishSave = await beginSave()
  const steps: string[] = []
  const read = service.recordings!.read.bind(service.recordings)
  service.recordings!.read = async (studyId) => {
    steps.push('the replay loads')
    return read(studyId)
  }

  // Act
  const opening = chat.tool(
    'codebook_playback',
    ended.openReplayArguments!,
    playbackSchema,
  )
  await delay(300)
  steps.push('the recording is written')
  await finishSave()
  const opened = await opening

  // Assert
  assert.equal(ended.historyOutcome.status, 'pending')
  assert.deepEqual(ended.openReplayArguments, { ...receipt, action: 'open' })
  assert.deepEqual(steps, ['the recording is written', 'the replay loads'])
  assert.equal(opened.readiness, 'ready')
})

// protects=the replay a chat asked for a moment ago takes the place of the one the learner opened since.
test('a replay the learner opens while the run is still being written stays', async (context) => {
  // Arrange
  const { service, player, chat, receipt, open, beginSave } =
    await recordedPageRun(context)
  await service.stop(receipt)
  const finishSave = await beginSave()
  const isWaiting = looksAtRun(service)

  // Act
  const opening = chat.tool('codebook_playback', open, playbackSchema)
  const refused = assert.rejects(opening, {
    message: `STALE_PLAYBACK: Another replay was opened, or this one was closed, before it stood on the screen. Leave it as it is and tell the learner. codebook://${receipt.instanceId}/playback says what stands now. Send the open again only when they still want this replay.`,
  })
  await waitUntil(isWaiting, 'the wait for the save')
  player.command({
    studyId: OTHER_STUDY,
    action: 'open',
    expectedRevision: player.state().revision,
  })
  await finishSave()
  await refused

  // Assert
  assert.equal(player.state().studyId, OTHER_STUDY)
})

// protects=a chat tells the learner that its replay is open while another one, or none, stands on the screen.
test('an open that the learner replaces while it loads is not answered as opened', async (context) => {
  // Arrange
  const { service, player, chat, open, endAndSave } =
    await recordedPageRun(context)
  await endAndSave()
  // The first read, of the run's own recording, does not answer.
  service.recordings!.read = () => new Promise(() => {})

  // Act
  const opening = chat.tool('codebook_playback', open, playbackSchema)
  const refused = assert.rejects(
    opening,
    /^Error: STALE_PLAYBACK: Another replay was opened, or this one was closed,/,
  )
  await waitUntil(() => player.state().readiness === 'loading', 'the load')
  player.leave()

  // Assert
  await refused
})

// protects=a chat that gave its call up opens a replay all the same, over what the learner looks at by then.
test('an open that the chat takes back while the run is being written opens nothing', async (context) => {
  // Arrange
  const { service, player, receipt, open, beginSave } =
    await recordedPageRun(context)
  await service.stop(receipt)
  const finishSave = await beginSave()
  const takenBack = new AbortController()

  // Act
  const opening = openReplayForChat(service, open, takenBack.signal)
  takenBack.abort(new Error('taken back'))
  await assert.rejects(opening, { message: 'taken back' })
  await finishSave()

  // Assert
  assert.equal(player.state().revision, 0)
})

// protects=a chat tells the learner that the replay is open while its pane is covered and nothing is to be seen.
test('a replay that does not come to the screen in time is answered with what the learner can do', async (context) => {
  // Arrange
  const { service, player, receipt, open, endAndSave } =
    await recordedPageRun(context)
  await endAndSave()
  service.recordings!.read = () => new Promise(() => {})

  // Act
  const answer = await openReplayForChat(service, open, undefined, 100)

  // Assert
  assert.equal(answer.readiness, 'loading')
  assert.equal(
    answer.nextStep,
    `The replay is not on the screen yet. Codebook may show the learner a notice with the button Open Replay, because placing the replay would take their keyboard: ask them to press it when they are ready. Without that notice, ask them to bring this window and its Application pane to the front. The replay then opens by itself, so send no other open. Read codebook://${receipt.instanceId}/playback after that: only readiness ready with cleared false and no waitingOpen means that the replay is open.`,
  )
  player.leave()
})

// protects=a chat that opens another replay after the first has to read the revision again, because its open without one counts as stale.
test('an open without a revision is taken at the revision of the moment', async (context) => {
  // Arrange
  const { service, chat, open, endAndSave } = await recordedPageRun(context)
  await endAndSave()
  await chat.tool('codebook_playback', open, playbackSchema)
  service.playbackController!.leave()
  const revision = service.playbackController!.state().revision

  // Act
  const opened = await chat.tool('codebook_playback', open, playbackSchema)

  // Assert
  assert.equal(opened.readiness, 'ready')
  assert.equal(opened.revision, revision + 1)
})

// protects=a replay takes the panes of a run that is still going on, and the chat calls a half recorded run its replay; the library names such a run by its study.
test('the replay of a run that has not ended is refused with the call that ends it, also by the study the library lists', async (context) => {
  // Arrange
  const { service, chat, receipt, open, beginSave } =
    await recordedPageRun(context)
  // The editor saves a run while it goes on, so the library lists it.
  const finishSave = await beginSave()
  await finishSave()
  const library = await chat.json(
    `codebook://${receipt.instanceId}/library`,
    librarySchema,
  )

  // Act
  const byRun = chat.tool('codebook_playback', open, playbackSchema)
  const byStudy = chat.tool(
    'codebook_playback',
    {
      instanceId: receipt.instanceId,
      studyId: library.entries[0]!.studyId,
      action: 'open',
    },
    playbackSchema,
  )

  // Assert
  const refusal = {
    message:
      'BUSY: This run has not ended, so its replay is not saved yet. End it with codebook_stop, then send the open again.',
  }
  await Promise.all([
    assert.rejects(byRun, refusal),
    assert.rejects(byStudy, refusal),
  ])
  assert.equal(service.playbackController!.state().revision, 0)
})

// protects=a chat that names the ended run by its study, as the library does, shows the learner the run without its end.
test('an open that names the study of a run that just ended waits until the recording is written', async (context) => {
  // Arrange
  const { service, player, receipt, beginSave } = await recordedPageRun(context)
  await beginSave()
  await service.stop(receipt)
  const finishSave = await beginSave()
  const isWaiting = looksAtRun(service)

  // Act
  const opening = openReplayForChat(service, {
    instanceId: receipt.instanceId,
    studyId: `${receipt.instanceId}_${receipt.runId}`,
    action: 'open',
  })
  await waitUntil(isWaiting, 'the wait for the save')
  const revisionWhileWritten = player.state().revision
  await finishSave()
  const opened = await opening

  // Assert
  assert.equal(revisionWhileWritten, 0)
  assert.equal(opened.readiness, 'ready')
})

// protects=a chat asked for the replay of a run that failed before its page was recorded closes the replay the learner reads, and shows a failure in its place.
test('a run that recorded nothing is refused, and the replay the learner looks at stays', async (context) => {
  // Arrange
  const { service, player, chat, receipt, open, endAndSave, startAnother } =
    await recordedPageRun(context)
  await endAndSave()
  await chat.tool('codebook_playback', open, playbackSchema)
  const { instanceId, runId } = startAnother()
  await service.stop({ instanceId, runId })

  // Act
  const opening = chat.tool(
    'codebook_playback',
    { instanceId, runId, action: 'open' },
    playbackSchema,
  )

  // Assert
  await assert.rejects(opening, {
    message:
      'PLAYBACK_UNAVAILABLE: No saved recording is available for this study. Open its available study history or select another recording. Tell the learner that this replay does not open, and why. What they look at stayed as it was.',
  })
  assert.equal(player.state().studyId, `${receipt.instanceId}_${receipt.runId}`)
  assert.equal(player.state().readiness, 'ready')
})

// protects=a recording whose source and values were never saved takes the place of the learner's replay before Codebook finds that it cannot be shown.
test('a recording without its saved study is refused, and the replay the learner looks at stays', async (context) => {
  // Arrange
  const { service, player, chat, receipt, open, endAndSave } =
    await recordedPageRun(context)
  await endAndSave()
  await chat.tool('codebook_playback', open, playbackSchema)
  const recordings = service.recordings!
  // A window that ended before it saved the study of its run leaves such a recording.
  const writer = await recordings.start(
    {
      workspaceKey: recordings.workspaceKey,
      studyId: OTHER_STUDY,
      instanceId: '33333333-3333-4333-8333-333333333333',
      runId: '44444444-4444-4444-8444-444444444444',
      runtimeId: '55555555-5555-4555-8555-555555555555',
      profile: 'repository-browser',
      sourceBuild: {
        revision: 'test',
        dirty: false,
        sourceHash: '0'.repeat(64),
      },
    },
    0,
  )
  await writer.finish(100)

  // Act
  const opening = chat.tool(
    'codebook_playback',
    { instanceId: receipt.instanceId, studyId: OTHER_STUDY, action: 'open' },
    playbackSchema,
  )

  // Assert
  await assert.rejects(opening, /^Error: PLAYBACK_UNAVAILABLE: /)
  assert.equal(player.state().studyId, `${receipt.instanceId}_${receipt.runId}`)
  assert.equal(player.state().readiness, 'ready')
})

// protects=a chat tells the learner that the replay is open while a file they put in front of its pane still covers it.
test('a replay whose pane is covered while it opens again is not answered as open', async (context) => {
  // Arrange
  let isCovered = false
  const { service, player, open, endAndSave } = await recordedPageRun(
    context,
    // A covered pane paints nothing, so its moment waits until something newer ends it.
    (_bundle, signal) =>
      isCovered
        ? new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason))
          })
        : Promise.resolve(),
  )
  await endAndSave()
  await openReplayForChat(service, open)
  isCovered = true
  player.hide()

  // Act
  const opening = openReplayForChat(service, open, undefined, 300)
  await waitUntil(() => player.state().readiness === 'loading', 'the reveal')
  player.hide()
  const answer = await opening

  // Assert
  assert.equal(answer.cleared, true)
  assert.match(answer.nextStep ?? '', /^The replay is not on the screen yet\./)
})

// protects=a chat tells the learner that the replay is open although its recording could not be read.
test('an open whose recording cannot be read is answered with the reason, not as opened', async (context) => {
  // Arrange
  const { service, chat, open, endAndSave } = await recordedPageRun(context)
  await endAndSave()
  service.recordings!.read = async () => {
    throw new Error('Sealed recording journal is corrupt.')
  }

  // Act
  const opening = chat.tool('codebook_playback', open, playbackSchema)

  // Assert
  await assert.rejects(
    opening,
    /^Error: PLAYBACK_UNAVAILABLE: .*Sealed recording journal is corrupt\. Tell the learner that the replay did not open, and why\./,
  )
})

// protects=a chat that names a run of an earlier window searches on without knowing where that window's recording stands.
test('a run this window does not know is answered with the library that lists older recordings', async (context) => {
  // Arrange
  const { chat, receipt } = await recordedPageRun(context)

  // Act
  const open = chat.tool(
    'codebook_playback',
    { instanceId: receipt.instanceId, runId: randomUUID(), action: 'open' },
    playbackSchema,
  )

  // Assert
  await assert.rejects(open, {
    message: `NOT_FOUND: No run with that identity exists in this instance. Read codebook://${receipt.instanceId}/library: it lists the saved browser recordings of this workspace, also those of earlier windows, the newest first. Send the studyId of one. The replay of a run without a page is opened by the learner: name ${ROUTE}.`,
  })
})

// protects=a chat follows the library to a recording of an earlier window, and the address of an older page or the study id it finds there is refused.
test('a recording found on a page of the library opens by its study id', async (context) => {
  // Arrange
  const { chat, receipt, endAndSave } = await recordedPageRun(context)
  await endAndSave()
  const studyId = `${receipt.instanceId}_${receipt.runId}`
  const library = `codebook://${receipt.instanceId}/library`

  // Act
  const first = await chat.json(library, librarySchema)
  // The page after a recording saved later than this one.
  const older = await chat.json(
    `${library}/9999999999999_${OTHER_STUDY}`,
    librarySchema,
  )
  const opened = await chat.tool(
    'codebook_playback',
    {
      instanceId: receipt.instanceId,
      studyId: older.entries[0]!.studyId,
      action: 'open',
    },
    playbackSchema,
  )

  // Assert
  assert.deepEqual(first.entries, [{ studyId }])
  assert.deepEqual(older.entries, first.entries)
  assert.equal(opened.studyId, studyId)
  assert.equal(opened.readiness, 'ready')
})

// protects=an open that names a run and another study opens one of the two without saying which, and a seek without its revision overrules what the learner did meanwhile.
test('an open names one replay, and every other control still names its study and revision', async (context) => {
  // Arrange
  const { service, chat, receipt } = await recordedPageRun(context)
  const studyId = `${receipt.instanceId}_${receipt.runId}`
  const refusedControls: { action: string; [field: string]: unknown }[] = [
    { action: 'open' },
    { action: 'open', runId: receipt.runId, studyId },
    { action: 'pause', studyId },
    { action: 'seek', runId: receipt.runId, positionMs: 0 },
  ]

  // Act / Assert
  for (const control of refusedControls)
    await assert.rejects(
      chat.tool(
        'codebook_playback',
        { instanceId: receipt.instanceId, ...control },
        playbackSchema,
      ),
      control.action === 'open'
        ? /open names one replay: the runId of a run of this window, or the studyId of a saved recording\./
        : /Invalid arguments/,
    )
  assert.equal(service.playbackController!.state().revision, 0)
})

// protects=the call opens the replay with a run alone, but the texts a chat reads first still send it to the library and the playback state.
test('the tool, the help and the skill tell a chat that the run is all an open needs', async (context) => {
  // Arrange
  const { service, chat } = await recordedPageRun(context)

  // Act
  const { tools } = (await chat.discover()).tools
  const help = await readResource(service, 'codebook://help/studies/all')
  const skill = await readBundledSkillFile('SKILL.md')

  // Assert
  assert.ok(
    tools
      .find(({ name }) => name === 'codebook_playback')
      ?.description?.includes(
        'To open the replay of a run of this window send instanceId, its runId and action open, and nothing else: one call, after codebook_stop, with nothing to read first;',
      ),
  )
  assert.ok('text' in help)
  assert.ok(
    help.text.includes(
      'After codebook_stop, codebook_playback with instanceId, the runId and action open opens the replay in one call (openReplayArguments of the ended run holds it);',
    ),
  )
  assert.ok(
    skill.includes(
      'Asked to open a replay: a browser run\'s needs one `codebook_playback` call after `codebook_stop` (from API 1.71: `instanceId`, `runId`, `action: "open"`). No tool opens another; name the way:',
    ),
  )
})
