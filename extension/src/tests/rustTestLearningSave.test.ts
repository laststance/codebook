import assert from 'node:assert/strict'
import { before, test, type TestContext } from 'node:test'

import { RUST_TEST_PROFILE } from '../constants'
import type { NodeScriptLearningMaterialContent } from '../nodeScriptLearningSchemas'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { RustTestEnd } from '../rustTestHistorySchemas'
import type { RustTestHistorySink } from '../rustTestHistorySink'
import { RustTestLearningSave } from '../rustTestLearningSave'
import { describeExtensionLearningSave } from '../utils/describeExtensionLearningSave'
import { describeRustTestViewStatus } from '../utils/describeRustTestViewStatus'

import { FakeRustTestRuntime } from './utils/fakeRustTestRuntime'
import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import {
  createRustTestHarness,
  RUST_FIXTURE_SOURCE,
} from './utils/rustTestHarness'

before(async () => {
  await realProcessStart(process.pid)
})

/** The hash of the crate file the harness's declaration cites. */
const SOURCE_HASH = sha256(RUST_FIXTURE_SOURCE)

/** The words a Rust test run's Save gives, as {@link RustTestLearningSave} configures them. */
const RUST_TEST_WORDS = {
  noun: 'Rust test',
  label: 'Rust test',
  recorded: 'output, executed source, debugger stops and result',
  outcomeName: 'result',
  finishedTooltip:
    "Save learning replay saves the sealed Rust test history with the chat's learning material. If the test's output terminal is still open, Save stops the run and closes it; the replay keeps the output.",
} as const

/** The harness's declared stops: line and column of each, as the run would pause there. */
const DECLARED_STOPS = [
  { line: 3, column: 5, frameName: 'fixture::closest_match' },
  {
    line: 10,
    column: 9,
    frameName: 'fixture::tests::closest_match_finds_typo',
  },
]

/**
 * Starts a Rust test run on a service with a history repository, through the service's real start, with a fake run that hands the test the history sink the service gave it; a Save host records every question, notice, open and log entry.
 * @param context - The test, whose end closes the harness and removes the learning directory.
 * @param options - The answer to the stop question and the repository's options (`limit: 0` makes the library full).
 * @returns The service, the run's record, the fake run, the sink, the repository, the Save and what the host recorded.
 */
async function saveOverRustRun(
  context: TestContext,
  options: {
    answer?: string
    repositoryOptions?: Parameters<typeof openServerRepository>[1]
  } = {},
) {
  const harness = await createRustTestHarness()
  context.after(() => harness.close())
  const { repository } = await openServerRepository(
    context,
    options.repositoryOptions,
  )
  harness.service.nodeHistoryRepository = repository
  harness.service.nodeHistoryStore = repository.testHistories
  const run = new FakeRustTestRuntime()
  const handed: { sink?: RustTestHistorySink } = {}
  harness.service.environment.createRustTestRun = async (
    _configuration,
    _record,
    _citedSources,
    _runId,
    _privateRoots,
    history,
  ) => {
    handed.sink = history
    return run
  }
  const receipt = harness.service.start({
    instanceId: harness.service.instanceId,
    profile: RUST_TEST_PROFILE,
    key: 'save',
    configuration: harness.configuration,
  })
  const record = harness.service.record(receipt)
  await record.preparation
  const asked: string[] = []
  const notified: { severity: string; text: string }[] = []
  const save = new RustTestLearningSave({
    service: () => harness.service,
    store: () => repository.rustTestHistories,
    ask: async (text) => {
      asked.push(text)
      return options.answer ?? 'Save and stop'
    },
    notify: async (severity, text) => {
      notified.push({ severity, text })
      return undefined
    },
    open: async () => undefined,
    log: () => undefined,
    changed: () => undefined,
  })
  return {
    service: harness.service,
    record,
    run,
    sink: handed.sink,
    repository,
    save,
    asked,
    notified,
    studyId: `${harness.service.instanceId}_${record.id}`,
  }
}

/** A stop's snapshot with its verified executed source and one listed local. */
function stopSnapshot(stopIndex: number): ReplayDebugSnapshot {
  const stop = DECLARED_STOPS[stopIndex]!
  return {
    version: 1,
    frames: [
      {
        name: stop.frameName,
        line: stop.line,
        column: stop.column,
        source: {
          name: 'src/lib.rs',
          text: RUST_FIXTURE_SOURCE,
          hash: SOURCE_HASH,
          line: stop.line,
        },
        scopes: [{ name: 'Locals', variables: [0] }],
      },
    ],
    variables: [{ name: 'distance', value: '3', type: 'usize', children: [] }],
    limitations: [],
  }
}

/**
 * Pauses the fake run at a declared stop and tells the history the stop, as the run's debugger does.
 * @param started - The run and its sink.
 * @param stopIndex - The declared stop.
 */
function pauseAt(
  started: { run: FakeRustTestRuntime; sink: RustTestHistorySink | undefined },
  stopIndex: number,
): void {
  const stop = DECLARED_STOPS[stopIndex]!
  started.run.pauseAt(stopIndex)
  started.sink?.stop(
    20 + stopIndex * 10,
    started.run.view().pauseGeneration,
    {
      stopIndex,
      source: {
        path: 'src/lib.rs',
        hash: SOURCE_HASH,
        line: stop.line,
        column: stop.column,
      },
      frame: { name: stop.frameName, line: stop.line, column: stop.column },
      facts: [{ path: 'distance', mode: 'value', display: '3' }],
      unavailableFacts: [],
      capturedAtMs: 0,
    },
    stopSnapshot(stopIndex),
  )
}

/**
 * Records the run as the one whose test failed after pausing at both stops: the target, an output line, both stops, libtest's failed verdict with exit code 101 told to the history before the run reports its end.
 * @param started - The run and its sink.
 */
function recordFailingTest(started: {
  run: FakeRustTestRuntime
  sink: RustTestHistorySink | undefined
}): void {
  started.sink?.target(0, {
    packageName: 'fixture',
    target: { kind: 'lib', name: 'fixture' },
    toolchain: {},
    prettyPrintersLoaded: true,
  })
  started.sink?.output(10, 'stdout', 'running 1 test\n')
  pauseAt(started, 0)
  pauseAt(started, 1)
  const verdict = {
    outcome: 'failed' as const,
    exitCode: 101,
    passed: 0,
    failed: 1,
    ignored: 0,
    ranCount: 1,
  }
  const end: RustTestEnd = {
    kind: 'exited',
    verdict,
    stopsReached: [0, 1],
    stopsNotReached: [],
  }
  started.sink?.end(50, end)
  started.run.exit(verdict)
}

/**
 * Reads the journal sequences of the run's history, so a material cites its moments.
 * @param started - The repository and the study id.
 * @returns The sequences of the stops and of the end.
 */
async function sequencesOf(started: {
  repository: Awaited<ReturnType<typeof openServerRepository>>['repository']
  studyId: string
}) {
  const { entries } = await started.repository.rustTestHistories.read(
    started.studyId,
  )
  return {
    stops: entries
      .filter((entry) => entry.type === 'stop')
      .map((entry) => entry.sequence),
    end: entries.find((entry) => entry.type === 'end')!.sequence,
  }
}

/**
 * Builds a Rust test learning material whose steps cite the given moments.
 * @param references - The moments to cite, in step order.
 * @returns The material's content.
 */
function rustMaterialCiting(
  references: NodeScriptLearningMaterialContent['steps'][number]['reference'][],
): NodeScriptLearningMaterialContent {
  return {
    question: 'Why does the closest match test fail?',
    title: 'A failing closest match',
    summary: 'The test measures the input and fails.',
    participants: [{ id: 'test', label: 'Test' }],
    steps: references.map((reference, index) => ({
      id: `step-${index + 1}`,
      from: 'test',
      to: 'test',
      label: `Step ${index + 1}`,
      explanation: 'The test runs this part.',
      evidence: 'observed' as const,
      reference,
    })),
  }
}

/** Waits until a Save that ended told its notice, as the host notifies after the state settles. */
async function settled(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

// protects=the Save item of a Rust test run reads recording with the run's state and the Rust test words, finished once sealed, and saved with Open replay after a Save; fails_when=a state's words or command change, or the item names another run; no_claim=the status bar drawing
test('the Save item of a Rust test run reads recording, finished and saved with its command', async (context) => {
  // Arrange
  const started = await saveOverRustRun(context)
  const { save, record, run, service } = started
  pauseAt(started, 0)
  const live = save.item(record, describeRustTestViewStatus(run.view()))

  // Act
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const finished = save.item(record, describeRustTestViewStatus(run.view()))
  await save.save(record)
  await settled()
  const saved = save.item(record, describeRustTestViewStatus(run.view()))

  // Assert
  assert.equal(
    live?.text,
    '$(record) Recording explanation · Paused at stop 1 of 2 · Save learning replay',
  )
  assert.equal(
    live?.tooltip,
    'Save learning replay stops this Rust test run and saves its output, executed source, debugger stops and result (1 of 2 stops recorded).',
  )
  assert.equal(live?.command?.command, 'codebook.saveLearningReplay')
  assert.equal(
    finished?.text,
    '$(save) Recording finished · Save learning replay',
  )
  assert.equal(saved?.text, '$(warning) Learning partially saved · Open replay')
  assert.equal(saved?.command?.command, 'codebook.openLearningReplay')
})

// protects=the finished Save item of a Rust test run whose test exited (history sealed, run and output terminal kept) keeps its label and says in its tooltip that Save stops the run and closes the output terminal, and that the replay keeps the output; fails_when=the tooltip says only that Save saves the sealed history, so a click closes the terminal unannounced, or the label changes; no_claim=the status bar's drawing of the tooltip
test('the finished Save item of a Rust test run whose test exited says Save closes the output terminal', async (context) => {
  // Arrange
  const started = await saveOverRustRun(context)
  const { save, record, run } = started
  recordFailingTest(started)
  await waitUntil(
    () => record.rustTest?.history?.status === 'sealed',
    'the seal at the test exit',
  )

  // Act
  const finished = save.item(record, describeRustTestViewStatus(run.view()))

  // Assert
  assert.equal(record.stopped, false)
  assert.equal(
    finished?.text,
    '$(save) Recording finished · Save learning replay',
  )
  assert.equal(
    finished?.tooltip,
    "Save learning replay saves the sealed Rust test history with the chat's learning material. If the test's output terminal is still open, Save stops the run and closes it; the replay keeps the output.",
  )
})

// protects=Save on a Rust test run paused at a stop asks one question naming the Rust test run, its reached stops and that no result is recorded yet, then stops the run and seals the history; fails_when=no question is asked, it names another run or wrong counts, or the run is not stopped; no_claim=the modal's drawing
test('Save on a paused Rust test run asks a question naming the Rust test run and its counts, then stops it', async (context) => {
  // Arrange
  const started = await saveOverRustRun(context)
  const { save, record, asked } = started
  pauseAt(started, 0)

  // Act
  await save.save(record)

  // Assert
  assert.deepEqual(asked, [
    'Saving stops the Rust test run (1 of 2 stops recorded; no result recorded yet, so the result will not be saved). Save now?',
  ])
  assert.equal(record.stopped, true)
  assert.equal(record.rustTest?.history?.status, 'sealed')
})

// protects=cancelling the Save question keeps the Rust test run live and saves nothing; fails_when=the run is stopped after Cancel; no_claim=the modal drawing
test('cancelling the Save question keeps the Rust test run live', async (context) => {
  // Arrange
  const started = await saveOverRustRun(context, { answer: 'Cancel' })
  const { save, record, notified } = started
  pauseAt(started, 0)

  // Act
  await save.save(record)

  // Assert
  assert.equal(record.stopped, false)
  assert.deepEqual(notified, [])
})

// protects=Save on a Rust test run whose test already exited with its verdict asks no stop question and joins the seal the service started at the verdict, also while that seal still runs; fails_when=a question is asked, the Save starts a second seal, or no notice follows; no_claim=the seal's own bound
test('Save on a Rust test run holding its verdict saves without a question while the seal still runs', async (context) => {
  // Arrange
  const started = await saveOverRustRun(context)
  const { save, record, asked, notified } = started
  recordFailingTest(started)
  const statusAtSave = record.rustTest?.history?.status

  // Act
  await save.save(record)
  await settled()

  // Assert
  assert.equal(statusAtSave, 'recording')
  assert.deepEqual(asked, [])
  assert.equal(record.rustTest?.history?.status, 'sealed')
  assert.deepEqual(notified, [
    {
      severity: 'warning',
      text: "Rust test replay saved; the chat's explanation is not saved yet.",
    },
  ])
})

// protects=a failing Rust test whose chat explanation cites every reached stop and the end saves as a whole Rust test replay: a failing test is a complete capture; fails_when=the notice reads partial or names another replay, or the item does not read saved; no_claim=how the chat saves its explanation
test('a failing Rust test explained in full is saved as a whole Rust test replay', async (context) => {
  // Arrange
  const started = await saveOverRustRun(context)
  const { save, record, run, service, repository, studyId, notified } = started
  recordFailingTest(started)
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const sequences = await sequencesOf(started)
  await repository.rustTestHistories.saveLearningMaterial(
    studyId,
    0,
    rustMaterialCiting([
      { type: 'stop', sequence: sequences.stops[0]!, sourceHash: SOURCE_HASH },
      { type: 'stop', sequence: sequences.stops[1]!, sourceHash: SOURCE_HASH },
      { type: 'end', sequence: sequences.end },
    ]),
  )

  // Act
  await save.save(record)
  await settled()

  // Assert
  assert.deepEqual(notified, [
    { severity: 'information', text: 'Rust test replay saved.' },
  ])
  assert.equal(
    save.item(record, describeRustTestViewStatus(run.view()))?.text,
    '$(check) Learning saved · Open replay',
  )
})

// protects=the same failing Rust test whose chat explanation cites only one stop saves as partial and says the explanation does not cover the run yet; fails_when=it reads saved, or names another replay; no_claim=which entry the explanation misses
test('a failing Rust test explained in part is saved as partial', async (context) => {
  // Arrange
  const started = await saveOverRustRun(context)
  const { save, record, run, service, repository, studyId, notified } = started
  recordFailingTest(started)
  await service.stop({ instanceId: service.instanceId, runId: record.id })
  const sequences = await sequencesOf(started)
  await repository.rustTestHistories.saveLearningMaterial(
    studyId,
    0,
    rustMaterialCiting([
      { type: 'stop', sequence: sequences.stops[0]!, sourceHash: SOURCE_HASH },
    ]),
  )

  // Act
  await save.save(record)
  await settled()

  // Assert
  assert.deepEqual(notified, [
    {
      severity: 'warning',
      text: "Rust test replay saved; the chat's explanation is not saved yet.",
    },
  ])
  assert.equal(
    save.item(record, describeRustTestViewStatus(run.view()))?.text,
    '$(warning) Learning partially saved · Open replay',
  )
})

// protects=a Rust test run stopped at its first stop saves as a partial Rust test replay that names its first missing part; fails_when=the notice reads saved or loses the reason; no_claim=the exact wording of the seal's reason
test('a Rust test run stopped before its end is saved as a partial Rust test replay with its reason', async (context) => {
  // Arrange
  const started = await saveOverRustRun(context)
  const { save, record, notified } = started
  started.sink?.target(0, {
    packageName: 'fixture',
    target: { kind: 'lib', name: 'fixture' },
    toolchain: {},
    prettyPrintersLoaded: true,
  })
  pauseAt(started, 0)

  // Act
  await save.save(record)
  await settled()

  // Assert
  assert.equal(notified.length, 1)
  assert.equal(notified[0]?.severity, 'warning')
  assert.match(
    notified[0]?.text ?? '',
    /^Rust test replay saved as partial: .+\.$/,
  )
})

// protects=Save on a Rust test run whose history could not start tells the cause and stops nothing; fails_when=the run is stopped or the cause is not the history's; no_claim=freeing a place in the library
test('Save on a Rust test run with no history tells why and leaves the run live', async (context) => {
  // Arrange
  const started = await saveOverRustRun(context, {
    repositoryOptions: { limit: 0 },
  })
  const { save, record, run, notified } = started
  run.pauseAt(0)
  const item = save.item(record, describeRustTestViewStatus(run.view()))

  // Act
  await save.save(record)

  // Assert
  assert.equal(record.stopped, false)
  assert.equal(notified.length, 1)
  assert.match(
    notified[0]?.text ?? '',
    /^Learning replay unavailable: Study library is full\./,
  )
  assert.match(
    item?.text ?? '',
    /^Paused at stop 1 of 2 · Learning replay unavailable: Study library is full\./,
  )
})

// protects=the Save notices and the question are worded for a Rust test replay and a Rust test run; fails_when=a sentence names a script or Extension replay or drops Open replay; no_claim=when each notice appears
test('the Save notices and question are worded for a Rust test replay', () => {
  // Arrange, Act
  const saved = describeExtensionLearningSave(
    { kind: 'saved' },
    RUST_TEST_WORDS,
  )
  const missing = describeExtensionLearningSave(
    { kind: 'explanation-missing' },
    RUST_TEST_WORDS,
  )
  const partial = describeExtensionLearningSave(
    {
      kind: 'partial',
      firstReason: 'Nothing was recorded at declared stop 2.',
      moreCount: 1,
    },
    RUST_TEST_WORDS,
  )
  const ended = describeExtensionLearningSave(
    { kind: 'question', reached: 2, declared: 2, resultRecorded: true },
    RUST_TEST_WORDS,
  )
  const nothing = describeExtensionLearningSave(
    { kind: 'nothing-recorded' },
    RUST_TEST_WORDS,
  )

  // Assert
  assert.deepEqual(saved, {
    text: 'Rust test replay saved.',
    actions: ['Open replay'],
  })
  assert.deepEqual(missing, {
    text: "Rust test replay saved; the chat's explanation is not saved yet.",
    actions: ['Open replay'],
  })
  assert.deepEqual(partial, {
    text: 'Rust test replay saved as partial: Nothing was recorded at declared stop 2 (+1 more).',
    actions: ['Open replay'],
  })
  assert.equal(
    ended.text,
    'Saving stops the Rust test run (2 of 2 stops recorded, result recorded). Save now?',
  )
  assert.equal(
    nothing.text,
    'Nothing to save: the Rust test run recorded no pause or result.',
  )
})
