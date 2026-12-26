import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { before, test } from 'node:test'

import { BashScriptLearningSave } from '../bashScriptLearningSave'
import { StudyError } from '../errors'
import { readResource } from '../resources'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyRecord, StudyService } from '../service'
import { describeBashScriptViewStatus } from '../utils/describeBashScriptViewStatus'
import { waitForRunNews } from '../utils/waitForRunNews'

import {
  COUNT_SCRIPT_HASH,
  countDeclaration,
  createBashScriptHarness,
} from './utils/bashScriptHarness'
import { scriptMaterialCiting } from './utils/nodeScriptHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'

before(async () => {
  await realProcessStart(process.pid)
})

async function readRun(service: StudyService, record: StudyRecord) {
  const resource = await readResource(service, service.uri(record.id))
  return JSON.parse('text' in resource ? resource.text : '{}')
}

/** Reads a resource that has to be whole on its first page, as a chat sees it at once. */
async function readOnePage(service: StudyService, uri: string) {
  const resource = await readResource(service, uri)
  const page = JSON.parse('text' in resource ? resource.text : '{}')
  assert.equal(page.complete, true, `${uri} has more than one page`)
  return JSON.parse(page.content)
}

async function historySealed(record: StudyRecord): Promise<void> {
  await waitUntil(
    () =>
      record.bashScript?.history?.status === 'sealed' &&
      record.bashScript.history.sealed !== undefined,
    "the Bash script run's history sealed",
  )
}

// Protects: the learner's script never runs, and nothing is saved, without the learner's answer.
test('a declined Bash script run ends as not confirmed, saves nothing, and blocks other starts only while it asks', async (context) => {
  // Arrange
  const { service, directory, learningDirectory, start } =
    await createBashScriptHarness(context)
  const { record, answer } = await start({ confirms: false })
  const asking = await readRun(service, record)

  // Act
  let busy: unknown
  try {
    service.start({
      instanceId: service.instanceId,
      profile: 'bash-script',
      key: 'second',
      configuration: countDeclaration(directory),
    })
  } catch (error) {
    busy = error
  }
  answer.resolve(false)
  await record.preparation
  await waitUntil(() => record.stopped, 'the declined run stopped')
  const declined = await readRun(service, record)

  // Assert
  assert.equal(asking.state, 'confirming')
  assert.ok(busy instanceof StudyError)
  assert.equal(busy.code, 'BUSY')
  assert.equal(busy.details?.question, 'bash-script-run')
  assert.equal(declined.state, 'failed')
  assert.equal(declined.error.code, 'BASH_SCRIPT_NOT_CONFIRMED')
  assert.equal(
    (await readdir(learningDirectory)).includes('bash-scripts.v1'),
    false,
  )
})

// Protects: the whole route a chat takes with a real script, from the first pause to a complete replay, and an exit code read as an observation.
test('a confirmed Bash script run pauses twice with its values, ends with its own exit code as a result, and is saved as a complete replay', async (context) => {
  // Arrange
  const { service, headerOf, start } = await createBashScriptHarness(context)
  const { record, studyId } = await start({ exitCode: '3' })

  // Act
  const paused = await readRun(service, record)
  const atSecond = await service.continueToNextState(
    paused.bashScript.continueArguments,
  )
  const pausedAgain = await readRun(service, record)
  const stale = await service
    .continue(paused.bashScript.continueArguments)
    .catch((error: unknown) => error)
  const atEnd = await service.continueToNextState(
    pausedAgain.bashScript.continueArguments,
  )
  await historySealed(record)
  const ended = await readRun(service, record)
  // The first page of the history is all the chat reads before it saves.
  const page = await readResource(service, ended.bashScript.historyUri)
  const { citableEvents, outputEvents } = JSON.parse(
    JSON.parse('text' in page ? page.text : '{}').content,
  )
  await service.explainNodeHistory({
    studyId,
    expectedRevision: 0,
    content: scriptMaterialCiting(
      citableEvents.map((event: { type: 'stop' | 'end'; sequence: number }) =>
        event.type === 'stop'
          ? {
              type: 'stop',
              sequence: event.sequence,
              sourceHash: COUNT_SCRIPT_HASH,
            }
          : { type: 'end', sequence: event.sequence },
      ),
    ),
  })
  const saved = await readRun(service, record)
  const header = await headerOf(studyId)

  // Assert
  assert.equal(paused.state, 'paused')
  assert.deepEqual(
    [paused.bashScript.pause.stopIndex, paused.bashScript.pause.function],
    [0, 'count_files'],
  )
  assert.deepEqual(
    pausedAgain.bashScript.pause.facts.map(
      (fact: { path: string; display: string }) => [fact.path, fact.display],
    ),
    [
      ['total', '"2"'],
      ['names', '([0]="a.txt" [1]="b.txt")'],
    ],
  )
  assert.equal('next' in atSecond && atSecond.next, 'paused')
  assert.ok(stale instanceof StudyError)
  assert.equal(stale.code, 'STALE_PAUSE')
  assert.equal('next' in atEnd && atEnd.next, 'ended')
  assert.deepEqual(
    citableEvents.map((event: Record<string, unknown>): unknown[] => [
      event.type,
      event.declaredStopIndex,
      event.hit,
      event.path,
      event.line,
      event.sourceHash,
    ]),
    [
      ['stop', 0, 1, 'scripts/count', 5, COUNT_SCRIPT_HASH],
      ['stop', 1, 1, 'scripts/count', 8, COUNT_SCRIPT_HASH],
      ['end', undefined, undefined, undefined, undefined, undefined],
    ],
  )
  assert.equal(outputEvents.count, 1)
  assert.equal(ended.state, 'ended')
  assert.equal(ended.error, undefined)
  assert.deepEqual(ended.bashScript.result, {
    exitCode: 3,
    expectedExitCode: 0,
  })
  assert.deepEqual(ended.bashScript.captureMissing, [])
  assert.equal(saved.bashScript.learningCoverage, 'complete')
  assert.equal(header.script, 'scripts/count')
  assert.equal(header.argCount, 2)
  assert.equal('args' in header, false)
  assert.deepEqual(header.declaredStops, [
    { path: 'scripts/count', line: 5 },
    { path: 'scripts/count', line: 8 },
  ])
})

// Protects: a chat that explains a saved Bash run again: the stop's values and names are one short read, the whole recorded state with the executed script stands at the address that answer gives, and a caller keeps its file although the workspace was opened through a link (the temporary folder of macOS is one).
test('a stop of a saved Bash script run answers its values and names in one page, and its executed script at the address it names', async (context) => {
  // Arrange
  const { service, start } = await createBashScriptHarness(context)
  const { record } = await start({ exitCode: '0' })
  for (let stop = 0; stop < 2; stop++)
    await service.continueToNextState(
      (await readRun(service, record)).bashScript.continueArguments,
    )
  await historySealed(record)
  const { historyUri } = (await readRun(service, record)).bashScript

  // Act
  const { citableEvents } = await readOnePage(service, historyUri)
  const stop = await readOnePage(
    service,
    `${historyUri}/events/${citableEvents[1].sequence}`,
  )
  const state = await readOnePage(service, stop.debuggerSnapshotUri)

  // Assert
  assert.equal(
    stop.debuggerSnapshotUri,
    `${historyUri}/events/${citableEvents[1].sequence}/debugger-snapshot`,
  )
  assert.deepEqual(stop.facts, {
    'value:total': '"2"',
    'value:names': '([0]="a.txt" [1]="b.txt")',
  })
  assert.deepEqual(stop.frames, [
    { name: 'count_files', path: 'scripts/count', line: 8 },
    { name: 'main', path: 'scripts/count', line: 10 },
  ])
  assert.deepEqual(stop.locals.slice(0, 4), ['folder', 'names', 'total', '$#'])
  assert.equal('debuggerSnapshot' in stop, false)
  assert.equal(
    state.debuggerSnapshot.frames[0].source.text.split('\n')[0],
    '#!/bin/bash',
  )
})

// Protects: a chat that waits with the run hears of the question, the pauses and the end at once, is not sent back while the script works, and is told at each stop to explain it before it goes on.
test('a waiting read of a Bash script run answers at its question, at each stop, which it asks the chat to explain first, and at its end', async (context) => {
  // Arrange
  const { service, start } = await createBashScriptHarness(context)
  const { record, answer } = await start({ confirms: false })
  const wait = {
    waitSeconds: 45,
    signal: new AbortController().signal,
    reader: {},
  }
  const newsOf = async () => {
    await waitForRunNews(service, service.uri(record.id), wait)
    return readRun(service, record)
  }
  const continuePause = async (
    run: Awaited<ReturnType<typeof newsOf>>,
  ): Promise<void> => {
    const { answer: _wait, ...pause } = run.bashScript.continueArguments
    await service.continue(pause)
  }

  // Act
  const asking = await newsOf()
  const waiting = newsOf()
  answer.resolve(true)
  const first = await waiting
  await continuePause(first)
  const second = await newsOf()
  await continuePause(second)
  const ended = await newsOf()

  // Assert
  assert.deepEqual(
    [asking.state, first.state, second.state, ended.state],
    ['confirming', 'paused', 'paused', 'ended'],
  )
  assert.deepEqual(
    [first.bashScript.pause.stopIndex, second.bashScript.pause.stopIndex],
    [0, 1],
  )
  const explainFirst =
    'The learner is looking at this stop now. First write in the chat what it shows: the line, its values, and what they mean for their question. Then send continueArguments.'
  assert.deepEqual(
    [asking, first, second, ended].map(
      (run) => run.bashScript.beforeContinuing,
    ),
    [undefined, explainFirst, explainFirst, undefined],
  )
})

// Protects: a run the learner stopped in the debugger is not saved as a whole observation, and the time limit does not turn it into a failure later.
test('a Bash script run the learner stops in the debugger is saved as partial, stopped by the learner, and stays so past its time limit', async (context) => {
  // Arrange
  let clock = 1_000
  const { service, repository, start } = await createBashScriptHarness(
    context,
    { now: () => clock },
  )
  const { record, studyId, learnerStops } = await start()
  const paused = await readRun(service, record)

  // Act
  learnerStops()
  await waitUntil(
    () => record.bashScript?.run?.view().state === 'stopped',
    'the run stopped by the learner',
  )
  await historySealed(record)
  const stopped = await readRun(service, record)
  const stale = await service
    .continue(paused.bashScript.continueArguments)
    .catch((error: unknown) => error)
  clock = record.deadlineAt + 1
  service.maintain()
  await waitUntil(() => record.stopped, 'the time limit released the run')
  const summary = await repository.bashScriptHistories.summarize(studyId)
  const { entries } = await repository.bashScriptHistories.read(studyId)
  const end = entries.find((entry) => entry.type === 'end')

  // Assert
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.bashScript.stoppedBy, 'learner')
  assert.equal(stopped.bashScript.result, undefined)
  assert.ok(stale instanceof StudyError)
  assert.equal(stale.code, 'STALE_PAUSE')
  assert.equal(record.error, undefined)
  assert.equal(summary?.status, 'partial')
  assert.equal(summary?.endKind, 'stopped')
  assert.ok(end?.type === 'end')
  assert.deepEqual(
    [end.kind, end.stoppedBy, end.result],
    ['stopped', 'learner', undefined],
  )
})

// Protects: a script left paused does not stay on the learner's machine forever.
test('a Bash script run left paused past its time limit fails with run-deadline, ends the script and is saved as partial', async (context) => {
  // Arrange
  let clock = 1_000
  const { service, repository, start } = await createBashScriptHarness(
    context,
    { now: () => clock },
  )
  const { record, studyId } = await start()

  // Act
  clock = record.deadlineAt + 1
  service.maintain()
  await waitUntil(() => record.stopped, 'the time limit released the run')
  const summary = await repository.bashScriptHistories.summarize(studyId)

  // Assert
  assert.equal(record.error?.code, 'BASH_SCRIPT_FAILED')
  assert.equal(record.error?.details?.reason, 'run-deadline')
  assert.equal(record.bashScript?.run?.view().cleanupConfirmed, true)
  assert.equal(summary?.status, 'partial')
  assert.equal(summary?.endKind, 'failed')
})

// Protects: a replay does not call a line "not reached" when Codebook only could not show it for certain.
test('a Bash script run that its whole-run limit ends is saved with the stop that could not be shown for certain', async (context) => {
  // Arrange
  let clock = 1_000
  const { service, repository, start } = await createBashScriptHarness(
    context,
    { now: () => clock },
  )
  const { record, studyId } = await start()
  const run = record.bashScript!.run!
  const view = run.view()
  context.mock.method(run, 'view', () => ({
    ...view,
    stopsDeclined: [{ stopIndex: 1, doubt: 'text-changed' }],
  }))

  // Act
  clock = record.deadlineAt + 1
  service.maintain()
  await waitUntil(() => record.stopped, 'the time limit released the run')
  const { entries } = await repository.bashScriptHistories.read(studyId)

  // Assert
  const end = entries.at(-1)
  assert.ok(end?.type === 'end')
  assert.equal(end.failure?.reason, 'run-deadline')
  assert.deepEqual(end.stopsNotReached, [1])
  assert.deepEqual(end.stopsDeclined, [{ stopIndex: 1, doubt: 'text-changed' }])
})

// Protects: Save learning replay in the status bar works on a paused Bash script run as on every other run.
test('Save learning replay asks before it stops a paused Bash script run and keeps a partial replay', async (context) => {
  // Arrange
  const { service, repository, start } = await createBashScriptHarness(context)
  const { record } = await start()
  const asked: string[] = []
  const notified: string[] = []
  const save = new BashScriptLearningSave({
    service: () => service,
    store: () => repository.bashScriptHistories,
    ask: async (text) => {
      asked.push(text)
      return 'Save and stop'
    },
    notify: async (_severity, text) => {
      notified.push(text)
      return undefined
    },
    open: async () => undefined,
    log: () => undefined,
    changed: () => undefined,
  })
  const status = describeBashScriptViewStatus(record.bashScript!.run!.view())
  const item = save.item(record, status)

  // Act
  await save.save(record)

  // Assert
  assert.equal(status, 'Paused at stop 1 of 2')
  assert.match(item?.text ?? '', /Save learning replay/)
  assert.equal(asked.length, 1)
  assert.match(asked[0] ?? '', /Bash script/)
  assert.equal(record.stopped, true)
  assert.match(notified[0] ?? '', /Bash script replay saved as partial/)
})

// Protects: a finished Bash script run is not reported as a failed history at shutdown, because the browser runs' checkpoint waits for a study it never has.
test('a Bash script run is no candidate for the study checkpoint of browser runs', async (context) => {
  // Arrange
  const { service, start } = await createBashScriptHarness(context)
  const { record } = await start()

  // Act
  const revision = service.beginHistory(
    record,
    service.state(record).materialSignature,
  )

  // Assert
  assert.equal(revision, undefined)
  assert.equal(record.historyReceipt, undefined)
})

// The run resource names the manifest from the first moment, and reading it answered "not frozen yet" to the end; an argument may hold a secret.
test('the manifest a Bash script run names holds its declaration, with the number of the arguments instead of the arguments', async (context) => {
  // Arrange
  const { service, start } = await createBashScriptHarness(context)
  const { record } = await start({ exitCode: '3' })
  const run = await readRun(service, record)

  // Act
  const resource = await readResource(service, run.manifestUri)
  const text = 'text' in resource ? resource.text : '{}'
  const manifest = JSON.parse(JSON.parse(text).content)

  // Assert
  assert.equal(manifest.profile, 'bash-script')
  assert.equal(manifest.configurationHash, run.manifestHash)
  assert.equal(manifest.configuration.script, 'scripts/count')
  assert.equal(manifest.configuration.argCount, 2)
  assert.equal('args' in manifest.configuration, false)
  assert.ok(manifest.descriptor)
})
