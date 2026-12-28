import assert from 'node:assert/strict'
import files, { readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type { PlaybackBundle } from '../playbackController'
import { projectBrowserReplayFigures } from '../replayFigures/projectBrowserReplayFigures'
import { recordedStopsOfStudy } from '../replayFigures/recordedStopsOfStudy'
import type { SavedFigure } from '../replayFigures/resolveExplainer'
import {
  checkedExplainers,
  figuresOfSavedRecords,
} from '../replayFigures/savedExplainers'
import type { RetainedStudy } from '../retainedStudySchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { recordedReaderHarness } from './studyWorkspaceHarness'
import { createOperationsStudy } from './utils/createOperationsStudy'
import {
  commitLiveCheckpoint,
  startPausedEntryRun,
} from './utils/pausedEntryRun'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { debuggerStateOf } from './utils/recordedStopEntry'

/** What the recorded stop of {@link recordedReaderHarness} inspected: whether the control was on, and what was selected. */
const THEME = {
  id: 'theme',
  kind: 'carry',
  title: 'What the click starts from',
  point: 'Nothing was chosen before.',
  steps: [
    { stop: 1, fact: 'enabled', label: 'Control was off' },
    { stop: 1, fact: 'selection', label: 'Nothing selected' },
  ],
}
/** The one value the entry run of {@link startPausedEntryRun} inspects, with its type, so that a figure of two steps fits one stop. */
const COUNT = {
  id: 'count',
  kind: 'carry',
  title: 'The count of maple-word',
  point: 'It is three.',
  steps: [
    { stop: 1, fact: 'count', label: 'Counted for maple-word' },
    { stop: 1, fact: 'total', label: 'Not summed yet', gap: true },
    { stop: 1, fact: 'limit', label: 'Its limit' },
  ],
}
type EntryRun = Awaited<ReturnType<typeof startPausedEntryRun>>

/** Pauses the entry run with a second variable beside `count`, as its debugger shows them. */
async function pausedWithLimit(
  context: Parameters<typeof startPausedEntryRun>[0],
): Promise<EntryRun> {
  const run = await startPausedEntryRun(context)
  const { frames, ...state } = debuggerStateOf('getServerSideProps', [
    ['Local', { count: '3', limit: '10' }],
  ])
  const { line, column, text, hash } = run.snapshot.source
  run.snapshot.debugger = {
    ...state,
    frames: [
      {
        ...frames[0]!,
        ...{ line, column },
        source: { name: 'src/pages/index.tsx', text, hash, line },
      },
    ],
  }
  return run
}
/** Explains the entry stop as a chat does, with or without a learning summary and figures. */
const explain = (
  run: EntryRun,
  key: string,
  options: { explainers?: Record<string, unknown>[]; withSummary?: boolean },
) => {
  const snapshotUri = run.service.uri(
    run.record.id,
    `snapshots/${encodeURIComponent(run.snapshot.id)}`,
  )
  const sourceHash = run.snapshot.source.hash
  return run.service.explain({
    ...run.receipt,
    key,
    snapshotUri,
    sourceHash,
    valuePaths: ['value:count'],
    interpretation: 'The page counts three.',
    ...(options.explainers && { explainers: options.explainers }),
    ...(options.withSummary !== false && {
      learningSummary: {
        question: 'What does the page count?',
        title: 'The count',
        summary: 'The server counts three.',
        participants: [{ id: 'server', label: 'Server' }],
        steps: [
          {
            id: 'count',
            from: 'server',
            to: 'server',
            label: 'Count',
            explanation: 'The stop holds the count.',
            evidence: 'observed' as const,
            reference: { snapshotUri, sourceHash },
          },
        ],
      },
    }),
  })
}
/** Saves the run as the editor's checkpoint does and draws the figures of the study it wrote. */
async function savedFigures(run: EntryRun): Promise<SavedFigure[]> {
  await commitLiveCheckpoint(
    run.service,
    run.record,
    run.library,
    run.recordings,
  )
  const study = await run.library.readStudy(
    `${run.receipt.instanceId}_${run.receipt.runId}`,
  )
  return run.library.readFigures(study)
}

/** Records a click in the fake editor, explains its stop with {@link THEME} or the given figures as a chat does, ends the run and closes the window; gives what the chat was answered and how a restarted window opens the replay. */
async function explainedRecording(
  context: Parameters<typeof startPausedEntryRun>[0],
  explainers: Record<string, unknown>[] = [THEME],
) {
  let answered: unknown
  const harness = await recordedReaderHarness(true, true, 1, async (live) => {
    const { service } = live
    const record = [...service.records.values()][0]!
    const stop = live.runtimes[0]!.snapshots[0]!
    const { snapshotUri } = service.state(record).observations[0]!
    const receipt = await service.explain({
      instanceId: service.instanceId,
      runId: record.id,
      key: 'summary',
      snapshotUri,
      sourceHash: stop.source.hash,
      valuePaths: ['value:nextTheme'],
      interpretation: 'The click chooses the other theme.',
      explainers,
      learningSummary: {
        question: 'How does the theme change?',
        title: 'Theme choice',
        summary: 'The stop holds the new theme.',
        participants: [{ id: 'control', label: 'Control' }],
        steps: [
          {
            id: 'choose',
            from: 'control',
            to: 'control',
            label: 'Choose',
            explanation: 'The new theme is chosen.',
            evidence: 'observed',
            reference: { snapshotUri, sourceHash: stop.source.hash },
          },
        ],
      },
    })
    answered = receipt.explainers
  })
  context.after(() => harness.close())
  await waitUntil(
    () =>
      harness.service.state(harness.record).historyOutcome.status === 'saved',
    'the study is saved with its explanation',
    READER_RESULT_BOUND_MS,
  )
  await harness.reader.dispose()
  const openInNewWindow = async () => {
    const fresh = harness.createReader()
    context.after(() => fresh.dispose())
    await fresh.attach(harness.service)
    await fresh.openRecording(harness.studyId)
    await harness.service.playbackController!.settle()
    return fresh
  }
  const shown = () => structuredClone(harness.postedMessages().at(-1)!)
  return { harness, answered, openInNewWindow, shown }
}

// Value: protects=the learner whose browser replay explains with a figure: it returns after a restart, at the replay's playhead, and the chat learns what it shows; fails_when=the figure is lost, stays lit in a gap, or changes the study's saved form so that an older Codebook cannot open it; why_new=Cycle 0209; seam=the fake editor and runtime of recordedReaderHarness; no_claim=drawing (Reader DOM)
test('a figure saved while a browser run is explained stands at the playhead of the replay a restarted window opens, and the study keeps its format', async (context) => {
  // Arrange
  const { harness, answered, openInNewWindow, shown } =
    await explainedRecording(context)

  // Act: the learner opens the replay in the new window and moves back before its stop.
  const fresh = await openInNewWindow()
  const atStop = shown().replayFigures
  const controller = harness.service.playbackController!
  controller.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: controller.state().revision,
    positionMs: 20,
  })
  await controller.settle()
  const beforeStop = shown().replayFigures

  // Assert
  assert.deepEqual(answered, [
    {
      id: 'theme',
      shows: [
        'stop 1 (Control was off): enabled = false',
        'stop 1 (Nothing selected): selection = null',
      ],
    },
  ])
  const [figure] = atStop?.figures ?? []
  assert.deepEqual(
    figure?.kind === 'carry' &&
      figure.steps.map(({ sequence, label, cell }) => [
        sequence,
        label,
        cell.text,
      ]),
    [
      [100, 'Control was off', 'false'],
      [100, 'Nothing selected', 'null'],
    ],
  )
  assert.equal(atStop?.states[0]?.now, 'At steps 1 and 2 of 2')
  assert.deepEqual(beforeStop?.states[0], {
    current: [],
    reached: 0,
    now: 'Not recorded at this moment · before step 1',
    next: 100,
    selected: 20,
  })
  const study = await fresh['library']!.readStudy(harness.studyId)
  assert.equal(JSON.stringify(study).includes('explainers'), false)
})

// Value: protects=the learner of a browser recording who asked to guess first; fails_when=the recording opens at the stop with the answer, in a new window too, its explanation stands open from the first message, or a restart loses the place the learner went to because it shows the answer; why_new=Cycle 0213, Replay acceptance 4; seam=the fake editor and runtime of recordedReaderHarness; no_claim=drawing (Reader DOM)
test('a browser recording that asks opens before its answer, and at the place the learner left behind it once they went there', async (context) => {
  // Arrange
  const { harness, openInNewWindow, shown } = await explainedRecording(
    context,
    [
      {
        id: 'guess',
        kind: 'place-your-bets',
        title: 'Before the click',
        point: 'Nobody switched it on.',
        question: 'Is the control on when the click begins?',
        stop: 1,
        fact: 'enabled',
        guesses: ['true'],
      },
    ],
  )
  const messagesBefore = harness.postedMessages().length

  // Act
  const fresh = await openInNewWindow()
  const opened = shown()
  const toldEarly = harness
    .postedMessages()
    .slice(messagesBefore)
    .filter(
      ({ recording, explanationHeld }) =>
        recording?.learningSummary && !explanationHeld,
    )
  await fresh.action('show-explanation')
  const open = shown()
  // The learner goes to the stop, where every other replay of this recording opens, and starts the editor again.
  const controller = harness.service.playbackController!
  controller.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: controller.state().revision,
    positionMs: 100,
  })
  await controller.settle()
  await fresh.dispose()
  await openInNewWindow()
  const returned = shown()

  // Assert: the stop stands at 100 ms.
  assert.ok(opened.recording!.presentedMs! < 100)
  assert.equal(opened.explanationHeld, true)
  assert.deepEqual(toldEarly, [])
  assert.equal('explanationHeld' in open, false)
  assert.equal(returned.recording!.presentedMs, 100)
  assert.equal(returned.model.observation?.elapsedMs, 100)
  assert.equal(returned.explanationHeld, true)
})

// protects=the learner of a browser recording who returns to a place behind the answer: Run and Debug keeps its values until they have guessed; fails_when=the debugger is given the stop at the open, the values stay away after the guess, or a tab that covers the Application for a moment brings them; why_new=Issue 512; seam=the fake editor and runtime of recordedReaderHarness
test('a browser recording that asks keeps the values of the place it returns to out of Run and Debug until the guess', async (context) => {
  // Arrange: the learner left the replay at its stop, whose value answers the question.
  const { harness, openInNewWindow } = await explainedRecording(context, [
    {
      id: 'guess',
      kind: 'place-your-bets',
      title: 'Before the click',
      point: 'Nobody switched it on.',
      question: 'Is the control on when the click begins?',
      stop: 1,
      fact: 'enabled',
      guesses: ['true'],
    },
  ])
  const first = await openInNewWindow()
  const firstController = harness.service.playbackController!
  firstController.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: firstController.state().revision,
    positionMs: 100,
  })
  await firstController.settle()
  await first.dispose()
  const shownBefore = harness.historicalDebugPresentations.length

  // Act
  const fresh = await openInNewWindow()
  const controller = harness.service.playbackController!
  // A tab covers the Application and goes away again: the same moment is presented once more.
  controller.hide()
  controller.reveal()
  await controller.settle()
  const beforeGuess = harness.historicalDebugPresentations.slice(shownBefore)
  await fresh.action('show-explanation')
  await controller.settle()
  const afterGuess = harness.historicalDebugPresentations.at(-1)

  // Assert
  assert.ok(beforeGuess.length >= 2)
  assert.deepEqual(
    new Set(beforeGuess.map(({ label }) => label)),
    new Set(['Values wait for your guess']),
  )
  assert.ok(beforeGuess.every(({ snapshot }) => snapshot === undefined))
  assert.equal(controller.state().presentedMs, 100)
  assert.equal(afterGuess?.label, 'Recorded pause · 0.10 s')
  assert.equal(afterGuess?.snapshot?.variables[0]?.value, 'dark')
})

// protects=the learner of a browser recording who plays on from the place whose values wait: they see the pause as it was recorded, though its picture does not change; fails_when=Play leaves "Values wait for your guess" in Run and Debug until the next picture or stop; seam=the fake editor and runtime of recordedReaderHarness, whose stop is paused from 100 to 900 ms
test('a browser recording that plays on inside the pause it returned to shows the values that waited for the guess', async (context) => {
  // Arrange: the learner left the replay at its stop, whose value answers the question.
  const { harness, openInNewWindow } = await explainedRecording(context, [
    {
      id: 'guess',
      kind: 'place-your-bets',
      title: 'Before the click',
      point: 'Nobody switched it on.',
      question: 'Is the control on when the click begins?',
      stop: 1,
      fact: 'enabled',
      guesses: ['true'],
    },
  ])
  const first = await openInNewWindow()
  const firstController = harness.service.playbackController!
  firstController.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: firstController.state().revision,
    positionMs: 100,
  })
  await firstController.settle()
  await first.dispose()
  await openInNewWindow()
  const controller = harness.service.playbackController!
  const atOpening = harness.historicalDebugPresentations.at(-1)

  // Act
  controller.command({
    action: 'play',
    studyId: harness.studyId,
    expectedRevision: controller.state().revision,
  })
  await waitUntil(
    () => (controller.state().presentedMs ?? 0) > 300,
    'Play moves inside the pause',
    READER_RESULT_BOUND_MS,
  )
  const whilePlaying = harness.historicalDebugPresentations.at(-1)
  await controller.dispose()

  // Assert
  assert.equal(atOpening?.label, 'Values wait for your guess')
  assert.equal(whilePlaying?.label, 'Recorded pause · 0.10 s')
  assert.equal(whilePlaying?.snapshot?.variables[0]?.value, 'dark')
})

// Value: protects=the learner who lets a browser recording play and reads its figure: inside one recorded pause the figure stands still, as the debugger does; fails_when=each tick of Play tells “Loading…” and puts out the lit step, which also turns a Scenario Switch back from what the learner chose; why_new=review of 0.2.198; seam=the fake editor and runtime of recordedReaderHarness, whose stop is paused from 100 to 900 ms; no_claim=drawing (Reader DOM)
test('the lit step of a figure stays lit while a browser recording plays inside one pause', async (context) => {
  // Arrange
  const { harness, openInNewWindow } = await explainedRecording(context)
  await openInNewWindow()
  const controller = harness.service.playbackController!
  const messagesBefore = harness.postedMessages().length

  // Act
  controller.command({
    action: 'play',
    studyId: harness.studyId,
    expectedRevision: controller.state().revision,
  })
  await waitUntil(
    () => (controller.state().presentedMs ?? 0) > 300,
    'Play moves inside the pause',
    READER_RESULT_BOUND_MS,
  )
  const whilePlaying = harness.postedMessages().slice(messagesBefore)
  await controller.dispose()

  // Assert
  const told = whilePlaying.map(
    ({ replayFigures }) => replayFigures?.states[0]?.now,
  )
  assert.ok(told.length > 2)
  assert.deepEqual([...new Set(told)], ['At steps 1 and 2 of 2'])
})

// Value: protects=the learner whose file of figures was changed or damaged outside Codebook: the replay still opens with its explanation and says what is missing; fails_when=the damaged file stops the open, hides the summary, or the figures go without a word; why_new=Cycle 0209; seam=the fake editor and runtime of recordedReaderHarness
test('a browser replay whose figures cannot be read opens with its explanation and says so', async (context) => {
  // Arrange
  const { harness, openInNewWindow, shown } = await explainedRecording(context)
  const directory = harness.reader.inspect().libraryDirectory!
  await writeFile(
    join(directory, `${harness.studyId}.explainers.v1.json`),
    '{ "studyId"',
  )

  // Act
  await openInNewWindow()

  // Assert
  const { recording, replayFigures, errors } = shown()
  assert.equal(recording?.readiness, 'ready')
  assert.equal(recording.learningSummary?.content.title, 'Theme choice')
  assert.equal(replayFigures, undefined)
  assert.ok(
    errors.some((line) =>
      line.includes('The figures of this replay cannot be read'),
    ),
  )
})

// Value: protects=a chat that saves its summary more than once in a run: the figures stay until it takes them away, and nothing is left on disk; fails_when=a summary without the field loses them, an empty list keeps them, or the study's removal leaves the file behind; why_new=Cycle 0209; seam=the scripted Next server
test('a later summary without figures keeps those of the run, an empty list takes them away, and the file belongs to the study', async (context) => {
  // Arrange
  const run = await pausedWithLimit(context)
  await explain(run, 'first', { explainers: [COUNT] })
  const [first] = await savedFigures(run)
  const path = run.library.figuresPath(
    `${run.receipt.instanceId}_${run.receipt.runId}`,
  )
  const { mode } = await stat(path)
  const ownFiles = await run.library.studyFiles(
    `${run.receipt.instanceId}_${run.receipt.runId}`,
  )

  // Act
  await explain(run, 'second', {})
  const [kept] = await savedFigures(run)
  await explain(run, 'third', { explainers: [] })
  const removed = await savedFigures(run)

  // Assert
  assert.equal(first?.kind, 'carry')
  assert.deepEqual(kept, first)
  assert.deepEqual(removed, [])
  await assert.rejects(stat(path), { code: 'ENOENT' })
  assert.equal(mode & 0o777, 0o600)
  assert.equal(ownFiles.includes(path), true)
})

// Value: protects=the learner whose editor stops while a new summary is saved: the study that stands on disk has the figures of its own summary, before and after; fails_when=the new figures replace those of the summary that is still there, or the replaced ones stay in the file; why_new=Cycle 0209, "saved together or not at all"; seam=the publication of the archive fails by its rename
test('a save that stops before the study changes leaves the earlier summary its figure, and the next save has the new one alone', async (context) => {
  // Arrange
  const run = await pausedWithLimit(context)
  const studyId = `${run.receipt.instanceId}_${run.receipt.runId}`
  await explain(run, 'first', { explainers: [COUNT] })
  await savedFigures(run)
  await explain(run, 'second', { explainers: [{ ...COUNT, title: 'Again' }] })
  const { rename } = files
  const interrupted = context.mock.method(
    files,
    'rename',
    (from: string, to: string) =>
      to.endsWith('.commit.json')
        ? Promise.reject(new Error('The editor stopped.'))
        : rename(from, to),
  )

  // Act
  await assert.rejects(savedFigures(run), /The editor stopped\./)
  const [afterStop] = await run.library.readFigures(
    await run.library.readStudy(studyId),
  )
  interrupted.mock.restore()
  // What the learner types before the next try is hidden in the figure the first one had written.
  await run.service.registerLearnerSecrets(['maple-word'])
  const [afterRetry] = await savedFigures(run)

  // Assert
  assert.equal(afterStop?.title, 'The count of maple-word')
  assert.equal(afterRetry?.title, 'Again')
  const file = await readFile(run.library.figuresPath(studyId), 'utf8')
  assert.equal(JSON.parse(file).summaries.length, 1)
  assert.equal(file.includes('maple-word'), false)
})

// Value: protects=a chat that sends two summaries without waiting for the first answer; fails_when=the second one does not know the figures the first is being saved with and takes them away; why_new=Cycle 0209; seam=the scripted Next server
test('a summary sent while one with figures is being saved keeps those figures', async (context) => {
  // Arrange
  const run = await pausedWithLimit(context)

  // Act
  const [first, second] = await Promise.all([
    explain(run, 'first', { explainers: [COUNT] }),
    explain(run, 'second', {}),
  ])

  // Assert
  assert.equal(first.explainers?.[0]?.id, 'count')
  assert.deepEqual(second.explainers, first.explainers)
})

// Value: protects=the learner from a figure that belongs to nothing or cites a pause the run did not have; fails_when=figures without a summary are dropped in silence, or a wrong number is accepted or refused without naming the stops there are; why_new=Cycle 0209; seam=the scripted Next server
test('figures without a learning summary are refused, and a wrong stop is answered with the run’s stops by number', async (context) => {
  // Arrange
  const run = await pausedWithLimit(context)
  const elsewhere = {
    ...COUNT,
    steps: COUNT.steps.map((step) => ({ ...step, stop: 4 })),
  }

  // Act and assert
  assert.throws(
    () =>
      void explain(run, 'alone', { explainers: [COUNT], withSummary: false }),
    /Figures \(explainers\) belong to a learning summary, and this call has none\./,
  )
  assert.throws(
    () => void explain(run, 'elsewhere', { explainers: [elsewhere] }),
    /“count” steps\[0\]\.stop: 4 is no stop of this recording\. Its stops are 1 \(src\/pages\/index\.tsx:6\)\./,
  )
  // Nothing was reserved: the same key saves the corrected call.
  await explain(run, 'elsewhere', { explainers: [COUNT] })
})

// Value: protects=what the learner typed in secret, which a chat may have written into a figure before it was known as one; fails_when=the file beside the study keeps the word; why_new=Cycle 0209, the privacy rule of a study's other texts; seam=the scripted Next server
test('a word the learner typed in secret is hidden in the saved words of a figure', async (context) => {
  // Arrange
  const run = await pausedWithLimit(context)
  await run.service.registerLearnerSecrets(['maple-word'])

  // Act
  await explain(run, 'first', { explainers: [COUNT] })
  const [figure] = await savedFigures(run)

  // Assert
  assert.equal(figure?.title, 'The count of [masked]')
  const file = await readFile(
    run.library.figuresPath(`${run.receipt.instanceId}_${run.receipt.runId}`),
    'utf8',
  )
  assert.equal(file.includes('maple-word'), false)
})

// Value: protects=the learner who opens the replay later: a chat hears at once that a figure cannot show a value whose name is the typed secret; fails_when=the chat is told that the figure works and the replay says that it does not fit the recording; seam=the scripted Next server; no_claim=a value that the debugger's variables hold too
test('a figure that needs a value whose name the saved study hides is refused when it is saved', async (context) => {
  // Arrange: the count was inspected and stands in no variable of the debugger.
  const run = await pausedWithLimit(context)
  const state = run.snapshot.debugger!
  state.variables = state.variables.filter(({ name }) => name === 'limit')
  state.frames[0]!.scopes[0]!.variables = [0]
  const beside = {
    ...COUNT,
    id: 'beside',
    steps: COUNT.steps.filter(({ fact }) => fact !== 'total'),
  }
  const { explainers } = await explain(run, 'before', { explainers: [beside] })

  // Act
  await run.service.registerLearnerSecrets(['count'])
  const save = (): unknown => explain(run, 'after', { explainers: [beside] })

  // Assert
  assert.equal(
    explainers?.[0]?.shows[0],
    'stop 1 (Counted for maple-word): count = 3',
  )
  assert.throws(save, /“beside” steps\[0\]/)
})

// Value: protects=the learner's secret from the answer to a chat, where a figure shows only the start of a long value; fails_when=the value is cut before the secret in it is hidden, so that a part of it stays; why_new=Cycle 0209; seam=the scripted Next server
test('a secret at the end of a cut value is hidden whole in the answer to the chat', async (context) => {
  // Arrange: the last of 200 shown characters would be the start of the secret.
  const run = await pausedWithLimit(context)
  run.snapshot.debugger!.variables[1]!.value = `'${'x'.repeat(192)}maple-word'`
  await run.service.registerLearnerSecrets(['maple-word'])

  // Act
  const { explainers } = await explain(run, 'first', { explainers: [COUNT] })

  // Assert
  const [, , limit] = explainers?.[0]?.shows ?? []
  assert.match(limit ?? '', /^stop 1 \(Its limit\): limit = 'x{192}…$/)
})

// Value: protects=the learner who reads "120" and 120 as what they are, and a chat that names a pause by its number; fails_when=a text loses its quotation marks, an object whose members were not captured is shown as a value, or stops are numbered in the order they were declared; why_new=Cycle 0209; seam=none
test('the stops of a browser study are numbered in the order of the recording, and an inspected text stands in quotation marks', () => {
  // Arrange
  const study = createOperationsStudy()
  const [first, server, last] = study.observations
  const values = {
    'value:amount': '120',
    'value:cents': 12000,
    'value:note': { type: 'undefined' as const },
    'value:order': { type: 'object' as const },
    'type:amount': 'string',
    'inspection:3': 'hidden path',
  }

  // Act: the study holds the pause of the server before the one of the page that came first.
  const stops = recordedStopsOfStudy(study.configuration, [
    { ...server!, values },
    first!,
    last!,
  ])

  // Assert
  assert.deepEqual(
    stops.map(({ sequence, elapsedMs, path, functionName }) => [
      sequence,
      elapsedMs,
      path,
      functionName,
    ]),
    [
      [1, first!.elapsedMs, study.configuration.source.path, 'browserStep'],
      [2, 4000, study.descriptor!.sources[1]!.path, 'serverStep'],
      [3, 6000, study.configuration.source.path, 'browserStep'],
    ],
  )
  assert.deepEqual(stops[1]!.facts, [
    { path: 'amount', mode: 'value', display: '"120"' },
    { path: 'cents', mode: 'value', display: '12000' },
    { path: 'note', mode: 'value', display: 'undefined' },
    { path: 'amount', mode: 'type', display: 'string' },
  ])
})

// Value: protects=the learner from a row lit beside another stop's values; fails_when=a figure cites a stop the replay never shows, because a later one was recorded at the same time; why_new=Cycle 0209, one playhead; seam=none
test('of two stops recorded at one time only the one the replay shows can be cited', () => {
  // Arrange
  const study = createOperationsStudy()
  const [first, server, last] = study.observations
  const stops = recordedStopsOfStudy(study.configuration, [
    first!,
    server!,
    { ...last!, elapsedMs: server!.elapsedMs },
  ])
  const record = {
    ...COUNT,
    steps: [2, 3].map((stop) => ({ stop, fact: 'count', label: 'Here' })),
  }

  // Act and assert
  assert.throws(
    () => checkedExplainers([record], stops, { version: 1, records: [] }),
    /“count” steps\[0\]\.stop: stop 2 was recorded at the same time as stop 3, and the replay shows only that one, so no figure may cite it\./,
  )
})

// Value: protects=a learner whose study an older Codebook saved: its stops are read as those of a new one; fails_when=the reading needs a field a study of format 8 does not have; why_new=Cycle 0209; seam=the study 0.2.74.0 saved
test('the stops of a study of an older format are read with their values', async () => {
  // Arrange
  const study: RetainedStudy = JSON.parse(
    await readFile(
      resolve(
        __dirname,
        '../../src/tests/fixtures/pages-server-study-v0.2.74.0/pages-server-entry-load.study.v8.json',
      ),
      'utf8',
    ),
  )

  // Act
  const stops = recordedStopsOfStudy(study.configuration, study.observations)

  // Assert
  assert.deepEqual(
    stops.map(({ sequence, functionName, facts }) => ({
      sequence,
      functionName,
      facts,
    })),
    [
      {
        sequence: 1,
        functionName: 'getServerSideProps',
        facts: [{ path: 'count', mode: 'value', display: '3' }],
      },
    ],
  )
})

// Value: protects=the learner of a browser recording from a change nobody recorded and from a hidden value; fails_when=a page that was loaded again, or the server that runs the page's file, counts as the program that ran before, so its first value reads as a change; or an inspection shows what stands in a place the debugger masks; why_new=the rules of 0.2.196 for every other replay; seam=none
test('a value of a browser recording is marked as changed only within one loaded page, and one in a masked place reads masked', () => {
  // Arrange: one function pauses twice in one page, once after the page was loaded again, and once on the server.
  const study = createOperationsStudy()
  const page = study.observations[0]!
  const countAt = (
    elapsedMs: number,
    count: number,
    program: { participant?: 'server'; scriptId: string },
  ) => {
    const { scriptId, ...participant } = program
    return {
      ...page,
      ...participant,
      id: `${page.pause.sessionId}:${elapsedMs}`,
      elapsedMs,
      declaredIndex: 0,
      source: { ...page.source, scriptId },
      values: { 'value:count': count, 'value:entry.value.id': 'runtime-7' },
      debugger: debuggerStateOf('add', [
        [
          'Local: add',
          {
            entry: {
              value: '{…}',
              members: {
                key: "'session'",
                value: { value: '{…}', members: { id: "'runtime-7'" } },
              },
            },
          },
        ],
      ]),
    }
  }
  const stops = recordedStopsOfStudy(study.configuration, [
    countAt(1000, 1, { scriptId: '7' }),
    countAt(2000, 2, { scriptId: '7' }),
    countAt(3000, 0, { scriptId: '31' }),
    countAt(4000, 5, { participant: 'server', scriptId: '31' }),
  ])

  // Act
  const [table] = figuresOfSavedRecords(
    [
      {
        id: 'counts',
        kind: 'trace-table',
        title: 'How the count goes',
        point: 'It goes up.',
        columns: [
          { label: 'count', fact: 'count' },
          { label: 'id', fact: 'entry.value.id' },
        ],
        rows: [1, 2, 3, 4].map((stop) => ({ stop })),
      },
    ],
    stops,
  )

  // Assert
  assert.deepEqual(
    table?.kind === 'trace-table' &&
      table.rows.map(({ cells }) =>
        cells.map((cell) =>
          'isGap' in cell ? '·' : `${cell.text}${cell.isChanged ? '*' : ''}`,
        ),
      ),
    [
      ['1', '[masked]'],
      ['2*', '[masked]'],
      ['0', '[masked]'],
      ['5', '[masked]'],
    ],
  )
})

// Value: protects=the learner of a browser recording, whose playhead is a time: the figure is lit only as long as the debugger shows the stop; fails_when=a row stays lit after the pause ended although the source still stands there, Back in a gap skips the stop just passed, or a loading moment reads as recorded or takes the next press from the moment left; why_new=Cycle 0209, partial history (approved choice 4A); seam=none
test('a row of a browser recording is lit inside its recorded pause and out after it, where Back leads to it again', () => {
  // Arrange
  const study = createOperationsStudy()
  const figure: SavedFigure = {
    kind: 'trace-table',
    id: 'modes',
    title: 'Modes',
    point: 'They stay.',
    columns: [{ label: 'mode', fact: 'mode' }],
    rows: [4000, 6000].map((moment, index) => ({
      stop: index + 2,
      moment,
      time: `${moment / 1000}.00 s`,
      place: 'mode.ts:1',
      wholePlace: 'serverStep · src/mode.ts:1',
      cells: [{ isGap: true }],
    })),
  }
  const server = study.observations[1]!
  const at = (
    positionMs: number,
    projection: Partial<PlaybackBundle['projection']>,
    readiness: 'ready' | 'loading' = 'ready',
    requestedMs = positionMs,
  ) =>
    projectBrowserReplayFigures(
      true,
      {
        studyId: study.id,
        context: { study } as unknown as NonNullable<PlaybackBundle['context']>,
        figures: [figure],
        projection: {
          positionMs,
          ...projection,
        } as PlaybackBundle['projection'],
      },
      {
        ...{ presentedMs: positionMs, requestedMs, readiness },
        cleared: readiness === 'loading',
      },
    ).replayFigures?.states[0]

  // Act
  const inPause = at(4300, { observation: server, debugger: server.debugger })
  const afterPause = at(5000, { observation: server })
  const loading = at(4300, { observation: server }, 'loading', 6000)
  const elsewhere = projectBrowserReplayFigures(false, undefined, undefined)

  // Assert
  assert.deepEqual(inPause, {
    current: [0],
    reached: 1,
    now: 'At row 1 of 2',
    next: 6000,
    selected: 4300,
  })
  assert.deepEqual(afterPause, {
    current: [],
    reached: 1,
    now: 'Not recorded at this moment · after row 1',
    previous: 4000,
    next: 6000,
    selected: 5000,
  })
  // On its way to the last stop: Back leads to the one before it, and there is no Next any more.
  assert.deepEqual(loading, {
    current: [],
    reached: 2,
    now: 'Loading…',
    previous: 4000,
    selected: 6000,
  })
  assert.deepEqual(elsewhere, {})
})

// protects=a learner who pressed Stop on the recorded session before they guessed: the guess shows the values, and the recorded application stays on the screen; fails_when=the guess presents the moment to the stopped debugger, which fails the whole replay until Retry; seam=the fake editor and runtime of recordedReaderHarness
test('a guess after the learner stopped the recorded session shows the values in a new one', async (context) => {
  // Arrange: the learner returns to the stop that answers the question, and presses Stop in the debug toolbar.
  const { harness, openInNewWindow } = await explainedRecording(context, [
    {
      id: 'guess',
      kind: 'place-your-bets',
      title: 'Before the click',
      point: 'Nobody switched it on.',
      question: 'Is the control on when the click begins?',
      stop: 1,
      fact: 'enabled',
      guesses: ['true'],
    },
  ])
  const first = await openInNewWindow()
  const firstController = harness.service.playbackController!
  firstController.command({
    action: 'seek',
    studyId: harness.studyId,
    expectedRevision: firstController.state().revision,
    positionMs: 100,
  })
  await firstController.settle()
  await first.dispose()
  const fresh = await openInNewWindow()
  const controller = harness.service.playbackController!
  const held = harness.historicalDebugPresentations.at(-1)
  harness.endHistoricalDebugSession()

  // Act
  await fresh.action('show-explanation')
  await controller.settle()

  // Assert
  assert.equal(held?.label, 'Values wait for your guess')
  assert.deepEqual(
    {
      readiness: controller.state().readiness,
      isCleared: controller.state().cleared,
      reason: controller.state().reason,
      value:
        harness.historicalDebugPresentations.at(-1)?.snapshot?.variables[0]
          ?.value,
    },
    {
      readiness: 'ready',
      isCleared: false,
      reason: undefined,
      value: 'dark',
    },
  )
})
