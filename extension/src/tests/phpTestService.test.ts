import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'

import {
  EXPLAIN_STOP_BEFORE_CONTINUING,
  NODE_SERVER_STOP_DEADLINE_MS,
  ONE_TIME_RUN_HISTORY_START_BOUND_MS,
} from '../constants'
import { StudyError } from '../errors'
import { PhpTestLearningSave } from '../phpTestLearningSave'
import { readResource } from '../resources'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { StudyRecord, StudyService } from '../service'
import { describePhpTestViewStatus } from '../utils/describePhpTestViewStatus'
import { waitForRunNews } from '../utils/waitForRunNews'

import { defer } from './utils/defer'
import { PHP_CART_HASH } from './utils/fakePhpTestRuntime'
import { scriptMaterialCiting } from './utils/nodeScriptHistoryFixture'
import {
  createPhpTestHarness,
  filesOfPhpHistory,
  phpCartDeclaration,
} from './utils/phpTestHarness'

async function readRun(service: StudyService, record: StudyRecord) {
  const resource = await readResource(service, service.uri(record.id))
  return JSON.parse('text' in resource ? resource.text : '{}')
}

async function historySealed(record: StudyRecord): Promise<void> {
  await waitUntil(
    () =>
      record.phpTest?.history?.status === 'sealed' &&
      record.phpTest.history.sealed !== undefined,
    "the PHP test run's history sealed",
  )
}

/** Tries a second start while a run stands, and gives what refuses it. */
function refusalOfStart(
  service: StudyService,
  configuration: Record<string, unknown>,
): unknown {
  try {
    service.start({
      instanceId: service.instanceId,
      profile: 'php-test',
      key: 'second',
      configuration,
    })
    return undefined
  } catch (error) {
    return error
  }
}

/** The Save of a PHP test run over a service, with every question it asks (each answered with **Save and stop**) and every notice it shows. */
function saveOver(
  service: StudyService,
  repository: Awaited<ReturnType<typeof createPhpTestHarness>>['repository'],
) {
  const asked: string[] = []
  const notified: string[] = []
  const save = new PhpTestLearningSave({
    service: () => service,
    store: () => repository.phpTestHistories,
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
  return { save, asked, notified }
}

// Value: protects=the learner's project: nothing runs and nothing is saved without the learner's answer; fails_when=a history folder stands after Cancel, or another start is taken while the question is open; no_claim=the dialog's own words
test('a declined PHP test run ends as not confirmed, saves nothing, and blocks other starts only while it asks', async (context) => {
  // Arrange
  const { service, learningDirectory, start } =
    await createPhpTestHarness(context)
  const { run, record } = await start({ confirms: false })
  const asking = await readRun(service, record)

  // Act
  const busy = refusalOfStart(service, phpCartDeclaration())
  run.answer.resolve(false)
  await record.preparation
  await waitUntil(() => record.stopped, 'the declined run stopped')
  const declined = await readRun(service, record)

  // Assert
  assert.equal(asking.state, 'confirming')
  assert.ok(busy instanceof StudyError)
  assert.equal(busy.code, 'BUSY')
  assert.equal(busy.details?.question, 'php-test-run')
  assert.equal(declined.state, 'failed')
  assert.equal(declined.error.code, 'PHP_TEST_NOT_CONFIRMED')
  assert.equal(
    (await readdir(learningDirectory)).includes('php-tests.v1'),
    false,
  )
})

// Value: protects=the whole route of a chat, from the first pause to a complete replay; fails_when=a failing test reads as an error of the run, an old pause is continued, or the saved explanation does not make the replay complete; no_claim=the debugger, whose place a stand-in takes
test('a confirmed PHP test run pauses twice with its values, ends with the exit code of a failing test as a result, and is saved as a complete replay', async (context) => {
  // Arrange
  const { service, headerOf, start } = await createPhpTestHarness(context)
  const { run, record, studyId } = await start()
  run.pauseAt(0, { dataSet: '"one tea"' })

  // Act
  const paused = await readRun(service, record)
  const second = service.continueToNextState(paused.phpTest.continueArguments)
  await waitUntil(() => run.calls.includes('continue:1'), 'the test goes on')
  run.pauseAt(1, { dataSet: '"one tea"' })
  const atSecond = await second
  const pausedAgain = await readRun(service, record)
  const stale = await service
    .continue(paused.phpTest.continueArguments)
    .catch((error: unknown) => error)
  const last = service.continueToNextState(
    pausedAgain.phpTest.continueArguments,
  )
  await waitUntil(() => run.calls.includes('continue:2'), 'the test goes on')
  run.exit(1)
  const atEnd = await last
  await historySealed(record)
  const ended = await readRun(service, record)
  const page = await readResource(service, ended.phpTest.historyUri)
  const { citableEvents } = JSON.parse(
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
              sourceHash: PHP_CART_HASH,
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
    [
      paused.phpTest.pause.stopIndex,
      paused.phpTest.pause.function,
      paused.phpTest.pause.dataSet,
      paused.phpTest.testClass,
      paused.phpTest.phpVersion,
      paused.phpTest.runner,
    ],
    [0, 'App\\Cart->add', '"one tea"', 'CartTest', '8.5.13', 'phpunit'],
  )
  assert.equal(paused.phpTest.beforeContinuing, EXPLAIN_STOP_BEFORE_CONTINUING)
  assert.equal('next' in atSecond && atSecond.next, 'paused')
  assert.ok(stale instanceof StudyError)
  assert.equal(stale.code, 'STALE_PAUSE')
  assert.match(
    stale.message,
    /^This is not the current pause of the PHP test\./,
  )
  assert.equal('next' in atEnd && atEnd.next, 'ended')
  assert.equal(ended.state, 'ended')
  assert.equal(ended.error, undefined)
  assert.deepEqual(ended.phpTest.result, { exitCode: 1, expectedExitCode: 0 })
  assert.deepEqual(ended.phpTest.captureMissing, [])
  assert.deepEqual(ended.nextActions, ['stop', 'save-node-learning'])
  assert.equal(saved.phpTest.learningCoverage, 'saved')
  assert.equal(header.testFile, 'tests/CartTest.php')
  assert.equal(header.question, 'The total of a cart')
})

// Value: protects=a chat that hears a test ended finds the whole recording: every stop, the end and what it saved; fails_when=the answer of a continuation, a read of the run or a read of its history comes while the last entries and the seal are still being written; no_claim=how long a disk needs, which the seal bounds itself
test('an ended PHP test run is told, and its history read, only once its recording is whole', async (context) => {
  // Arrange
  const { service, start } = await createPhpTestHarness(context)
  service.endedHistoryWaitMs = 60_000
  const { run, record, studyId } = await start()
  run.pauseAt(0)
  const paused = await readRun(service, record)
  // The disk takes its time over the seal.
  const { writer } = record.phpTest!.history!
  const seal = writer.seal.bind(writer)
  const disk = defer<void>()
  const sealing = defer<void>()
  writer.seal = async (end) => {
    sealing.resolve()
    await disk.promise
    return seal(end)
  }

  // Act
  const continued = service.continueToNextState(
    paused.phpTest.continueArguments,
  )
  await waitUntil(() => run.calls.includes('continue:1'), 'the test goes on')
  run.exit(0)
  await sealing.promise
  const reads = [
    continued,
    readRun(service, record),
    readResource(service, `codebook://node-history/${studyId}`),
  ]
  const early = await Promise.race([
    ...reads.map(async (read, index) => {
      await read
      return ['continuation', 'run', 'history'][index]
    }),
    setTimeout(300, 'none answered'),
  ])
  disk.resolve()
  const { state } = (await continued) as { state: Record<string, any> }
  const ended = await readRun(service, record)

  // Assert
  assert.equal(early, 'none answered')
  assert.equal(state.state, 'ended')
  // The words of a recording that is whole and explained by nobody yet.
  assert.equal(state.phpTest.learningCoverage, 'none')
  assert.equal(ended.phpTest.learningCoverage, 'none')
})

// Value: protects=a chat whose learner's disk does not answer: it hears of the end all the same; fails_when=the answer of a continuation, a read of the run or a read of its history waits for a seal without a bound of its own; no_claim=what becomes of that recording, which the seal's own bound decides
test('an ended PHP test run is told also while the disk does not answer', async (context) => {
  // Arrange
  const { service, start } = await createPhpTestHarness(context)
  service.endedHistoryWaitMs = 40
  const { run, record, studyId } = await start()
  run.pauseAt(0)
  const paused = await readRun(service, record)
  const { writer } = record.phpTest!.history!
  const seal = writer.seal.bind(writer)
  const disk = defer<void>()
  writer.seal = async (end) => {
    await disk.promise
    return seal(end)
  }

  // Act
  const continued = service.continueToNextState(
    paused.phpTest.continueArguments,
  )
  await waitUntil(() => run.calls.includes('continue:1'), 'the test goes on')
  run.exit(0)
  const { state } = (await continued) as { state: Record<string, any> }
  const ended = await readRun(service, record)
  await readResource(service, `codebook://node-history/${studyId}`)
  const isStillSealing = record.phpTest!.history!.isRecording
  disk.resolve()

  // Assert
  assert.equal(state.state, 'ended')
  assert.equal(ended.state, 'ended')
  assert.equal(isStillSealing, true)
})

// Value: protects=the learner's secrets: the history hides with the run's one mask, which can learn a secret after the question; fails_when=the service makes a mask of its own and a secret read later stands in a file; no_claim=which texts the run's mask finds
test('the history of a PHP test run hides what the mask of the run hides, also a secret the run read after the learner agreed', async (context) => {
  // Arrange
  const secrets = ['first-secret-of-env']
  const { service, learningDirectory, start } =
    await createPhpTestHarness(context)
  const { run, record, studyId } = await start({ secrets })

  // Act
  secrets.push('second-secret-of-env')
  run.print('first-secret-of-env and second-secret-of-env\n')
  run.pauseAt(0, { shown: "'second-secret-of-env'" })
  run.exit(0)
  await historySealed(record)
  const files = await filesOfPhpHistory(learningDirectory, studyId)
  const { historyUri } = (await readRun(service, record)).phpTest

  // Assert
  assert.equal(files.includes('secret-of-env'), false)
  assert.match(files, /\[masked\] and \[masked\]/)
  assert.equal(historyUri, `codebook://node-history/${studyId}`)
})

// Value: protects=a chat that waits with the run: it hears of the question, the pause and the end at once and is told to explain first; fails_when=a waiting read answers only after its time; no_claim=how long the learner takes
test('a waiting read of a PHP test run answers at its question, at its stop, which it asks the chat to explain first, and at its end', async (context) => {
  // Arrange
  const { service, start } = await createPhpTestHarness(context)
  const { run, record } = await start({ confirms: false })
  // One chat, which is told of an open question once.
  const wait = {
    waitSeconds: 45,
    signal: new AbortController().signal,
    reader: {},
  }
  const newsOf = async () => {
    await waitForRunNews(service, service.uri(record.id), wait)
    return readRun(service, record)
  }

  // Act
  const asking = await newsOf()
  const waiting = newsOf()
  run.answer.resolve(true)
  await waitUntil(() => run.view().state === 'running', 'the test runs')
  run.pauseAt(0)
  const paused = await waiting
  const { answer: _wait, ...pause } = paused.phpTest.continueArguments
  await service.continue(pause)
  const ending = newsOf()
  run.exit(0)
  const ended = await ending

  // Assert
  assert.deepEqual(
    [asking.state, paused.state, ended.state],
    ['confirming', 'paused', 'ended'],
  )
  assert.match(asking.whileAsking, /The editor asks the learner now\./)
  assert.match(paused.phpTest.beforeContinuing, /^The learner is looking at/)
  assert.equal(ended.phpTest.beforeContinuing, undefined)
})

// Value: protects=a run the learner stopped is no whole observation; fails_when=it is saved as complete, or the time limit turns it into a failure later; no_claim=that PHP itself is gone, which the run's own test shows
test('a PHP test run the learner stops in the debugger is saved as partial, stopped by the learner, and stays so past its time limit', async (context) => {
  // Arrange
  let clock = 1_000
  const { service, repository, start } = await createPhpTestHarness(context, {
    now: () => clock,
  })
  const { run, record, studyId } = await start()
  run.pauseAt(0)
  const paused = await readRun(service, record)

  // Act
  run.learnerStops()
  await historySealed(record)
  const stopped = await readRun(service, record)
  const stale = await service
    .continue(paused.phpTest.continueArguments)
    .catch((error: unknown) => error)
  clock = record.deadlineAt + 1
  service.maintain()
  await waitUntil(() => record.stopped, 'the time limit released the run')
  const summary = await repository.phpTestHistories.summarize(studyId)

  // Assert
  assert.equal(stopped.state, 'stopped')
  assert.equal(stopped.phpTest.stoppedBy, 'learner')
  assert.equal(stopped.phpTest.result, undefined)
  assert.ok(stale instanceof StudyError)
  assert.equal(stale.code, 'STALE_PAUSE')
  assert.equal(record.error, undefined)
  assert.equal(summary?.status, 'partial')
  assert.equal(summary?.endKind, 'stopped')
  assert.deepEqual(
    summary?.captureMissing.map(({ code }) => code),
    ['PHP_TEST_HISTORY_RUN_STOPPED', 'PHP_TEST_HISTORY_STOP_NOT_REACHED'],
  )
})

// Value: protects=a test left paused does not stay on the learner's machine for ever, and its replay says what was run over; fails_when=the run is not ended or the failure names another reason; no_claim=the 120 seconds of running time, which the run keeps itself
test('a PHP test run left paused past its whole-run limit fails with run-deadline and is saved with the stops that were run over', async (context) => {
  // Arrange
  let clock = 1_000
  const { service, repository, start } = await createPhpTestHarness(context, {
    now: () => clock,
  })
  const { run, record, studyId } = await start()
  run.passStop(1, 2)
  run.pauseAt(0)

  // Act
  clock = record.deadlineAt + 1
  service.maintain()
  await waitUntil(() => record.stopped, 'the time limit released the run')
  const { entries } = await repository.phpTestHistories.read(studyId)
  const end = entries.at(-1)

  // Assert
  assert.equal(record.error?.code, 'PHP_TEST_FAILED')
  assert.equal(record.error?.details?.reason, 'run-deadline')
  assert.match(
    record.error?.message ?? '',
    /^The PHP test run reached its whole-run limit of 10 minutes before the test exited/,
  )
  assert.deepEqual(run.calls, ['stop'])
  assert.ok(end?.type === 'end')
  assert.deepEqual(end.failure, {
    code: 'PHP_TEST_FAILED',
    reason: 'run-deadline',
  })
  assert.deepEqual(end.stopsReached, [0])
  assert.deepEqual(end.stopsNotReached, [1])
  assert.deepEqual(end.stopsPassed, [{ stopIndex: 1, count: 2 }])
})

// Value: protects=a learner who reads the status bar while a run asks them: nothing is lost yet; fails_when=the item says that the replay is unavailable before the run could start, or a save stops the run that asks; no_claim=the status bar's place
test('while a PHP test run waits for the learner, the status item says only that, and Save leaves the question open', async (context) => {
  // Arrange
  const { service, repository, start } = await createPhpTestHarness(context)
  const { run, record } = await start({ confirms: false })
  const { save, asked, notified } = saveOver(service, repository)

  // Act
  const waiting = save.item(record, describePhpTestViewStatus(run.view()))
  await save.save(record)
  const stateAfterSave = run.view().state
  run.answer.resolve(false)
  await waitUntil(() => record.stopped, 'the declined run stopped')
  const declined = save.item(record, 'Failed: PHP_TEST_NOT_CONFIRMED')

  // Assert
  assert.equal(waiting?.text, 'Waiting for confirmation')
  assert.equal(
    waiting?.tooltip,
    'Codebook records this PHP test run for a learning replay from its start.',
  )
  assert.deepEqual(notified, [
    'Learning replay unavailable: nothing is recorded before the run starts.',
  ])
  assert.deepEqual(asked, [])
  assert.equal(stateAfterSave, 'confirming')
  assert.equal(
    declined?.text,
    'Failed: PHP_TEST_NOT_CONFIRMED · Learning replay unavailable: no history was started.',
  )
})

// Value: protects=the replay of a test on a busy machine, which the learner confirmed once and which may change a database: it is not run twice for a slow disk; fails_when=the run goes on unrecorded after the two seconds a server waits; no_claim=a disk that never answers
test('a PHP test run whose recording needs longer than two seconds to start waits for it and is recorded', async (context) => {
  // Arrange
  const { service, repository, start } = await createPhpTestHarness(context)
  service.oneTimeRunHistoryStartBoundMs = ONE_TIME_RUN_HISTORY_START_BOUND_MS
  const { phpTestHistories } = repository,
    startAtOnce = phpTestHistories.start.bind(phpTestHistories)
  phpTestHistories.start = async (...input) => {
    await setTimeout(2_300)
    return await startAtOnce(...input)
  }

  // Act
  const { record } = await start()

  // Assert
  assert.equal(record.phpTest?.historyUnavailable, undefined)
  assert.equal(record.phpTest?.history?.status, 'recording')
})

// Value: protects=a learner who presses Stop while a busy disk still opens the recording: the run ends, and the next one can start; fails_when=the recording may take longer than Stop waits for the run's preparation, so Stop is refused and every later run reads BUSY; no_claim=the wait itself
test('Stop waits longer than a test may wait for its recording', () => {
  // Assert
  assert.equal(ONE_TIME_RUN_HISTORY_START_BOUND_MS, 8_000)
  assert.equal(NODE_SERVER_STOP_DEADLINE_MS, 10_000)
})

// Value: protects=the learner decides before a paused run is stopped by a save; fails_when=Save does not ask, or tells a partial replay as whole; no_claim=the status bar's place
test('Save learning replay asks before it stops a paused PHP test run and keeps a partial replay', async (context) => {
  // Arrange
  const { service, repository, start } = await createPhpTestHarness(context)
  const { run, record } = await start()
  run.pauseAt(0)
  const { save, asked, notified } = saveOver(service, repository)
  const status = describePhpTestViewStatus(run.view())
  const item = save.item(record, status)

  // Act
  await save.save(record)

  // Assert
  assert.equal(status, 'Paused at stop 1 of 2')
  assert.match(item?.text ?? '', /Save learning replay/)
  assert.equal(asked.length, 1)
  assert.match(asked[0] ?? '', /PHP test/)
  assert.equal(record.stopped, true)
  assert.match(notified[0] ?? '', /PHP test replay saved as partial/)
})

// Value: protects=the resource a run names from its first moment; fails_when=the manifest answers "not frozen yet", or leaves out the test; no_claim=the hash's own rule
test('the manifest a PHP test run names holds its declaration', async (context) => {
  // Arrange
  const { service, start } = await createPhpTestHarness(context)
  const { record } = await start()
  const { manifestUri, manifestHash } = await readRun(service, record)

  // Act
  const resource = await readResource(service, manifestUri)
  const manifest = JSON.parse(
    JSON.parse('text' in resource ? resource.text : '{}').content,
  )

  // Assert
  assert.equal(manifest.profile, 'php-test')
  assert.equal(manifest.configurationHash, manifestHash)
  assert.equal(manifest.configuration.testFile, 'tests/CartTest.php')
  assert.equal(manifest.configuration.testName, 'testTotal')
  assert.ok(manifest.descriptor)
})

// Value: protects=a chat with a wrong declaration corrects it from one answer; fails_when=the refusal is the SDK's own, or names another help; no_claim=every rule of the declaration, which its schema's test holds
test('a PHP test declaration that is wrong is refused before anything starts, with each field and the help to read', async (context) => {
  // Arrange
  const { service } = await createPhpTestHarness(context)

  // Act
  const refused = refusalOfStart(service, {
    ...phpCartDeclaration(),
    testName: 'CartTest::testTotal',
  })

  // Assert
  assert.ok(refused instanceof StudyError)
  assert.equal(refused.code, 'INVALID_CONFIGURATION')
  assert.equal(
    refused.message,
    'configuration.testName: Use the name of the test method alone, such as `testTotal`, without its class or a data set. A test written with `it()` or `test()` needs `adapter: "pest"`. See codebook://help/php-test.',
  )
})

// Value: protects=a learner without Xdebug reads what to install before any question; fails_when=the start asks or creates a run although something is missing; no_claim=the sentences themselves, which the check of PHP makes
test('a PHP test run is refused with what is missing before a run is made', async (context) => {
  // Arrange
  const { service, start } = await createPhpTestHarness(context)
  service.environment.phpTestStartPrerequisites = async () => ({
    ready: false,
    missing: [
      'PHP 8.4.1 (/usr/bin/php) has no Xdebug: it is not loaded, not in /usr/lib/php, and Laravel Herd ships none for it. Install Xdebug 3 for this PHP: https://xdebug.org/docs/install',
    ],
  })

  // Act
  const refused = await start().catch((error: unknown) => error)

  // Assert
  assert.ok(refused instanceof StudyError)
  assert.equal(refused.code, 'PREREQUISITE_MISSING')
  assert.match(refused.message, /^PHP 8\.4\.1 .* has no Xdebug/)
})

// Value: protects=a chat reads in one answer whether a PHP test can run here and with which PHP; fails_when=the profile is not listed, or a PHP's path stands in it; no_claim=whether the project's PHPUnit is there, which a start checks
test('codebook_status offers PHP tests with the versions of PHP and Xdebug, and says what is missing where no run can be made', async (context) => {
  // Arrange
  const { service } = await createPhpTestHarness(context)
  const { prerequisites } = service.environment
  service.environment.prerequisites = async () => ({
    ...(await prerequisites.call(service.environment)),
    profiles: {
      'php-test': {
        ready: true,
        missing: [],
        phpToolchain: {
          phpVersion: '8.5.13',
          xdebugVersion: '3.5.3',
          hasComposerFile: true,
        },
      },
    },
  })
  const entryOf = async () =>
    (await service.status()).profiles.find(({ id }) => id === 'php-test')

  // Act
  delete service.environment.createPhpTestRun
  const without = await entryOf()
  service.environment.createPhpTestRun = async () => {
    throw new Error('The status makes no run.')
  }
  const offered = await entryOf()

  // Assert
  assert.deepEqual(without?.prerequisites.missing, [
    'The owned PHP test adapter is unavailable.',
  ])
  assert.equal(offered?.helpUri, 'codebook://help/php-test')
  assert.equal(offered?.adapter, 'phpunit')
  assert.deepEqual(offered && 'adapters' in offered && offered.adapters, [
    'phpunit',
    'pest',
  ])
  assert.deepEqual(
    { ...offered?.prerequisites, repositoryChecks: undefined },
    {
      phpVersion: '8.5.13',
      xdebugVersion: '3.5.3',
      hasComposerFile: true,
      ready: true,
      missing: [],
      repositoryChecks: undefined,
    },
  )
})

// Value: protects=a finished PHP test run is not reported as a failed history at shutdown; fails_when=the checkpoint of browser runs waits for a study it never has; no_claim=the run's own history
test('a PHP test run is no candidate for the study checkpoint of browser runs', async (context) => {
  // Arrange
  const { service, start } = await createPhpTestHarness(context)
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
