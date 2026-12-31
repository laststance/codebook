import assert from 'node:assert/strict'
import { before, test, type TestContext } from 'node:test'

import { ChromeExtensionLearningSave } from '../chromeExtensionLearningSave'
import { describeExtensionLearningSave } from '../utils/describeExtensionLearningSave'
import type { CodebookDiagnostic } from '../utils/formatCodebookDiagnostic'

import { realProcessStart } from './utils/realProcessStart'
import {
  extensionMaterial,
  readExtensionEvents,
  recordTwoStops,
  startRecordedExtensionRun,
} from './utils/startRecordedExtensionRun'

before(async () => {
  await realProcessStart(process.pid)
})

/** A Save over a live recorded extension run, with a host that records every question, notice, open and log entry. */
async function saveOverRun(
  context: TestContext,
  options: {
    answer?: string
    noticeAction?: string
    repositoryOptions?: Parameters<typeof startRecordedExtensionRun>[1]
    /** Replaces the service's stop, to make Save's stop fail. */
    stop?: () => Promise<never>
  } = {},
) {
  const started = await startRecordedExtensionRun(
    context,
    options.repositoryOptions,
  )
  const asked: string[] = []
  const notified: {
    severity: string
    text: string
    actions: readonly string[]
  }[] = []
  const opened: string[] = []
  const logged: CodebookDiagnostic[] = []
  const { service } = started
  const save = new ChromeExtensionLearningSave({
    service: () =>
      options.stop
        ? {
            instanceId: service.instanceId,
            causeRoots: service.causeRoots,
            stop: options.stop,
          }
        : service,
    store: () => started.repository.extensionHistories,
    ask: async (text) => {
      asked.push(text)
      return options.answer ?? 'Save and stop'
    },
    notify: async (severity, text, actions) => {
      notified.push({ severity, text, actions })
      return options.noticeAction
    },
    open: async (studyId) => {
      opened.push(studyId)
    },
    log: (entry) => {
      logged.push(entry)
    },
    changed: () => undefined,
  })
  return { ...started, save, asked, notified, opened, logged }
}

// protects=AC3 item: the item of a live extension run reads Recording explanation with the run's words and offers Save, reads finished after the stop and Open replay after a save; fails_when=a state's words or command change; no_claim=the status bar drawing
test('the Save item of an extension run reads recording, finished and saved with its command', async (context) => {
  // Arrange
  const { save, record, run, service, studyId } = await saveOverRun(context)
  recordTwoStops(run, record)
  const live = save.item(record, 'Waiting for chat')

  // Act
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const finished = save.item(record, 'Run finished')
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: extensionMaterial(await readExtensionEvents(service, studyId)),
  })
  await save.save(record)
  await new Promise((resolve) => setImmediate(resolve))
  const saved = save.item(record, 'Run finished')

  // Assert
  assert.equal(
    live?.text,
    '$(record) Recording explanation · Waiting for chat · Save learning replay',
  )
  assert.equal(live?.command?.command, 'codebook.saveLearningReplay')
  assert.equal(
    finished?.text,
    '$(save) Recording finished · Save learning replay',
  )
  assert.equal(saved?.command?.command, 'codebook.openLearningReplay')
  assert.equal(saved?.text, '$(warning) Learning partially saved · Open replay')
})

// Value: protects=a learner whose run did nothing is not offered a replay that a click then refuses; fails_when=the item of an ended run without a pause and without an operation still says Save learning replay or can be clicked; no_claim=a run that performed an operation, which has a replay
test('the Save item of an extension run that recorded nothing says so and offers no Save', async (context) => {
  // Arrange
  const { save, record, service } = await saveOverRun(context)

  // Act
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const ended = save.item(record, 'Run finished · stops 0/2')

  // Assert
  assert.deepEqual(ended, {
    text: 'Run finished · stops 0/2 · Nothing recorded for a replay',
    tooltip:
      'The extension run recorded no pause and no operation, so there is no replay to save. Ask the chat for a stop that the run reaches.',
  })
})

// Value: protects=a run in which something was done is saved also when nothing paused and its summary cannot be read in time; fails_when=the item works out from missing counts that there is nothing, and Save disappears; no_claim=what the replay then shows
test('an ended run that performed an operation offers Save although no stop paused and its summary could not be read', async (context) => {
  // Arrange
  const { save, record, run, service, repository, notified } =
    await saveOverRun(context)
  run.history?.operationBegun?.({ index: 1, kind: 'click', title: 'Save' })
  run.history?.operationEnded?.(1, 'done')
  const summarize = context.mock.method(
    repository.extensionHistories,
    'summarize',
    () => Promise.reject(new Error('The storage is slow.')),
  )

  // Act
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const ended = save.item(record, 'Run finished · stops 0/2')
  summarize.mock.restore()
  await save.save(record)

  // Assert
  assert.equal(record.chromeExtension?.history?.sealed?.summary, undefined)
  assert.equal(ended?.text, '$(save) Recording finished · Save learning replay')
  assert.equal(ended?.command?.command, 'codebook.saveLearningReplay')
  assert.deepEqual(notified, [
    {
      severity: 'warning',
      text: 'Extension replay saved as partial: Declared stop 1 was not reached (+3 more).',
      actions: ['Open replay'],
    },
  ])
})

// Value: protects=the status bar, the notice of Save and the chat say the same of a run that left nothing; fails_when=one of them offers or claims a replay of a run that only read its result, or names a stop as the only way to one; no_claim=a run with a pause
test('a run that observed a result without a pause and an operation has nothing to save, in the status bar, the notice and the chat', async (context) => {
  // Arrange
  const { save, record, run, service, studyId, notified } =
    await saveOverRun(context)

  // Act: the run is over with a result, and nothing else was told.
  run.complete({
    kind: 'text',
    before: { value: 'a' },
    after: { value: 'b' },
    changed: true,
    observedAtMs: 900,
  })
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const ended = save.item(record, 'Run finished · stops 0/2')
  await save.save(record)
  const state = service.state(record)
  const refusal = await service
    .explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: extensionMaterial([
        { sequence: 1, type: 'result' },
        { sequence: 1, type: 'capture', sourceHash: '0'.repeat(64) },
      ]),
    })
    .then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : undefined),
    )

  // Assert
  assert.equal(
    ended?.text,
    'Run finished · stops 0/2 · Nothing recorded for a replay',
  )
  assert.deepEqual(
    notified.map(({ text }) => text),
    ['Nothing to save: the extension run recorded no pause and no operation.'],
  )
  assert.equal(
    state.chromeExtension?.historyIssue?.message,
    'No stop paused and no operation was performed, so there is nothing to replay.',
  )
  assert.equal(
    refusal,
    'No stop paused and no operation was performed, so there is nothing to replay.',
  )
})

// protects=AC3 Save: Save while the run is live asks with the recorded stop count, stops the run, seals it and tells the learner the Extension replay saved as partial with the first reason and Open replay; fails_when=the question, the stop or the notice change; no_claim=the library row
test('Save while the extension run is live asks, stops it and reports an Extension replay saved as partial', async (context) => {
  // Arrange
  const { save, record, run, notified, asked, opened, studyId } =
    await saveOverRun(context, { noticeAction: 'Open replay' })
  recordTwoStops(run, record)

  // Act
  await save.save(record)
  await new Promise((resolve) => setImmediate(resolve))

  // Assert
  assert.equal(asked.length, 1)
  assert.match(
    asked[0] ?? '',
    /^Saving stops the extension run \(\d+ of \d+ stops recorded;/,
  )
  assert.equal(record.stopped, true)
  assert.equal(record.chromeExtension?.history?.status, 'sealed')
  assert.equal(notified.length, 1)
  assert.equal(notified[0]?.severity, 'warning')
  assert.match(
    notified[0]?.text ?? '',
    /^Extension replay saved as partial: .+\.$/,
  )
  assert.deepEqual(notified[0]?.actions, ['Open replay'])
  assert.deepEqual(opened, [studyId])
  assert.equal(
    save.item(record, 'Run finished')?.command?.command,
    'codebook.openLearningReplay',
  )
})

// protects=AC3 Save: cancelling the question leaves the run live and stores nothing; fails_when=the run is stopped after Cancel; no_claim=the modal drawing
test('cancelling the Save question keeps the extension run live', async (context) => {
  // Arrange
  const { save, record, run, notified } = await saveOverRun(context, {
    answer: 'Cancel',
  })
  recordTwoStops(run, record)

  // Act
  await save.save(record)

  // Assert
  assert.equal(record.stopped, false)
  assert.deepEqual(notified, [])
})

// protects=DX-7 Save: Save on a run whose history could not start tells the full-library sentence and stops nothing; fails_when=the run is stopped or the sentence is not the history issue; no_claim=freeing a place
test('Save on an extension run with no history tells why and leaves the run live', async (context) => {
  // Arrange
  const { save, record, notified } = await saveOverRun(context, {
    repositoryOptions: { limit: 0 },
  })

  // Act
  await save.save(record)

  // Assert
  assert.equal(record.stopped, false)
  assert.equal(notified.length, 1)
  assert.match(
    notified[0]?.text ?? '',
    /^Learning replay unavailable: Study library is full\./,
  )
})

// protects=AC3 Output: a failed stop writes one Output entry with the study id, the profile, the sanitized cause and the stack, and Save rejects; fails_when=nothing is logged, the profile is missing or the failure is swallowed; no_claim=the Output channel itself
test('a failed stop during Save is logged once with the study id, the profile and a stack', async (context) => {
  // Arrange
  const { save, record, run, logged, studyId } = await saveOverRun(context, {
    stop: () => Promise.reject(new Error('the stop failed')),
  })
  recordTwoStops(run, record)

  // Act
  const saving = save.save(record)

  // Assert
  await assert.rejects(saving, /the stop failed/)
  assert.equal(logged.length, 1)
  assert.equal(logged[0]?.surface, 'save:stop-rejected')
  assert.equal(logged[0]?.studyId, studyId)
  assert.equal(logged[0]?.profile, 'chrome-extension')
  assert.match(logged[0]?.cause ?? '', /the stop failed/)
  assert.equal(typeof logged[0]?.stack, 'string')
})

// protects=AC3 words: the Save notices are worded for an Extension replay, including the one for an unsaved explanation; fails_when=a sentence says Server or Test replay or drops Open replay; no_claim=when each notice appears
test('the Save notices are worded for an Extension replay', () => {
  // Arrange, Act
  const saved = describeExtensionLearningSave({ kind: 'saved' })
  const missing = describeExtensionLearningSave({ kind: 'explanation-missing' })
  const partial = describeExtensionLearningSave({
    kind: 'partial',
    firstReason: 'The filmstrip is missing.',
    moreCount: 2,
  })

  // Assert
  assert.deepEqual(saved, {
    text: 'Extension replay saved.',
    actions: ['Open replay'],
  })
  assert.deepEqual(missing, {
    text: "Extension replay saved; the chat's explanation is not saved yet.",
    actions: ['Open replay'],
  })
  assert.deepEqual(partial, {
    text: 'Extension replay saved as partial: The filmstrip is missing (+2 more).',
    actions: ['Open replay'],
  })
})

// protects=ChromeExtensionLearningSave.invalidate hides the Open replay item immediately, refuses subsequent Save calls with "The saved replay was removed.", and suppresses stale notices when removal races with an in-flight Save; fails_when=item() still returns Open replay after invalidation, save() re-saves a removed replay, or a racing save pops Open replay; no_claim=the Trash move itself
test('invalidating a removed ChromeExtensionLearningSave replay clears item, refuses later Save, and suppresses in-flight notices', async (context) => {
  // Arrange: save one extension run so it holds an Open replay item, then invalidate it
  const first = await saveOverRun(context)
  recordTwoStops(first.run, first.record)
  await first.service.stop({
    instanceId: first.service.instanceId,
    runId: first.record.id,
  })
  const waitForNotices = async (
    list: typeof first.notified,
    expectedCount: number,
  ): Promise<void> => {
    while (list.length < expectedCount)
      await new Promise((resolve) => setImmediate(resolve))
  }
  const noticesBeforeFirstSave = first.notified.length
  await first.save.save(first.record)
  await waitForNotices(first.notified, noticesBeforeFirstSave + 1)
  const itemBefore = first.save.item(first.record, 'Run finished')

  // Act 1: invalidate -> item disappears, subsequent save warns "The saved replay was removed."
  first.save.invalidate(first.studyId)
  const itemAfter = first.save.item(first.record, 'Run finished')
  const noticesBeforeRetry = first.notified.length
  await first.save.save(first.record)
  await waitForNotices(first.notified, noticesBeforeRetry + 1)

  // Arrange 2: invalidate while an in-flight save is awaiting stop
  let releaseStop: (() => void) | undefined
  let markStopEntered: (() => void) | undefined
  const stopEntered = new Promise<void>((resolve) => {
    markStopEntered = resolve
  })
  const second = await saveOverRun(context)
  recordTwoStops(second.run, second.record)
  const realStop = second.service.stop.bind(second.service)
  second.service.stop = async (request) => {
    const gate = new Promise<void>((resolve) => {
      releaseStop = resolve
    })
    markStopEntered?.()
    await gate
    return realStop(request)
  }

  // Act 2: start save, wait until stop is entered, invalidate mid-stop, then release stop
  const inFlight = second.save.save(second.record)
  await stopEntered
  second.save.invalidate(second.studyId)
  releaseStop!()
  await inFlight

  // Assert
  assert.equal(itemBefore?.command?.command, 'codebook.openLearningReplay')
  assert.equal(itemAfter, undefined)
  assert.equal(first.notified.length, noticesBeforeRetry + 1)
  assert.equal(first.notified.at(-1)?.severity, 'warning')
  assert.match(
    first.notified.at(-1)?.text ?? '',
    /The saved replay was removed\./,
  )
  assert.equal(second.save.item(second.record, 'Run finished'), undefined)
  assert.deepEqual(second.notified, [])
})
